"""
test_venue_loaded_node.py — 会場地図を「開いた」かどうかは機体が持つ（Spec-webui §3.11 S-21）。

SlamControl を rclpy で実際に生成し（launch しないインプロセス試験。手本は
test_slam_control_restart.py）、/map_session/status（slot:VENUE）の mode を、
実際に発行された 1 通を購読して見る。kill・待機・slam_toolbox への呼び出しだけを差し替える。

  a. 起動直後は UNLOADED（地図を何も開いていない）
  b. /map_session/open の VENUE 読み直しが成功すると LOCALIZING
  c. /slam_control/discard_map で UNLOADED
  d. 地図作成の開始（set_mapping true）で MAPPING。止めても読み込み済みには戻らない
  e. 読み込み済みのまま slam_toolbox が再起動された（respawn）ら UNLOADED
  f. 読み直しに失敗したら（kill 後に落ちた）読み込み済みにならない
  g. 経路地図（ROUTE）の読み直しは会場地図を載せ替えるので UNLOADED

rclpy が要るためホストでは走らない（Docker のみ）。
変異: 読み直し成功で _venue_loaded を立てる行を消す → b が赤 / 起動直後に True → a が赤 /
discard で下ろす行を消す → c が赤 / 再起動検知で下ろす行を消す → e が赤。
"""
import os
import sys
import time
from types import SimpleNamespace

import pytest
import rclpy
from rclpy.qos import QoSDurabilityPolicy, QoSProfile, QoSReliabilityPolicy

_TEST_DIR = os.path.dirname(os.path.abspath(__file__))
_CFG = os.path.join(_TEST_DIR, '..', '..', 'th_config_manager')
sys.path.insert(0, _CFG)
sys.path.insert(0, os.path.join(_CFG, 'scripts'))

import slam_control
from slam_control import SlamControl
from th_system_msgs.msg import MapSessionStatus


@pytest.fixture(scope='module', autouse=True)
def _rclpy():
    rclpy.init()
    yield
    rclpy.shutdown()


@pytest.fixture()
def slam():
    node = SlamControl()
    yield node
    node.destroy_node()


@pytest.fixture()
def probe():
    node = rclpy.create_node('test_venue_loaded_probe')
    got = []
    qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                     durability=QoSDurabilityPolicy.TRANSIENT_LOCAL)
    node.create_subscription(MapSessionStatus, '/map_session/status',
                             lambda m: got.append(m), qos)
    yield node, got
    node.destroy_node()


def _spin(node, duration=0.5):
    end = time.time() + duration
    while time.time() < end:
        rclpy.spin_once(node, timeout_sec=0.05)


def _mode(slam, probe):
    """いまの状態を実際に発行させ、購読側に届いた最後の 1 通の mode を返す。"""
    node, got = probe
    got.clear()
    slam._publish_venue_status()
    deadline = time.time() + 3.0
    while time.time() < deadline and not got:
        rclpy.spin_once(node, timeout_sec=0.05)
    assert got, '/map_session/status が届かない'
    assert got[-1].slot == 'VENUE'
    return got[-1].mode


def _patch(slam, monkeypatch, tmp_path):
    base = os.path.join(str(tmp_path), 'venue')
    for ext in ('.posegraph', '.data'):
        with open(base + ext, 'w') as f:
            f.write('x')
    monkeypatch.setattr(slam, '_map_session_base', lambda slot, sid: base)
    monkeypatch.setattr(slam, '_venue_open_reject_reason', lambda: None)
    monkeypatch.setattr(slam, '_stop_only_reject_reason', lambda: None)
    monkeypatch.setattr(slam, '_kill_slam_toolbox', lambda: [424242])
    monkeypatch.setattr(slam, '_wait_for_slam_restart', lambda *a: None)
    monkeypatch.setattr(slam, '_set_localization', lambda *a: None)
    monkeypatch.setattr(slam, '_apply_mapping',
                        lambda active, *a: (slam._set_active(active), None)[1])
    monkeypatch.setattr(slam_control, 'call_and_wait',
                        lambda *a: (SimpleNamespace(), None))
    monkeypatch.setattr(slam_control, '_find_slam_toolbox_pids', lambda: [424242])


def _open(slam, slot='VENUE', mode='reload'):
    req = SimpleNamespace(slot=slot, session_id='venue' if slot == 'VENUE' else 'r1',
                          mode=mode, has_initial_pose=False,
                          initial_x=0.0, initial_y=0.0, initial_yaw=0.0)
    return slam._cb_map_session_open(req, SimpleNamespace(success=None, message=''))


def test_a_fresh_start_is_unloaded(slam, probe):
    assert _mode(slam, probe) == 'UNLOADED'


def test_b_venue_reload_success_is_localizing(slam, probe, monkeypatch, tmp_path):
    _patch(slam, monkeypatch, tmp_path)
    res = _open(slam)
    assert res.success is True, res.message
    assert _mode(slam, probe) == 'LOCALIZING'


def test_c_discard_returns_to_unloaded(slam, probe, monkeypatch, tmp_path):
    _patch(slam, monkeypatch, tmp_path)
    assert _open(slam).success is True
    assert _mode(slam, probe) == 'LOCALIZING'
    res = slam._cb_discard_map(SimpleNamespace(), SimpleNamespace(success=None, message=''))
    assert res.success is True, res.message
    assert _mode(slam, probe) == 'UNLOADED'


def test_d_mapping_start_is_mapping_and_stop_does_not_restore(
        slam, probe, monkeypatch, tmp_path):
    _patch(slam, monkeypatch, tmp_path)
    assert _open(slam).success is True
    res = slam._cb_set_mapping(SimpleNamespace(data=True),
                               SimpleNamespace(success=None, message=''))
    assert res.success is True, res.message
    assert _mode(slam, probe) == 'MAPPING'
    slam._cb_set_mapping(SimpleNamespace(data=False),
                         SimpleNamespace(success=None, message=''))
    assert _mode(slam, probe) == 'UNLOADED'


def test_e_slam_restart_while_loaded_is_unloaded(slam, probe, monkeypatch, tmp_path):
    _patch(slam, monkeypatch, tmp_path)
    assert _open(slam).success is True
    assert _mode(slam, probe) == 'LOCALIZING'
    # respawn: サービスが落ちて戻る（読み直しの最中ではない）
    ready = {'v': False}
    monkeypatch.setattr(slam._cli_localization, 'service_is_ready', lambda: ready['v'])
    slam._slam_ready = True
    slam._check_slam_restart()
    ready['v'] = True
    slam._check_slam_restart()
    assert _mode(slam, probe) == 'UNLOADED'


def test_f_failed_reload_is_not_loaded(slam, probe, monkeypatch, tmp_path):
    _patch(slam, monkeypatch, tmp_path)
    assert _open(slam).success is True
    monkeypatch.setattr(slam_control, 'call_and_wait',
                        lambda *a: (None, 'timeout'))
    res = _open(slam)
    assert res.success is False
    assert _mode(slam, probe) == 'UNLOADED'


def test_g_route_reload_replaces_venue(slam, probe, monkeypatch, tmp_path):
    _patch(slam, monkeypatch, tmp_path)
    assert _open(slam).success is True
    res = _open(slam, slot='ROUTE')
    assert res.success is True, res.message
    assert _mode(slam, probe) == 'UNLOADED'


# ── 「続きから再開」(/map_session/open VENUE resume) の分岐（Spec-onsite §2）──
def _resume_patch(slam, monkeypatch, tmp_path, saved_id='map-a', pins_id='map-a'):
    """slam_toolbox への呼び出しを記録する。calls に順に積む。"""
    _patch(slam, monkeypatch, tmp_path)
    base = slam._map_session_base('VENUE', 'venue')
    with open(base + '.instance_id', 'w') as f:
        f.write(saved_id)
    slam._pins_map_instance_id = pins_id
    slam._home_pose = (1.0, 2.0, 0.5)
    calls = []
    monkeypatch.setattr(slam, '_kill_slam_toolbox',
                        lambda: calls.append(('kill',)) or [424242])
    monkeypatch.setattr(slam, '_set_localization',
                        lambda on, *a: calls.append(('loc', on)))

    def call(node, cli, req, timeout):
        if getattr(req, 'filename', ''):
            calls.append(('deserialize', req.match_type, req.initial_pose.x,
                          req.initial_pose.y, req.initial_pose.theta))
        return SimpleNamespace(), None

    monkeypatch.setattr(slam_control, 'call_and_wait', call)
    monkeypatch.setattr(slam, '_verify_graph_loaded', lambda b: None)
    return calls


def test_resume_same_map_does_not_reopen(slam, probe, monkeypatch, tmp_path):
    calls = _resume_patch(slam, monkeypatch, tmp_path, saved_id=slam._instance_id)
    res = _open(slam, mode='resume')
    assert res.success is True, res.message
    assert calls == []
    assert slam._mapping_active is True
    assert slam._venue_dirty is True
    assert _mode(slam, probe) == 'MAPPING'


def test_resume_other_map_opens_in_mapping_mode_with_home_pose(
        slam, probe, monkeypatch, tmp_path):
    calls = _resume_patch(slam, monkeypatch, tmp_path)
    slam._open_route_base = '/x/route'
    res = _open(slam, mode='resume')
    assert res.success is True, res.message
    assert calls == [('kill',), ('loc', False), ('deserialize', 2, 1.0, 2.0, 0.5)]
    assert slam._instance_id == 'map-a'
    assert slam._mapping_active is True
    assert slam._venue_dirty is True
    assert slam._open_route_base == ''
    assert _mode(slam, probe) == 'MAPPING'
    # もう一度押しても開き直さない
    calls.clear()
    assert _open(slam, mode='resume').success is True
    assert calls == []


def test_resume_after_route_reload_reopens(slam, monkeypatch, tmp_path):
    """経路の地図を読み直すと生存世代は同じままなので、別に覚えて開き直す。"""
    calls = _resume_patch(slam, monkeypatch, tmp_path, saved_id=slam._instance_id,
                          pins_id=slam._instance_id)
    assert _open(slam, slot='ROUTE').success is True
    calls.clear()
    assert _open(slam, mode='resume').success is True
    assert ('kill',) in calls


@pytest.mark.parametrize('broken', ['no_file', 'no_pins', 'other_pins'])
def test_resume_without_usable_map_touches_nothing(slam, monkeypatch, tmp_path, broken):
    calls = _resume_patch(slam, monkeypatch, tmp_path,
                          pins_id='other' if broken == 'other_pins' else 'map-a')
    if broken == 'no_file':
        os.remove(slam._map_session_base('VENUE', 'venue') + '.posegraph')
    if broken == 'no_pins':
        slam._home_pose = None
    slam._set_active(False)
    res = _open(slam, mode='resume')
    assert res.success is False
    assert res.message
    assert calls == []
    assert slam._mapping_active is False
    assert slam._venue_dirty is False


@pytest.mark.parametrize('fail', ['switch', 'deserialize', 'not_loaded'])
def test_resume_failure_does_not_start_mapping(slam, monkeypatch, tmp_path, fail):
    calls = _resume_patch(slam, monkeypatch, tmp_path)
    if fail == 'switch':
        monkeypatch.setattr(
            slam, '_set_localization',
            lambda on, *a: calls.append(('loc', on)) or (None if on else 'ng'))
    if fail == 'deserialize':
        monkeypatch.setattr(
            slam_control, 'call_and_wait',
            lambda n, c, req, t: ((None, 'timeout') if req.filename
                                  else (SimpleNamespace(), None)))
    if fail == 'not_loaded':
        monkeypatch.setattr(slam, '_verify_graph_loaded', lambda b: '読めない')
    slam._set_active(True)   # 起動直後から地図作成中（startup_mapping）
    res = _open(slam, mode='resume')
    assert res.success is False, fail
    assert calls[-1] == ('loc', True), '空の地図を凍結していない'
    assert slam._mapping_active is False
    assert slam._venue_dirty is False
    assert slam._instance_id != 'map-a'


def test_resume_same_map_switch_failure_is_failure(slam, monkeypatch, tmp_path):
    _resume_patch(slam, monkeypatch, tmp_path, saved_id=slam._instance_id)
    monkeypatch.setattr(slam, '_apply_mapping', lambda *a: 'ng')
    res = _open(slam, mode='resume')
    assert res.success is False
    assert slam._venue_dirty is False


def _hold_unsaved_map(slam):
    """画面の「地図作成を開始」で作り始めた未保存の地図に、ピンを立てた状態。"""
    req = SimpleNamespace(data=True)
    res = slam._cb_set_mapping(req, SimpleNamespace(success=None, message=''))
    assert res.success is True, res.message
    slam._pins_map_instance_id = slam._instance_id


@pytest.mark.parametrize('saved', [False, True])
def test_resume_keeps_unsaved_map(slam, probe, monkeypatch, tmp_path, saved):
    """一度も保存していない地図も、前の日の保存 A より後の作りかけ B も捨てない。"""
    calls = _resume_patch(slam, monkeypatch, tmp_path)
    if not saved:
        base = slam._map_session_base('VENUE', 'venue')
        for ext in ('.posegraph', '.data', '.instance_id'):
            os.remove(base + ext)
    _hold_unsaved_map(slam)
    held = slam._instance_id
    calls.clear()
    res = _open(slam, mode='resume')
    assert res.success is True, res.message
    assert calls == []
    assert slam._instance_id == held
    assert slam._venue_dirty is True
    assert _mode(slam, probe) == 'MAPPING'


def _restart_slam(slam, monkeypatch):
    ready = {'v': False}
    monkeypatch.setattr(slam._cli_localization, 'service_is_ready', lambda: ready['v'])
    slam._slam_ready = True
    slam._check_slam_restart()
    ready['v'] = True
    slam._check_slam_restart()


@pytest.mark.parametrize('lost', ['restart', 'discard', 'route', 'saved_elsewhere'])
def test_resume_does_not_continue_on_blank_or_other_map(
        slam, monkeypatch, tmp_path, lost):
    """持っていた未保存の地図が無くなったら、そのまま続けない。"""
    calls = _resume_patch(slam, monkeypatch, tmp_path)
    _hold_unsaved_map(slam)
    if lost == 'restart':
        _restart_slam(slam, monkeypatch)
        slam._pins_map_instance_id = slam._instance_id   # 空の地図の世代を持つピン
    elif lost == 'discard':
        res = slam._cb_discard_map(None, SimpleNamespace(success=None, message=''))
        assert res.success is True, res.message
    elif lost == 'route':
        assert _open(slam, slot='ROUTE').success is True
    else:
        slam._pins_map_instance_id = 'map-a'   # ピンは保存した A のもの
    calls.clear()
    res = _open(slam, mode='resume')
    if lost == 'saved_elsewhere':
        assert res.success is True and ('kill',) in calls, res.message
        return
    # ピンは作りかけの地図（か空の地図）のもので、保存した A には合わない
    assert res.success is False, lost
    assert calls == []


def test_resume_after_save_continues_without_dirty(slam, monkeypatch, tmp_path):
    """保存（終了の確認の「保存」と同じ経路）のあとは、保存した地図として続ける。"""
    calls = _resume_patch(slam, monkeypatch, tmp_path)
    # 保存の書き出し先（venue_map_dir/map）と開く側を同じ場所にする
    base = os.path.join(str(tmp_path), 'map')
    monkeypatch.setattr(slam, '_venue_map_dir', str(tmp_path))
    monkeypatch.setattr(slam, '_map_session_base', lambda slot, sid: base)
    _hold_unsaved_map(slam)
    monkeypatch.setattr(slam, '_serialize', lambda p: None)
    assert _open(slam, mode='save').success is True
    assert slam._venue_dirty is False
    calls.clear()
    assert _open(slam, mode='resume').success is True
    assert calls == []


def test_resume_is_rejected_while_moving(slam, monkeypatch, tmp_path):
    calls = _resume_patch(slam, monkeypatch, tmp_path)
    monkeypatch.setattr(slam, '_stop_only_reject_reason', lambda: '走行中')
    res = _open(slam, mode='resume')
    assert res.success is False and res.message == '走行中'
    assert calls == []
