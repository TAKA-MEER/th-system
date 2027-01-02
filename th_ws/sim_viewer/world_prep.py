#!/usr/bin/env python3
"""world_prep.py — 人が操作するシミュレーション用のワールド前処理。

元のワールドは変えず、写しと付随ファイルを用意する（標準ライブラリだけ）:

  - `gazebo_ros_state` を名前空間 `/gazebo`・`update_rate` 50 にそろえる
    （無ければ足す）。
  - モデル `inspector`（人）が無ければ足す。既にあれば構造は触らず、
    初期位置（--person、無ければ空いた所）だけを pose へ反映する。
  - 置いておく箱 `sim_box_1`〜`sim_box_6`（0.3×0.3×0.6・static）を
    床下（z = -5）に足す（既にある名前は足さない）。
  - LiDAR に写らない物として、低い箱 `sim_low_1`〜`3`（0.4×0.4×0.18）と
    机 `sim_desk_1`〜`2`（天板 1.0×0.6・上面 0.70・厚さ 0.04、脚 4 本
    0.05 角・`static`）も床下に足す（§7.3・既にある名前は足さない）。
  - 当たり判定の形（箱・円柱）を位置・向き・色つきで `primitives.json` へ。
  - 人の遮蔽の線分を `occlusion.json` へ（高さ 1.0 m 以上の箱の対角線 2 本）。

使い方:
    python3 world_prep.py --world IN.world --out-dir DIR [--person X,Y]

出力は DIR に `world.world` / `primitives.json` / `occlusion.json`。
`<include>` とメッシュ等の当たり判定は対象外で、飛ばした数を stderr に出す。
"""

import argparse
import json
import math
import os
import sys
import xml.etree.ElementTree as ET

# 描画はビューアが担うため、primitives.json には載せないモデル。
SKIP_PRIMITIVE_MODELS = {'inspector', 'ground_plane'}
SIM_BOX_PREFIX = 'sim_box_'
SIM_BOX_COUNT = 6
SIM_BOX_SIZE = (0.3, 0.3, 0.6)
SIM_BOX_UNDERGROUND_Z = -5.0
# 低い箱（LiDAR の面より下・§7.3）。
SIM_LOW_BOX_PREFIX = 'sim_low_'
SIM_LOW_BOX_COUNT = 3
SIM_LOW_BOX_SIZE = (0.4, 0.4, 0.18)
# 机（天板・脚。§7.3）。天板上面が 0.70 m・厚さ 0.04・脚は天板の下端まで。
SIM_DESK_PREFIX = 'sim_desk_'
SIM_DESK_COUNT = 2
SIM_DESK_TOP_SIZE = (1.0, 0.6, 0.04)
SIM_DESK_TOP_Z = 0.68
SIM_DESK_LEG_SIZE = 0.05
SIM_DESK_LEG_Z = 0.33
SIM_DESK_LEG_OFFSETS = ((0.475, 0.275), (0.475, -0.275),
                        (-0.475, 0.275), (-0.475, -0.275))
# 画面側で動かす物は primitives.json（静的な描画）には載せない。
SIM_OBJECT_PREFIXES = (SIM_BOX_PREFIX, SIM_LOW_BOX_PREFIX, SIM_DESK_PREFIX)
PERSON_RADIUS_M = 0.25
# 人の初期位置を「空いた所」に置くときの余裕（人の半径に重ねる分）。
PERSON_SEARCH_MARGIN_M = 0.05


# ── 姿勢（model → link → collision の合成）─────────────────────

def parse_pose(text):
    """SDF の pose 文字列（最大6数）を (x,y,z,roll,pitch,yaw) にそろえる。"""
    values = [float(v) for v in (text or '').split()]
    values = (values + [0.0] * 6)[:6]
    return tuple(values)


def _rot_matrix(roll, pitch, yaw):
    """Rz(yaw) * Ry(pitch) * Rx(roll)（SDF のオイラー表記に対応）。"""
    cr, sr = math.cos(roll), math.sin(roll)
    cp, sp = math.cos(pitch), math.sin(pitch)
    cy, sy = math.cos(yaw), math.sin(yaw)
    return (
        (cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr),
        (sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr),
        (-sp, cp * sr, cp * cr),
    )


def _mat_mul(a, b):
    return tuple(
        tuple(sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3))
        for i in range(3))


def _mat_vec(a, v):
    return tuple(sum(a[i][k] * v[k] for k in range(3)) for i in range(3))


def compose_pose(parent, child):
    """(位置, 回転行列) の姿勢どうしの合成。"""
    p_pos, p_rot = parent
    c_pos, c_rot = child
    moved = _mat_vec(p_rot, c_pos)
    pos = tuple(p_pos[i] + moved[i] for i in range(3))
    return pos, _mat_mul(p_rot, c_rot)


def pose_of(elem, parent):
    """要素の <pose> を親姿勢と合成した (位置, 行列) を返す。"""
    pose_elem = elem.find('pose') if elem is not None else None
    local = parse_pose(pose_elem.text if pose_elem is not None else '')
    local_pose = (local[:3], _rot_matrix(local[3], local[4], local[5]))
    return compose_pose(parent, local_pose)


def matrix_to_pose(pos, rot):
    """合成済み姿勢を [x,y,z,roll,pitch,yaw] に戻す。"""
    pitch = math.asin(max(-1.0, min(1.0, -rot[2][0])))
    roll = math.atan2(rot[2][1], rot[2][2])
    yaw = math.atan2(rot[1][0], rot[0][0])
    return [pos[0], pos[1], pos[2], roll, pitch, yaw]


def _child_pose_text(elem):
    pose = elem.find('pose') if elem is not None else None
    return pose.text if pose is not None else ''


# ── primitives / occlusion ─────────────────────────────────────

def _floats(elem, default):
    if elem is None or not elem.text:
        return list(default)
    values = [float(v) for v in elem.text.split()]
    if len(values) >= len(default):
        return values[:len(default)]
    return values + [0.0] * (len(default) - len(values))


def _visual_color(link, geometry_tag):
    """同じ種類の geometry を持つ visual の色（無ければ最初の visual、次に既定色）。"""
    visuals = link.findall('visual')
    chosen = None
    for visual in visuals:
        geom = visual.find('geometry')
        if geom is not None and len(geom) and geom[0].tag == geometry_tag:
            chosen = visual
            break
    if chosen is None and visuals:
        chosen = visuals[0]
    if chosen is None:
        return [0.6, 0.6, 0.6, 1.0]
    material = chosen.find('material')
    diffuse = material.find('diffuse') if material is not None else None
    if diffuse is not None and diffuse.text:
        values = [float(v) for v in diffuse.text.split()]
        return (values + [1.0])[:4] if len(values) >= 3 else [0.6, 0.6, 0.6, 1.0]
    ambient = material.find('ambient') if material is not None else None
    if ambient is not None and ambient.text:
        values = [float(v) for v in ambient.text.split()]
        return (values + [1.0])[:4] if len(values) >= 3 else [0.6, 0.6, 0.6, 1.0]
    return [0.6, 0.6, 0.6, 1.0]


def extract_primitives(world):
    """ワールドから当たり判定（箱・円柱）を集める。戻り値 (一覧, 飛ばした数)。"""
    primitives = []
    skipped = [0]

    def add_collision(model_name, link, collision, world_pose):
        geom = collision.find('geometry')
        if geom is None or not len(geom):
            skipped[0] += 1
            return
        shape = geom[0]
        pose = matrix_to_pose(world_pose[0], world_pose[1])
        color = _visual_color(link, shape.tag)
        if shape.tag == 'box':
            size = _floats(shape.find('size'), (0.0, 0.0, 0.0))
            primitives.append({
                'model': model_name, 'kind': 'box', 'size': size,
                'pose': pose, 'color': color,
            })
        elif shape.tag == 'cylinder':
            radius = float(shape.findtext('radius', '0') or 0)
            length = float(shape.findtext('length', '0') or 0)
            primitives.append({
                'model': model_name, 'kind': 'cylinder',
                'radius': radius, 'length': length,
                'pose': pose, 'color': color,
            })
        else:
            # メッシュ・平面などは対象外。
            skipped[0] += 1

    def walk_model(model, parent_pose):
        name = model.get('name', '')
        if (name in SKIP_PRIMITIVE_MODELS
                or name.startswith(SIM_OBJECT_PREFIXES)):
            return
        model_pose = pose_of(model, parent_pose)
        for child in model:
            if child.tag == 'include':
                skipped[0] += 1
            elif child.tag == 'link':
                link_pose = pose_of(child, model_pose)
                for collision in child.findall('collision'):
                    c_pose = pose_of(collision, link_pose)
                    add_collision(name, child, collision, c_pose)
            elif child.tag == 'model':
                walk_model(child, model_pose)

    identity = ((0.0, 0.0, 0.0),
                ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)))
    for child in world:
        if child.tag == 'model':
            walk_model(child, identity)
        elif child.tag == 'include':
            skipped[0] += 1
    return primitives, skipped[0]


def occlusion_segments(primitives):
    """高さ 1.0 m 以上の箱ごとに、底面の対角線 2 本（凸四角形を分ける直線は
    必ず対角線のどちらかと交わる）。形は `[[x1,y1,x2,y2], ...]`。"""
    segments = []
    for prim in primitives:
        if prim['kind'] != 'box':
            continue
        sx, sy, sz = prim['size']
        if sz < 1.0:
            continue
        x, y, z, _roll, _pitch, yaw = prim['pose']
        corners = []
        for lx, ly in ((-sx / 2, -sy / 2), (sx / 2, -sy / 2),
                       (sx / 2, sy / 2), (-sx / 2, sy / 2)):
            corners.append((
                x + lx * math.cos(yaw) - ly * math.sin(yaw),
                y + lx * math.sin(yaw) + ly * math.cos(yaw),
            ))
        segments.append([corners[0][0], corners[0][1], corners[2][0], corners[2][1]])
        segments.append([corners[1][0], corners[1][1], corners[3][0], corners[3][1]])
    return segments


def _point_blocked(x, y, primitives):
    """点 (x,y) に半径つきの人が立てるか（当たり判定の水平フットプリント）。"""
    for prim in primitives:
        pose = prim['pose']
        px, py = pose[0], pose[1]
        yaw = pose[5]
        dx, dy = x - px, y - py
        if prim['kind'] == 'cylinder':
            reach = prim['radius'] + PERSON_RADIUS_M + PERSON_SEARCH_MARGIN_M
            if dx * dx + dy * dy < reach * reach:
                # 高さが人の高さ（0〜1.7 m）と重なるものだけを障害物とみなす。
                half = prim['length'] / 2.0
                if pose[2] + half > 0.0 and pose[2] - half < 1.7:
                    return True
        else:
            sx, sy, sz = prim['size']
            if pose[2] + sz / 2.0 <= 0.0 or pose[2] - sz / 2.0 >= 1.7:
                continue
            lx = dx * math.cos(yaw) + dy * math.sin(yaw)
            ly = -dx * math.sin(yaw) + dy * math.cos(yaw)
            reach = PERSON_RADIUS_M + PERSON_SEARCH_MARGIN_M
            if abs(lx) < sx / 2.0 + reach and abs(ly) < sy / 2.0 + reach:
                return True
    return False


def find_person_xy(primitives, requested=None):
    """人の初期位置。指定があればそれを（障害物の中なら例外）、無ければ
    原点から一番近い空いた所。"""
    if requested is not None:
        x, y = float(requested[0]), float(requested[1])
        if not (math.isfinite(x) and math.isfinite(y)):
            raise ValueError('人の初期位置が有限の数ではありません')
        if _point_blocked(x, y, primitives):
            raise ValueError(
                f'人の初期位置 ({x}, {y}) が障害物の中です')
        return x, y
    step = 0.25
    limit = 30.0
    count = int(limit / step)
    candidates = []
    for ix in range(-count, count + 1):
        for iy in range(-count, count + 1):
            x, y = ix * step, iy * step
            candidates.append((x * x + y * y, x, y))
    candidates.sort()
    for _dist2, x, y in candidates:
        if not _point_blocked(x, y, primitives):
            return x, y
    raise ValueError('空いた所が見つかりませんでした（原点から 30 m 以内）')


# ── ワールドの書き換え（写し側）──────────────────────────────

def _find_world(root):
    if root.tag == 'world':
        return root
    world = root.find('world')
    if world is None:
        raise ValueError('ワールド要素 <world> が見つかりません')
    return world


def ensure_gazebo_ros_state(world):
    plugin = None
    for elem in world.iter('plugin'):
        if elem.get('name') == 'gazebo_ros_state':
            plugin = elem
            break
    if plugin is None:
        plugin = ET.SubElement(world, 'plugin', {
            'name': 'gazebo_ros_state',
            'filename': 'libgazebo_ros_state.so',
        })
    ros = plugin.find('ros')
    if ros is None:
        ros = ET.SubElement(plugin, 'ros')
    namespace = ros.find('namespace')
    if namespace is None:
        namespace = ET.SubElement(ros, 'namespace')
    namespace.text = '/gazebo'
    rate = plugin.find('update_rate')
    if rate is None:
        rate = ET.SubElement(plugin, 'update_rate')
    rate.text = '50'


def _sub(parent, tag, text=None, attrib=None):
    elem = ET.SubElement(parent, tag, attrib or {})
    if text is not None:
        elem.text = text
    return elem


def _cylinder_geometry(parent, radius, length):
    geom = _sub(parent, 'geometry')
    cyl = _sub(geom, 'cylinder')
    _sub(cyl, 'radius', str(radius))
    _sub(cyl, 'length', str(length))
    return geom


def _box_geometry(parent, size):
    geom = _sub(parent, 'geometry')
    box = _sub(geom, 'box')
    _sub(box, 'size', ' '.join(str(v) for v in size))
    return geom


def _material(parent, rgba):
    material = _sub(parent, 'material')
    _sub(material, 'diffuse', ' '.join(str(v) for v in rgba))
    return material


def ensure_inspector(world, person_xy):
    model = None
    for elem in world.findall('model'):
        if elem.get('name') == 'inspector':
            model = elem
            break
    if model is not None:
        # 既にあれば構造には触らず、初期位置だけ pose へ反映する（z は保つ）。
        pose = model.find('pose')
        if pose is None:
            pose = ET.SubElement(model, 'pose')
            pose.text = '0 0 0 0 0 0'
        values = parse_pose(pose.text)
        x, y = person_xy
        pose.text = ' '.join(str(v) for v in (x, y, values[2], 0.0, 0.0, 0.0))
        return
    x, y = person_xy
    model = _sub(world, 'model', attrib={'name': 'inspector'})
    _sub(model, 'static', 'true')
    _sub(model, 'pose', f'{x} {y} 0 0 0 0')
    leg_color = (0.85, 0.45, 0.15, 1.0)
    # 脚2本（半径 0.06・左右 ±0.1・高さ 1.0）に当たり判定。
    for side, offset_y in (('left', 0.1), ('right', -0.1)):
        link = _sub(model, 'link', attrib={'name': f'leg_{side}'})
        _sub(link, 'pose', f'0 {offset_y} 0.5 0 0 0')
        collision = _sub(link, 'collision', attrib={'name': 'col'})
        _cylinder_geometry(collision, 0.06, 1.0)
        visual = _sub(link, 'visual', attrib={'name': 'vis'})
        _cylinder_geometry(visual, 0.06, 1.0)
        _material(visual, leg_color)
    # 胴は見た目だけ（当たり判定なし）。
    torso = _sub(model, 'link', attrib={'name': 'torso'})
    _sub(torso, 'pose', '0 0 1.3 0 0 0')
    visual = _sub(torso, 'visual', attrib={'name': 'vis'})
    _cylinder_geometry(visual, 0.18, 0.6)
    _material(visual, (0.9, 0.55, 0.2, 1.0))
    head = _sub(model, 'link', attrib={'name': 'head'})
    _sub(head, 'pose', '0 0 1.72 0 0 0')
    visual = _sub(head, 'visual', attrib={'name': 'vis'})
    geom = _sub(visual, 'geometry')
    sphere = _sub(geom, 'sphere')
    _sub(sphere, 'radius', '0.13')
    _material(visual, (0.95, 0.75, 0.55, 1.0))


def _box_link(model, link_name, pose_text, size, color):
    link = _sub(model, 'link', attrib={'name': link_name})
    _sub(link, 'pose', pose_text)
    collision = _sub(link, 'collision', attrib={'name': 'col'})
    _box_geometry(collision, size)
    visual = _sub(link, 'visual', attrib={'name': 'vis'})
    _box_geometry(visual, size)
    _material(visual, color)
    return link


def ensure_sim_boxes(world):
    existing = {elem.get('name') for elem in world.findall('model')}
    for index in range(1, SIM_BOX_COUNT + 1):
        name = f'{SIM_BOX_PREFIX}{index}'
        if name in existing:
            continue
        x = -2.5 + index * 1.0
        model = _sub(world, 'model', attrib={'name': name})
        _sub(model, 'static', 'true')
        _sub(model, 'pose', f'{x} 0 {SIM_BOX_UNDERGROUND_Z} 0 0 0')
        _box_link(model, 'link', '0 0 0 0 0 0', SIM_BOX_SIZE,
                  (0.2, 0.45, 0.85, 1.0))


def ensure_sim_low_boxes(world):
    """低い箱 sim_low_1〜3（0.4×0.4×0.18・static）を床下に足す。"""
    existing = {elem.get('name') for elem in world.findall('model')}
    for index in range(1, SIM_LOW_BOX_COUNT + 1):
        name = f'{SIM_LOW_BOX_PREFIX}{index}'
        if name in existing:
            continue
        x = -4.5 + index * 1.0
        model = _sub(world, 'model', attrib={'name': name})
        _sub(model, 'static', 'true')
        _sub(model, 'pose', f'{x} 0 {SIM_BOX_UNDERGROUND_Z} 0 0 0')
        _box_link(model, 'link', '0 0 0 0 0 0', SIM_LOW_BOX_SIZE,
                  (0.85, 0.55, 0.15, 1.0))


def ensure_sim_desks(world):
    """机 sim_desk_1〜2（天板と脚 4 本・static）を床下に足す。

    モデルの原点を床とし、天板上面は 0.70 m・厚さ 0.04（中心 z 0.68）。
    脚は天板の下端（0.66 m）までで、原点から ±0.475 / ±0.275 の位置。
    """
    existing = {elem.get('name') for elem in world.findall('model')}
    for index in range(1, SIM_DESK_COUNT + 1):
        name = f'{SIM_DESK_PREFIX}{index}'
        if name in existing:
            continue
        x = -3.5 + index * 2.0
        model = _sub(world, 'model', attrib={'name': name})
        _sub(model, 'static', 'true')
        _sub(model, 'pose', f'{x} 0 {SIM_BOX_UNDERGROUND_Z} 0 0 0')
        _box_link(model, 'top', f'0 0 {SIM_DESK_TOP_Z} 0 0 0',
                  SIM_DESK_TOP_SIZE, (0.45, 0.3, 0.15, 1.0))
        leg_size = (SIM_DESK_LEG_SIZE, SIM_DESK_LEG_SIZE,
                    SIM_DESK_TOP_Z - SIM_DESK_TOP_SIZE[2] / 2.0)
        for leg_index, (lx, ly) in enumerate(SIM_DESK_LEG_OFFSETS, 1):
            _box_link(model, f'leg_{leg_index}',
                      f'{lx} {ly} {SIM_DESK_LEG_Z} 0 0 0', leg_size,
                      (0.3, 0.3, 0.3, 1.0))


# ── 入口 ───────────────────────────────────────────────────────

def prepare_world(world_path, out_dir, person=None):
    """前処理を実行し、結果の要約（飛ばした数・人の位置など）を返す。"""
    parser = ET.XMLParser(target=ET.TreeBuilder(insert_comments=True))
    tree = ET.parse(world_path, parser=parser)
    root = tree.getroot()
    world = _find_world(root)

    primitives, skipped = extract_primitives(world)
    person_xy = find_person_xy(primitives, requested=person)
    segments = occlusion_segments(primitives)

    ensure_gazebo_ros_state(world)
    ensure_inspector(world, person_xy)
    ensure_sim_boxes(world)
    ensure_sim_low_boxes(world)
    ensure_sim_desks(world)

    os.makedirs(out_dir, exist_ok=True)
    ET.indent(tree, space='  ')
    tree.write(os.path.join(out_dir, 'world.world'),
               encoding='utf-8', xml_declaration=True)
    with open(os.path.join(out_dir, 'primitives.json'), 'w',
              encoding='utf-8') as f:
        json.dump({'primitives': primitives}, f, ensure_ascii=False, indent=2)
        f.write('\n')
    with open(os.path.join(out_dir, 'occlusion.json'), 'w',
              encoding='utf-8') as f:
        json.dump({'segments': segments}, f, ensure_ascii=False, indent=2)
        f.write('\n')
    return {
        'person': [person_xy[0], person_xy[1]],
        'primitives': len(primitives),
        'skipped': skipped,
        'occlusion_segments': len(segments),
    }


def _parse_person(text):
    if text is None:
        return None
    parts = text.split(',')
    if len(parts) != 2:
        raise argparse.ArgumentTypeError('--person は X,Y の形で指定してください')
    try:
        return float(parts[0]), float(parts[1])
    except ValueError as e:
        raise argparse.ArgumentTypeError('--person の数が数ではありません') from e


def main(argv=None):
    ap = argparse.ArgumentParser(
        description='人が操作するシミュレーション用にワールドを前処理する')
    ap.add_argument('--world', required=True, help='入力の world ファイル')
    ap.add_argument('--out-dir', required=True, help='出力先ディレクトリ')
    ap.add_argument('--person', type=_parse_person, default=None,
                    help='人の初期位置 X,Y（無ければ原点から空いた所）')
    args = ap.parse_args(argv)
    try:
        result = prepare_world(args.world, args.out_dir, person=args.person)
    except (OSError, ValueError, ET.ParseError) as e:
        print(f'ワールドの前処理に失敗しました: {e}', file=sys.stderr)
        return 1
    if result['skipped']:
        print(f"対象外の当たり判定を {result['skipped']} 件飛ばしました",
              file=sys.stderr)
    print(f"人の初期位置: {result['person'][0]}, {result['person'][1]}")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
