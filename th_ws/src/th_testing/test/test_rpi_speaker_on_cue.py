"""rpi_speaker_play.py の SpeakerPlayer._on_cue の試験（ROS 不要の素の pytest）。

D119 の差し戻し対応: ラズパイ側の即時反映（`SpeakerPlayer._on_cue` が
`set_want` をその場で呼ぶ 1 行）は、純関数（resolve_playback）の試験しか
無く、呼び出し側を縛っていなかった。ここでは test_rpi_speaker_shutdown.py と
同じやり方で rclpy の最小のスタブを sys.modules に入れ、本物の
SpeakerPlayer に偽の Player（set_want の呼び出しを記録するだけ）を渡し、
タイマ（_on_timer）を呼ばずに _on_cue だけで set_want が
drive・manual・None の順で呼ばれることを縛る。
"""
import contextlib
import json
import sys
import types
from pathlib import Path

SCRIPTS = str(Path(__file__).resolve().parents[3] / "scripts")
sys.path.insert(0, SCRIPTS)

# スタブが上書きするモジュールの一覧。試験が終わったら元に戻す
# （戻さないと、同じ pytest の中で後から走る別の試験（例: guard のノード試験）が
# スタブの rclpy を import して AttributeError で落ちる。差し戻し対応）。
_STUB_MODULES = ('rclpy', 'rclpy.node', 'rclpy.qos', 'std_msgs',
                 'std_msgs.msg', 'rclpy.executors')


def _install_stubs():
    """rpi_speaker_play.py が import する rclpy 等の最小スタブを入れる。

    SpeakerPlayer の生成（create_subscription / create_publisher / create_timer）
    と _on_cue（parse_cue → set_want）だけを通す。paplay は呼ばない。
    """
    rclpy = types.ModuleType('rclpy')
    rclpy._ok = True
    rclpy.init = lambda args=None: None
    rclpy.spin = lambda node: None
    rclpy.shutdown = lambda: None
    rclpy.ok = lambda: True

    node_mod = types.ModuleType('rclpy.node')

    class Node:
        def __init__(self, *a, **k):
            pass

        def create_subscription(self, *a, **k):
            return object()

        def create_publisher(self, *a, **k):
            class _Pub:
                def publish(self, msg):
                    pass
            return _Pub()

        def create_timer(self, *a, **k):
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
    """スタブを入れて rpi_speaker_play を import し、終わったら元に戻す。

    sys.modules の差戻しには試験内だけスタブが要る。戻さないと、同じ pytest で
    後から collect/run される他の試験（rclpy を本物として import するもの）が
    スタブを拾って壊れる。
    """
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
    """set_want の呼び出し（cue, volume の順）を記録するだけの偽の Player。"""

    def __init__(self):
        self.set_want_calls = []
        self.play_once_calls = []

    def set_want(self, cue_or_none, volume):
        self.set_want_calls.append((cue_or_none, volume))

    def play_once(self, cue, volume):
        self.play_once_calls.append((cue, volume))

    @property
    def playing(self):
        return None

    @property
    def error(self):
        return ''


class _Msg:
    def __init__(self, data):
        self.data = data


def _cue(cue, enabled=True, volume=60, test=False):
    return _Msg(json.dumps(
        {'cue': cue, 'enabled': enabled, 'volume': volume, 'test': test}))


def _make_node(mod):
    player = _FakePlayer()
    node = mod.SpeakerPlayer(player)
    return node, player


def test_on_cue_applies_want_immediately_without_timer():
    """D119: _on_timer を呼ばなくても、受信した瞬間に set_want が呼ばれる。

    drive → manual → none の順で渡す。呼び出し側（SpeakerPlayer._on_cue）を
    縛る。set_want の行が消えるとこの試験が赤になる（変異チェック済み）。
    """
    with _stubbed_play() as mod:
        node, player = _make_node(mod)
        node._on_cue(_cue('drive'))
        node._on_cue(_cue('manual'))
        node._on_cue(_cue('none'))
    assert player.set_want_calls == [
        ('drive', 60), ('manual', 60), (None, 60)]


def test_on_cue_disabled_stops():
    with _stubbed_play() as mod:
        node, player = _make_node(mod)
        node._on_cue(_cue('drive', enabled=False))
    assert player.set_want_calls == [(None, 60)]


def test_on_cue_broken_json_does_not_change_playback():
    with _stubbed_play() as mod:
        node, player = _make_node(mod)
        node._on_cue(_cue('drive'))
        node._on_cue(_Msg('not json'))
    assert player.set_want_calls == [('drive', 60)]


def test_on_cue_volume_is_passed_through():
    with _stubbed_play() as mod:
        node, player = _make_node(mod)
        node._on_cue(_cue('manual', volume=80))
    assert player.set_want_calls == [('manual', 80)]
