"""
map_picture_core.py
===================
保存した地図（pgm＋yaml）から、画面に出す小さな絵（PNG）を作る（D157・D159）。
ROS2 にも numpy にも依存しない（標準ライブラリの zlib だけ）。

絵はグレースケール 8 bit で、値は 0＝壁・128＝分からない・255＝空き の 3 値だけ。
上が +y。縮めるときは壁を消さない（枠の中に壁が 1 つでもあれば壁、次に空き、
残りが不明）。端の半端な枠は右と上に寄せるので、左下の角（origin）は元の地図の
まま動かない。
"""

import math
import struct
import zlib

# map_saver（trinary）が「分からない」に書く画素値。yaml の free_thresh（0.25）で
# そのまま読むと空きになるので、値で先に見分ける。
UNKNOWN_PIXEL = 205

WALL, UNKNOWN, FREE = 0, 128, 255

# 枠の中を OR で合成するための符号。壁(2) > 空き(1) > 不明(0)。
_CODE_UNKNOWN, _CODE_FREE, _CODE_WALL = 0, 1, 2
_CODE_TO_GRAY = bytes([UNKNOWN, FREE, WALL, WALL]) + bytes(252)

# これより大きい pgm は壊れているとみなす（0.05 m で 400 m 四方）。
_MAX_PIXELS = 64_000_000


def read_pgm(path):
    """P5（バイナリ）の 8 bit pgm を読む。戻り値は (画素の bytes, 幅, 高さ)。"""
    with open(path, 'rb') as f:
        data = f.read()
    tokens = []
    pos = 0
    while len(tokens) < 4:
        while pos < len(data) and data[pos:pos + 1].isspace():
            pos += 1
        if data[pos:pos + 1] == b'#':
            end = data.find(b'\n', pos)
            pos = len(data) if end < 0 else end + 1
            continue
        start = pos
        while pos < len(data) and not data[pos:pos + 1].isspace():
            pos += 1
        if start == pos:
            raise ValueError(f'{path}: pgm のヘッダが途中で終わった')
        tokens.append(data[start:pos])
    if tokens[0] != b'P5':
        raise ValueError(f'{path}: pgm が P5 でない')
    width, height, maxval = (int(t) for t in tokens[1:])
    if width <= 0 or height <= 0 or width * height > _MAX_PIXELS:
        raise ValueError(f'{path}: pgm の大きさが不正: {width}x{height}')
    if maxval != 255:
        raise ValueError(f'{path}: 8 bit でない pgm は未対応: max={maxval}')
    pos += 1   # ヘッダのあとの区切り 1 文字
    pixels = data[pos:pos + width * height]
    if len(pixels) != width * height:
        raise ValueError(f'{path}: pgm の画素が足りない')
    return pixels, width, height


def read_map_yaml(path):
    """map_saver の yaml から要る値だけを読む。"""
    vals = {}
    with open(path, encoding='utf-8') as f:
        for line in f:
            key, sep, raw = line.split('#', 1)[0].partition(':')
            if sep:
                vals[key.strip()] = raw.strip()
    try:
        origin = [float(v) for v in vals['origin'].strip('[]').split(',')]
        meta = {
            'resolution': float(vals['resolution']),
            'origin_x': origin[0],
            'origin_y': origin[1],
            'yaw': origin[2],
            'negate': int(vals['negate']) != 0,
            'occupied_thresh': float(vals['occupied_thresh']),
            'free_thresh': float(vals['free_thresh']),
        }
    except (KeyError, IndexError) as e:
        raise ValueError(f'{path}: map yaml が読めない: {e}')
    if not (math.isfinite(meta['resolution']) and meta['resolution'] > 0):
        raise ValueError(f'{path}: resolution が不正')
    if abs(meta['yaw']) > 1e-6:
        raise ValueError(f'{path}: origin の yaw が 0 でない地図は未対応')
    return meta


def _code_table(meta):
    table = bytearray(256)
    for value in range(256):
        occ = (value if meta['negate'] else 255 - value) / 255.0
        if value == UNKNOWN_PIXEL:
            code = _CODE_UNKNOWN
        elif occ > meta['occupied_thresh']:
            code = _CODE_WALL
        elif occ < meta['free_thresh']:
            code = _CODE_FREE
        else:
            code = _CODE_UNKNOWN
        table[value] = code
    return bytes(table)


def shrink(pixels, width, height, meta, max_px):
    """pgm の画素列（上の行が先）を長い辺 max_px 以下の 3 値へ縮める。

    戻り値は (灰色の bytes, 幅, 高さ, 倍率)。
    """
    factor = max(1, (max(width, height) + max_px - 1) // max_px)
    out_w = (width + factor - 1) // factor
    out_h = (height + factor - 1) // factor
    codes = pixels.translate(_code_table(meta))
    # 上の端の半端な行数（左下の角を動かさないため、半端は上に寄せる）。
    first = height - (out_h - 1) * factor
    pad = bytes(out_w * factor - width)
    rows = []
    top = 0
    for out_row in range(out_h):
        bottom = first + out_row * factor
        acc = 0
        for y in range(top, bottom):
            acc |= int.from_bytes(codes[y * width:(y + 1) * width], 'little')
        top = bottom
        merged = acc.to_bytes(width, 'little') + pad
        acc = 0
        for k in range(factor):
            acc |= int.from_bytes(merged[k::factor], 'little')
        rows.append(acc.to_bytes(out_w, 'little').translate(_CODE_TO_GRAY))
    return b''.join(rows), out_w, out_h, factor


def _chunk(kind, body):
    return (struct.pack('>I', len(body)) + kind + body
            + struct.pack('>I', zlib.crc32(kind + body) & 0xffffffff))


def encode_png(gray, width, height):
    """8 bit グレースケールの PNG を作る。gray は上の行が先。"""
    raw = b''.join(b'\x00' + gray[y * width:(y + 1) * width]
                   for y in range(height))
    return (b'\x89PNG\r\n\x1a\n'
            + _chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 0, 0, 0, 0))
            + _chunk(b'IDAT', zlib.compress(raw, 6))
            + _chunk(b'IEND', b''))


def make_picture(base, max_px):
    """<base>.pgm / <base>.yaml から MapPicture の中身を作る。

    ファイルが無ければ None。壊れていれば ValueError / OSError。
    """
    try:
        meta = read_map_yaml(base + '.yaml')
        pixels, width, height = read_pgm(base + '.pgm')
    except FileNotFoundError:
        return None
    gray, out_w, out_h, factor = shrink(pixels, width, height, meta, max_px)
    return {
        'png': encode_png(gray, out_w, out_h),
        'width': out_w,
        'height': out_h,
        'resolution': meta['resolution'] * factor,
        'origin_x': meta['origin_x'],
        'origin_y': meta['origin_y'],
    }
