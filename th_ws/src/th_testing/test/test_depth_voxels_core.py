"""3D 表示へ渡す点の詰め方と、送る時機（DC-10。DetailedDesign-depthcamera.md §11.1）。numpy が要る。"""
import os
import sys
import zlib

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'th_perception'))
from th_perception.depth_voxels_core import SendRule, pack_voxels  # noqa: E402


def unpack(data, n):
    raw = zlib.decompress(data)
    assert len(raw) == 9 * n
    return np.frombuffer(raw[:6 * n], '<i2').reshape(3, n).T, np.frombuffer(raw[6 * n:], np.uint8).reshape(3, n).T


def test_round_trip_with_negative_and_float32_centres():
    idx = np.array([[0, 0, 2], [-1, 5, 79], [-400, 399, 2], [123, -77, 40]])
    pts = ((idx + .5) * .05).astype(np.float32)
    rgb = np.array([[1, 2, 3], [255, 0, 128], [9, 8, 7], [0, 0, 0]], np.uint8)
    got, col = unpack(pack_voxels(pts, rgb, .05), 4)
    assert got.tolist() == idx.tolist()
    assert col.tolist() == rgb.tolist()


def test_empty_is_empty():
    assert pack_voxels(np.empty((0, 3), np.float32), np.empty((0, 3), np.uint8), .05) == b''


def test_out_of_range_cells_are_left_out():
    # int16 に入らない所（±1.6 km）は、回り込んだ所に出さずに落とす
    pts = np.array([[1700., 0., 1.], [.025, .025, 1.025]])
    got, col = unpack(pack_voxels(pts, np.array([[1, 1, 1], [5, 6, 7]], np.uint8), .05), 1)
    assert got.tolist() == [[0, 0, 20]] and col.tolist() == [[5, 6, 7]]


def test_send_rule():
    r = SendRule(change_s=3., resend_s=10.)
    assert r.due(0., 'a', b'1', receivers=0)                 # 地図の状態が変わったら、受け手がいなくてもすぐ
    r.sent(0., 'a', b'1')
    assert not r.due(100., 'a', b'2', receivers=0)           # ほかは受け手がいるときだけ
    assert not r.due(2.9, 'a', b'2', receivers=1)
    assert r.due(3., 'a', b'2', receivers=1)
    assert not r.due(9.9, 'a', b'1', receivers=1)
    assert r.due(10., 'a', b'1', receivers=1)
    assert r.due(.1, 'b', b'1', receivers=0)
    r.sent(.1, 'b', b'1')
    assert not r.due(.2, 'b', b'1', receivers=5)
