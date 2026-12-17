"""rpi_speaker_play.py の UDP 8767 の受け口の試験（実ソケット・ROS 不要）。

speaker の申し送り 34（F-68）: 腕・昇降機の ESP32 がラズパイへ直接 UDP で
「鳴らして」を送り、ラズパイが返事を返す。ここでは rclpy の最小スタブ
（test_rpi_speaker_on_cue.py と同じ流儀）で本物の SpeakerPlayer と
UdpCueServer を実ソケット（127.0.0.1・空きポート）で起動し、

  - 送ると返事（src・seq・playing・cue・reason）が返る
  - Player.set_want に arm が渡る（受信した瞬間。タイマを呼ばなくてよい）
  - 送るのをやめて 0.5 秒＋余裕で止まる（0.1 秒タイマの登録も縛る）
  - 壊れたデータグラムには返事がなく、再生も変わらない

を確かめる。タイマは rclpy の代わりに登録されたコールバックを
スレッドで回して再現する（executor の代役）。
"""
import contextlib
import json
import socket
import sys
import threading
import time
import types
from pathlib import Path

SCRIPTS = str(Path(__file__).resolve().parents[3] / "scripts")
sys.path.insert(0, SCRIPTS)

_STUB_MODULES = ('rclpy', 'rclpy.node', 'rclpy.qos', 'std_msgs',
                 'std_msgs.msg', 'rclpy.executors')


def _install_stubs():
    rclpy = types.ModuleType('rclpy')
    rclpy.init = lambda args=None: None
    rclpy.spin = lambda node: None
    rclpy.shutdown = lambda: None
    rclpy.ok = lambda: True

    node_mod = types.ModuleType('rclpy.node')

    class Node:
        def __init__(self, *a, **k):
            self.timers = []  # (period, callback)

        def create_subscription(self, *a, **k):
            return object()

        def create_publisher(self, *a, **k):
            class _Pub:
                def publish(self, msg):
                    pass
            return _Pub()

        def create_timer(self, period, cb):
            self.timers.append((period, cb))
            return object()

        def get_logger(self):
            class _Logger:
                def info(self, *a, **k):
                    pass
            return _Logger()

        def destroy_node(self):
            pass

    node_mod.Node = Node

    qos_mod = types.ModuleType('rclpy.qos')

    class _QoSProfile:
        def __init__(self, *a, **k):
            pass

    qos_mod.QoSProfile = _QoSProfile
    qos_mod.QoSDurabilityPolicy = type('D', (), {'TRANSIENT_LOCAL': 1})
    qos_mod.QoSHistoryPolicy = type('H', (), {'KEEP_LAST': 1})
    qos_mod.QoSReliabilityPolicy = type('R', (), {'RELIABLE': 1})

    std_mod = types.ModuleType('std_msgs')
    msg_mod = types.ModuleType('std_msgs.msg')
    msg_mod.String = type('String', (), {'__init__': lambda self, **k: None})

    sys.modules['rclpy'] = rclpy
    sys.modules['rclpy.node'] = node_mod
    sys.modules['rclpy.qos'] = qos_mod
    sys.modules['std_msgs'] = std_mod
    sys.modules['std_msgs.msg'] = msg_mod
    exec_mod = types.ModuleType('rclpy.executors')

    class ExternalShutdownException(Exception):
        pass

    exec_mod.ExternalShutdownException = ExternalShutdownException
    sys.modules['rclpy.executors'] = exec_mod


@contextlib.contextmanager
def _stubbed_play():
    saved = {name: sys.modules.get(name) for name in _STUB_MODULES}
    sys.modules.pop('rpi_speaker_play', None)
    _install_stubs()
    try:
        import rpi_speaker_play
        yield rpi_speaker_play
    finally:
        sys.modules.pop('rpi_speaker_play', None)
        for name, orig in saved.items():
            if orig is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = orig


class _FakePlayer:
    """set_want の呼び出し（cue, volume）を記録する偽の Player。"""

    def __init__(self):
        self.set_want_calls = []
        self._want = None

    def set_want(self, cue_or_none, volume, slow=False):
        self.set_want_calls.append((cue_or_none, volume))
        self._want = cue_or_none

    def play_once(self, cue, volume):
        pass

    @property
    def playing(self):
        return self._want

    @property
    def error(self):
        return ''


def _exchange(client, port, payload):
    client.sendto(payload if isinstance(payload, bytes) else payload.encode(), ('127.0.0.1', port))
    data, _ = client.recvfrom(4096)
    return json.loads(data.decode('utf-8'))


def test_udp_reply_set_want_and_expiry(tmp_path):
    (tmp_path / 'arm.wav').write_bytes(b'RIFF....')
    (tmp_path / 'lift.wav').write_bytes(b'RIFF....')
    with _stubbed_play() as mod:
        player = _FakePlayer()
        node = mod.SpeakerPlayer(player, wav_dir=str(tmp_path), udp_port=0)
        # 0.1 秒タイマが登録されている（UDP の 0.5 秒の途絶を拾う側）。
        fast = [cb for period, cb in node.timers if period == 0.1]
        assert fast, '0.1 秒周期のタイマが登録されていない'

        stop = threading.Event()

        def _run_timers():
            while not stop.is_set():
                for cb in fast:
                    cb()
                stop.wait(0.05)

        timer_thread = threading.Thread(target=_run_timers, daemon=True)
        node.udp_server.start()
        port = node.udp_server.port
        assert port != 0
        timer_thread.start()
        client = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        client.settimeout(2.0)
        try:
            # 壊れたデータグラムには返事が無く、再生も変わらない
            client.settimeout(0.3)
            try:
                _exchange(client, port, b'not json')
                raise AssertionError('壊れたデータグラムに返事が返った')
            except socket.timeout:
                pass
            assert player.set_want_calls == [] or all(
                c is None for c, _ in player.set_want_calls)

            client.settimeout(2.0)
            reply = _exchange(client, port, json.dumps(
                {'src': 'arm', 'on': True, 'seq': 7}))
            assert reply == {'src': 'arm', 'seq': 7, 'playing': True,
                             'cue': 'arm', 'reason': ''}
            # Player.set_want に arm が渡った（受信した瞬間・タイマを待たず）
            assert ('arm', 60) in player.set_want_calls

            # on:false で即座に止まる
            reply = _exchange(client, port, json.dumps(
                {'src': 'arm', 'on': False, 'seq': 8}))
            assert reply['playing'] is False and reply['reason'] == ''

            # もう一度鳴らし始めて、送るのをやめると 0.5 秒＋余裕で止まる
            reply = _exchange(client, port, json.dumps(
                {'src': 'lift', 'on': True, 'seq': 9}))
            assert reply['playing'] is True and reply['cue'] == 'lift'
            deadline = time.time() + 2.0
            stopped = False
            while time.time() < deadline:
                if player.playing is None:
                    stopped = True
                    break
                time.sleep(0.05)
            assert stopped, 'UDP を止めても 0.5 秒＋余裕で再生が止まらなかった'
        finally:
            client.close()
            node.udp_server.stop()
            stop.set()
            timer_thread.join(timeout=2.0)


def test_udp_no_audio_reply_when_wav_missing(tmp_path):
    # wav が無いディレクトリでは no_audio が返る（鳴らせない理由を返す側）。
    with _stubbed_play() as mod:
        player = _FakePlayer()
        node = mod.SpeakerPlayer(player, wav_dir=str(tmp_path), udp_port=0)
        node.udp_server.start()
        client = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        client.settimeout(2.0)
        try:
            reply = _exchange(client, node.udp_server.port, json.dumps(
                {'src': 'arm', 'on': True, 'seq': 3}))
            assert reply['playing'] is False and reply['reason'] == 'no_audio'
        finally:
            client.close()
            node.udp_server.stop()
