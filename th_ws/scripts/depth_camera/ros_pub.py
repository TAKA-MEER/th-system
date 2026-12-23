#!/usr/bin/env python3
"""ラズパイで D435 の深度を ROS 2 のトピックに出す（無線で PC に送れるかの試験用。製品のノードではない）。

ストリームは 1 回だけ開始し、止めずに送り方を段階ごとに切り替える（ラズパイでは止めると約 1 分
カメラが応答しないため。docs/plan/depth-camera-premises.md §5.2）。段階名は header.frame_id に入れ、
受ける側（ros_sub.py）が段階ごとに数える。間引きは単純な抜き出し（CPU を食わないため）。

  source /opt/ros/humble/setup.bash
  ROS_DOMAIN_ID=79 PYTHONPATH=~/th_depth/pylib:$PYTHONPATH python3 -u ros_pub.py --secs 20
"""
import argparse
import array
import os
import time

import numpy as np
import pyrealsense2 as rs
import rclpy
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import Image

# (段階名, 抜き出しの間隔, 何フレームに 1 回送るか)
PHASES = [("raw_848x480_30", 1, 1), ("dec2_424x240_30", 2, 1),
          ("dec4_212x120_30", 4, 1), ("dec2_424x240_15", 2, 2)]


def cpu_seconds():
    t = os.times()
    return t.user + t.system


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--secs", type=float, default=20.0)
    ap.add_argument("--topic", default="/depth_test/image")
    a = ap.parse_args()

    rclpy.init()
    node = rclpy.create_node("depth_test_pub")
    pub = node.create_publisher(Image, a.topic, qos_profile_sensor_data)

    p, c = rs.pipeline(), rs.config()
    c.enable_stream(rs.stream.depth, 848, 480, rs.format.z16, 30)
    p.start(c)
    for _ in range(15):
        p.wait_for_frames(8000)
    print("streaming", flush=True)
    time.sleep(3.0)  # 受ける側が見つけるまで待つ

    for name, step, every in PHASES:
        t0, c0, n_in, n_out = time.time(), cpu_seconds(), 0, 0
        while time.time() - t0 < a.secs:
            ok, f = p.try_wait_for_frames(2000)
            if not ok:
                print(f"  {name}: no frame for 2 s", flush=True)
                continue
            n_in += 1
            if n_in % every:
                continue
            z = np.asanyarray(f.get_depth_frame().get_data())[::step, ::step]
            z = np.ascontiguousarray(z)
            msg = Image()
            msg.header.stamp = node.get_clock().now().to_msg()
            msg.header.frame_id = name
            msg.height, msg.width = z.shape
            msg.encoding, msg.is_bigendian, msg.step = "16UC1", 0, z.shape[1] * 2
            # bytes を入れると rclpy が 1 バイトずつ範囲を検査して 1 枚 0.5 秒かかる。array('B') なら検査を飛ばす
            msg.data = array.array("B", z.tobytes())
            pub.publish(msg)
            n_out += 1
        dt = time.time() - t0
        print(f"{name}: sent {n_out / dt:.1f} msg/s, {n_out * z.nbytes * 8 / dt / 1e6:.1f} Mbps, "
              f"cpu {100 * (cpu_seconds() - c0) / dt:.0f}% of one core", flush=True)
        time.sleep(1.0)

    time.sleep(1.0)
    print("done", flush=True)
    node.destroy_node()
    rclpy.shutdown()
    p.stop()  # 止めた後は約 1 分カメラが応答しないが、プロセスはここで終わる


if __name__ == "__main__":
    main()
