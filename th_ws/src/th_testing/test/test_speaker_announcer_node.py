"""test_speaker_announcer_node.py — speaker_announcer を本物で起動して縛る
（Spec-safety §11）。

/system/state と /safety/limiter_status の代役を、実機の発行側と同じ QoS で
流し、/speaker/cue（std_msgs/String の JSON）の cue が変わることを見る。
パラメータを変えると配信の volume が変わり、ファイルに残ることも縛る。
rclpy 要＝ホスト除外（CLAUDE.md の除外一覧）。
"""

import json
import os
import tempfile
import time
import unittest

import pytest
import rclpy

import launch
import launch_ros.actions
import launch_testing
import launch_testing.actions

from rcl_interfaces.msg import Parameter, ParameterType, ParameterValue
from rcl_interfaces.srv import GetParameters, SetParameters
from rclpy.qos import (QoSDurabilityPolicy, QoSHistoryPolicy, QoSProfile,
                       QoSReliabilityPolicy)
from nav_msgs.msg import Odometry
from std_msgs.msg import String
from th_system_msgs.msg import LimiterStatus, SystemState

_DIR = tempfile.mkdtemp(prefix='speaker_test_')


@pytest.mark.launch_test
def generate_test_description():
    node = launch_ros.actions.Node(
        package='th_state', executable='speaker_announcer.py', name='speaker_announcer',
        parameters=[{'speaker_enabled': True, 'speaker_volume': 60,
                     'manual_chime_enabled': True,
                     'speaker_settings_dir': _DIR}],
        output='screen')
    return launch.LaunchDescription([
        node, launch_testing.actions.ReadyToTest(),
    ]), {'node': node}


_LATCH1 = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                     durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                     history=QoSHistoryPolicy.KEEP_LAST)
_STATE_QOS = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                        durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                        history=QoSHistoryPolicy.KEEP_LAST)
_BE1 = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.BEST_EFFORT,
                  history=QoSHistoryPolicy.KEEP_LAST)


class TestSpeakerAnnouncer(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        rclpy.init()
        cls.node = rclpy.create_node('test_speaker_announcer')
        cls.cues = []
        cls.node.create_subscription(String, '/speaker/cue', cls.cues.append, _LATCH1)
        cls.p_state = cls.node.create_publisher(SystemState, '/system/state', _STATE_QOS)
        cls.p_limiter = cls.node.create_publisher(LimiterStatus, '/safety/limiter_status', _BE1)
        cls.p_status = cls.node.create_publisher(String, '/speaker/status', _LATCH1)
        # /odom は esp32_bridge が RELIABLE で出す（ノードの購読も RELIABLE）。
        # BEST_EFFORT で出すと QoS 不一致で届かない。
        _ODOM_QOS = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                               history=QoSHistoryPolicy.KEEP_LAST)
        cls.p_odom = cls.node.create_publisher(Odometry, '/odom', _ODOM_QOS)
        cls.cli_set = cls.node.create_client(SetParameters, '/speaker_announcer/set_parameters')
        cls.cli_get = cls.node.create_client(GetParameters, '/speaker_announcer/get_parameters')
        assert cls.cli_set.wait_for_service(timeout_sec=30.0), 'speaker_announcer 未起動'
        assert cls.cli_get.wait_for_service(timeout_sec=30.0), 'speaker_announcer 未起動'
        end = time.time() + 20
        while time.time() < end and not cls.cues:
            rclpy.spin_once(cls.node, timeout_sec=0.1)
        assert cls.cues, '/speaker/cue が届かない'
        time.sleep(1.0)  # 購読側 discovery
        cls._send_state('IDLE', 'NONE', False)

    @classmethod
    def tearDownClass(cls):
        cls.node.destroy_node()
        rclpy.shutdown()

    @classmethod
    def _send_state(cls, mode, state, warning, moving=None, jog=False):
        msg = SystemState()
        msg.mode = mode
        msg.state = state
        msg.jog_active = jog
        cls.p_state.publish(msg)
        lim = LimiterStatus()
        lim.approach_warning = warning
        lim.approach_warning_moving = warning if moving is None else moving
        cls.p_limiter.publish(lim)

    @classmethod
    def _send_state_only(cls, mode, state, jog=False):
        """/system/state だけ送る（リミタ・odom・status は送らない）。

        test_37 の測定区間専用: 送信のきっかけを _on_state だけにして、
        即時送信が無いとスラッとしてタイマまで待つことになる形にする。
        """
        msg = SystemState()
        msg.mode = mode
        msg.state = state
        msg.jog_active = jog
        cls.p_state.publish(msg)

    @classmethod
    def _send_odom(cls, linear, angular=0.0):
        msg = Odometry()
        msg.twist.twist.linear.x = linear
        msg.twist.twist.angular.z = angular
        cls.p_odom.publish(msg)

    @classmethod
    def _last_cue(cls):
        end = time.time() + 10
        while time.time() < end:
            rclpy.spin_once(cls.node, timeout_sec=0.1)
            if cls.cues:
                try:
                    return json.loads(cls.cues[-1].data)
                except ValueError:
                    pass
        raise AssertionError('/speaker/cue の JSON が読めない')

    def _wait_cue(self, want, timeout=10.0):
        end = time.time() + timeout
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.1)
            if self.cues and json.loads(self.cues[-1].data).get('cue') == want:
                return json.loads(self.cues[-1].data)
        raise AssertionError(f'cue={want} にならない（最後: {self.cues[-1].data if self.cues else None}）')

    def _wait_cue_with_odom(self, want, linear, timeout=10.0):
        """オドメトリを出し続けながら cue を待つ（ノード側の途絶 0.5s を超えないため）。"""
        end = time.time() + timeout
        while time.time() < end:
            self._send_odom(linear)
            rclpy.spin_once(self.node, timeout_sec=0.1)
            if self.cues and json.loads(self.cues[-1].data).get('cue') == want:
                return json.loads(self.cues[-1].data)
        raise AssertionError(f'cue={want} にならない（最後: {self.cues[-1].data if self.cues else None}）')

    def _wait_for_any_cue(self, timeout=3.0):
        """次の cue が来るまで待つ（タイマ生存確認に合わせるための待ち。最大 ~0.5 秒）。"""
        end = time.time() + timeout
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.05)
            if self.cues:
                return self.cues[-1]
        raise AssertionError('cue が届かない')

    def _wait_cue_since(self, want, since, timeout=2.0):
        """since 以後に届いた cue のうち want に初めに変わった時刻を返す（D119 の 0.3 秒）。"""
        end = time.time() + timeout
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.05)
            for msg in self.cues:
                try:
                    obj = json.loads(msg.data)
                except ValueError:
                    continue
                if obj.get('cue') == want:
                    return time.time()
        raise AssertionError(f'cue={want} にならない（最後: {self.cues[-1].data if self.cues else None}）')

    def _set_param(self, name, ptype, value):
        req = SetParameters.Request()
        p = Parameter(name=name, value=ParameterValue(type=ptype))
        if ptype == ParameterType.PARAMETER_BOOL:
            p.value.bool_value = value
        else:
            p.value.integer_value = value
        req.parameters = [p]
        fut = self.cli_set.call_async(req)
        end = time.time() + 10
        while time.time() < end and not fut.done():
            rclpy.spin_once(self.node, timeout_sec=0.1)
        assert fut.done() and fut.result().results[0].successful, f'{name} の set が失敗'

    def test_35_manual_chime_only_while_moving(self):
        """D119: 手動・動いている → manual（drive と別の曲）、止まっている → none。"""
        # 手動・実際に動いている（オドメトリ実速度）→ manual
        self._send_state('MANUAL', 'RUN', False)
        assert self._wait_cue_with_odom('manual', 0.2)['cue'] == 'manual'
        # 手動・止まっている（スティックを離している）→ none
        assert self._wait_cue_with_odom('none', 0.0)['cue'] == 'none'
        # 教示（手動）・動いている → manual
        self._send_state('TEACH_MANUAL', 'REC', False)
        assert self._wait_cue_with_odom('manual', 0.2)['cue'] == 'manual'
        assert self._wait_cue_with_odom('none', 0.0)['cue'] == 'none'
        # ジョグ介入中（自律の走行状態でない所）の手動も対象
        self._send_state('AT_PANEL', 'IDLE_P', False, jog=True)
        assert self._wait_cue_with_odom('manual', 0.2)['cue'] == 'manual'
        assert self._wait_cue_with_odom('none', 0.0)['cue'] == 'none'
        # 試験準備（PREP/MAPPING）でスティックを握って動かしている間も鳴る。
        # （$pause_unless_prep で PAUSE に落ちず、jog_active（リース）だけが立つ。）
        self._send_state('PREP', 'MAPPING', False, jog=True)
        assert self._wait_cue_with_odom('manual', 0.2)['cue'] == 'manual'
        assert self._wait_cue_with_odom('none', 0.0)['cue'] == 'none'
        # ジョグが無ければ（スティックを離している）鳴らない
        self._send_state('PREP', 'MAPPING', False, jog=False)
        assert self._wait_cue_with_odom('none', 0.2)['cue'] == 'none'
        self._send_state('IDLE', 'NONE', False)
        assert self._wait_cue_with_odom('none', 0.0)['cue'] == 'none'

    def test_36_manual_chime_off_suppresses(self):
        """D119: 入切 OFF では手動でも鳴らない。ON に戻すと鳴る。"""
        self._send_state('MANUAL', 'RUN', False)
        assert self._wait_cue_with_odom('manual', 0.2)['cue'] == 'manual'
        self._set_param('manual_chime_enabled', ParameterType.PARAMETER_BOOL, False)
        assert self._wait_cue_with_odom('none', 0.2)['cue'] == 'none'
        self._set_param('manual_chime_enabled', ParameterType.PARAMETER_BOOL, True)
        assert self._wait_cue_with_odom('manual', 0.2)['cue'] == 'manual'
        self._send_state('IDLE', 'NONE', False)
        assert self._wait_cue_with_odom('none', 0.0)['cue'] == 'none'

    def test_10_initial_is_none_and_no_reply(self):
        self._send_state('IDLE', 'NONE', False)
        cue = self._wait_cue('none')
        assert cue['enabled'] is True and cue['volume'] == 60
        assert cue['rpi_ok'] is False  # 再生側がまだ無い

    def test_20_drive_blocked_warning_priority(self):
        self._send_state('REPLAY', 'RUN', False)
        assert self._wait_cue('drive')['cue'] == 'drive'
        self._send_state('SUMMON', 'BLOCKED', False)
        assert self._wait_cue('blocked')['cue'] == 'blocked'
        self._send_state('SUMMON', 'BLOCKED', True)
        assert self._wait_cue('warning')['cue'] == 'warning'
        self._send_state('REPLAY', 'PAUSE', False)
        assert self._wait_cue('none')['cue'] == 'none'

    def test_25_stopped_warning_is_silent(self):
        """止まっているときの接近警告（moving=False）は音にしない。動けば鳴る。"""
        self._send_state('SUMMON', 'BLOCKED', True, moving=False)
        assert self._wait_cue('blocked')['cue'] == 'blocked'
        self._send_state('SUMMON', 'BLOCKED', True, moving=True)
        assert self._wait_cue('warning')['cue'] == 'warning'
        self._send_state('REPLAY', 'PAUSE', False)
        assert self._wait_cue('none')['cue'] == 'none'

    def test_30_status_reply_marks_rpi_ok(self):
        self.p_status.publish(String(data=json.dumps({'cue': 'drive', 'volume': 60, 'error': ''})))
        end = time.time() + 10
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.1)
            if self.cues and json.loads(self.cues[-1].data).get('rpi_ok') is True:
                return
        raise AssertionError('再生側の状態を出しても rpi_ok にならない')

    def test_40_volume_change_applies_and_persists(self):
        self._send_state('REPLAY', 'RUN', False)
        self._set_param('speaker_volume', ParameterType.PARAMETER_INTEGER, 80)
        end = time.time() + 10
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.1)
            if self.cues and json.loads(self.cues[-1].data).get('volume') == 80:
                break
        else:
            raise AssertionError('volume を変えても配信に反映されない')
        with open(os.path.join(_DIR, 'settings.json'), encoding='utf-8') as f:
            saved = json.load(f)
        assert saved == {'enabled': True, 'volume': 80, 'manual_chime': True}, saved
        self._set_param('speaker_volume', ParameterType.PARAMETER_INTEGER, 60)

    def test_50_test_chime_sends_once_and_resets(self):
        self._set_param('test_chime', ParameterType.PARAMETER_BOOL, True)
        end = time.time() + 10
        seen = False
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.1)
            if self.cues and json.loads(self.cues[-1].data).get('test') is True:
                seen = True
                break
        assert seen, '試し鳴らし要求が /speaker/cue に載らない'
        req = GetParameters.Request(names=['test_chime'])
        fut = self.cli_get.call_async(req)
        end = time.time() + 10
        while time.time() < end and not fut.done():
            rclpy.spin_once(self.node, timeout_sec=0.1)
        assert fut.done() and fut.result().values[0].bool_value is False, \
            'test_chime が false に戻らない'

    def test_37_cue_switches_within_300ms_of_state_change(self):
        """D119: 状態が変わったら 0.3 秒以内に cue が切り替わる（タイマ 0.5 秒待ちでない）。

        送信のきっかけを _on_state だけにするため、測定区間では /system/state
        だけを送る（リミタ・odom・status は流さない）。さらに測定前にタイマの
        生存確認配信を 1 回待つことで、次回タイマを ~0.5 秒先に置き、即時送信が
        無い場合は 0.3 秒までに cue が届かない（タイマの位相の綱引きを無くす）。
        """
        self._send_state('REPLAY', 'PAUSE', False)
        assert self._wait_cue('none')['cue'] == 'none'
        self.cues.clear()
        self._wait_for_any_cue()  # 生存確認（次回タイマは ~0.5 秒後）
        self.cues.clear()
        t0 = time.time()
        self._send_state_only('REPLAY', 'RUN')
        t1 = self._wait_cue_since('drive', t0)
        assert t1 - t0 < 0.3, f'RUN→drive が {t1 - t0:.3f} 秒（0.3 秒超）'
        # BLOCKED → NAV も同じ条件（状態だけ変える）
        self._send_state('SUMMON', 'BLOCKED', False)
        assert self._wait_cue('blocked')['cue'] == 'blocked'
        self.cues.clear()
        self._wait_for_any_cue()
        self.cues.clear()
        t0 = time.time()
        self._send_state_only('SUMMON', 'NAV')
        t1 = self._wait_cue_since('drive', t0)
        assert t1 - t0 < 0.3, f'BLOCKED→NAV→drive が {t1 - t0:.3f} 秒（0.3 秒超）'
        self._send_state('REPLAY', 'PAUSE', False)
        assert self._wait_cue('none')['cue'] == 'none'

    def test_38_blocked_sound_released_by_odom_motion(self):
        """D119: /system/state が BLOCKED のままでも、実際に動き出したら走行の音。"""
        self._send_state('SUMMON', 'BLOCKED', False)
        assert self._wait_cue_with_odom('blocked', 0.0)['cue'] == 'blocked'
        # 実際に動き出す（オドメトリ）。状態は BLOCKED のまま。
        assert self._wait_cue_with_odom('drive', 0.2)['cue'] == 'drive'
        # 止まれば注意の音に戻る
        assert self._wait_cue_with_odom('blocked', 0.0)['cue'] == 'blocked'
        self._send_state('REPLAY', 'PAUSE', False)
        assert self._wait_cue('none')['cue'] == 'none'

    def test_39_manual_and_autonomous_play_different_cues(self):
        """D119: 手動で動いている → manual、自律で走っている → drive（聞き分け）。"""
        self._send_state('REPLAY', 'RUN', False)
        assert self._wait_cue('drive')['cue'] == 'drive'
        self._send_state('MANUAL', 'RUN', False)
        assert self._wait_cue_with_odom('manual', 0.35)['cue'] == 'manual'
        self._send_state('REPLAY', 'RUN', False)
        assert self._wait_cue('drive')['cue'] == 'drive'
        self._send_state('REPLAY', 'PAUSE', False)
        assert self._wait_cue('none')['cue'] == 'none'

    def test_60_invalid_volume_is_rejected(self):
        self._set_param('speaker_volume', ParameterType.PARAMETER_INTEGER, 80)
        req = SetParameters.Request()
        p = Parameter(name='speaker_volume',
                      value=ParameterValue(type=ParameterType.PARAMETER_INTEGER, integer_value=200))
        req.parameters = [p]
        fut = self.cli_set.call_async(req)
        end = time.time() + 10
        while time.time() < end and not fut.done():
            rclpy.spin_once(self.node, timeout_sec=0.1)
        assert fut.done() and fut.result().results[0].successful is False, \
            '範囲外の volume が受理されてはいけない'
        self._set_param('speaker_volume', ParameterType.PARAMETER_INTEGER, 60)

    # --- 起動完了の音（#35。JSON の boot 欄。cue の種類は増やさない） ---------

    def _boot_flags_for(self, seconds):
        """seconds の間に届いた /speaker/cue の boot 欄を全部集める。"""
        flags = []
        n = len(self.cues)
        end = time.time() + seconds
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.05)
        for msg in self.cues[n:]:
            flags.append(json.loads(msg.data).get('boot'))
        if not flags and self.cues:
            flags.append(json.loads(self.cues[-1].data).get('boot'))
        return flags

    def _wait_boot(self, want, timeout):
        end = time.time() + timeout
        while time.time() < end:
            rclpy.spin_once(self.node, timeout_sec=0.05)
            if self.cues and json.loads(self.cues[-1].data).get('boot') is want:
                return time.time()
        raise AssertionError(
            f'boot={want} にならない（最後: {self.cues[-1].data if self.cues else None}）')

    def test_70_boot_true_after_init_to_idle_then_false_after_10s(self):
        self._send_state('INIT', 'CHECK', False)
        time.sleep(0.3)
        assert self._boot_flags_for(0.8) and not any(self._boot_flags_for(0.5))
        self._send_state('IDLE', 'NONE', False)
        t0 = self._wait_boot(True, 3.0)
        assert self._last_cue()['cue'] == 'none'  # cue の値は変えない
        t1 = self._wait_boot(False, 14.0)
        assert 8.0 <= t1 - t0 <= 12.5, f'boot が true だった時間 {t1 - t0:.1f} 秒'

    def test_71_boot_not_true_when_first_state_is_idle(self):
        # 起動完了の 10 秒が過ぎたあと、INIT を挟まずに IDLE を送り直しても鳴らさない
        self._wait_boot(False, 14.0)
        self._send_state('MANUAL', 'RUN', False)
        time.sleep(0.3)
        self._send_state('IDLE', 'NONE', False)
        assert not any(self._boot_flags_for(1.5))

    def test_72_boot_not_true_when_speaker_disabled(self):
        self._wait_boot(False, 14.0)
        self._set_param('speaker_enabled', ParameterType.PARAMETER_BOOL, False)
        try:
            self._send_state('INIT', 'CHECK', False)
            time.sleep(0.3)
            self._send_state('IDLE', 'NONE', False)
            assert not any(self._boot_flags_for(1.5))
        finally:
            self._set_param('speaker_enabled', ParameterType.PARAMETER_BOOL, True)

    # --- 障害物で減速している間の音（#50。JSON の slowing 欄。cue は変えない） ---------
    # LimiterStatus.slowing を 20 Hz で流し続け、保ち（true 0.3 秒・false 1.0 秒）を
    # 経て JSON の slowing が変わることを見る。負荷の高い機械で揺れないよう、
    # 待つ上限は保ちの数倍に取る。

    def _stream_limiter(self, slowing, seconds):
        """LimiterStatus を 20 Hz で seconds の間流す（approach_warning は false）。"""
        end = time.time() + seconds
        while time.time() < end:
            lim = LimiterStatus()
            lim.approach_warning = False
            lim.approach_warning_moving = False
            lim.slowing = slowing
            self.p_limiter.publish(lim)
            rclpy.spin_once(self.node, timeout_sec=0.05)

    def _wait_slowing(self, want, timeout=6.0, stream=None):
        """JSON の slowing が want になるまで待つ。stream があればその値を流し続ける。"""
        end = time.time() + timeout
        while time.time() < end:
            if stream is not None:
                self._stream_limiter(stream, 0.05)
            else:
                rclpy.spin_once(self.node, timeout_sec=0.05)
            if self.cues and json.loads(self.cues[-1].data).get('slowing') is want:
                return json.loads(self.cues[-1].data)
        raise AssertionError(
            f'slowing={want} にならない（最後: {self.cues[-1].data if self.cues else None}）')

    def test_80_slowing_follows_limiter_while_driving(self):
        self._send_state('REPLAY', 'RUN', False)
        assert self._wait_cue('drive')['cue'] == 'drive'
        assert self._wait_slowing(True, stream=True)['cue'] == 'drive'  # cue は drive のまま
        self._stream_limiter(True, 0.3)
        assert json.loads(self.cues[-1].data)['slowing'] is True
        # false を流し続けると（保ち 1.0 秒のあと）戻る
        assert self._wait_slowing(False, stream=False)['cue'] == 'drive'
        self._send_state('REPLAY', 'PAUSE', False)
        assert self._wait_cue('none')['cue'] == 'none'

    def test_81_slowing_not_true_when_not_driving(self):
        self._send_state('IDLE', 'NONE', False)
        assert self._wait_cue('none')['cue'] == 'none'
        self._stream_limiter(True, 1.2)   # 保ち 0.3 秒を十分に超えて流す
        assert json.loads(self.cues[-1].data)['slowing'] is False
        # blocked でも true にしない
        self._send_state('SUMMON', 'BLOCKED', False)
        assert self._wait_cue('blocked')['cue'] == 'blocked'
        self._stream_limiter(True, 1.2)
        last = json.loads(self.cues[-1].data)
        assert last['cue'] == 'blocked' and last['slowing'] is False
        self._send_state('REPLAY', 'PAUSE', False)
        assert self._wait_cue('none')['cue'] == 'none'

    def test_82_slowing_true_for_manual_too(self):
        self._send_state('MANUAL', 'RUN', False)
        end = time.time() + 6.0
        got = None
        while time.time() < end:
            self._send_odom(0.2)
            self._stream_limiter(True, 0.05)
            last = json.loads(self.cues[-1].data)
            if last['cue'] == 'manual' and last['slowing'] is True:
                got = last
                break
        assert got is not None, '手動で slowing が true にならない'
        self._send_state('IDLE', 'NONE', False)
        assert self._wait_cue_with_odom('none', 0.0)['cue'] == 'none'

    def test_83_slowing_false_when_limiter_status_stops(self):
        self._send_state('REPLAY', 'RUN', False)
        assert self._wait_cue('drive')['cue'] == 'drive'
        assert self._wait_slowing(True, stream=True)['slowing'] is True
        # LimiterStatus を止める。1 秒の途絶で false（タイマの配信で気づく）
        assert self._wait_slowing(False, timeout=5.0)['cue'] == 'drive'
        self._send_state('REPLAY', 'PAUSE', False)
        assert self._wait_cue('none')['cue'] == 'none'
