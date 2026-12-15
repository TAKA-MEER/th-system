"""test_manual_sim_probe.py — sim_viewer/probe.py の試験（接続はしない）。

純関数（ランプ・中央値・目標判定・WebUI と同じ口のメッセージ形）と、
実サーバなしで終わる失敗経路（JSON 1 行・終了コード 1）を縛る。
実際に起動中の sim を測る確認は実装管理担当が行う。
"""
import importlib.util
import json
import os
import socket
import subprocess
import sys

import pytest

_TEST_DIR = os.path.dirname(os.path.abspath(__file__))
_TH_WS = os.path.abspath(os.path.join(_TEST_DIR, '..', '..', '..'))
_PROBE_PATH = os.path.join(_TH_WS, 'sim_viewer', 'probe.py')

if not os.path.exists(_PROBE_PATH):
    pytest.skip('sim_viewer/probe.py が無い（ホストで実行すること）',
                allow_module_level=True)

_spec = importlib.util.spec_from_file_location('manual_sim_probe', _PROBE_PATH)
probe = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(probe)


class TestPureHelpers:
    def test_ramp_toward_matches_webui_step(self):
        # useJogLease: 100ms ごとに JOG_LIN_ACCEL(1.0/秒) × 0.1秒 = 0.1 ずつ。
        step = probe.JOG_LIN_ACCEL_RATIO_PER_S * (probe.CMD_MS / 1000.0)
        assert step == pytest.approx(0.1)
        assert probe.ramp_toward(0.0, 0.55, step) == pytest.approx(0.1)
        assert probe.ramp_toward(0.5, 0.55, step) == pytest.approx(0.55)
        assert probe.ramp_toward(0.0, -0.55, step) == pytest.approx(-0.1)

    def test_median(self):
        assert probe.median([3, 1, 2]) == 2.0
        assert probe.median([1, 2, 3, 4]) == pytest.approx(2.5)
        assert probe.median([]) is None

    def test_displacement(self):
        assert probe.displacement([0, 0], [0.003, 0.004]) == pytest.approx(0.005)

    def test_evaluate_goals(self):
        ok, reasons = probe.evaluate([100.0, 150.0], 0.99, 45.0)
        assert ok and reasons == []
        ok, reasons = probe.evaluate([300.0], 0.9, 30.0)
        assert not ok
        assert len(reasons) == 3
        ok, _reasons = probe.evaluate([], None, None)
        assert not ok

    def test_message_shapes_match_webui(self):
        screen = probe.make_active_screen('client-1', 1_700_000_000_000)
        assert screen['screen_id'] == 'S-11'
        assert screen['client_id'] == 'client-1'
        assert screen['interacting'] is True
        assert screen['last_input']['sec'] == 1_700_000_000
        twist = probe.make_twist(0.55)
        assert twist['linear']['x'] == pytest.approx(0.55)
        assert twist['angular'] == {'x': 0.0, 'y': 0.0, 'z': 0.0}


def _free_closed_port():
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


class TestFailurePath:
    def test_unreachable_rosbridge_prints_one_json_line(self):
        env = dict(os.environ)
        env['PYTHONIOENCODING'] = 'utf-8'
        result = subprocess.run(
            [sys.executable, _PROBE_PATH,
             '--rosbridge-url', f'ws://127.0.0.1:{_free_closed_port()}',
             '--viewer-url', f'ws://127.0.0.1:{_free_closed_port()}',
             '--timeout', '2', '--count', '10'],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding='utf-8', errors='replace',
            env=env, timeout=60)
        assert result.returncode == 1
        lines = [ln for ln in result.stdout.splitlines() if ln.strip()]
        assert len(lines) == 1
        payload = json.loads(lines[0])
        assert payload['ok'] is False
        assert payload['count'] == 0

    def test_count_below_ten_rejected(self):
        with pytest.raises(SystemExit) as exc:
            probe.main(['--count', '3'])
        assert exc.value.code == 2
