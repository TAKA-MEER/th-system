"""depth_voxels_core — 3D 表示へ渡す点の詰め方と送る時機の純コア。

ROS 非依存（numpy と標準ライブラリのみ）。
仕様: DetailedDesign-depthcamera.md §11.1
"""
import zlib

import numpy as np


def _cell_index(points, voxel):
    """マスの番号 (N, 3) int16 と、int16 に入る点の印を返す。"""
    p = np.asarray(points, dtype=np.float64).reshape(-1, 3)
    c = np.floor(p / float(voxel))
    ok = np.all((c >= -32768.0) & (c <= 32767.0), axis=1)
    return np.ascontiguousarray(c[ok].astype('<i2')), ok


def count_voxels(points, voxel) -> int:
    """int16 に入るマスの数（詰めた後の数）。"""
    return int(len(_cell_index(points, voxel)[0]))


def pack_voxels(points, rgb, voxel) -> bytes:
    """マスの中の点 (N,3) と色 (N,3) を zlib で縮めた並びへ詰める。"""
    idx, keep = _cell_index(points, voxel)
    if len(idx) == 0:
        return b''
    cols = np.asarray(rgb, dtype=np.uint8).reshape(-1, 3)[keep]
    raw = idx.T.tobytes() + np.ascontiguousarray(cols.T).tobytes()
    return zlib.compress(raw, 6)


class SendRule:
    """点群を送ってよい時機を決める（状態は sent でだけ変える）。"""

    def __init__(self, change_s, resend_s):
        self._change_s = float(change_s)
        self._resend_s = float(resend_s)
        self._key = None
        self._last_send = None
        self._sig = None

    def due(self, now, key, sig, receivers) -> bool:
        """送ってよいか。状態は変えない。"""
        if key != self._key:
            return True
        if receivers <= 0:
            return False
        elapsed = now - self._last_send
        if sig != self._sig:
            return elapsed >= self._change_s
        return elapsed >= self._resend_s

    def sent(self, now, key, sig) -> None:
        """送ったことを覚える。"""
        self._key = key
        self._last_send = now
        self._sig = sig
