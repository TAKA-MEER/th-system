"""
test_slam_control_restart.py — O-e3 の slam_control 側の振る舞い試験。

SlamControl を rclpy で実際に生成し（launch しないインプロセス試験）、
重い部分だけ差し替えて /slam_control/estimator_restarting の受信順を見る:
  g. _handle_map_reload: _kill_slam_toolbox が呼ばれた時点で既に true を
     受信済み（kill 呼び出しの中で受信履歴を見る）。正常終了後は false
  h. _handle_map_reload で途中の関数が例外を投げても最後は false
  i. _cb_discard_map: kill 後に true、サービス復帰後に _check_slam_restart
     で false
  j. クラッシュ（フラグ無し・締切無しでサービスが落ちて戻る）では
     true が出ない

rclpy・slam_toolbox.srv が要るためホストでは走らない（Docker のみ。
CLAUDE.md の除外一覧）。kill・wait・service 呼び出しはすべて差し替え、
実プロセスには触らない（実機稼働中でも安全）。
"""
import os
import shutil
import subprocess
import sys
import time
from types import SimpleNamespace

import pytest
import rclpy
from rclpy.qos import QoSDurabilityPolicy, QoSProfile, QoSReliabilityPolicy
from std_msgs.msg import Bool

_TEST_DIR = os.path.dirname(os.path.abspath(__file__))
# slam_control.py は scripts/ にある（パッケージではない）。
# th_config_manager パッケージ（service_call・slam_control_logic）はその親。
_CFG = os.path.join(_TEST_DIR, '..', '..', 'th_config_manager')
sys.path.insert(0, _CFG)
sys.path.insert(0, os.path.join(_CFG, 'scripts'))

import slam_control
from slam_control import SlamControl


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
    """estimator_restarting の受信順を記録する試験用ノード。
    発行側と同じ TRANSIENT_LOCAL で購読する（発行が購読のマッチより
    先でも届く。launch 試験の QoS の罠と同じ）。"""
    node = rclpy.create_node('test_slam_control_restart')
    received = []
    qos = QoSProfile(
        depth=20,
        reliability=QoSReliabilityPolicy.RELIABLE,
        durability=QoSDurabilityPolicy.TRANSIENT_LOCAL)
    node.create_subscription(Bool, '/slam_control/estimator_restarting',
                             lambda msg: received.append(bool(msg.data)), qos)
    yield node, received
    node.destroy_node()


def _spin(node, duration=0.5):
    deadline = time.time() + duration
    while time.time() < deadline:
        rclpy.spin_once(node, timeout_sec=0.05)


def _reload_request():
    return SimpleNamespace(has_initial_pose=True, initial_x=1.0,
                           initial_y=2.0, initial_yaw=0.5)


def _reload_base(tmp_path):
    base = os.path.join(str(tmp_path), 'route_map')
    with open(base + '.posegraph', 'w') as f:
        f.write('graph')
    with open(base + '.data', 'w') as f:
        f.write('data')
    return base


def _settle(node, received):
    """発行-購読の discovery を待つ（1 秒）。起動時の latched false
    （SlamControl.__init__ が出す）は試験の対象外なので捨てる。"""
    _spin(node, 1.0)
    received.clear()


def _values(received):
    return list(received)


# ════════════════════════════════════════════════════════
def test_g_reload_true_before_kill_false_after(slam, probe, tmp_path, monkeypatch):
    """g: kill 呼び出し時点で既に true 受信済み。正常終了後は false。"""
    node, received = probe
    _settle(node, received)
    kill_saw = {}

    def fake_kill():
        _spin(node, 0.3)
        kill_saw['true_already'] = True in _values(received)
        return [424242]

    monkeypatch.setattr(slam, '_kill_slam_toolbox', fake_kill)
    monkeypatch.setattr(slam, '_wait_for_slam_restart', lambda *a: None)
    monkeypatch.setattr(slam, '_set_localization', lambda *a: None)
    monkeypatch.setattr(slam_control, 'call_and_wait',
                        lambda *a: (SimpleNamespace(), None))

    resp = SimpleNamespace(success=None, message='')
    out = slam._handle_map_reload(resp, _reload_base(tmp_path), _reload_request())
    assert out.success is True
    assert kill_saw.get('true_already') is True, (
        'kill 呼び出し時点で true を受信していない（kill の前に出していない）')
    _spin(node, 0.5)
    values = _values(received)
    assert True in values and False in values
    assert values.index(True) < values.index(False), (
        'true の前に false が来ている')


def test_h_reload_exception_still_false(slam, probe, tmp_path, monkeypatch):
    """h: 途中で例外を投げても最後は false（true のまま残らない）。"""
    node, received = probe
    _settle(node, received)

    def fake_kill():
        return [424242]

    def boom(*a):
        raise RuntimeError('boom')

    monkeypatch.setattr(slam, '_kill_slam_toolbox', fake_kill)
    monkeypatch.setattr(slam, '_wait_for_slam_restart', lambda *a: None)
    monkeypatch.setattr(slam, '_set_localization', boom)
    monkeypatch.setattr(slam_control, 'call_and_wait',
                        lambda *a: (SimpleNamespace(), None))

    resp = SimpleNamespace(success=None, message='')
    with pytest.raises(RuntimeError):
        slam._handle_map_reload(resp, _reload_base(tmp_path), _reload_request())
    _spin(node, 0.5)
    values = _values(received)
    assert True in values, '例外前に true が出ていない'
    assert values[-1] is False, (
        f'例外後に false に戻っていない: {values}')


def test_i_discard_true_then_false_on_service_back(slam, probe, monkeypatch):
    """i: 破棄は kill 後に true、サービス復帰を _check_slam_restart が
    検知したら false。"""
    node, received = probe
    _settle(node, received)
    monkeypatch.setattr(slam_control, '_find_slam_toolbox_pids',
                        lambda: [424242])
    monkeypatch.setattr(slam, '_kill_slam_toolbox', lambda: [424242])

    # 1b-5 の停止中ガード: IDLE を新鮮に受信済みの状態を与える。
    slam._state_mode = 'IDLE'
    slam._state_name = 'NONE'
    slam._jog_active = False
    slam._state_at = time.monotonic()

    resp = SimpleNamespace(success=None, message='')
    out = slam._cb_discard_map(SimpleNamespace(), resp)
    assert out.success is True
    _spin(node, 0.5)
    assert True in _values(received), 'kill 後に true が出ない'

    # サービス復帰を差し替えて _check_slam_restart に検知させる。
    slam._cli_localization = SimpleNamespace(service_is_ready=lambda: True)
    slam._check_slam_restart()
    _spin(node, 0.5)
    values = _values(received)
    assert False in values, 'サービス復帰後に false に戻らない'
    assert values.index(True) < values.index(False)


def test_j_crash_never_true(slam, probe, monkeypatch):
    """j: クラッシュ（フラグ無し・締切無し）では true が出ない。
    サービスが落ちて戻っても同様。"""
    node, received = probe
    _settle(node, received)
    assert slam._reload_in_progress is False
    assert slam._discard_deadline is None
    # モード再適用（_apply_mapping 経路）には入らせない。j の要点は
    # 「true を出さない」ことだけ。
    monkeypatch.setattr(slam, '_set_localization', lambda *a: None)

    slam._cli_localization = SimpleNamespace(service_is_ready=lambda: False)
    slam._check_slam_restart()
    _spin(node, 0.5)
    slam._cli_localization = SimpleNamespace(service_is_ready=lambda: True)
    slam._check_slam_restart()
    _spin(node, 0.5)
    assert True not in _values(received), (
        f'クラッシュで true が出た: {_values(received)}')


def _fresh_state(slam, mode, state):
    slam._state_mode = mode
    slam._state_name = state
    slam._jog_active = False
    slam._state_at = time.monotonic()


def _open_reset_request():
    return SimpleNamespace(slot='ROUTE', session_id='teach', mode='reset',
                           has_initial_pose=False, initial_x=0.0,
                           initial_y=0.0, initial_yaw=0.0)


def test_k_teach_reset_restarts_in_mapping_mode(slam, probe, monkeypatch):
    """k: 教示の開始時の reset（2026-10-09）。kill の前に再起動中 true を出し、
    作り直したあとは mapping に戻して地図作成中にし、最後は false。
    前の経路の地図への書き足し保存（_open_route_base）は向けたままにしない。"""
    node, received = probe
    _settle(node, received)
    calls = []
    kill_saw = {}

    def fake_kill():
        _spin(node, 0.3)
        kill_saw['true_already'] = True in _values(received)
        calls.append('kill')
        return [424242]

    monkeypatch.setattr(slam, '_kill_slam_toolbox', fake_kill)
    monkeypatch.setattr(slam, '_wait_for_slam_restart', lambda *a: None)
    monkeypatch.setattr(slam, '_set_localization',
                        lambda enabled, *a: calls.append(('loc', enabled)))
    slam._open_route_base = '/x/前の経路'
    slam._set_active(False)       # 直前の再生で凍結されていた状況
    old_instance = slam._instance_id
    _fresh_state(slam, 'TEACH_MANUAL', 'ROUTE_SEL')

    resp = SimpleNamespace(success=None, message='')
    out = slam._cb_map_session_open(_open_reset_request(), resp)
    assert out.success is True, out.message
    assert kill_saw.get('true_already') is True, 'kill の前に再起動中を出していない'
    assert calls == ['kill', ('loc', False)], f'mapping へ戻していない: {calls}'
    assert slam._mapping_active is True, '地図作成中に戻っていない'
    assert slam._open_route_base == '', '前の経路の地図が書き足し保存の対象に残っている'
    assert slam._instance_id != old_instance, '生存世代が切り替わっていない'
    _spin(node, 0.5)
    values = _values(received)
    assert values[-1] is False, f'再起動中が下りていない: {values}'


def test_l_teach_reset_refused_once_recording(slam, monkeypatch):
    """l: 記録に入ったあと（REC）は reset を拒否し、slam_toolbox には触れない。"""
    touched = []
    monkeypatch.setattr(slam, '_kill_slam_toolbox',
                        lambda: touched.append('kill') or [1])
    _fresh_state(slam, 'TEACH_MANUAL', 'REC')
    resp = SimpleNamespace(success=None, message='')
    out = slam._cb_map_session_open(_open_reset_request(), resp)
    assert out.success is False
    assert touched == [], '記録中なのに slam_toolbox を落とした'


# ════════════════════════════════════════════════════════
# #81: /slam_control/open_stage（'restarting' / 'loading' / ''）
from std_msgs.msg import String as _StringMsg


@pytest.fixture()
def stage_probe():
    """open_stage の受信順を記録する試験用ノード（Bool の probe と同流儀）。"""
    node = rclpy.create_node('test_slam_control_open_stage')
    received = []
    qos = QoSProfile(
        depth=20,
        reliability=QoSReliabilityPolicy.RELIABLE,
        durability=QoSDurabilityPolicy.TRANSIENT_LOCAL)
    node.create_subscription(_StringMsg, '/slam_control/open_stage',
                             lambda msg: received.append(str(msg.data)), qos)
    yield node, received
    node.destroy_node()


def test_m_reload_stage_restarting_loading_then_clear(stage_probe, slam, tmp_path, monkeypatch):
    """m (#81): reload は kill 前に restarting、deserialize 中は loading、
    終わったら ''（開いていない）へ戻る。"""
    node, stages = stage_probe
    _spin(node, 1.0)
    stages.clear()
    saw = {}

    def fake_kill():
        _spin(node, 0.3)
        saw['at_kill'] = list(stages)
        return [424242]

    def fake_deserialize(*a):
        _spin(node, 0.3)
        saw['at_deserialize'] = list(stages)
        return SimpleNamespace(), None

    monkeypatch.setattr(slam, '_kill_slam_toolbox', fake_kill)
    monkeypatch.setattr(slam, '_wait_for_slam_restart', lambda *a: None)
    monkeypatch.setattr(slam, '_set_localization', lambda *a: None)
    monkeypatch.setattr(slam_control, 'call_and_wait', fake_deserialize)

    resp = SimpleNamespace(success=None, message='')
    out = slam._handle_map_reload(resp, _reload_base(tmp_path), _reload_request())
    assert out.success is True
    _spin(node, 0.5)
    assert 'restarting' in saw.get('at_kill', []), f'kill 時に restarting が出ていない: {saw}'
    assert 'loading' in saw.get('at_deserialize', []), f'deserialize 時に loading が出ていない: {saw}'
    assert stages[-1] == '', f'終了後に空へ戻っていない: {stages}'


def test_n_reload_exception_clears_stage(stage_probe, slam, tmp_path, monkeypatch):
    """n (#81): reload の途中で例外が起きても段は '' へ戻る（残らない）。"""
    node, stages = stage_probe
    _spin(node, 1.0)
    stages.clear()
    monkeypatch.setattr(slam, '_kill_slam_toolbox', lambda: [424242])
    monkeypatch.setattr(slam, '_wait_for_slam_restart', lambda *a: None)
    monkeypatch.setattr(slam, '_set_localization',
                        lambda *a: (_ for _ in ()).throw(RuntimeError('boom')))
    monkeypatch.setattr(slam_control, 'call_and_wait',
                        lambda *a: (SimpleNamespace(), None))

    resp = SimpleNamespace(success=None, message='')
    with pytest.raises(RuntimeError):
        slam._handle_map_reload(resp, _reload_base(tmp_path), _reload_request())
    _spin(node, 0.5)
    assert 'restarting' in stages, f'例外前に restarting が出ていない: {stages}'
    assert stages[-1] == '', f'例外後に段が残っている: {stages}'


def test_o_discard_stage_restarting_then_clear_on_service_back(stage_probe, slam, monkeypatch):
    """o (#81): 破棄は kill 後に restarting、サービス復帰の検知で '' へ戻る。"""
    node, stages = stage_probe
    _spin(node, 1.0)
    stages.clear()
    monkeypatch.setattr(slam_control, '_find_slam_toolbox_pids', lambda: [424242])
    monkeypatch.setattr(slam, '_kill_slam_toolbox', lambda: [424242])
    _fresh_state(slam, 'IDLE', 'NONE')

    resp = SimpleNamespace(success=None, message='')
    out = slam._cb_discard_map(SimpleNamespace(), resp)
    assert out.success is True
    _spin(node, 0.5)
    assert 'restarting' in stages, f'kill 後に restarting が出ていない: {stages}'

    slam._cli_localization = SimpleNamespace(service_is_ready=lambda: True)
    slam._check_slam_restart()
    _spin(node, 0.5)
    assert stages[-1] == '', f'サービス復帰後に段が戻っていない: {stages}'


# ── 推定の落ちの数え方と、自分の kill の順番（Spec-safety §3.5.0 D）──────
# 本物の /proc を読み、代役のプロセス（名前だけ同じ sleep）を使う。ノードは
# spin しないので、見張りのタイマは走らない（呼ぶ順番だけを確かめられる）。

@pytest.fixture()
def estimators(tmp_path):
    exe = os.path.join(str(tmp_path), slam_control.SLAM_EXECUTABLE)
    shutil.copy(shutil.which('sleep'), exe)
    # 本物の推定が動いている場所では、止めてしまうので試験しない。
    assert not slam_control._find_slam_toolbox_pids(), '別の推定が動いている'
    procs = []

    def start():
        procs.append(subprocess.Popen([exe, '600']))
        deadline = time.time() + 5.0
        while slam_control._estimator_identity(procs[-1].pid) is None:
            assert time.time() < deadline, '代役が立たない'
            time.sleep(0.01)
        return procs[-1]

    yield start
    for p in procs:
        if p.poll() is None:
            p.kill()
        p.wait()


def _die(proc):
    proc.kill()
    proc.wait()


def _fake_reload(slam, monkeypatch, on_respawn):
    def wait_for_restart(old_pids, timeout_s):
        on_respawn()
        return None
    monkeypatch.setattr(slam, '_wait_for_slam_restart', wait_for_restart)
    monkeypatch.setattr(slam, '_set_localization', lambda *a: None)
    monkeypatch.setattr(slam_control, 'call_and_wait',
                        lambda *a: (SimpleNamespace(), None))


def test_crash_right_after_planned_reload_is_counted(
        slam, estimators, tmp_path, monkeypatch):
    """計画の読み直しは数えず、その直後に後継が落ちたら数える。"""
    old = estimators()
    slam._watch_estimator()
    successor = []
    _fake_reload(slam, monkeypatch,
                 lambda: (old.wait(), successor.append(estimators())))
    resp = SimpleNamespace(success=None, message='')
    assert slam._handle_map_reload(
        resp, _reload_base(tmp_path), _reload_request()).success is True
    assert slam._estimator_watch.count == 0
    _die(successor[0])                  # 見張りの周期が 1 度も来ないうちに落ちる
    slam._watch_estimator()
    assert slam._estimator_watch.count == 1


def test_crash_just_before_planned_kill_is_counted(slam, estimators):
    """直前に落ちていた分は、自分の kill に紛れさせない。"""
    first = estimators()
    slam._watch_estimator()
    _die(first)
    second = estimators()
    slam._kill_slam_toolbox()
    second.wait()
    assert slam._estimator_watch.count == 1


def test_own_kill_is_not_counted(slam, estimators):
    old = estimators()
    slam._watch_estimator()
    slam._kill_slam_toolbox()
    old.wait()
    slam._watch_estimator()
    estimators()
    slam._watch_estimator()
    assert slam._estimator_watch.count == 0


def test_successor_is_learned_as_soon_as_it_is_seen(
        slam, estimators, monkeypatch):
    """後継が立ったと分かった直後（見張りの周期より前）の落ちも数える。"""
    old = estimators()
    slam._watch_estimator()
    slam._reload_in_progress = True
    slam._kill_slam_toolbox()
    old.wait()
    successor = estimators()
    ready = SimpleNamespace(wait_for_service=lambda timeout_sec=0: True)
    monkeypatch.setattr(slam, '_cli_deserialize', ready)
    monkeypatch.setattr(slam, '_cli_localization', ready)
    assert slam._wait_for_slam_restart([old.pid], 5.0) is None
    _die(successor)
    slam._reload_in_progress = False
    slam._watch_estimator()
    assert slam._estimator_watch.count == 1


def test_patch_right_after_crash_keeps_route_map(
        slam, estimators, tmp_path, monkeypatch):
    """見張りの周期より前に「保存」が来ても、経路地図に触らない。"""
    proc = estimators()
    slam._watch_estimator()
    base = str(tmp_path / 'r1')
    for ext in ('.posegraph', '.data'):
        with open(base + ext, 'w') as f:
            f.write('route')
    slam._open_route_base = base
    monkeypatch.setattr(slam, '_stop_only_reject_reason', lambda: None)
    reports = []
    monkeypatch.setattr(slam, '_report', reports.append)
    _die(proc)
    slam._on_effect(SimpleNamespace(dest='map_session', name='commit_map_patch'))
    assert any(r.startswith('NG') and '開いている地図が無い' in r
               for r in reports), reports
    assert sorted(p.name for p in tmp_path.glob('r1*')) == ['r1.data',
                                                          'r1.posegraph']
