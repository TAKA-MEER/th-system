"""
test_slam_control_localization_retry_node.py — 再起動直後の set_localization_mode の
呼び直し（会場地図を開く 1 回目が約 20 秒待って失敗する不具合の修正）。

SlamControl を rclpy でインプロセス生成し（手本: test_venue_loaded_node.py）、
代役サービスで次の 3 つを縛る:

  a. 再起動直後の呼び出し（RESTART_CALL_TIMEOUT_SEC）で 1 回目の応答が来ない
     （タイムアウト）→ 短い待ちで呼び直し、2 回目で成功する。
     併せて deserialize_map は 1 回だけ（2 回読むとポーズグラフが重なる。WS-9S）。
  b. ふだんの切り替え（SERVICE_TIMEOUT_SEC）は呼び直さず 1 回だけ。
  c. 応答が来て success=False だったときは呼び直さない。

rclpy が要るためホストでは走らない（Docker のみ。CLAUDE.md の除外一覧と
th_testing/CMakeLists.txt に載せること）。
"""
import os
import sys
from types import SimpleNamespace

import pytest
import rclpy

_TEST_DIR = os.path.dirname(os.path.abspath(__file__))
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


def _fake_localization_client():
    return SimpleNamespace(
        service_is_ready=lambda: True,
        wait_for_service=lambda timeout_sec=0: True,
    )


def test_restart_first_timeout_then_success_deserialize_once(slam, monkeypatch, tmp_path):
    """a: 1 回目の応答なし → 2 回目で成功し、本物の deserialize は 1 回だけ。

    #92: 返事の通り道の確かめ（空のファイル名）と本物（ファイル名あり）を
    ファイル名で分けて数える。「本物は 1 回だけ」の意図は変えない。
    """
    base = os.path.join(str(tmp_path), 'venue')
    for ext in ('.posegraph', '.data'):
        with open(base + ext, 'w') as f:
            f.write('x')
    monkeypatch.setattr(slam, '_kill_slam_toolbox', lambda: [424242])
    monkeypatch.setattr(slam, '_wait_for_slam_restart', lambda *a: None)
    slam._cli_localization = _fake_localization_client()

    loc_timeouts = []
    warmup_calls = []
    deserialize_calls = []

    def fake_call_and_wait(node, client, request, timeout_sec):
        if client is slam._cli_deserialize:
            if request.filename == '':
                warmup_calls.append(timeout_sec)   # #92: 返事の通り道の確かめ
                return SimpleNamespace(), None
            deserialize_calls.append((request.filename, timeout_sec))
            return SimpleNamespace(success=True), None
        loc_timeouts.append(timeout_sec)
        if len(loc_timeouts) == 1:
            return None, '応答がタイムアウトしました'   # 1 回目は応答が捨てられた
        return SimpleNamespace(success=True, message=''), None

    monkeypatch.setattr(slam_control, 'call_and_wait', fake_call_and_wait)

    response = SimpleNamespace(success=None, message='')
    request = SimpleNamespace(has_initial_pose=False)
    out = slam._handle_map_reload(response, base, request)

    assert out.success is True, out.message
    assert len(loc_timeouts) == 2, loc_timeouts       # 呼び直して成功した
    assert loc_timeouts[0] == slam_control.SET_LOCALIZATION_ATTEMPT_SEC  # 短い待ち
    assert len(warmup_calls) >= 1                     # 確かめを通った
    assert len(deserialize_calls) == 1                # 本物は 1 回だけ
    assert deserialize_calls[0][0] == base


def test_normal_timeout_is_a_single_call(slam, monkeypatch):
    """b: ふだんの切り替え（SERVICE_TIMEOUT_SEC）は呼び直さない。"""
    slam._cli_localization = _fake_localization_client()
    calls = []

    def fake_call_and_wait(node, client, request, timeout_sec):
        calls.append(timeout_sec)
        return None, '応答がタイムアウトしました'

    monkeypatch.setattr(slam_control, 'call_and_wait', fake_call_and_wait)
    err = slam._set_localization(True)   # 既定 = SERVICE_TIMEOUT_SEC
    assert err is not None and 'タイムアウト' in err
    assert calls == [slam_control.SERVICE_TIMEOUT_SEC]


def test_success_false_response_is_not_retried(slam, monkeypatch):
    """c: 応答が来て success=False だったら、そのまま失敗を返す（呼び直さない）。"""
    slam._cli_localization = _fake_localization_client()
    calls = []

    def fake_call_and_wait(node, client, request, timeout_sec):
        calls.append(timeout_sec)
        return SimpleNamespace(success=False, message='だめな理由'), None

    monkeypatch.setattr(slam_control, 'call_and_wait', fake_call_and_wait)
    err = slam._set_localization(
        True, slam_control.RESTART_CALL_TIMEOUT_SEC)
    assert err is not None and 'だめな理由' in err
    assert len(calls) == 1


# ── #92: 本物の deserialize_map を呼ぶ前の「返事の通り道の確かめ」──────────
class _Clock:
    """呼び出しの timeout ぶんだけ進む偽の単調時計。"""

    def __init__(self):
        self.t = 0.0

    def now(self):
        return self.t


def _reload_base(tmp_path):
    base = os.path.join(str(tmp_path), 'venue')
    for ext in ('.posegraph', '.data'):
        with open(base + ext, 'w') as f:
            f.write('x')
    return base


def _patch_reload(slam, monkeypatch):
    monkeypatch.setattr(slam, '_kill_slam_toolbox', lambda: [424242])
    monkeypatch.setattr(slam, '_wait_for_slam_restart', lambda *a: None)
    slam._cli_localization = _fake_localization_client()


def test_warmup_twice_timeout_then_response_real_called_once(
        slam, monkeypatch, tmp_path):
    """a: 確かめの 1・2 回目が応答なし → 3 回目で返事 → 本物は 1 回だけ。"""
    base = _reload_base(tmp_path)
    _patch_reload(slam, monkeypatch)
    clock = _Clock()
    monkeypatch.setattr(slam, '_monotonic', clock.now)

    warmups = []
    reals = []

    def fake_call_and_wait(node, client, request, timeout_sec):
        clock.t += timeout_sec
        if client is slam._cli_localization:
            return SimpleNamespace(success=True, message=''), None
        if request.filename == '':
            warmups.append((request.filename, request.match_type, timeout_sec))
            if len(warmups) < 3:
                return None, '応答がタイムアウトしました'
            return SimpleNamespace(), None
        reals.append(request.filename)
        return SimpleNamespace(), None

    monkeypatch.setattr(slam_control, 'call_and_wait', fake_call_and_wait)
    out = slam._handle_map_reload(
        SimpleNamespace(success=None, message=''), base,
        SimpleNamespace(has_initial_pose=False))

    assert out.success is True, out.message
    assert len(warmups) == 3, warmups
    assert reals == [base], reals   # 本物は 1 回だけ


def test_warmup_never_answered_fails_without_real_call(
        slam, monkeypatch, tmp_path):
    """b: 確かめが上限まで応答なし → 本物は 0 回、失敗で終わる。"""
    base = _reload_base(tmp_path)
    _patch_reload(slam, monkeypatch)
    clock = _Clock()
    monkeypatch.setattr(slam, '_monotonic', clock.now)

    warmups = []
    reals = []

    def fake_call_and_wait(node, client, request, timeout_sec):
        clock.t += timeout_sec
        if client is slam._cli_localization:
            return SimpleNamespace(success=True, message=''), None
        if request.filename == '':
            warmups.append(timeout_sec)
            return None, '応答がタイムアウトしました'
        reals.append(request.filename)
        return SimpleNamespace(), None

    monkeypatch.setattr(slam_control, 'call_and_wait', fake_call_and_wait)
    out = slam._handle_map_reload(
        SimpleNamespace(success=None, message=''), base,
        SimpleNamespace(has_initial_pose=False))

    assert out.success is False
    assert 'deserialize_map の返事が届きません' in out.message, out.message
    assert reals == [], '確かめが通っていないのに本物を呼んだ'
    assert sum(warmups) == slam_control.RESTART_CALL_TIMEOUT_SEC
    assert all(t == slam_control.DESERIALIZE_WARMUP_ATTEMPT_SEC for t in warmups)


def test_warmup_is_between_localization_and_real_with_empty_name(
        slam, monkeypatch, tmp_path):
    """c: 順番は set_localization → 確かめ → 本物。確かめは filename='' / match_type=3。"""
    base = _reload_base(tmp_path)
    _patch_reload(slam, monkeypatch)
    order = []

    def fake_call_and_wait(node, client, request, timeout_sec):
        if client is slam._cli_localization:
            order.append(('loc', request.data))
            return SimpleNamespace(success=True, message=''), None
        if request.filename == '':
            order.append(('warmup', request.filename, request.match_type))
            return SimpleNamespace(), None
        order.append(('real', request.filename))
        return SimpleNamespace(), None

    monkeypatch.setattr(slam_control, 'call_and_wait', fake_call_and_wait)
    out = slam._handle_map_reload(
        SimpleNamespace(success=None, message=''), base,
        SimpleNamespace(has_initial_pose=False))

    assert out.success is True, out.message
    names = [c[0] for c in order]
    assert names == ['loc', 'warmup', 'real'], order
    assert order[0][1] is True            # set_localization_mode(True)
    assert order[1][1:] == ('', 3), order  # 空のファイル名・LOCALIZE_AT_POSE
    assert order[2][1] == base
