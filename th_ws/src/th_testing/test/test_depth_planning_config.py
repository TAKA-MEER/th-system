"""test_depth_planning_config.py — 3D 地図を経路計画に使う設定（ROS 不要）。

仕様: Spec-safety.md §2.6・DetailedDesign-depthcamera.md §6。既定は切で、切のときの Nav2 の設定は変わらない。
"""
import ast
import copy
import os
import re
import sys

import pytest
import yaml

_SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
_LAUNCH_DIR = os.path.join(_SRC, 'th_bringup', 'launch')
_GAZEBO = os.path.join(_LAUNCH_DIR, 'gazebo.launch.py')
_REG = os.path.join(_SRC, 'th_params', 'config', 'registry.yaml')
sys.path.insert(0, _LAUNCH_DIR)
import params_generation as pg  # noqa: E402

_STATIC = {k: os.path.join(_SRC, 'th_bringup', 'config', f'nav2_params{s}.yaml')
           for k, s in (('real', ''), ('sim', '_sim'))}


def _load(p):
    with open(p, encoding='utf-8') as f:
        return yaml.safe_load(f)


def _maps(doc):
    return {k: doc[k][k]['ros__parameters'] for k in ('global_costmap', 'local_costmap')}


def _check_on(doc, base):
    for name, m in _maps(doc).items():
        old = _maps(base)[name]['plugins']
        # 膨張の直前（後ろに置くと、機体の幅ぶんの余裕が付かない）
        assert m['plugins'] == old[:-1] + ['depth_map_layer', 'inflation_layer'], name
        lay = m['depth_map_layer']
        assert lay['plugin'] == 'th_costmap_layers::DepthMapLayer'
        assert lay['enabled'] is True and lay['topic'] == '/depth_map/obstacles'
    # 足した物を外せば元どおり
    d = copy.deepcopy(doc)
    for m in _maps(d).values():
        m['plugins'].remove('depth_map_layer')
        del m['depth_map_layer']
    assert d == base


@pytest.mark.parametrize('which', ['real', 'sim'])
def test_static_files_do_not_have_the_layer(which):
    assert 'depth_map' not in open(_STATIC[which], encoding='utf-8').read()


@pytest.mark.parametrize('which', ['real', 'sim'])
def test_add_layer(which):
    base = _load(_STATIC[which])
    keep = copy.deepcopy(base)
    got = pg.add_depth_map_layer(base)
    assert base == keep                      # 渡した物は変えない
    _check_on(got, keep)
    assert pg.add_depth_map_layer(got) == got   # 2 回足さない


def test_add_layer_refuses_unknown_shape():
    # 黙って足さないと、入れたつもりで効いていない
    with pytest.raises(ValueError):
        pg.add_depth_map_layer({'controller_server': {}})
    bad = _load(_STATIC['real'])
    _maps(bad)['local_costmap']['plugins'].remove('inflation_layer')
    with pytest.raises(ValueError):
        pg.add_depth_map_layer(bad)


def _generate(tmp_path, override=None):
    out, ov = tmp_path / 'gen', tmp_path / 'overrides.yaml'
    if override is not None:
        ov.write_text(yaml.safe_dump(override), encoding='utf-8')
    env = dict(os.environ, PYTHONPATH=os.path.join(_SRC, 'th_params'))
    pg.run_generation(stage=4, sim=False, out_dir=str(out), registry_path=_REG, env=env,
                      calib_dir=str(tmp_path / 'none'), overrides_path=str(ov))
    return out


def test_default_is_off_and_nav2_is_unchanged(tmp_path):
    out = _generate(tmp_path)
    p = _load(out / 'depth_map.yaml')['depth_map']['ros__parameters']
    assert p['depth_planning_enabled'] is False and p['depth_map_person_radius_m'] == 0.5
    tol = _load(out / 'venue_navigator.yaml')['venue_navigator']['ros__parameters']['arrival_xy_tol_m']
    assert _load(out / 'nav2' / 'nav2_params.yaml') == pg.patch_nav2_goal_tolerance(_load(_STATIC['real']), tol)


def test_switch_reaches_nav2(tmp_path):
    out = _generate(tmp_path, {'depth_planning_enabled': True})
    tol = _load(out / 'venue_navigator.yaml')['venue_navigator']['ros__parameters']['arrival_xy_tol_m']
    _check_on(_load(out / 'nav2' / 'nav2_params.yaml'),
              pg.patch_nav2_goal_tolerance(_load(_STATIC['real']), tol))


# ── sim の launch ───────────────────────────────────────
def _func(name):
    tree = ast.parse(open(_GAZEBO, encoding='utf-8').read())
    fn = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == name]
    assert fn, name
    ns = {'os': os, 'yaml': yaml}
    exec(compile(ast.Module(body=fn, type_ignores=[]), _GAZEBO, 'exec'), ns)
    return ns[name]


@pytest.mark.parametrize('word,depth_on,registry,want', [
    ('auto', True, False, False), ('auto', True, True, True), ('AUTO', True, True, True),
    ('true', True, False, True), ('false', True, True, False),
    ('true', False, True, False), ('auto', False, True, False)])
def test_resolve(word, depth_on, registry, want):
    assert _func('_resolve_depth_planning')(word, depth_on, registry) is want


@pytest.mark.parametrize('word', ['', 'on', 'yes'])
def test_resolve_rejects_unknown_words(word):
    with pytest.raises(RuntimeError):
        _func('_resolve_depth_planning')(word, True, False)


def test_sim_launch_wiring():
    src = re.sub(r'\s+', ' ', open(_GAZEBO, encoding='utf-8').read())
    assert "DeclareLaunchArgument('depth_planning', default_value='auto'" in src
    # 既定では静的な sim 用の設定をそのまま読む
    assert "'params_file': LaunchConfiguration('nav2_params_sim_file', default=nav2_params_sim)" in src
    assert "SetLaunchConfiguration('nav2_params_sim_file'" in src
    # 辞書で渡した値は、ノード名つきの生成 yaml に負けて効かない（2026-12-25 に sim で判明）
    assert "_set_depth_planning(os.path.join(GENERATED_DIR, 'depth_map.yaml'), planning_on)" in src
    assert src.count("'depth_planning_enabled'") == 2       # 読む所と書く所だけ


def test_sim_switch_rewrites_the_generated_value(tmp_path):
    p = _generate(tmp_path) / 'depth_map.yaml'
    want = _load(p)
    want['depth_map']['ros__parameters']['depth_planning_enabled'] = True
    _func('_set_depth_planning')(str(p), True)
    assert _load(p) == want
