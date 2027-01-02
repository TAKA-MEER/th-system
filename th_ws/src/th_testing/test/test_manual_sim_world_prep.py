"""test_manual_sim_world_prep.py — sim_viewer/world_prep.py の試験（ROS 不要）。

小さな SDF（名前空間なしの gazebo_ros_state を持つもの／持たないもの）を
自分で書いて確かめる。現場再現版のシーンには触れない。
"""
import importlib.util
import json
import os
import xml.etree.ElementTree as ET

import pytest

_TEST_DIR = os.path.dirname(os.path.abspath(__file__))
_TH_WS = os.path.abspath(os.path.join(_TEST_DIR, '..', '..', '..'))
_PREP_PATH = os.path.join(_TH_WS, 'sim_viewer', 'world_prep.py')

if not os.path.exists(_PREP_PATH):
    # コンテナの colcon test では sim_viewer がマウントされないため skip する
    # （本体の確認はホストの pytest で行う）。
    pytest.skip('sim_viewer/world_prep.py が無い（ホストで実行すること）',
                allow_module_level=True)

_spec = importlib.util.spec_from_file_location('manual_sim_world_prep', _PREP_PATH)
world_prep = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(world_prep)


MINIMAL_WORLD = """<?xml version="1.0"?>
<sdf version="1.6">
  <world name="w">
    <plugin name="gazebo_ros_state" filename="libgazebo_ros_state.so">
      <update_rate>10</update_rate>
    </plugin>
    <model name="tall_box">
      <static>true</static>
      <pose>2 3 1.0 0 0 0.5</pose>
      <link name="link">
        <pose>1 0 0 0 0 0</pose>
        <collision name="col">
          <pose>0 0 0 0 0 0</pose>
          <geometry><box><size>2 1 2</size></box></geometry>
        </collision>
        <visual name="vis">
          <geometry><box><size>2 1 2</size></box></geometry>
          <material><diffuse>0.1 0.2 0.3 1</diffuse></material>
        </visual>
      </link>
    </model>
    <model name="short_box">
      <static>true</static><pose>0 0 0.25 0 0 0</pose>
      <link name="link">
        <collision name="col">
          <geometry><box><size>1 1 0.5</size></box></geometry>
        </collision>
      </link>
    </model>
    <model name="pole">
      <static>true</static><pose>-3 0 0.5 0 0 0</pose>
      <link name="link">
        <collision name="col">
          <geometry><cylinder><radius>0.2</radius><length>1</length></cylinder></geometry>
        </collision>
      </link>
    </model>
    <model name="mesh_thing">
      <static>true</static><pose>5 5 0 0 0 0</pose>
      <link name="link">
        <collision name="col">
          <geometry><mesh><uri>model://x/m.dae</uri></mesh></geometry>
        </collision>
      </link>
    </model>
  </world>
</sdf>
"""


@pytest.fixture()
def prep(tmp_path):
    src = tmp_path / 'in.world'
    src.write_text(MINIMAL_WORLD, encoding='utf-8')
    out_dir = tmp_path / 'out'
    return str(src), str(out_dir)


def _world_tree(out_dir):
    return ET.parse(os.path.join(out_dir, 'world.world'))


def _find_model(world, name):
    for model in world.findall('model'):
        if model.get('name') == name:
            return model
    return None


class TestPrepare:
    def test_plugin_namespace_and_rate_aligned(self, prep):
        src, out_dir = prep
        world_prep.prepare_world(src, out_dir)
        root = _world_tree(out_dir).getroot()
        plugin = root.find(".//plugin[@name='gazebo_ros_state']")
        assert plugin is not None
        assert plugin.findtext('ros/namespace') == '/gazebo'
        assert plugin.findtext('update_rate') == '50'

    def test_plugin_added_when_missing(self, prep):
        src, out_dir = prep
        text = open(src, encoding='utf-8').read()
        text = text.replace('<plugin name="gazebo_ros_state" '
                            'filename="libgazebo_ros_state.so">\n'
                            '      <update_rate>10</update_rate>\n'
                            '    </plugin>', '')
        open(src, 'w', encoding='utf-8').write(text)
        world_prep.prepare_world(src, out_dir)
        root = _world_tree(out_dir).getroot()
        plugin = root.find(".//plugin[@name='gazebo_ros_state']")
        assert plugin is not None
        assert plugin.findtext('ros/namespace') == '/gazebo'

    def test_inspector_added_with_two_legs(self, prep):
        src, out_dir = prep
        world_prep.prepare_world(src, out_dir, person=(1.5, -2.0))
        root = _world_tree(out_dir).getroot()
        model = _find_model(root.find('world'), 'inspector')
        assert model is not None
        assert model.findtext('static') == 'true'
        assert model.findtext('pose').startswith('1.5 -2.0')
        collisions = model.findall('.//collision')
        assert len(collisions) == 2
        for collision in collisions:
            cyl = collision.find('geometry/cylinder')
            assert float(cyl.findtext('radius')) == pytest.approx(0.06)
            assert float(cyl.findtext('length')) == pytest.approx(1.0)

    def test_existing_inspector_pose_moved_structure_untouched(self, prep):
        src, out_dir = prep
        text = open(src, encoding='utf-8').read()
        existing = ('<model name="inspector"><static>true</static>'
                    '<pose>9 9 0.9 0 0 0</pose><link name="link">'
                    '<collision name="col"><geometry><cylinder>'
                    '<radius>0.25</radius><length>1.8</length></cylinder>'
                    '</geometry></collision></link></model>')
        text = text.replace('</world>', existing + '</world>')
        open(src, 'w', encoding='utf-8').write(text)
        world_prep.prepare_world(src, out_dir, person=(-2.0, -2.0))
        root = _world_tree(out_dir).getroot()
        models = [m for m in root.find('world').findall('model')
                  if m.get('name') == 'inspector']
        assert len(models) == 1
        pose = models[0].findtext('pose').split()
        assert float(pose[0]) == pytest.approx(-2.0)
        assert float(pose[1]) == pytest.approx(-2.0)
        assert float(pose[2]) == pytest.approx(0.9)  # z は保つ
        assert len(models[0].findall('.//collision')) == 1

    def test_sim_boxes_added_underground(self, prep):
        src, out_dir = prep
        world_prep.prepare_world(src, out_dir)
        root = _world_tree(out_dir).getroot()
        world = root.find('world')
        for index in range(1, 7):
            model = _find_model(world, f'sim_box_{index}')
            assert model is not None, f'sim_box_{index} が無い'
            assert model.findtext('static') == 'true'
            z = float(model.findtext('pose').split()[2])
            assert z == pytest.approx(-5.0)
            size = model.findtext('.//collision/geometry/box/size')
            assert [float(v) for v in size.split()] == [0.3, 0.3, 0.6]

    def test_sim_low_boxes_added_underground(self, prep):
        src, out_dir = prep
        world_prep.prepare_world(src, out_dir)
        root = _world_tree(out_dir).getroot()
        world = root.find('world')
        for index in range(1, 4):
            model = _find_model(world, f'sim_low_{index}')
            assert model is not None, f'sim_low_{index} が無い'
            assert model.findtext('static') == 'true'
            z = float(model.findtext('pose').split()[2])
            assert z == pytest.approx(-5.0)
            size = model.findtext('.//collision/geometry/box/size')
            assert [float(v) for v in size.split()] == [0.4, 0.4, 0.18]

    def test_sim_desks_added_underground(self, prep):
        src, out_dir = prep
        world_prep.prepare_world(src, out_dir)
        root = _world_tree(out_dir).getroot()
        world = root.find('world')
        for index in range(1, 3):
            model = _find_model(world, f'sim_desk_{index}')
            assert model is not None, f'sim_desk_{index} が無い'
            assert model.findtext('static') == 'true'
            z = float(model.findtext('pose').split()[2])
            assert z == pytest.approx(-5.0)
            # 天板（top リンク）: 1.0×0.6・中心 z 0.68（上面 0.70・厚さ 0.04）。
            top = model.find("link[@name='top']")
            assert top is not None
            top_pose = top.findtext('pose').split()
            assert float(top_pose[2]) == pytest.approx(0.68)
            top_size = top.findtext('.//collision/geometry/box/size')
            assert [float(v) for v in top_size.split()] == [1.0, 0.6, 0.04]
            # 脚 4 本: 0.05 角・天板の下端（0.66）まで。
            legs = [link for link in model.findall('link')
                    if link.get('name') != 'top']
            assert len(legs) == 4
            for leg in legs:
                leg_pose = leg.findtext('pose').split()
                assert float(leg_pose[2]) == pytest.approx(0.33)
                size = leg.findtext('.//collision/geometry/box/size')
                assert [float(v) for v in size.split()] == [0.05, 0.05, 0.66]

    def test_movable_objects_not_in_primitives(self, prep):
        src, out_dir = prep
        world_prep.prepare_world(src, out_dir)
        prims = json.load(open(
            os.path.join(out_dir, 'primitives.json'), encoding='utf-8'))['primitives']
        names = {p['model'] for p in prims}
        assert not any(name.startswith('sim_low_') for name in names)
        assert not any(name.startswith('sim_desk_') for name in names)

    def test_outputs_written(self, prep):
        src, out_dir = prep
        result = world_prep.prepare_world(src, out_dir)
        for name in ('world.world', 'primitives.json', 'occlusion.json'):
            assert os.path.exists(os.path.join(out_dir, name))
        prims = json.load(open(
            os.path.join(out_dir, 'primitives.json'), encoding='utf-8'))['primitives']
        occ = json.load(open(
            os.path.join(out_dir, 'occlusion.json'), encoding='utf-8'))['segments']
        # tall_box / short_box / pole の3つ（mesh は対象外で skipped に数える）。
        assert result['skipped'] == 1
        assert len(prims) == 3
        # 高い箱の対角線2本だけ。
        assert len(occ) == 2
        assert result['occlusion_segments'] == 2


class TestPrimitives:
    def test_pose_composed_model_link_collision(self, prep):
        src, out_dir = prep
        world_prep.prepare_world(src, out_dir)
        prims = json.load(open(
            os.path.join(out_dir, 'primitives.json'), encoding='utf-8'))['primitives']
        tall = [p for p in prims if p['model'] == 'tall_box'][0]
        # model(2,3, yaw .5) + link(1,0) → x = 2+cos(.5), y = 3+sin(.5)
        import math
        assert tall['pose'][0] == pytest.approx(2 + math.cos(0.5))
        assert tall['pose'][1] == pytest.approx(3 + math.sin(0.5))
        assert tall['pose'][5] == pytest.approx(0.5)
        assert tall['size'] == [2.0, 1.0, 2.0]
        assert tall['color'] == [0.1, 0.2, 0.3, 1.0]

    def test_cylinder_primitive(self, prep):
        src, out_dir = prep
        world_prep.prepare_world(src, out_dir)
        prims = json.load(open(
            os.path.join(out_dir, 'primitives.json'), encoding='utf-8'))['primitives']
        pole = [p for p in prims if p['model'] == 'pole'][0]
        assert pole['kind'] == 'cylinder'
        assert pole['radius'] == pytest.approx(0.2)
        assert pole['length'] == pytest.approx(1.0)

    def test_occlusion_diagonals_cross_box(self, prep):
        src, out_dir = prep
        world_prep.prepare_world(src, out_dir)
        occ = json.load(open(
            os.path.join(out_dir, 'occlusion.json'), encoding='utf-8'))['segments']
        # 対角線は箱の中心 (2+cos.5, 3+sin.5) を通る。
        import math
        cx, cy = 2 + math.cos(0.5), 3 + math.sin(0.5)
        for seg in occ:
            assert (seg[0] + seg[2]) / 2 == pytest.approx(cx)
            assert (seg[1] + seg[3]) / 2 == pytest.approx(cy)


class TestPersonPlacement:
    def test_requested_inside_obstacle_raises(self, prep):
        src, out_dir = prep
        # short_box は原点にある。
        with pytest.raises(ValueError):
            world_prep.prepare_world(src, out_dir, person=(0.0, 0.0))

    def test_default_person_is_free_near_origin(self, prep):
        src, out_dir = prep
        result = world_prep.prepare_world(src, out_dir)
        x, y = result['person']
        # 原点の箱（1×1、半径余裕 0.3）の外で、原点から遠くない所。
        assert max(abs(x), abs(y)) >= 0.75
        assert (x * x + y * y) ** 0.5 < 3.0

    def test_cli(self, prep, capsys):
        src, out_dir = prep
        rc = world_prep.main(
            ['--world', src, '--out-dir', out_dir, '--person', '4,-4'])
        assert rc == 0
        captured = capsys.readouterr()
        assert '飛ばしました' in captured.err
        root = _world_tree(out_dir).getroot()
        model = _find_model(root.find('world'), 'inspector')
        assert model.findtext('pose').startswith('4.0 -4.0')

    def test_cli_bad_person_rejected(self, prep):
        src, out_dir = prep
        with pytest.raises(SystemExit):
            world_prep.main(
                ['--world', src, '--out-dir', out_dir, '--person', 'x'])
