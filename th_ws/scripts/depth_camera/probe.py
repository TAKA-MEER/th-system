#!/usr/bin/env python3
"""RealSense D435 の動作確認（1 回だけ流してフレームレートと深度の統計を出し、1 枚保存する）。

ラズパイでは SDK を入れずに、PC で落とした pyrealsense2 の wheel を展開して PYTHONPATH で読ませる
（手順は docs/plan/depth-camera-premises.md §4）。

  PYTHONPATH=~/th_depth/pylib python3 -u probe.py --mode full --secs 15 --out shot.npz

注意（docs/plan/depth-camera-premises.md §5）:
  - ラズパイではストリームを止めた直後から約 1 分、カメラが制御の命令に応答しない。
    1 回の実行で 1 つの設定だけ流し、続けて流すときは間を空ける。
  - フレームの情報（intrinsics・位置合わせ）は止める前に取り出す。止めた後に読むと時間切れで落ちる。
  - 位置合わせ（rs.align）もカメラから校正値を読むので、ラズパイでは落ちることがある。ここでは使わない。
"""
import argparse
import os
import threading
import time

import numpy as np
import pyrealsense2 as rs

ALARM = "/sys/class/hwmon/hwmon1/in0_lcrit_alarm"  # ラズパイの電圧低下の警報（無ければ記録しない）

MODES = {
    "light": [(rs.stream.depth, 480, 270, rs.format.z16, 15)],
    "depth": [(rs.stream.depth, 848, 480, rs.format.z16, 30)],
    "full": [(rs.stream.depth, 848, 480, rs.format.z16, 30),
             (rs.stream.color, 848, 480, rs.format.rgb8, 30)],
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=MODES, default="light")
    ap.add_argument("--secs", type=float, default=10.0)
    ap.add_argument("--out", default="")
    a = ap.parse_args()

    t0 = time.time()
    alarms, stop = [], [False]

    def monitor():
        while not stop[0]:
            if os.path.exists(ALARM):
                alarms.append((round(time.time() - t0, 1), open(ALARM).read().strip()))
            time.sleep(1)

    threading.Thread(target=monitor, daemon=True).start()

    dev = rs.context().query_devices()[0]
    info = rs.camera_info
    print(dev.get_info(info.name), "sn", dev.get_info(info.serial_number),
          "fw", dev.get_info(info.firmware_version),
          "usb", dev.get_info(info.usb_type_descriptor), flush=True)

    p, c = rs.pipeline(), rs.config()
    for s in MODES[a.mode]:
        c.enable_stream(*s)
    p.start(c)
    ts = time.time()
    print(f"[{ts - t0:.1f}s] {a.mode} start", flush=True)
    n, gaps, prev, miss = 0, [], None, 0
    while time.time() - ts < a.secs:
        ok, _ = p.try_wait_for_frames(2000)
        now = time.time()
        if not ok:
            miss += 1
            print(f"  no frame for 2 s at {now - t0:.1f}s", flush=True)
            continue
        n += 1
        if prev:
            gaps.append(now - prev)
        prev = now
    print(f"[{time.time() - t0:.1f}s] {n / a.secs:.1f} fps, max gap "
          f"{1000 * max(gaps) if gaps else -1:.0f} ms, misses {miss}", flush=True)

    # 止める前に取り出す
    try:
        f = p.wait_for_frames(3000)
        z = np.asanyarray(f.get_depth_frame().get_data()).copy()
        v = z[z > 0] / 1000.0
        print(f"  valid {100 * v.size / z.size:.0f}%  min {v.min():.2f}  median {np.median(v):.2f}"
              f"  p95 {np.percentile(v, 95):.2f} m", flush=True)
        if a.out:
            arrays = {"depth": z}
            cf = f.get_color_frame()
            if cf:
                arrays["color"] = np.asanyarray(cf.get_data()).copy()
            np.savez_compressed(a.out, **arrays)
            print("  saved", a.out, flush=True)
    except Exception as e:  # noqa: BLE001  確認用の道具なので何が起きても統計までは出す
        print("  capture failed:", e, flush=True)
    p.stop()

    time.sleep(1)
    stop[0] = True
    if alarms:
        print("undervoltage alarm (s:value):", " ".join(f"{t}:{v}" for t, v in alarms), flush=True)


if __name__ == "__main__":
    main()
