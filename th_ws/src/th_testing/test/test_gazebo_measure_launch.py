"""test_gazebo_measure_launch.py — gazebo.launch.py が自律測定の走行の受け手を持つことを固定する。

8-g P6（DetailedDesign-measure.md §6.7）: 測定機能が本物の Gazebo 一式に繋いで
自律測定を回したとき 2 か所で止まった。1 つ目は `gazebo.launch.py` が
`venue_navigator` を起動しておらず、`state_manager` が `meas.goal` を
`venue_navigator` 宛ての effect で配る受け手が居なかったこと。

「install に載っているか」だけでは「launch から実際に起動されるか」は
分からない（test_onsite_nodes_launched.py と同じ穴）。ROS2 環境は不要で、
launch ファイルの記述だけを読む（ホストの素の pytest で走る）。
"""
import os
import re

_HERE = os.path.dirname(os.path.abspath(__file__))
_SRC = os.path.abspath(os.path.join(_HERE, '..', '..'))
_GAZEBO_LAUNCH = os.path.join(_SRC, 'th_bringup', 'launch', 'gazebo.launch.py')
_BRINGUP_LAUNCH = os.path.join(_SRC, 'th_bringup', 'launch', 'bringup.launch.py')


def _text():
    return open(_GAZEBO_LAUNCH, encoding='utf-8').read()


def _node_block(text, name):
    """name='<name>' を持つ Node(...) ブロックを返す（次の Node( か 1200 文字まで）。"""
    idx = text.find(f"name='{name}'")
    assert idx >= 0, f"gazebo.launch.py に name='{name}' の Node 定義が無い"
    nxt = text.find('\n        Node(', idx)
    if nxt < 0:
        nxt = idx + 1200
    return text[idx:nxt]


def test_gazebo_launches_venue_navigator_with_generated_yaml():
    """venue_navigator が sim で起動し、bringup と同じ生成 yaml を読むこと。"""
    text = _text()
    assert "executable='venue_navigator.py'" in text, (
        "gazebo.launch.py に venue_navigator の Node 定義が無い")
    block = _node_block(text, 'venue_navigator')
    assert 'package=\'th_onsite\'' in text, "venue_navigator の package が th_onsite でない"
    assert 'venue_navigator.yaml' in block, (
        "venue_navigator が生成 yaml（GENERATED_DIR/venue_navigator.yaml）を読んでいない")
    assert 'condition=IfCondition(sim)' in block, (
        "venue_navigator の Node に condition=IfCondition(sim) が無い")


def test_gazebo_launches_slam_control_for_map_session_status():
    """slam_control が sim に居ること（/map_session/status の publisher 兼
    start_measure_map の effect の受け手。自律測定の走行が頼る）。
    既に在ることの固定であり、この試験が赤になったら走行の前提が崩れる。"""
    text = _text()
    assert "executable='slam_control.py'" in text, (
        "gazebo.launch.py に slam_control の Node 定義が無い"
        "（/map_session/status が出ず meas.goal の map 照合が通らない）")
    assert "name='slam_control'" in text


def test_gazebo_nav2_sim_provides_follow_and_compute_path():
    """Nav2 の navigation_launch が sim で起動すること
    （venue_navigator の FollowPath / ComputePathToPose の受け手）。"""
    text = _text()
    assert 'navigation_launch.py' in text, "gazebo.launch.py に navigation_launch が無い"
    # sim 用の include は IfCondition(sim) であること。
    assert re.search(r"condition=IfCondition\(sim\)", text), \
        "nav2_sim の include に condition=IfCondition(sim) が無い"


def test_gazebo_launches_pin_registrar_and_wait_clear_gate_in_sim():
    """試験場内の流れ用に pin_registrar と wait_clear_gate が sim で起動し、
    bringup（13d・13f）と同じ生成 yaml を読むこと。"""
    text = _text()
    for name, exe, yml in [
            ('pin_registrar', 'pin_registrar.py', 'pin_registrar.yaml'),
            ('wait_clear_gate', 'wait_clear_gate.py', 'wait_clear_gate.yaml')]:
        assert f"executable='{exe}'" in text, (
            f"gazebo.launch.py に {name} の Node 定義が無い")
        block = _node_block(text, name)
        assert yml in block, (
            f"{name} が生成 yaml（GENERATED_DIR/{yml}）を読んでいない")
        assert 'condition=IfCondition(sim)' in block, (
            f"{name} の Node に condition=IfCondition(sim) が無い")


def test_gazebo_venue_dir_defaults_to_sim_only_and_reaches_both_nodes():
    """venue_dir の既定は実機の会場データと分けた sim の置き場で、
    pin_registrar の venue_dir と slam_control の venue_map_dir にだけ渡ること
    （slam_control は sim のときだけ。sim:=false では従来どおり実機の置き場）。"""
    text = _text()
    m = re.search(r"DeclareLaunchArgument\('venue_dir',\s*default_value='([^']+)'", text)
    assert m is not None, "gazebo.launch.py に venue_dir の起動引数定義が無い"
    assert m.group(1) == '/root/th_data/sim/venue', (
        f"venue_dir の既定が {m.group(1)}（実機の /root/th_data/venue を指すと "
        "sim が実機の会場データを上書きする）")
    pin_block = _node_block(text, 'pin_registrar')
    assert "'venue_dir': LaunchConfiguration('venue_dir')" in pin_block, (
        "pin_registrar に venue_dir が渡っていない"
        "（実機の既定 /root/th_data/venue のままになる）")
    slam_block = _node_block(text, 'slam_control')
    assert 'venue_map_dir' in slam_block, "slam_control に venue_map_dir が渡っていない"
    assert "LaunchConfiguration('venue_dir')" in slam_block, (
        "slam_control の venue_map_dir が venue_dir を参照していない")
    assert "else '/root/th_data/venue'" in slam_block, (
        "slam_control の venue_map_dir： sim:=false のとき実機の置き場へ戻す行が無い")


def test_bringup_venue_dir_stays_on_real_robot_path():
    """実機の bringup.launch.py は sim の置き場に向けない
    （venue_map_dir=/root/th_data/venue のまま）。"""
    text = open(_BRINGUP_LAUNCH, encoding='utf-8').read()
    assert "'venue_map_dir': '/root/th_data/venue'" in text, (
        "bringup.launch.py の slam_control の venue_map_dir が実機の置き場でなくなっている")
    assert '/root/th_data/sim/venue' not in text, (
        "bringup.launch.py に sim の venue_dir が混ざっている")


def test_gazebo_slam_toolbox_respawns_for_venue_reload():
    """sim の slam_toolbox は respawn=True で、set_localization_mode を持つ
    map_and_localization ノードで起動すること（slam_control の地図作成の
    開始/停止と会場地図の読み直しの受け手。stock の async ノードには
    set_localization_mode が無く、respawn が無いと SIGTERM した後に戻らない）。"""
    text = _text()
    assert "executable='map_and_localization_slam_toolbox_node'" in text, (
        "gazebo.launch.py の slam_toolbox が map_and_localization ノードでない"
        "（set_localization_mode が無く set_mapping／reload が通らない）")
    block = _node_block(text, 'slam_toolbox')
    assert 'respawn=True' in block, (
        "sim の slam_toolbox に respawn=True が無い"
        "（会場地図の読み直しで SIGTERM した後に戻らない）")
