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
    """a: 1 回目の応答なし → 2 回目で成功し、deserialize は 1 回だけ。"""
    base = os.path.join(str(tmp_path), 'venue')
    for ext in ('.posegraph', '.data'):
        with open(base + ext, 'w') as f:
            f.write('x')
    monkeypatch.setattr(slam, '_kill_slam_toolbox', lambda: [424242])
    monkeypatch.setattr(slam, '_wait_for_slam_restart', lambda *a: None)
    slam._cli_localization = _fake_localization_client()

    loc_timeouts = []
    deserialize_calls = []

    def fake_call_and_wait(node, client, request, timeout_sec):
        if client is slam._cli_deserialize:
            deserialize_calls.append(timeout_sec)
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
    assert len(deserialize_calls) == 1                # deserialize は 1 回だけ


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
