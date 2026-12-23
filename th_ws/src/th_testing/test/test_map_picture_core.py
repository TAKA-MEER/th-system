"""test_map_picture_core.py — 地図の小さな絵と会場地図の情報の純判定（D157・D159）。

ROS も numpy も不要。
"""
import os
import struct
import sys
import time
import zlib

import pytest

sys.path.insert(0, os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_config_manager'))

from th_config_manager import map_picture_core as pic  # noqa: E402
from th_config_manager import venue_map_info_core as venue  # noqa: E402

WALL, UNKNOWN, FREE = 0, 205, 254   # map_saver が書く画素値


def _write_map(base, rows, res=0.05, origin=(-1.0, -2.0, 0.0), comment=True):
    """rows は上の行が先の画素値の 2 次元列。"""
    h, w = len(rows), len(rows[0])
    with open(base + '.pgm', 'wb') as f:
        f.write(b'P5\n' + (b'# CREATOR: map_saver\n' if comment else b''))
        f.write(f'{w} {h}\n255\n'.encode())
        f.write(bytes(v for row in rows for v in row))
    with open(base + '.yaml', 'w', encoding='utf-8') as f:
        f.write(f'image: x.pgm\nmode: trinary\nresolution: {res}\n'
                f'origin: [{origin[0]}, {origin[1]}, {origin[2]}]\nnegate: 0\n'
                f'occupied_thresh: 0.65\nfree_thresh: 0.25\n')


def _decode(png):
    """8bit グレースケール・フィルタ 0 の PNG を行の列へ。CRC も確かめる。"""
    assert png[:8] == b'\x89PNG\r\n\x1a\n'
    pos, chunks = 8, {}
    while pos < len(png):
        n = struct.unpack('>I', png[pos:pos + 4])[0]
        kind, body = png[pos + 4:pos + 8], png[pos + 8:pos + 8 + n]
        crc = struct.unpack('>I', png[pos + 8 + n:pos + 12 + n])[0]
        assert crc == zlib.crc32(kind + body)
        chunks[kind] = body
        pos += 12 + n
    w, h, depth, color = struct.unpack('>IIBB', chunks[b'IHDR'][:10])
    assert (depth, color) == (8, 0)
    raw = zlib.decompress(chunks[b'IDAT'])
    assert len(raw) == h * (w + 1)
    return [list(raw[y * (w + 1) + 1:(y + 1) * (w + 1)]) for y in range(h)]


def test_three_values_and_orientation(tmp_path):
    base = str(tmp_path / 'm')
    _write_map(base, [[WALL, FREE], [UNKNOWN, 128]])
    p = pic.make_picture(base, 600)
    assert (p['width'], p['height'], p['resolution']) == (2, 2, 0.05)
    assert (p['origin_x'], p['origin_y']) == (-1.0, -2.0)
    # 上の行が先（+y が上）。205 は空きでなく不明。
    assert _decode(p['png']) == [[0, 255], [128, 128]]


def test_shrink_keeps_walls_and_anchors_bottom_left(tmp_path):
    base = str(tmp_path / 'm')
    w, h = 7, 5   # 3 で割り切れない
    rows = [[UNKNOWN] * w for _ in range(h)]
    rows[h - 1][0] = WALL      # 左下の 1 画素
    rows[0][w - 1] = WALL      # 右上の 1 画素
    for x in range(3, 6):
        rows[h - 1][x] = FREE
    rows[h - 2][4] = WALL      # 空きと同じ枠の壁
    rows[h - 1][6] = FREE
    _write_map(base, rows, res=0.1)
    p = pic.make_picture(base, 3)
    assert (p['width'], p['height']) == (3, 2)
    assert p['resolution'] == pytest.approx(0.3)
    assert (p['origin_x'], p['origin_y']) == (-1.0, -2.0)
    assert _decode(p['png']) == [[128, 128, 0], [0, 0, 255]]


@pytest.mark.parametrize('size,max_px,out', [
    (600, 600, 600), (601, 600, 301), (1200, 400, 400), (10, 600, 10)])
def test_long_side_is_bounded(tmp_path, size, max_px, out):
    base = str(tmp_path / 'm')
    _write_map(base, [[FREE] * size for _ in range(3)])
    assert pic.make_picture(base, max_px)['width'] == out


def test_large_map_is_fast_enough(tmp_path):
    base = str(tmp_path / 'm')
    _write_map(base, [[FREE] * 4000 for _ in range(4000)])
    t = time.monotonic()
    p = pic.make_picture(base, 600)
    assert time.monotonic() - t < 2.0
    assert max(p['width'], p['height']) <= 600


def test_missing_and_broken(tmp_path):
    base = str(tmp_path / 'm')
    assert pic.make_picture(base, 600) is None
    _write_map(base, [[FREE, FREE]])
    with open(base + '.pgm', 'r+b') as f:
        f.truncate(os.path.getsize(base + '.pgm') - 1)
    with pytest.raises(ValueError):
        pic.make_picture(base, 600)
    _write_map(base, [[FREE]], origin=(0, 0, 0.5))
    with pytest.raises(ValueError):
        pic.make_picture(base, 600)


def test_venue_info_rules(tmp_path):
    base = str(tmp_path / 'map')
    assert venue.read_saved_at(base) == 0
    assert not venue.venue_map_exists(base)
    open(base + '.posegraph', 'w').close()
    assert not venue.venue_map_exists(base)
    open(base + '.data', 'w').close()
    assert venue.venue_map_exists(base)
    venue.write_saved_at(base, 1_700_000_000_123_456_789)
    assert venue.read_saved_at(base) == 1_700_000_000_123_456_789
    assert venue.pin_count_for('a', 'a', 6) == 6
    assert venue.pin_count_for('a', 'b', 6) == 0
    assert venue.pin_count_for('', '', 6) == 0
