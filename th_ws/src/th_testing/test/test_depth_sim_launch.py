"""test_depth_sim_launch.py — 深度カメラの sim の launch・URDF・場面（ROS 不要。ソースを縛る）。

仕様: docs/plan/detailed/DetailedDesign-depthcamera.md §1
"""
import ast
import os
import re
import xml.etree.ElementTree as ET

import pytest
import yaml

_SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
_LAUNCH = os.path.join(_SRC, 'th_bringup', 'launch', 'gazebo.launch.py')
_WORLD = os.path.join(_SRC, 'th_bringup', 'worlds', 'depth_obstacles.world')
_SCEN = os.path.join(_SRC, 'th_bringup', 'config', 'scenarios', 'depth_obstacles.yaml')
_URDF = os.path.join(_SRC, 'th_description', 'urdf', 'th_robot.urdf.xacro')
_X = '{http://www.ros.org/wiki/xacro}'


def _read(p):
    with open(p, encoding='utf-8') as f:
        return f.read()


def _func(name, extra=None):
    """launch から関数だけを切り出して実行する（launch は ROS が要るので import しない）。"""
    tree = ast.parse(_read(_LAUNCH))
    fn = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == name]
    assert fn, f'{name} が gazebo.launch.py のモジュール直下に無い'
    ns = {'os': os, **(extra or {})}
    exec(compile(ast.Module(body=fn, type_ignores=[]), _LAUNCH, 'exec'), ns)
    return ns[name]


def test_argument_defaults():
    got = {}
    for n in ast.walk(ast.parse(_read(_LAUNCH))):
        if isinstance(n, ast.Call) and getattr(n.func, 'id', '') == 'DeclareLaunchArgument':
            for k in n.keywords:
                if k.arg == 'default_value' and isinstance(k.value, ast.Constant):
                    got[n.args[0].value] = k.value.value
    want = {'depth_camera': 'false', 'link_delay': 'auto', 'scan_delay_ms': '85.0',
            'cmd_delay_ms': '150.0', 'depth_delay_ms': '34.0', 'depth_drop_rate': '0.0',
            'depth_hole_ratio': '0.0', 'depth_tilt_err_deg': '0.0'}
    assert {k: got.get(k) for k in want} == want


@pytest.mark.parametrize('sim,depth,link,want', [
    (True, 'false', 'auto', (False, False)),
    (True, 'true', 'auto', (True, True)),
    (True, 'true', 'false', (True, False)),
    (True, 'false', 'true', (False, True)),
    (True, 'True', 'AUTO', (True, True)),
    (False, 'true', 'true', (False, False)),    # 実機では何も足さない
])
def test_resolve_depth_sim(sim, depth, link, want):
    assert _func('_resolve_depth_sim')(sim, depth, link) == want


@pytest.mark.parametrize('depth,link', [('yes please', 'auto'), ('true', 'on'), ('', 'auto')])
def test_resolve_rejects_unknown_words(depth, link):
    with pytest.raises(RuntimeError):
        _func('_resolve_depth_sim')(True, depth, link)


class TestDisplayCheck:
    def test_missing_display_stops(self, tmp_path):
        f = _func('_check_display')
        for env in ({}, {'DISPLAY': ''}):
            with pytest.raises(RuntimeError, match='xvfb-run'):
                f(env, str(tmp_path))

    def test_dead_local_display_stops(self, tmp_path):
        # compose は画面が無くても DISPLAY=:0 を入れる
        with pytest.raises(RuntimeError, match='xvfb-run'):
            _func('_check_display')({'DISPLAY': ':0'}, str(tmp_path))

    def test_live_displays_pass(self, tmp_path):
        (tmp_path / 'X99').touch()
        f = _func('_check_display')
        f({'DISPLAY': ':99'}, str(tmp_path))
        f({'DISPLAY': ':99.0'}, str(tmp_path))
        f({'DISPLAY': 'host.docker.internal:0'}, str(tmp_path))   # 別の PC の画面は調べない


def test_relay_node_is_wired():
    src = _read(_LAUNCH)
    calls = [n for n in ast.walk(ast.parse(src)) if isinstance(n, ast.Call)
             and getattr(n.func, 'id', '') == 'Node'
             and any(k.arg == 'name' and getattr(k.value, 'value', None) == 'sim_link_delay'
                     for k in n.keywords)]
    assert len(calls) == 1
    seg = ast.get_source_segment(src, calls[0])
    assert "'th_perception'" in seg and "'sim_link_delay.py'" in seg
    for p in ('link_enabled', 'depth_enabled', 'scan_delay_ms', 'cmd_delay_ms',
              'depth_delay_ms', 'depth_drop_rate', 'depth_hole_ratio'):
        assert f"'{p}'" in seg, p


def test_each_switch_reaches_its_own_side():
    # 深度だけ・遅れだけの組み合わせがあるので、取り違えると片方が黙って止まる
    src = re.sub(r'\s+', ' ', _read(_LAUNCH))
    for want in ("'link_enabled': bool(link_on)", "'depth_enabled': bool(depth_on)",
                 "' depth_camera:=', 'true' if depth_on else 'false'",
                 "' link_delay:=', 'true' if link_on else 'false'",
                 'if depth_on or link_on: actions.append(Node('):
        assert src.count(want) == 1, want


def test_xacro_args_default_off():
    root = ET.parse(_URDF).getroot()
    args = {a.get('name'): a.get('default') for a in root.iter(_X + 'arg')}
    assert args.get('depth_camera') == 'false'
    assert args.get('link_delay') == 'false'
    assert float(args.get('depth_tilt_err_deg')) == 0.0


def test_sensor_direction_is_given_by_link_not_pose():
    # URDF→SDF の変換はセンサの <pose> を捨てる（2026-12-25 に実起動で判明。横向きのままになった）
    plug = ET.parse(os.path.join(os.path.dirname(_URDF), 'gazebo_plugins.xacro')).getroot()
    hit = [(g.get('reference'), s) for g in plug.iter('gazebo') for s in g.iter('sensor')
           if s.get('type') == 'depth']
    assert len(hit) == 1
    ref, sensor = hit[0]
    assert ref == 'depth_sensor_link' and sensor.find('pose') is None
    origin = {j.get('name'): j.find('origin').get('rpy')
              for j in ET.parse(_URDF).getroot().iter('joint') if j.find('origin') is not None}
    assert origin['depth_sensor_joint'].startswith('${pi/2} ')
    assert 'depth_tilt_err_deg' in origin['depth_sensor_joint']
    # 傾きの誤差は TF（光学フレーム）側へ入れない
    assert 'tilt' not in origin['depth_joint'] + origin['depth_body_joint'] + origin['depth_optical_joint']


# ── 場面 ────────────────────────────────────────────────
def _boxes():
    """名前 → (中心 x, y, z, 大きさ) 。model と link・visual の pose は平行移動だけ足す。"""
    out = {}
    for m in ET.parse(_WORLD).getroot().iter('model'):
        def pose(e):
            t = e.findtext('pose') if e is not None else None
            return [float(v) for v in (t or '0 0 0 0 0 0').split()]
        mp = pose(m)
        for link in m.iter('link'):
            lp = pose(link)
            for kind in ('visual', 'collision'):
                for g in link.iter(kind):
                    s = g.findtext('geometry/box/size')
                    if s:
                        gp = pose(g)
                        out[(m.get('name'), kind, g.get('name'))] = (
                            [mp[i] + lp[i] + gp[i] for i in range(3)],
                            [float(v) for v in s.split()])
    return out


def _span(name, kind='visual'):
    zs = [(c[2] - s[2] / 2, c[2] + s[2] / 2)
          for (m, k, _), (c, s) in _boxes().items() if m == name and k == kind]
    assert zs, f'{name} に {kind} の箱が無い'
    return min(a for a, _ in zs), max(b for _, b in zs)


@pytest.mark.parametrize('name,low,high', [
    ('low_box', 0.0, 0.18), ('flat_board', 0.0, 0.05)])
def test_things_below_the_lidar_plane(name, low, high):
    assert _span(name) == pytest.approx((low, high), abs=1e-6)


def test_table_overhang_and_beam_heights():
    top = [(c[2] - s[2] / 2, c[2] + s[2] / 2) for (m, k, n), (c, s) in _boxes().items()
           if m == 'table' and k == 'visual' and n == 'top']
    assert len(top) == 1 and top[0][1] == pytest.approx(0.70, abs=1e-6)
    assert top[0][0] >= 0.64
    lo, hi = _span('overhang')
    assert hi == pytest.approx(0.90, abs=1e-6) and lo > 0.5       # 脚が無い
    assert _span('beam')[0] == pytest.approx(2.30, abs=1e-6)


def test_everything_seen_is_also_solid():
    b = _boxes()
    for name in ('low_box', 'flat_board', 'overhang', 'beam'):
        assert _span(name) == _span(name, 'collision'), name
    assert any(m == 'table' and k == 'collision' and n == 'top' for m, k, n in b)


def test_world_has_required_plugin_and_no_moving_obstacle():
    s = _read(_WORLD)
    assert 'libgazebo_ros_state.so' in s
    names = [m.get('name') for m in ET.parse(_WORLD).getroot().iter('model')]
    assert 'wanderer' not in names
    assert 'inspector' in names


def test_scenario():
    sc = yaml.safe_load(_read(_SCEN))['scenario']
    assert sc['world'] == 'depth_obstacles.world'
    assert sc['obstacle']['enabled'] is False
    assert sc['slam'] is True


def test_image_has_xvfb():
    d = _read(os.path.join(_SRC, '..', 'Dockerfile'))
    assert re.search(r'\bxvfb\b', d) and re.search(r'\bxauth\b', d)
    # 後ろの層に足す（前の大きな apt の層に足すとイメージ全体の作り直しになる）
    assert d.index('xvfb') > d.index('git clone -b jazzy-devel')


def test_depth_brake_is_wired_only_with_the_camera():
    src = _read(_LAUNCH)
    calls = [n for n in ast.walk(ast.parse(src)) if isinstance(n, ast.Call)
             and getattr(n.func, 'id', '') == 'Node'
             and any(k.arg == 'name' and getattr(k.value, 'value', None) == 'depth_brake'
                     for k in n.keywords)]
    assert len(calls) == 1
    assert "os.path.join(GENERATED_DIR, 'depth_brake.yaml')" in ast.get_source_segment(src, calls[0])
    guard = [n for n in ast.walk(ast.parse(src)) if isinstance(n, ast.If)
             and getattr(n.test, 'id', '') == 'depth_on' and "'depth_brake.py'" in ast.get_source_segment(src, n)]
    assert guard


def test_depth_brake_only_listens_to_velocity():
    # 記録と警告だけ（Spec-safety §2.6）。速度を出す手段を持たせない
    p = _read(os.path.join(_SRC, 'th_perception', 'scripts', 'depth_brake.py'))
    pubs = re.findall(r"create_publisher\(\s*(\w+),\s*'([^']+)'", p)
    assert pubs == [('String', '/depth_camera/brake')]
    assert p.count('create_publisher') == 1
