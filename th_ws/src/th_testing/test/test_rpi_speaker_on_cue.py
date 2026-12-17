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
    msg_mod.String = type('String', (), {
        '__init__': lambda self, **k: self.__dict__.update(k)})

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

    def set_want(self, cue_or_none, volume, slow=False):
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


# --- 起動完了の音（#35。本物の Player のスレッドと SpeakerPlayer を通す） -----------

import os  # noqa: E402
import tempfile  # noqa: E402
import time  # noqa: E402


class _Rig:
    """偽の再生コマンド（sleep するだけの python）で本物の Player を動かす。

    再生を始めた wav のパスを starts に残す。boot.wav は boot_secs、
    ほかは 30 秒鳴る（止められなければ試験が気づく）。
    """

    def __init__(self, mod, with_boot=True, boot_secs=30.0, extra=()):
        self.dir = tempfile.mkdtemp(prefix='spk_')
        names = ['drive.wav', 'manual.wav', 'warning.wav'] + (
            ['boot.wav'] if with_boot else []) + list(extra)
        for n in names:
            open(os.path.join(self.dir, n), 'wb').close()
        self.starts = []
        self.procs = []
        self.player = mod.Player('alsa', None, '0', 'Headphone', self.dir)
        self.player._volume = 60  # 音量の反映（amixer）を走らせない
        rig = self

        def play_cmd(path):
            rig.starts.append(os.path.basename(path))
            secs = boot_secs if path.endswith('boot.wav') else 30.0
            return [sys.executable, '-c', f'import time; time.sleep({secs})']

        self.player._play_cmd = play_cmd
        self.player._thread.start()
        self.node = mod.SpeakerPlayer(self.player, wav_dir=self.dir, udp_port=0)

    def close(self):
        self.player.stop()

    def wait(self, pred, timeout=3.0):
        end = time.time() + timeout
        while time.time() < end:
            if pred():
                return True
            time.sleep(0.01)
        return pred()


def _bootcue(cue='none', boot=True, volume=60):
    return _Msg(json.dumps({'cue': cue, 'enabled': True, 'volume': volume,
                            'test': False, 'boot': boot}))


def test_boot_started_exactly_once_for_20_identical_messages():
    with _stubbed_play() as mod:
        rig = _Rig(mod, boot_secs=0.4)
        try:
            for _ in range(20):
                rig.node._on_cue(_bootcue())
                time.sleep(0.05)   # 1 秒かけて受ける（boot の再生 0.4 秒は終わる）
            assert rig.wait(lambda: rig.starts == ['boot.wav'])
            time.sleep(0.3)
            assert rig.starts == ['boot.wav']
        finally:
            rig.close()


def test_boot_is_switched_away_within_0_2s_by_drive():
    with _stubbed_play() as mod:
        rig = _Rig(mod)
        try:
            rig.node._on_cue(_bootcue())
            assert rig.wait(lambda: rig.player._proc is not None)
            boot_proc = rig.player._proc
            t0 = time.time()
            rig.node._on_cue(_bootcue(cue='drive'))
            assert rig.wait(lambda: boot_proc.poll() is not None, 1.0)
            # 設計は 0.2 秒以内。負荷の高い機械で揺れないよう、ここでは 0.5 秒で縛る
            # （鳴らし終えるまで待つ作りなら 30 秒かかる）
            assert time.time() - t0 < 0.5
            assert rig.wait(lambda: rig.starts == ['boot.wav', 'drive.wav'])
            assert rig.player.playing == 'drive'
        finally:
            rig.close()


def test_boot_not_started_while_drive_is_playing_then_started_after():
    with _stubbed_play() as mod:
        rig = _Rig(mod)
        try:
            rig.node._on_cue(_bootcue(cue='drive'))
            time.sleep(0.4)
            assert rig.starts == ['drive.wav']
            rig.node._on_cue(_bootcue(cue='none'))
            assert rig.wait(lambda: rig.starts == ['drive.wav', 'boot.wav'])
        finally:
            rig.close()


def test_on_cue_returns_within_0_2s_while_boot_is_playing():
    with _stubbed_play() as mod:
        rig = _Rig(mod)
        try:
            rig.node._on_cue(_bootcue())
            assert rig.wait(lambda: rig.player._proc is not None)
            worst = 0.0
            for i in range(10):
                t0 = time.time()
                rig.node._on_cue(_bootcue(cue='none', volume=60))
                worst = max(worst, time.time() - t0)
                time.sleep(0.02)
            assert worst < 0.2
            assert rig.starts == ['boot.wav']  # 鳴らし直していない
        finally:
            rig.close()


def test_boot_missing_wav_does_nothing_and_leaves_no_error():
    with _stubbed_play() as mod:
        rig = _Rig(mod, with_boot=False)
        try:
            rig.node._on_cue(_bootcue())
            time.sleep(0.5)
            assert rig.starts == []
            assert rig.player.error == ''
        finally:
            rig.close()


def test_playing_stays_none_while_boot_plays():
    with _stubbed_play() as mod:
        rig = _Rig(mod)
        try:
            rig.node._on_cue(_bootcue())
            assert rig.wait(lambda: rig.player._proc is not None)
            time.sleep(0.3)
            assert rig.player.playing is None
            assert rig.player.error == ''
        finally:
            rig.close()


def test_boot_request_is_dropped_when_another_sound_comes_first():
    """要求のすぐあとに走行の音が来たら諦める。走行が終わったあとに遅れて鳴らさない。"""
    with _stubbed_play() as mod:
        rig = _Rig(mod)
        try:
            rig.player.set_want(None, 60)
            rig.player.request_once('boot', 60)
            rig.player.set_want('drive', 60)
            assert rig.wait(lambda: 'drive.wav' in rig.starts)
            n = len(rig.starts)
            rig.player.set_want(None, 60)
            assert rig.wait(lambda: rig.player.playing is None)
            time.sleep(0.4)
            assert rig.starts[n:] == []
        finally:
            rig.close()


def test_boot_command_not_found_leaves_no_error():
    """再生コマンドが無くても error を立てない（腕・昇降機への返事に混ざる）。"""
    with _stubbed_play() as mod:
        rig = _Rig(mod)
        try:
            called = []

            def missing(path):
                called.append(path)
                return [os.path.join(rig.dir, 'no_such_command')]

            rig.player._play_cmd = missing
            rig.node._on_cue(_bootcue())
            assert rig.wait(lambda: len(called) == 1)
            time.sleep(0.2)
            assert rig.player.error == ''
        finally:
            rig.close()


# --- 障害物で減速している間の音（#50。本物の Player と SpeakerPlayer を通す） ----

_SLOW = ['drive_slow.wav', 'manual_slow.wav']


def _slowcue(cue='drive', slowing=True, volume=60):
    return _Msg(json.dumps({'cue': cue, 'enabled': True, 'volume': volume,
                            'test': False, 'slowing': slowing}))


class _StatusRec:
    def __init__(self):
        self.msgs = []

    def publish(self, msg):
        self.msgs.append(msg.data)


def test_slowing_plays_slow_wav_then_back_to_normal():
    with _stubbed_play() as mod:
        rig = _Rig(mod, extra=_SLOW + ['blocked.wav', 'arm.wav'])
        try:
            rig.node._on_cue(_slowcue('drive', False))
            assert rig.wait(lambda: rig.starts == ['drive.wav'])
            rig.node._on_cue(_slowcue('drive', True))
            assert rig.wait(lambda: rig.starts == ['drive.wav', 'drive_slow.wav'])
            rig.node._on_cue(_slowcue('drive', False))
            assert rig.wait(lambda: rig.starts == [
                'drive.wav', 'drive_slow.wav', 'drive.wav'])
            # 手動も同じ
            rig.node._on_cue(_slowcue('manual', True))
            assert rig.wait(lambda: rig.starts[-1] == 'manual_slow.wav')
        finally:
            rig.close()


def test_slowing_20_identical_messages_do_not_restart():
    with _stubbed_play() as mod:
        rig = _Rig(mod, extra=_SLOW)
        try:
            for _ in range(20):
                rig.node._on_cue(_slowcue('drive', True))
                time.sleep(0.03)
            assert rig.wait(lambda: rig.starts == ['drive_slow.wav'])
            time.sleep(0.3)
            assert rig.starts == ['drive_slow.wav']
        finally:
            rig.close()


def test_slow_wav_missing_plays_normal_without_error_or_restart():
    with _stubbed_play() as mod:
        rig = _Rig(mod)   # slow の wav が無い
        try:
            rig.node._on_cue(_slowcue('drive', True))
            assert rig.wait(lambda: rig.starts == ['drive.wav'])
            assert rig.player.error == ''
            # slowing の出入りで普通の曲を鳴らし直さない
            rig.node._on_cue(_slowcue('drive', False))
            rig.node._on_cue(_slowcue('drive', True))
            time.sleep(0.4)
            assert rig.starts == ['drive.wav']
            assert rig.player.error == ''
        finally:
            rig.close()


def test_status_cue_stays_drive_while_slow_plays():
    with _stubbed_play() as mod:
        rig = _Rig(mod, extra=_SLOW)
        try:
            rec = _StatusRec()
            rig.node._pub = rec
            rig.node._on_cue(_slowcue('drive', True))
            assert rig.wait(lambda: rig.starts == ['drive_slow.wav'])
            assert rig.wait(lambda: rig.player.playing == 'drive')
            rig.node._on_timer()
            assert json.loads(rec.msgs[-1])['cue'] == 'drive'
            assert json.loads(rec.msgs[-1])['error'] == ''
        finally:
            rig.close()


def test_blocked_with_slowing_plays_blocked_wav():
    with _stubbed_play() as mod:
        rig = _Rig(mod, extra=_SLOW + ['blocked.wav'])
        try:
            rig.node._on_cue(_slowcue('blocked', True))
            assert rig.wait(lambda: rig.starts == ['blocked.wav'])
        finally:
            rig.close()


def test_arm_udp_preempts_slow_wav():
    with _stubbed_play() as mod:
        rig = _Rig(mod, extra=_SLOW + ['arm.wav'])
        try:
            rig.node._on_cue(_slowcue('drive', True))
            assert rig.wait(lambda: rig.starts == ['drive_slow.wav'])
            rig.node._arbiter.feed_udp(
                {'src': 'arm', 'on': True, 'seq': 1}, time.time())
            rig.node._apply_want()
            assert rig.wait(lambda: rig.starts == ['drive_slow.wav', 'arm.wav'])
            assert rig.player.playing == 'arm'
        finally:
            rig.close()
