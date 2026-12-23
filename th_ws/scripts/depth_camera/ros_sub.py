#!/usr/bin/env python3
"""PC で ros_pub.py の深度を受け、段階（header.frame_id）ごとに頻度・帯域・間隔・遅れを数える。

遅れは「受けた時刻 − 送る側の打刻」。ラズパイの時計は PC の chrony に合わせてあるので、
ずれは数 ms 程度のはず（厳密な値ではない）。

  ROS_DOMAIN_ID=79 python3 -u ros_sub.py --secs 100
"""
import argparse
import time
from collections import defaultdict

import rclpy
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import Image


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--secs", type=float, default=100.0)
    ap.add_argument("--topic", default="/depth_test/image")
    a = ap.parse_args()

    rclpy.init()
    node = rclpy.create_node("depth_test_sub")
    st = defaultdict(lambda: {"n": 0, "bytes": 0, "first": None, "last": None, "gaps": [], "lat": []})

    def cb(msg):
        now = time.time()
        s = st[msg.header.frame_id]
        if s["last"] is not None:
            s["gaps"].append(now - s["last"])
        if s["first"] is None:
            s["first"] = now
        s["last"] = now
        s["n"] += 1
        s["bytes"] += len(msg.data)
        s["lat"].append(now - (msg.header.stamp.sec + msg.header.stamp.nanosec * 1e-9))

    node.create_subscription(Image, a.topic, cb, qos_profile_sensor_data)
    t_end = time.time() + a.secs
    while time.time() < t_end:
        rclpy.spin_once(node, timeout_sec=0.2)

    for name, s in st.items():
        span = max(s["last"] - s["first"], 1e-6)
        lat = sorted(s["lat"])
        p50, p95 = lat[len(lat) // 2], lat[int(len(lat) * 0.95)]
        print(f"{name}: recv {s['n']} msgs, {s['n'] / span:.1f} msg/s, {s['bytes'] * 8 / span / 1e6:.1f} Mbps, "
              f"max gap {1000 * max(s['gaps'] or [0]):.0f} ms, latency p50 {1000 * p50:.0f} ms / "
              f"p95 {1000 * p95:.0f} ms / max {1000 * lat[-1]:.0f} ms", flush=True)
    if not st:
        print("nothing received", flush=True)
    node.destroy_node()
    rclpy.shutdown()


if __name__ == "__main__":
    main()
