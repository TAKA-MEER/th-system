#!/usr/bin/env python3
"""rpi_speaker_logic.py — ラズパイ側の再生判定の純粋ロジック（Spec-safety.md §11）。

rclpy を import しない（ホストの素の pytest で試験する。PC 側の
speaker_announce_core と同じ二層）。ROS に触る部分は rpi_speaker_play.py が持つ。

受信する cue JSON（/speaker/cue。PC の speaker_announcer が出す）:
  {"cue": "none"|"drive"|"manual"|"blocked"|"warning", "enabled": bool,
   "volume": 0〜100, "test": bool, "boot": bool（起動完了から 10 秒の間 true。#35）,
   "slowing": bool（障害物で減速している間 true。#50。欄が無い・bool でなければ false）,
   "rpi_ok": str/bool（読まない）}

出す status JSON（/speaker/status。1 Hz）:
  {"cue": 再生中の cue（止まっていたら "none"）, "volume": int, "error": str}
  cue には腕（arm）・昇降機（lift）の音も入る（UDP から鳴らしたとき）。

腕・昇降機の音の口（UDP 8767。Spec-safety §11・F-68。JSON の形は
DetailedDesign-names.md §6.2 末尾「腕・昇降機の音の口」が正）:
  送り手 → ラズパイ: {"src": "arm"|"lift", "on": bool, "seq": int}
  ラズパイ → 送り手: {"src": 同上, "seq": 受けた seq, "playing": bool,
                     "cue": いま鳴らしている音,
                     "reason": ""|"muted"|"preempted"|"no_audio"}
PC の /speaker/cue の cue 集合には arm/lift を足さない（出す側は PC の
speaker_announcer のまま）。arm/lift が来るのは status と UDP の返事だけ。
"""
import json
import threading

CUE_NONE = "none"
CUE_DRIVE = "drive"
CUE_MANUAL = "manual"
CUE_BLOCKED = "blocked"
CUE_WARNING = "warning"
CUE_ARM = "arm"
CUE_LIFT = "lift"
# PC の /speaker/cue が運ぶ cue（speaker_announcer が出す側。arm/lift は足さない）。
PC_CUES = frozenset({CUE_NONE, CUE_DRIVE, CUE_MANUAL, CUE_BLOCKED, CUE_WARNING})
# 再生中にあり得る cue 全部（/speaker/status と UDP の返事用）。
CUES = PC_CUES | {CUE_ARM, CUE_LIFT}

# cue → wav ファイル名（wav 自体は make_speaker_chimes.py が作る）。
CUE_WAVS = {CUE_DRIVE: "drive.wav", CUE_MANUAL: "manual.wav",
            CUE_BLOCKED: "blocked.wav", CUE_WARNING: "warning.wav",
            CUE_ARM: "arm.wav", CUE_LIFT: "lift.wav"}

# 障害物で減速している間の音（#50）。cue が drive・manual のときだけ、同じ曲が
# 低く・ゆっくりになった wav を鳴らす。その wav が無ければ普通の曲を鳴らす
# （音源だけ入れ忘れても黙らない。error も立てない）。cue の名前は変えない
# （/speaker/status と UDP の返事の cue は drive／manual のまま）。
SLOW_WAVS = {CUE_DRIVE: "drive_slow.wav", CUE_MANUAL: "manual_slow.wav"}

# 起動完了の音（#35。最下位。cue の種類ではなく JSON の boot 欄で運ぶ）。
BOOT_WAV = "boot.wav"

# 配信がこの秒数途絶えたら止める（PC 側は 2 Hz で出す）。
STALE_S = 1.0

# UDP の送り手（腕・昇降機の ESP32）。最後の on:true からこの秒数届かなければ止める。
UDP_SRCS = frozenset({CUE_ARM, CUE_LIFT})
UDP_STALE_S = 0.5

# /speaker/cue を一度も受けていないときの音量と入切（Spec-safety §11）。
DEFAULT_VOLUME = 60
DEFAULT_ENABLED = True

# 同時に鳴らすのは 1 つ。優先は接近警告 → 腕 → 昇降機 → 塞がれ待ち →
# 走行・手動（Spec-safety §11 の「同時に鳴らすのは 1 つ」の行）。
PRIORITY = (CUE_WARNING, CUE_ARM, CUE_LIFT, CUE_BLOCKED, CUE_DRIVE, CUE_MANUAL)

# UDP の返事の reason（DetailedDesign-names.md §6.2 末尾）。
REASON_MUTED = 'muted'        # S-50 で切られている（enabled=false）
REASON_PREEMPTED = 'preempted'  # 優先の高い音を鳴らしている
REASON_NO_AUDIO = 'no_audio'    # wav が無い・再生できない
REASONS = frozenset({'', REASON_MUTED, REASON_PREEMPTED, REASON_NO_AUDIO})


def parse_cue(data: str):
    """cue JSON を辞書に直す。壊れていたら None（止める側に倒す）。"""
    try:
        obj = json.loads(data)
    except ValueError:
        return None
    if not isinstance(obj, dict):
        return None
    cue = obj.get('cue')
    if cue not in PC_CUES:
        return None
    volume = obj.get('volume')
    if not isinstance(volume, int) or isinstance(volume, bool):
        return None
    return {'cue': cue, 'enabled': obj.get('enabled') is True,
            'volume': min(100, max(0, volume)),
            'test': obj.get('test') is True,
            'boot': obj.get('boot') is True,
            'slowing': obj.get('slowing') is True}


def resolve_playback(cue_msg, last_recv_age_s):
    """いま鳴らすべき wav のキー（"drive" 等）を返す。止めるときは None。

    cue_msg: parse_cue の結果（None＝壊れた受信・未受信と同じ扱い）。
    last_recv_age_s: 最後の受信からの経過秒（None＝一度も受信なし）。
    切り替えは即時。none・無効・配信途絶で停止。
    """
    if cue_msg is None:
        return None
    if last_recv_age_s is None or last_recv_age_s >= STALE_S:
        return None
    if not cue_msg['enabled']:
        return None
    if cue_msg['cue'] == CUE_NONE:
        return None
    return cue_msg['cue']


def parse_udp_request(data):
    """UDP の受信 JSON（{"src", "on", "seq"}）を辞書に直す。壊れていたら None。

    src が arm/lift 以外・on が bool でない・seq が int でない
    （bool は int のサブクラスなので弾く）ものは捨てる。
    """
    try:
        obj = json.loads(data)
    except (ValueError, TypeError):
        return None
    if not isinstance(obj, dict):
        return None
    if obj.get('src') not in UDP_SRCS:
        return None
    if not isinstance(obj.get('on'), bool):
        return None
    seq = obj.get('seq')
    if not isinstance(seq, int) or isinstance(seq, bool):
        return None
    return {'src': obj['src'], 'on': obj['on'], 'seq': seq}


def make_udp_reply(src, seq, playing, cue, reason) -> str:
    """UDP の返事 JSON を作る（形は DetailedDesign-names.md §6.2 末尾のとおり）。"""
    return json.dumps({'src': src, 'seq': seq, 'playing': bool(playing),
                       'cue': cue or CUE_NONE, 'reason': reason})


class PlaybackArbiter:
    """PC の cue と UDP（腕・昇降機）を合わせて、いま鳴らす音を決める状態。

    - PC の cue の途絶（既存の 1 秒）は PC の cue だけに効く。arm/lift は止めない。
    - 音量と入切は /speaker/cue で最後に受けた値（途絶しても最後の値を使う）。
      一度も受けていなければ入・音量 60。
    - UDP は送り手ごと: 最後の on:true から UDP_STALE_S（0.5 秒）で切れ、
      on:false で即座に切れる。
    - enabled=false なら arm/lift も鳴らさない（返事の reason は muted）。
    """

    def __init__(self):
        self._pc_msg = None
        self._pc_at = None
        self._udp = {src: {'on': False, 'last_on': None} for src in UDP_SRCS}
        # 起動完了の音（#35）。ROS のスレッドと UDP のスレッドの両方から
        # boot_due が呼ばれるので、構えの確認と解除を 1 つの錠で守る。
        self._boot_lock = threading.Lock()
        self._boot_prev = False      # 最後に受けた boot（立ち上がりを見る）
        self._boot_pending = False   # 「1 回鳴らしたい」

    @property
    def volume(self):
        if self._pc_msg is None:
            return DEFAULT_VOLUME
        return self._pc_msg['volume']

    @property
    def enabled(self):
        if self._pc_msg is None:
            return DEFAULT_ENABLED
        return self._pc_msg['enabled']

    def feed_pc(self, parsed, now: float):
        """parse_cue の結果を取り込む（None＝壊れた受信。最後の値は保つ）。"""
        if parsed is None:
            return
        self._pc_msg = parsed
        self._pc_at = now
        with self._boot_lock:
            boot = parsed.get('boot') is True
            if boot and not self._boot_prev:
                self._boot_pending = True   # 立ち上がり（最初の受信が True でも）
            elif not boot:
                self._boot_pending = False  # 諦める。次の True でまた立てる
            self._boot_prev = boot

    def boot_due(self, now: float) -> bool:
        """起動完了の音を、いま鳴らし始めてよいか。True を返したら「鳴らした」にする。

        鳴らしたいが立っていて、ほかに鳴らす音（resolve）が無く、enabled で、
        最後に受けた boot が True で、PC の配信が途絶えていないときだけ True。
        ほかの音があれば待つ（立てたまま）。一度 True を返したら、boot が
        True のまま受信が続いても、いったん False を見るまで返さない。
        """
        with self._boot_lock:
            if not self._boot_pending:
                return False
            if not self._boot_prev or not self.enabled:
                return False
            if self._pc_at is None or now - self._pc_at >= STALE_S:
                return False
            if self.resolve(now) is not None:
                return False
            self._boot_pending = False
            return True

    def slowing_for(self, chosen) -> bool:
        """いま鳴らす音 chosen を減速中の音（低く・ゆっくり）にするか。

        PC の cue が drive・manual で slowing が立っているときだけ。腕・昇降機・
        塞がれ待ち・警告は slowing で変わらない。resolve の結果を使うので、
        優先で負けた・途絶・無効のときは False。
        """
        if chosen not in SLOW_WAVS or self._pc_msg is None:
            return False
        return self._pc_msg.get('slowing') is True

    def feed_udp(self, req, now: float):
        """parse_udp_request の結果を取り込む（None は捨てる）。"""
        if req is None:
            return
        st = self._udp[req['src']]
        if req['on']:
            st['on'] = True
            st['last_on'] = now
        else:
            st['on'] = False

    def udp_active(self, src, now: float) -> bool:
        st = self._udp[src]
        if not st['on'] or st['last_on'] is None:
            return False
        return now - st['last_on'] < UDP_STALE_S

    def resolve(self, now: float):
        """いま鳴らすべき cue を返す（止めるときは None）。優先は PRIORITY の順。"""
        if not self.enabled:
            return None
        candidates = set()
        pc_age = None if self._pc_at is None else now - self._pc_at
        pc_cue = resolve_playback(self._pc_msg, pc_age)
        if pc_cue is not None:
            candidates.add(pc_cue)
        for src in UDP_SRCS:
            if self.udp_active(src, now):
                candidates.add(src)
        for cue in PRIORITY:
            if cue in candidates:
                return cue
        return None

    def make_reply(self, src, seq, now: float, available_cues=None) -> str:
        """送り手 src への返事 JSON を作る。

        available_cues: 鳴らせる wav がある cue の集合（None＝全部あるものとして扱う）。
        playing は「いまその音を鳴らすことになっているか」で返す
        （Player への set_want の直後に返しても食い違わないよう、
        実際に鳴り始めたかどうかではなく意図で答える）。
        """
        chosen = self.resolve(now)
        active = self.udp_active(src, now)
        playing = False
        reason = ''
        if active and not self.enabled:
            reason = REASON_MUTED
        elif active and chosen is not None and chosen != src:
            reason = REASON_PREEMPTED
        elif active and chosen == src:
            if available_cues is not None and src not in available_cues:
                reason = REASON_NO_AUDIO
            else:
                playing = True
        # active でないとき（on:false・途絶）は reason "" のまま（鳴らさないだけ）。
        if playing:
            cue_out = src
        elif chosen is not None and chosen != src:
            cue_out = chosen
        else:
            cue_out = CUE_NONE
        return make_udp_reply(src, seq, playing, cue_out, reason)


def make_status(playing_cue_or_none, volume: int, error: str = '') -> str:
    """status JSON を作る。"""
    return json.dumps({'cue': playing_cue_or_none or CUE_NONE,
                       'volume': int(volume), 'error': error})


def parse_status(data: str):
    """status JSON を辞書に直す（PC 側・WebUI 側の表示用。壊れていたら None）。"""
    try:
        obj = json.loads(data)
    except ValueError:
        return None
    if not isinstance(obj, dict) or obj.get('cue') not in CUES:
        return None
    return obj
