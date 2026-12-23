"""speaker_announce_core.py — 機体スピーカーの報知判定の純粋コア（Spec-safety.md §11）。

rclpy を import しない（`th_testing` から直接 pytest できる。follow_planner_core と
同じ二層）。`decide_cue()` が「いま鳴らすもの」を返す。音量・入切・試し鳴らし・
周期配信・途絶検出はノード側（speaker_announcer.py）が持つ。
"""

# 鳴らすものの集合（ラズパイ側と JSON の文字列で合意する）。
CUE_NONE = "none"
CUE_DRIVE = "drive"
CUE_MANUAL = "manual"
CUE_BLOCKED = "blocked"
CUE_WARNING = "warning"
CUES = frozenset({CUE_NONE, CUE_DRIVE, CUE_MANUAL, CUE_BLOCKED, CUE_WARNING})

# Spec-safety.md §11 の表の転記。「自律で走っている間」に鳴る (mode, state)。
# 写し間違いを防ぐため、FSM 側の定義との対応をコメントに残す:
# PANEL_NAV/HOME_NAV/SUMMON の NAV は attributes.yaml の run_state、
# ALIGN は state_core.is_driving の _DRIVING_EXTRA_STATES、
# PREP/RETURN は同じく extra、REPLAY/RUN は run_state、
# CALIB の S2（実行・実測）/S4（検証）はウィザードの走行ステップ
# （S1 案内・S3 確認は走らない。LIST は一覧）。
DRIVE_STATES = frozenset({
    ("PANEL_NAV", "NAV"),
    ("PANEL_NAV", "ALIGN"),
    ("HOME_NAV", "NAV"),
    ("SUMMON", "NAV"),
    ("SUMMON", "ALIGN"),
    ("PREP", "RETURN"),
    ("REPLAY", "RUN"),
    ("CALIB", "S2"),
    ("CALIB", "S4"),
    # §2.1 の自律系の走行（2026-10-14 の spec 改定で追加）。
    ("FOLLOW", "RUN"),
    ("TEACH_FOLLOW", "REC"),
    # 自律測定（8-g。Spec-safety §11。試験場内 Nav2 で走る自律系）。
    ("AUTO_MEASURE", "NAV"),
    ("AUTO_MEASURE", "ALIGN"),
    ("AUTO_MEASURE", "ADJUST"),
})

# run_state（attributes.yaml）を持つが §11 の表に無く鳴らさないもの。
# test_speaker_announce_core が attributes.yaml と突き合わせて縛る。
NON_DRIVE_RUN_STATES = frozenset({
    # 地図作成中の連れ回し（走行ではない。is_driving も PREP は RETURN だけ）。
    ("PREP", "MAPPING"),
})

# 手動で走行している間も鳴らす（Spec-safety.md §11。
# 2026-11-30 D116 で追加、D119 で自律の走行のメロディと別の曲になった）。
# 判定は「機体が実際に動いている」ときだけ（止まったら鳴らない。
# 入切 `manual_chime_enabled`（既定 ON。S-50）はノードが持つ）。
# 手動系すべて（手動走行・教示（手動）・試験準備や試験（当日）のジョグ など）が
# 対象。手動走行・教示（手動）の走行状態（DRIVE_STATES の外）＋ジョグ介入中
# （SystemState.jog_active。MANUAL/PAUSE など自律の走行状態でない所でジョグして
# いる間も）。ジョグの有無はノードが SystemState から取る。
MANUAL_DRIVE_STATES = frozenset({
    ("MANUAL", "RUN"),
    ("TEACH_MANUAL", "REC"),
})

# 「実際に動いている」のしきい値。指令ではなくオドメトリ（ホイールの実速度。
# esp32_bridge が出す /odom の twist）で見る。止まっているとき（スティックを
# 離している・非常停止・手押し）に鳴らないようにする。指令ベースの
# approach_warning_moving（obstacle_limiter の muxed 指令）とは別に、実速度で見る。
MOVING_LINEAR_EPS_MPS = 0.02
MOVING_ANGULAR_EPS_RADPS = 0.05


def is_actually_moving(linear_mps: float, angular_rps: float) -> bool:
    return (abs(linear_mps) >= MOVING_LINEAR_EPS_MPS
            or abs(angular_rps) >= MOVING_ANGULAR_EPS_RADPS)

# 塞がれ待ちの状態名。PANEL_NAV/SUMMON/HOME_NAV が持つ（state_core.MODE_STATES）。
# モードを列挙せず状態名で見るので、BLOCKED を持つモードが増えても拾われる。
BLOCKED_STATE = "BLOCKED"


def warning_audible(approach_warning: bool, approach_warning_moving: bool) -> bool:
    """警告音を鳴らす元の信号。機体が動いている間の接近警告だけ（Spec-safety §11）。

    止まっているときの接近警告（周囲の障害物。approach_warning だけ立つ）は画面だけで、
    音は鳴らさない。
    """
    return bool(approach_warning and approach_warning_moving)


def decide_cue(mode, state, approach_warning: bool, *,
               moving: bool = False, jog_active: bool = False,
               manual_chime_enabled: bool = True) -> str:
    """「いま鳴らすもの」を返す。優先は warning > blocked > drive > manual（§11）。

    mode/state が未受信（None）や未知の組合せのときは "none"
   （分からないものは鳴らさない。安全側＝沈黙）。

    moving（実際に動いているか）はオドメトリの実速度からノードが渡す。
    手動のメロディ（D119）は、入切が ON で実際に動いている間だけ鳴る。

    BLOCKED の解除は音の判定だけ /odom の実速度でも外す（D119）:
    /system/state がまだ BLOCKED でも実際に動き出していれば走行の音にする。
    走行・安全の判定は変えない（報知は安全装置ではない）。
    """
    if approach_warning:
        return CUE_WARNING
    if state == BLOCKED_STATE:
        # 塞がれて待っている間は注意の音。実際に動き出したら走行の音に切る
        # （障害物をどかして走り出しても注意の音のまま走らない。音だけの判定）。
        return CUE_DRIVE if moving else CUE_BLOCKED
    if mode is not None and state is not None and (mode, state) in DRIVE_STATES:
        return CUE_DRIVE
    if (manual_chime_enabled and moving and mode is not None
            and ((mode, state) in MANUAL_DRIVE_STATES or jog_active)):
        return CUE_MANUAL
    return CUE_NONE


# 起動完了の音（Spec-safety §11。最下位の音）。完了から鳴らし続けてよい秒数。
# ラズパイ側は /speaker/cue の boot が立ち上がったときに 1 回だけ鳴らすので、
# この秒数は「途中で取りこぼしても追いつける猶予」を表す（再生の長さではない）。
BOOT_ACTIVE_S = 10.0
MODE_INIT = "INIT"
MODE_IDLE = "IDLE"


class BootAnnounce:
    """起動完了（INIT から最初に IDLE になった瞬間）を捉える。時刻は引数。

    - INIT を見たら構える。構えているときに最初に IDLE になったら起動完了
      （途中に ESTOP・CARRY などを挟んでもよい）。完了したら構えを解く。
    - 一度も INIT を見ていなければ鳴らさない（報知のノードだけが起動し直した）。
    - active(now) は起動完了から BOOT_ACTIVE_S 秒の間だけ True。
    - 制御系が起動し直して INIT に戻ったら、完了を取り消し、また IDLE で 1 回。
    """

    def __init__(self):
        self._armed = False
        self._done_at = None

    def on_state(self, mode, now: float) -> None:
        if mode == MODE_INIT:
            self._armed = True
            self._done_at = None
        elif mode == MODE_IDLE and self._armed:
            self._armed = False
            self._done_at = now

    def active(self, now: float) -> bool:
        if self._done_at is None:
            return False
        return 0.0 <= now - self._done_at < BOOT_ACTIVE_S


# 障害物で減速している間の音（Spec-safety §11。#50）。LimiterStatus.slowing を
# そのまま使わず、細かい入れ替わりで音が切り替わらないよう保ちを持たせる。
SLOWING_ON_HOLD_S = 0.3    # true がこの秒数続いたら true にする
SLOWING_OFF_HOLD_S = 1.0   # false がこの秒数続いたら false に戻す
SLOWING_STALE_S = 1.0      # LimiterStatus がこの秒数以上来なければ false（構えも捨てる）
_EPS = 1e-9                # 時刻の引き算の丸め誤差（3.3 - 3.0 が 0.2999… になる）


class SlowingDebounce:
    """LimiterStatus.slowing に保ちを持たせた出力。時刻は引数。

    - 出力が false のとき、入力が SLOWING_ON_HOLD_S 続けて true なら true にする。
    - 出力が true のとき、入力が SLOWING_OFF_HOLD_S 続けて false なら false にする。
    - 受信が SLOWING_STALE_S 以上途絶えたら出力 false・入力も false に戻す
      （構えを捨てる。戻ったら入力が続いた時間を最初から数える）。
    """

    def __init__(self):
        self._out = False
        self._raw = False
        self._raw_since = None
        self._last_rx = None

    def _stale(self, now: float) -> bool:
        return self._last_rx is None or now - self._last_rx >= SLOWING_STALE_S - _EPS

    def _reset(self) -> None:
        self._out = False
        self._raw = False
        self._raw_since = None

    def _settle(self, now: float) -> None:
        if self._raw_since is None:
            return
        held = now - self._raw_since
        if not self._out and self._raw and held >= SLOWING_ON_HOLD_S - _EPS:
            self._out = True
        elif self._out and not self._raw and held >= SLOWING_OFF_HOLD_S - _EPS:
            self._out = False

    def update(self, slowing: bool, now: float) -> None:
        if self._stale(now):
            self._reset()
        slowing = bool(slowing)
        if self._raw_since is None or slowing != self._raw:
            self._raw = slowing
            self._raw_since = now
        self._last_rx = now
        self._settle(now)

    def active(self, now: float) -> bool:
        if self._stale(now):
            self._reset()
            return False
        self._settle(now)
        return self._out
