#!/usr/bin/env python3
"""rpi_speaker_play.py — ラズパイ側の再生ノード（Spec-safety.md §11）。

ラズパイ（mirs2602@192.168.5.1）に置いて systemd（rpi_speaker.service）で動かす。
PC の th_ws に依存しない。import するのは標準ライブラリ＋rclpy＋std_msgs だけ
（th_system_msgs はラズパイに無い）。判定の純粋部は rpi_speaker_logic.py。

  購読 /speaker/cue（std_msgs/String の JSON。transient_local・2 Hz）
  発行 /speaker/status（std_msgs/String の JSON。transient_local・1 Hz）
  UDP 8767（--udp-port。0 で無効）で腕・昇降機の ESP32 から直接受ける
  （Spec-safety §11・申し送り 34。形は DetailedDesign-names.md §6.2 末尾）。
  受けるたびに送り元へ返事（playing・cue・reason）を返す。標準ライブラリだけ。

音の出し方（--backend で選ぶ。既定 pulse）:
  pulse … paplay で鳴らし、音量は pactl set-sink-volume（--sink。省略時は既定）
  alsa  … aplay で鳴らし、音量は amixer -c <card> set <control> N%
切り替えは即時、none・無効・配信途絶（1 秒）で停止。ループ再生は 1 回の再生が
終わるたびに止める条件を見直す。試し鳴らし（test=true の立ち上がり）は
drive.wav を 1 回だけ鳴らす。

使い方（ラズパイ）:
  /usr/bin/python3 /home/mirs2602/rpi_speaker_play.py --wav-dir /home/mirs2602/speaker_wavs
  /usr/bin/python3 /home/mirs2602/rpi_speaker_play.py --backend alsa --wav-dir ...
導入手順は docs/network.md「ラズパイ: スピーカー再生の導入」参照。
"""
import argparse
import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from rpi_speaker_logic import (BOOT_WAV, CUE_DRIVE, CUE_WAVS, SLOW_WAVS,  # noqa: E402
                               UDP_SRCS, PlaybackArbiter, make_status,
                               parse_cue, parse_udp_request)

import rclpy  # noqa: E402
from rclpy.executors import ExternalShutdownException  # noqa: E402
from rclpy.node import Node  # noqa: E402
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,  # noqa: E402
                       QoSReliabilityPolicy)
from std_msgs.msg import String  # noqa: E402


def _latch1():
    return QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                      durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                      history=QoSHistoryPolicy.KEEP_LAST)


class Player:
    """wav のループ再生。再生と停止だけ持つ（どれを鳴らすかは呼び出し側）。"""

    def __init__(self, backend: str, sink: str, card: str, control: str, wav_dir: str):
        self._backend = backend
        self._sink = sink
        self._card = card
        self._control = control
        self._wav_dir = wav_dir
        self._lock = threading.Lock()
        self._want = None  # 鳴らしたい cue（None＝停止）
        self._slow = False  # 減速中の音（低く・ゆっくり）にするか（#50。_want が drive・manual のとき）
        self._playing = None
        self._volume = -1
        self._error = ''
        self._proc = None
        # 起動完了の音の 1 回だけの要求（wav のパス。鳴らし終えるか破棄で None）。
        self._once = None
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, daemon=True)

    @property
    def error(self):
        with self._lock:
            return self._error

    @property
    def playing(self):
        with self._lock:
            return self._playing

    def start(self):
        self._check_tools()
        self._thread.start()

    def stop(self):
        self._stop.set()
        self._terminate()
        self._thread.join(timeout=5.0)

    def set_want(self, cue_or_none, volume: int, slow: bool = False):
        with self._lock:
            self._want = cue_or_none
            self._slow = bool(slow)
            if self._volume != volume:
                self._volume = volume
                self._apply_volume_locked()

    def request_once(self, key: str, volume: int = -1):
        """起動完了の音を 1 回だけ鳴らす要求（#35）。呼び出し側を塞がない。

        要求を置くだけで即座に返る（再生は _loop のスレッド）。音量は set_want が
        すでに反映している（ここでは触らない。pactl で塞がないため）。
        wav が無ければ何もしない（error も立てない）。いま別の音を鳴らす指定
        （_want が None でない）ときは鳴らさず捨てる。
        """
        path = os.path.join(self._wav_dir, BOOT_WAV if key == 'boot' else CUE_WAVS[key])
        if not os.path.isfile(path):
            return
        with self._lock:
            if self._want is None:
                self._once = path

    def play_once(self, cue: str, volume: int):
        """試し鳴らし。ループを邪魔せず 1 回だけ鳴らす。"""
        path = os.path.join(self._wav_dir, CUE_WAVS[cue])
        try:
            subprocess.run(self._play_cmd(path), timeout=10.0,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError):
            pass

    # -- 内部 ----------------------------------------------------------
    def _check_tools(self):
        play = 'paplay' if self._backend == 'pulse' else 'aplay'
        if shutil.which(play) is None:
            with self._lock:
                self._error = f'{play} が無い'
        if self._backend == 'pulse':
            if shutil.which('pactl') is None:
                with self._lock:
                    self._error = self._error or 'pactl が無い（音量は変えられない）'
        elif shutil.which('amixer') is None:
            with self._lock:
                self._error = self._error or 'amixer が無い（音量は変えられない）'

    def _path_for(self, want, slow):
        """want を鳴らす wav のパス。slow で slow 用の wav があればそれ、無ければ普通の曲。"""
        if slow and want in SLOW_WAVS:
            slow_path = os.path.join(self._wav_dir, SLOW_WAVS[want])
            if os.path.isfile(slow_path):
                return slow_path
        return os.path.join(self._wav_dir, CUE_WAVS[want])

    def _changed(self, want, path):
        """鳴らしている (want, wav) から指定が変わったか。slow の wav が無いときは
        slow の出入りで曲を鳴らし直さない（同じ wav のまま）。"""
        with self._lock:
            if self._want != want:
                return True
            return self._path_for(want, self._slow) != path

    def _play_cmd(self, path):
        if self._backend == 'pulse':
            return ['paplay', path]
        return ['aplay', '-q', path]

    def _apply_volume_locked(self):
        volume = self._volume
        try:
            if self._backend == 'pulse':
                if shutil.which('pactl') is None:
                    return
                target = self._sink or '@DEFAULT_SINK@'
                subprocess.run(['pactl', 'set-sink-volume', target, f'{volume}%'],
                               timeout=5.0, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL)
            else:
                if shutil.which('amixer') is None:
                    return
                subprocess.run(['amixer', '-c', self._card, 'set', self._control,
                                f'{volume}%'],
                               timeout=5.0, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError):
            pass

    def _terminate(self):
        with self._lock:
            proc = self._proc
            self._proc = None
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2.0)
            except subprocess.TimeoutExpired:
                proc.kill()

    def _play_boot(self, path):
        """起動完了の音を 1 回だけ鳴らす（_loop のスレッドで）。

        `playing` は触らない（None のまま。/speaker/status の cue は none）。
        鳴らしている間に set_want で別の音が指定されたら 0.05 秒刻みで見て、
        0.2 秒以内に止めて抜ける（_loop が続けてそちらを鳴らす）。
        """
        try:
            proc = subprocess.Popen(self._play_cmd(path), stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL)
        except OSError:
            return  # 鳴らせなくても error は立てない（腕・昇降機の返事を汚さない）
        with self._lock:
            self._proc = proc
        while proc.poll() is None and not self._stop.is_set():
            with self._lock:
                want = self._want
            if want is not None:
                break
            time.sleep(0.05)
        if proc.poll() is None:
            self._terminate()

    def _loop(self):
        while not self._stop.is_set():
            with self._lock:
                want = self._want
                slow = self._slow
            if want is None:
                self._terminate()
                with self._lock:
                    self._playing = None
                    once = self._once
                    self._once = None
                if once is not None:
                    self._play_boot(once)
                    continue
                self._stop.wait(0.1)
                continue
            with self._lock:
                self._once = None  # 別の音が先に来た。起動完了の音は諦める
            path = self._path_for(want, slow)
            if not os.path.isfile(path):
                with self._lock:
                    self._error = f'{path} が無い'
                    self._playing = None
                self._stop.wait(0.5)
                continue
            with self._lock:
                self._playing = want
                self._error = ''
            try:
                proc = subprocess.Popen(
                    self._play_cmd(path), stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL)
            except OSError as e:
                with self._lock:
                    self._error = str(e)
                    self._playing = None
                self._stop.wait(0.5)
                continue
            with self._lock:
                self._proc = proc
            while proc.poll() is None and not self._stop.is_set():
                if self._changed(want, path):
                    break
                time.sleep(0.05)
            if proc.poll() is None:
                # 切り替え・停止のときだけ止める。鳴り終わりはループして繰り返す。
                with self._lock:
                    stopped = self._want is None
                if self._changed(want, path) or stopped:
                    self._terminate()


class UdpCueServer:
    """UDP 8767 の受け口（腕・昇降機の ESP32 から直接受ける。標準ライブラリだけ）。

    受信スレッドが 1 本。受けるたびに arbiter へ取り込み、on_change() で
    再生を切り替え（受信した瞬間に効く）、送り元へ返事を返す。
    port=0 は空きポートを OS に選ばせる（試験用）。
    """

    def __init__(self, arbiter, on_change, available, host='0.0.0.0', port=8767):
        self._arbiter = arbiter
        self._on_change = on_change
        self._available = available  # cue -> bool（wav があって再生できるか）
        self._host = host
        self._port = port
        self._sock = None
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, daemon=True)

    @property
    def port(self):
        return self._port

    def start(self):
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.2)
        sock.bind((self._host, self._port))
        self._sock = sock
        self._port = sock.getsockname()[1]
        self._thread.start()

    def stop(self):
        self._stop.set()
        if self._sock is not None:
            try:
                self._sock.close()
            except OSError:
                pass
            self._sock = None
        if self._thread.is_alive():
            self._thread.join(timeout=2.0)

    def _loop(self):
        while not self._stop.is_set() and self._sock is not None:
            try:
                data, addr = self._sock.recvfrom(4096)
            except socket.timeout:
                continue
            except OSError:
                break
            req = parse_udp_request(data)
            if req is None:
                continue  # 壊れたものは捨てる（返事もしない）
            now = time.time()
            self._arbiter.feed_udp(req, now)
            self._on_change()  # 受けた瞬間に再生を切り替える（タイマを待たない）
            available = {s for s in UDP_SRCS if self._available(s)}
            reply = self._arbiter.make_reply(req['src'], req['seq'], now,
                                               available_cues=available)
            try:
                self._sock.sendto(reply.encode('utf-8'), addr)
            except OSError:
                pass


class SpeakerPlayer(Node):
    def __init__(self, player: Player, wav_dir: str = '', udp_port: int = 8767,
                 udp_host: str = '0.0.0.0'):
        super().__init__('speaker_player')
        self._player = player
        self._wav_dir = wav_dir
        self._arbiter = PlaybackArbiter()
        self._cue_msg = None
        self._last_recv = None
        self._last_test = False
        self._volume = 60
        self.create_subscription(String, '/speaker/cue', self._on_cue, _latch1())
        self._pub = self.create_publisher(String, '/speaker/status', _latch1())
        # 0.1 秒周期で途絶を見直す（UDP の 0.5 秒の途絶を拾う。PC の cue の
        # 1 秒の途絶もここで止める）。1 秒のタイマは status 発行用。
        self.create_timer(0.1, self._on_fast_timer)
        self.create_timer(1.0, self._on_timer)
        self.udp_server = UdpCueServer(self._arbiter, self._apply_want,
                                       self._audio_available,
                                       host=udp_host, port=udp_port)

    def _audio_available(self, cue) -> bool:
        if self._wav_dir and not os.path.isfile(
                os.path.join(self._wav_dir, CUE_WAVS[cue])):
            return False
        return self._player.error == ''

    def _apply_want(self):
        """いま鳴らす音を決めて Player へ渡す（受信した瞬間と 0.1 秒タイマから）。"""
        want = self._arbiter.resolve(time.time())
        self._volume = self._arbiter.volume
        # 減速中は同じ曲の低く・ゆっくりの版を鳴らす（#50）。want は drive のまま
        # （/speaker/status の cue を変えない）。
        self._player.set_want(want, self._volume,
                              slow=self._arbiter.slowing_for(want))
        # 起動完了の音は最下位。ほかの音が無いときに 1 回だけ要求する（#35）。
        if want is None and self._arbiter.boot_due(time.time()):
            self._player.request_once('boot', self._volume)
        return want

    def _on_fast_timer(self):
        self._apply_want()

    def _on_cue(self, msg: String):
        parsed = parse_cue(msg.data)
        now = time.time()
        if parsed is not None:
            self._arbiter.feed_pc(parsed, now)
            self._cue_msg = parsed
            self._last_recv = now
            self._volume = parsed['volume']
            if parsed['test'] and not self._last_test:
                self._player.play_once(CUE_DRIVE, parsed['volume'])
            self._last_test = parsed['test']
            # D119: 1 秒タイマまで待たず、受信した瞬間に再生を切り替える
            # （タイマは途絶で止める生存確認として残す）。
            self._apply_want()

    def _on_timer(self):
        self._apply_want()
        self._pub.publish(String(data=make_status(
            self._player.playing, self._arbiter.volume, self._player.error)))


def main(args=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--backend', choices=('pulse', 'alsa'), default='pulse')
    ap.add_argument('--sink', default='',
                    help='PulseAudio のシンク名（省略時は既定。実機は '
                         'alsa_output.platform-bcm2835_audio.stereo-fallback）')
    ap.add_argument('--card', default='0', help='ALSA のカード番号')
    ap.add_argument('--control', default='Headphone',
                    help='ALSA のコントロール名（実機の amixer -c 0 scontents の名前）')
    ap.add_argument('--wav-dir', required=True)
    ap.add_argument('--udp-port', type=int, default=8767,
                    help='腕・昇降機の音を受ける UDP のポート（0 で無効）')
    ns, ros_args = ap.parse_known_args(args)
    rclpy.init(args=ros_args)
    player = Player(ns.backend, ns.sink or None, ns.card, ns.control, ns.wav_dir)
    node = SpeakerPlayer(player, wav_dir=ns.wav_dir, udp_port=ns.udp_port)
    player.start()
    udp_state = '無効'
    if ns.udp_port != 0:
        # 腕・昇降機の口が開けなくても、th の音（/speaker/cue）は鳴らし続ける
        # （報知は安全装置ではない。口 1 つの失敗で再生全体を止めない）。
        try:
            node.udp_server.start()
            udp_state = str(node.udp_server.port)
        except OSError as e:
            udp_state = f'開けない({e})'
            node.get_logger().error(
                f'UDP {ns.udp_port} を開けない。腕・昇降機の音は鳴らない: {e}')
    node.get_logger().info(
        f'speaker_player 起動: backend={ns.backend} wav_dir={ns.wav_dir} '
        f'udp_port={udp_state}')

    def _sig(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, _sig)
    try:
        rclpy.spin(node)
    except (KeyboardInterrupt, ExternalShutdownException):
        # SIGINT では spin が ExternalShutdownException を投げることがある
        # （実機で確認。rclpy 側は既に shutdown 済みなので下の ok() が弾く）。
        pass
    finally:
        node.udp_server.stop()
        player.stop()
        node.destroy_node()
        # SIGINT では rclpy 側のハンドラが先に shutdown している。
        # 二重に呼ぶと RCLError（rcl_shutdown already called）になるので、
        # context が生きているときだけ shutdown する。
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == '__main__':
    main()
