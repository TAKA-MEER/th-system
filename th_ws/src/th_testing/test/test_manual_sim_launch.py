"""test_manual_sim_launch.py — gazebo.launch.py の operator 引数の試験。

ROS 不要でホストの pytest で走る（launch ファイル自体は ROS の import を
持つため import せず、AST とソースで定義を縛る。`_load_occlusion_file`
だけは AST から切り出して実行し、振る舞いを縛る）。

縛ること（DetailedDesign-manualsim.md §6 / brief-manual-sim 1.）:
  - operator の既定は false で、既定で起動するノードの定義は従来どおり
  - operator:=true で足すノードは bringup.launch.py と同じ package /
    executable で、operator 条件付きであること
  - slam_toolbox の /map_live リマップと map_freezer は operator のときだけ
  - person_motion:=none で person_mover を起動しないこと
  - person_occlusion_file が gazebo_person_relay の遮蔽線分になること
"""
import ast
import json
import os

import pytest
import yaml

_TEST_DIR = os.path.dirname(os.path.abspath(__file__))
_SRC_ROOT = os.path.abspath(os.path.join(_TEST_DIR, '..', '..'))
_GAZEBO_LAUNCH = os.path.join(
    _SRC_ROOT, 'th_bringup', 'launch', 'gazebo.launch.py')
_BRINGUP_LAUNCH = os.path.join(
    _SRC_ROOT, 'th_bringup', 'launch', 'bringup.launch.py')


def _source(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def _tree(path):
    return ast.parse(_source(path), filename=path)


def _const(node):
    return node.value if isinstance(node, ast.Constant) else None


def _node_calls(tree):
    """Node(...) 呼び出しを name ごとに {name: call} で返す。"""
    out = {}
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if not (isinstance(func, ast.Name) and func.id == 'Node'):
            continue
        for kw in node.keywords:
            if kw.arg == 'name':
                name = _const(kw.value)
                if name is not None:
                    out[name] = node
    return out


def _kw(call, arg):
    for kw in call.keywords:
        if kw.arg == arg:
            return kw.value
    return None


def _segment(source, node):
    return ast.get_source_segment(source, node) or ''


@pytest.fixture(scope='module')
def gazebo_src():
    return _source(_GAZEBO_LAUNCH)


@pytest.fixture(scope='module')
def gazebo_tree():
    return _tree(_GAZEBO_LAUNCH)


@pytest.fixture(scope='module')
def gazebo_nodes(gazebo_tree):
    return _node_calls(gazebo_tree)


@pytest.fixture(scope='module')
def bringup_nodes():
    return _node_calls(_tree(_BRINGUP_LAUNCH))


class TestOperatorArgDefaults:
    def test_operator_defaults_to_false(self, gazebo_src, gazebo_tree):
        found = {}
        for node in ast.walk(gazebo_tree):
            if not isinstance(node, ast.Call):
                continue
            if getattr(node.func, 'id', None) != 'DeclareLaunchArgument':
                continue
            if not node.args:
                continue
            name = _const(node.args[0])
            if name in ('operator', 'person_motion', 'person_occlusion_file'):
                found[name] = _const(_kw(node, 'default_value'))
        assert found == {
            'operator': 'false',
            'person_motion': 'auto',
            'person_occlusion_file': '',
        }, f'operator 系引数の既定が変わっている: {found}'

    def test_legacy_default_spawn_unchanged(self, gazebo_src):
        # 既定（operator:=false）で変わらないことの代表として、従来デフォルトと
        # 主要ノードの定義が残っていることを縛る。
        assert "'robot_x':   -4.0" in gazebo_src
        assert "'robot_y':   -3.0" in gazebo_src
        assert "('cmd_vel_out', '/cmd_vel_muxed')" in gazebo_src
        assert "{'sim': True}" in gazebo_src  # connectivity_checker（sim 用）


class TestOperatorNodesMatchBringup:
    OPERATOR_NODES = (
        'jog_gate', 'route_recorder', 'replay_runner',
        'map_downsampler', 'onsite_map_downsampler',
    )

    def test_operator_nodes_exist_and_match_bringup(
            self, gazebo_nodes, bringup_nodes):
        for name in self.OPERATOR_NODES:
            assert name in gazebo_nodes, f'operator ノード {name} が無い'
            assert name in bringup_nodes, f'bringup 側に {name} が無い'
            for kwarg in ('package', 'executable'):
                got = _const(_kw(gazebo_nodes[name], kwarg))
                want = _const(_kw(bringup_nodes[name], kwarg))
                assert got == want, (
                    f'{name} の {kwarg} が bringup と食い違う: {got} != {want}')

    def test_operator_nodes_are_conditional_on_operator(
            self, gazebo_src, gazebo_nodes):
        for name in self.OPERATOR_NODES:
            cond = _kw(gazebo_nodes[name], 'condition')
            assert cond is not None, f'{name} に condition が無い'
            seg = _segment(gazebo_src, cond)
            assert 'operator' in seg, (
                f'{name} の条件が operator を見ていない: {seg}')

    def test_route_nodes_share_map_session_id(self, gazebo_src, gazebo_nodes):
        for name in ('route_recorder', 'replay_runner'):
            seg = _segment(gazebo_src, _kw(gazebo_nodes[name], 'parameters'))
            assert 'use_map_frame' in seg, f'{name} に use_map_frame が無い'
            assert 'map_session_id' in seg, f'{name} に map_session_id が無い'

    def test_slam_control_startup_mapping_follows_operator(
            self, gazebo_src, gazebo_nodes):
        seg = _segment(gazebo_src, _kw(gazebo_nodes['slam_control'], 'parameters'))
        assert 'startup_mapping' in seg
        assert 'operator' in seg, (
            'slam_control の startup_mapping が operator を見ていない')

    def test_no_new_cmd_vel_publisher(self, gazebo_nodes):
        # operator ノード群が /cmd_vel へ直接出す定義（remappings）を持たないこと。
        for name in self.OPERATOR_NODES:
            seg_call = _kw(gazebo_nodes[name], 'remappings')
            assert seg_call is None, f'{name} が remappings を持ち直書きしている'


class TestScenarioSetupOperatorBranches:
    def _scenario_setup_src(self, gazebo_src):
        start = gazebo_src.index('def _scenario_setup')
        end = gazebo_src.index('def generate_launch_description')
        return gazebo_src[start:end]

    def test_map_freezer_and_remap_only_under_operator(self, gazebo_src):
        seg = self._scenario_setup_src(gazebo_src)
        assert "slam_node_kwargs['remappings'] = [('/map', '/map_live')]" in seg
        assert "if operator_on:" in seg
        freezer_at = seg.index("executable='map_freezer.py'")
        guard_at = seg.rindex('if operator_on:', 0, freezer_at)
        assert guard_at != -1, 'map_freezer が operator_on の内側にない'

    def test_person_mover_skipped_when_person_motion_none(self, gazebo_src):
        seg = self._scenario_setup_src(gazebo_src)
        assert "person_motion_v not in ('auto', 'none')" in seg
        guard_at = seg.index("if person_motion_v != 'none':")
        mover_at = seg.index("executable='person_mover.py'")
        assert guard_at < mover_at, 'person_mover が none ガードの内側にない'

    def test_gazebo_params_file_only_under_operator(self, gazebo_src):
        seg = self._scenario_setup_src(gazebo_src)
        assert "gazebo_launch_args['params_file']" in seg
        assert "'gazebo_clock_params.yaml'" in seg
        guard_at = seg.index('if operator_on:')
        params_at = seg.index("gazebo_launch_args['params_file']")
        assert guard_at < params_at
        # 既定では launch_arguments に params_file を入れない
        # （辞書の初期値に params_file のキーが無いこと）。
        dict_at = seg.index('gazebo_launch_args = {')
        assert "'params_file'" not in seg[dict_at:guard_at]

    def test_gazebo_clock_params_yaml_shape_and_types(self):
        path = os.path.join(
            _SRC_ROOT, 'th_bringup', 'config', 'gazebo_clock_params.yaml')
        with open(path, encoding='utf-8') as f:
            data = yaml.safe_load(f)
        assert set(data.keys()) == {'/gazebo'}
        rate = data['/gazebo']['ros__parameters']['publish_rate']
        assert rate == 200.0
        assert isinstance(rate, float), f'publish_rate が double でない: {rate!r}'

    def test_gazebo_clock_params_yaml_is_installed(self):
        cmake_path = os.path.join(_SRC_ROOT, 'th_bringup', 'CMakeLists.txt')
        text = open(cmake_path, encoding='utf-8').read()
        # install(DIRECTORY launch config ...) で config 配下ごと入る。
        assert 'install(DIRECTORY launch config maps worlds' in text

    def test_occlusion_file_feeds_relay(self, gazebo_src):
        seg = self._scenario_setup_src(gazebo_src)
        assert 'if occlusion_file_v:' in seg
        assert '_load_occlusion_file(occlusion_file_v)' in seg
        assert "relay_params['occlusion_segments'] = segs" in seg


class TestLoadOcclusionFile:
    """`_load_occlusion_file` を AST から切り出して実行する（import なし）。"""

    @pytest.fixture()
    def loader(self, gazebo_tree):
        for node in gazebo_tree.body:
            if isinstance(node, ast.FunctionDef) and node.name == '_load_occlusion_file':
                mod = ast.Module(body=[node], type_ignores=[])
                ns = {'json': json}
                exec(compile(mod, '<occlusion>', 'exec'), ns)  # noqa: S102
                return ns['_load_occlusion_file']
        raise AssertionError('_load_occlusion_file が見つからない')

    def _write(self, tmp_path, data):
        p = tmp_path / 'occlusion.json'
        p.write_text(json.dumps(data), encoding='utf-8')
        return str(p)

    def test_flat_list(self, loader, tmp_path):
        assert loader(self._write(tmp_path, [0, 0, 1, 0, 2, 2, 3, 2])) == [
            0.0, 0.0, 1.0, 0.0, 2.0, 2.0, 3.0, 2.0]

    def test_segments_dict(self, loader, tmp_path):
        assert loader(self._write(
            tmp_path, {'segments': [[0, 0, 1, 0]]})) == [0.0, 0.0, 1.0, 0.0]

    def test_invalid_length_raises(self, loader, tmp_path):
        with pytest.raises(RuntimeError):
            loader(self._write(tmp_path, [0, 0, 1]))

    def test_missing_file_raises(self, loader, tmp_path):
        with pytest.raises(RuntimeError):
            loader(str(tmp_path / 'nothing.json'))
