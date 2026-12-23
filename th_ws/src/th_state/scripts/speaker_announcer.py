#!/usr/bin/env python3
"""speaker_announcer.py — 機体スピーカーの報知判定ノード（Spec-safety.md §11）。

`/system/state`（モード・状態）と `/safety/limiter_status` の `approach_warning`
から「いま鳴らすもの」を決め、ラズパイ側の再生へ `std_msgs/String` の JSON で
周期配信する（ラズパイには th_system_msgs が無い前提。rpi_speaker_play.py 参照）。
判定は speaker_announce_core が持つ（純粋・ROS 非依存）。

トピック:
  購読 `/system/state`（発行側と同じ transient_local・reliable）
  購読 `/safety/limiter_status`（発行側と同じ best_effort。reliable にすると
    QoS 不一致で届かない）
  発行 `/speaker/cue`（transient_local・reliable・depth 1。周期 0.5 秒＝生存確認。
    入力が変わって判定が変わったときはタイマを待たずにその場で送る（D119））
    {"cue": "none"|"drive"|"manual"|"blocked"|"warning", "enabled": bool,
     "volume": 0〜100, "test": bool（試し鳴らし要求。1 回だけ true）,
     "rpi_ok": bool（再生側の応答があるか）,
     "boot": bool（起動完了から 10 秒の間 true。INIT→IDLE。#35。cue の種類は
     増やさない。古い再生側は知らない欄を読まないだけ）,
     "slowing": bool（障害物で減速している間 true。#50。cue が drive・manual の
     ときだけ。cue の種類は増やさない＝古い再生側は普通のメロディを鳴らし続ける）}
  購読 `/speaker/status`（transient_local・reliable・depth 1。再生側の状態）
    {"cue": str, "volume": int, "error": str}

パラメータ（registry 由来の生成 yaml から渡す。R2）:
  speaker_enabled（bool）・speaker_volume（int 0〜100）・
  manual_chime_enabled（bool。手動でも鳴らす。既定 ON。D116）
WebUI（S-50）から実行中に set_parameters で変えられる。変えた値は
`/root/th_data/speaker/settings.json` に残し、再起動後に読み戻す
（生成 yaml の値よりファイルが勝つ）。

購読 `/odom`（nav_msgs/Odometry。esp32_bridge の実速度。指令ではなく実際に
動いているかで手動のメロディを出す。途絶したら鳴らさない）。

報知は安全装置ではない。再生側の応答が無くても走行は止めない
（ログと cue の rpi_ok で分かるようにするだけ）。
"""
import json
import os
import time

import rclpy
from rclpy.node import Node
from rclpy.parameter import Parameter
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from std_msgs.msg import String

from nav_msgs.msg import Odometry
from th_system_msgs.msg import LimiterStatus, SystemState

from th_state.speaker_announce_core import (CUE_DRIVE, CUE_MANUAL, CUE_NONE,
                                            BootAnnounce, SlowingDebounce,
                                            decide_cue, is_actually_moving,
                                            warning_audible)

# 周期配信の間隔（生存確認。R2）。D119: 入力が変わって判定が変わったときは
# コールバックからすぐ送るので、タイマ待ちで音が遅れることはない。
PUBLISH_PERIOD_S = 0.5
# オドメトリがこの秒数来なければ「止まっている」として扱う（手動のメロディを
# 鳴らさない。分からないものは鳴らさない）。/odom は車輪の速度（約 10 Hz）。
ODOM_TIMEOUT_S = 0.5
# 再生側の状態がこの秒数届かなければ「スピーカー応答なし」。
STATUS_TIMEOUT_S = 5.0
# 「応答なし」のログはこの秒数ごとに 1 回（うるさくしない）。
NO_REPLY_LOG_PERIOD_S = 30.0
SETTINGS_NAME = 'settings.json'


class SpeakerAnnouncer(Node):

    def __init__(self, **kwargs):
        super().__init__('speaker_announcer', **kwargs)
        # R2: 調整値は既定値なしで宣言し、registry 由来の生成 yaml から必ず渡す
        self.declare_parameter('speaker_enabled', Parameter.Type.BOOL)
        self.declare_parameter('speaker_volume', Parameter.Type.INTEGER)
        # 手動でも鳴らす（D116）。既定 ON。変えた値は settings.json に残る。
        self.declare_parameter('manual_chime_enabled', Parameter.Type.BOOL)
        # 試し鳴らしの要求（S-50 のボタンが true を書く。送ったらノードが戻す）
        self.declare_parameter('test_chime', False)
        # 置き場は調整値ではないので既定値を持つ（fault_recorder と同じ形）
        self.declare_parameter('speaker_settings_dir', '/root/th_data/speaker')
        # 実際に動いているかを見るオドメトリ。配線設定のため既定値を持つ
        # （routes_dir と同じ考え方。調整値ではない）。
        self.declare_parameter('speaker_odom_topic', '/odom')

        self._settings_path = os.path.join(
            str(self.get_parameter('speaker_settings_dir').value), SETTINGS_NAME)
        self._apply_saved_settings()

        self._mode = None
        self._state = None
        self._jog_active = False
        self._approach_warning = False
        # 最後に受けた /odom の twist と受信時刻（「実際に動いているか」用）。
        self._odom_twist = (0.0, 0.0)
        self._odom_wall = 0.0
        self._last_status_wall = 0.0
        self._test_pending = False
        self._last_no_reply_log = 0.0
        self._reply_logged = False
        self._write_warned = False
        # D119: 最後に送った /speaker/cue の JSON。コールバックからの即時送信は
        # 実際に変わったときだけ送る（/odom が 10 Hz 来るので無条件に送るとうるさい）。
        self._last_payload = None
        # 起動完了の音（#35）。/system/state の INIT→IDLE を見る。
        self._boot = BootAnnounce()
        # 障害物で減速している間の音（#50）。LimiterStatus.slowing に保ちを持たせる。
        self._slowing = SlowingDebounce()

        self.add_on_set_parameters_callback(self._on_set_params)

        state_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                               durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                               history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(SystemState, '/system/state', self._on_state, state_qos)
        limiter_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.BEST_EFFORT,
                                 history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(LimiterStatus, '/safety/limiter_status',
                                 self._on_limiter, limiter_qos)
        status_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                                durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(String, '/speaker/status', self._on_status, status_qos)
        # /odom は esp32_bridge が RELIABLE・depth 10 で出す（Qos 10）。
        odom_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                              history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(Odometry, self.get_parameter('speaker_odom_topic').value,
                                 self._on_odom, odom_qos)
        cue_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                             durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                             history=QoSHistoryPolicy.KEEP_LAST)
        self._pub = self.create_publisher(String, '/speaker/cue', cue_qos)
        self.create_timer(PUBLISH_PERIOD_S, self._on_timer)
        self.get_logger().info(
            f'speaker_announcer 起動: enabled={self._enabled()} '
            f'volume={self._volume()} manual_chime={self._manual_chime()} '
            f'settings={self._settings_path}')

    # -- パラメータ ------------------------------------------------------
    def _enabled(self) -> bool:
        return bool(self.get_parameter('speaker_enabled').value)

    def _volume(self) -> int:
        return int(self.get_parameter('speaker_volume').value)

    def _manual_chime(self) -> bool:
        return bool(self.get_parameter('manual_chime_enabled').value)

    def _moving(self) -> bool:
        if self._odom_wall <= 0.0:
            return False
        if time.time() - self._odom_wall > ODOM_TIMEOUT_S:
            return False
        linear, angular = self._odom_twist
        return is_actually_moving(linear, angular)

    def _on_set_params(self, params):
        from rcl_interfaces.msg import SetParametersResult
        ok = True
        for p in params:
            if p.name == 'speaker_enabled':
                if p.type_ != Parameter.Type.BOOL:
                    ok = False
            elif p.name == 'speaker_volume':
                if (p.type_ != Parameter.Type.INTEGER or isinstance(p.value, bool)
                        or not 0 <= p.value <= 100):
                    ok = False
            elif p.name == 'test_chime':
                if p.type_ != Parameter.Type.BOOL:
                    ok = False
            elif p.name == 'manual_chime_enabled':
                if p.type_ != Parameter.Type.BOOL:
                    ok = False
        result = SetParametersResult(successful=ok)
        if ok:
            names = {p.name for p in params}
            if 'test_chime' in names:
                self._test_pending = bool(
                    next(p.value for p in params if p.name == 'test_chime'))
            if {'speaker_enabled', 'speaker_volume', 'manual_chime_enabled'} & names:
                # on_set コールバックは値の適用前に走るため、get_parameter では
                # 古い値しか読めない。params の新値と現値から保存する値を決める。
                enabled = self._enabled()
                volume = self._volume()
                manual_chime = self._manual_chime()
                for p in params:
                    if p.name == 'speaker_enabled':
                        enabled = bool(p.value)
                    elif p.name == 'speaker_volume':
                        volume = int(p.value)
                    elif p.name == 'manual_chime_enabled':
                        manual_chime = bool(p.value)
                self._save_settings(enabled, volume, manual_chime)
        return result

    # -- 永続化 ----------------------------------------------------------
    def _apply_saved_settings(self) -> None:
        try:
            with open(self._settings_path, encoding='utf-8') as f:
                saved = json.load(f)
        except (OSError, ValueError):
            return
        req = []
        if isinstance(saved.get('enabled'), bool):
            req.append(Parameter('speaker_enabled', Parameter.Type.BOOL,
                                 saved['enabled']))
        vol = saved.get('volume')
        if isinstance(vol, int) and not isinstance(vol, bool) and 0 <= vol <= 100:
            req.append(Parameter('speaker_volume', Parameter.Type.INTEGER, vol))
        if isinstance(saved.get('manual_chime'), bool):
            req.append(Parameter('manual_chime_enabled', Parameter.Type.BOOL,
                                 saved['manual_chime']))
        if req:
            self.set_parameters(req)

    def _save_settings(self, enabled: bool, volume: int, manual_chime: bool) -> None:
        try:
            os.makedirs(os.path.dirname(self._settings_path), exist_ok=True)
            with open(self._settings_path, 'w', encoding='utf-8') as f:
                json.dump({'enabled': enabled, 'volume': volume,
                           'manual_chime': manual_chime}, f)
        except OSError as e:
            if not self._write_warned:
                self._write_warned = True
                self.get_logger().warn(f'スピーカー設定を保存できない: {e}')

    # -- 購読 ------------------------------------------------------------
    def _on_state(self, msg: SystemState) -> None:
        self._mode = msg.mode
        self._state = msg.state
        self._boot.on_state(msg.mode, time.time())
        # 手動のメロディ（ジョグ介入中）の材料。run_state でない所の手動
        # （試験準備・試験のジョグなど）もこれで拾う。
        self._jog_active = bool(getattr(msg, 'jog_active', False))
        self._publish_now()

    def _on_odom(self, msg) -> None:
        twist = msg.twist.twist
        self._odom_twist = (float(twist.linear.x), float(twist.angular.z))
        self._odom_wall = time.time()
        # 実際に動き出した／止まった瞬間に音を切り替える（D119。
        # BLOCKED の注意の音を「実際に動き出したこと」でも外す）。
        self._publish_now()

    def _on_limiter(self, msg: LimiterStatus) -> None:
        # 警告音は機体が動いている間だけ（Spec-safety §11。止まっているときは画面だけ）
        self._approach_warning = warning_audible(
            msg.approach_warning, msg.approach_warning_moving)
        # 古い機体で欄が無いときは false（落ちない）
        self._slowing.update(bool(getattr(msg, 'slowing', False)), time.time())
        self._publish_now()

    def _on_status(self, msg: String) -> None:
        self._last_status_wall = time.time()
        if not self._reply_logged:
            self._reply_logged = True
            self.get_logger().info('スピーカー応答あり')
        self._publish_now()

    # -- 周期配信 --------------------------------------------------------
    def _on_timer(self) -> None:
        # 生存確認として無条件に送る（再生側は 1 秒の途絶で止める）。
        self._publish_now(force=True)

    def _publish_now(self, force: bool = False) -> None:
        """いまの入力で判定して /speaker/cue を送る。

        force=False のときは、前回送った JSON と同じなら送らない
        （コールバックからの即時送信の spam 防止。タイマの生存確認は force）。
        """
        now = time.time()
        rpi_ok = (self._last_status_wall > 0.0
                  and now - self._last_status_wall < STATUS_TIMEOUT_S)
        if not rpi_ok and now - self._last_no_reply_log >= NO_REPLY_LOG_PERIOD_S:
            self._last_no_reply_log = now
            # 報知は安全装置ではない。走行は止めない（Spec-safety §11）。
            self.get_logger().warn('スピーカー応答なし（走行は止めない）')
        cue = decide_cue(self._mode, self._state, self._approach_warning,
                         moving=self._moving(), jog_active=self._jog_active,
                         manual_chime_enabled=self._manual_chime())
        if not self._enabled():
            cue = CUE_NONE
        # 減速中の音（#50）。cue は変えず、走行・手動のときだけ true
        slowing = bool(cue in (CUE_DRIVE, CUE_MANUAL) and self._slowing.active(now))
        test = self._test_pending
        self._test_pending = False
        if test:
            self.set_parameters([Parameter('test_chime', Parameter.Type.BOOL, False)])
        payload = json.dumps({
            'cue': cue, 'enabled': self._enabled(), 'volume': self._volume(),
            'manual_chime': self._manual_chime(),
            'test': test, 'rpi_ok': rpi_ok,
            'boot': bool(self._enabled() and self._boot.active(now)),
            'slowing': slowing,
        })
        if force or payload != self._last_payload:
            self._last_payload = payload
            self._pub.publish(String(data=payload))


def main(args=None):
    rclpy.init(args=args)
    node = SpeakerAnnouncer()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
