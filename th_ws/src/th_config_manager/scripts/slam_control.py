#!/usr/bin/env python3
"""
slam_control.py — ROS2 ノード本体
====================================
WebUI / route_recorder / replay_runner からの地図操作要求を仲介する。

担当:
  - /system/state 購読 → 停止中（IDLE・PREP の地図作業中）かつジョグ中で
    ないときだけ操作を受け付ける（サーバー側の安全ガード。UI 側の表示制御
    だけに頼らない。Spec.md SD-9。1b-5 で旧 /robot/mode から付け替え）。
    /system/state 未受信・古いときは拒否する（安全側）。
    ただし /map_session/open の slot:ROUTE は除く。教示の保存と再生の読み直し
    が route_recorder / replay_runner から TEACH / REPLAY の最中に呼ぶため
    （FSM の遷移が既に縛っている内部経路）。slot:VENUE（画面からの会場地図の
    保存・読み直し）には同じガードを掛ける
  - 地図操作を slam_toolbox のサービス呼び出しへ転送する（下表）
  - /slam_control/mapping_active (std_msgs/Bool, transient_local) に
    現在のマッピング状態を publish する
  - slam_toolbox のプロセスが計画なしに居なくなった回数を
    /slam_control/estimator_crashes (std_msgs/UInt32, transient_local) に出す

提供する操作:

  | slam_control のサービス        | 型             | 転送先                                   |
  |--------------------------------|----------------|------------------------------------------|
  | /slam_control/toggle_mapping   | Trigger        | set_localization_mode（トグル）          |
  | /slam_control/set_mapping      | SetBool        | set_localization_mode（明示指定）        |
  | /slam_control/save_map         | Trigger        | save_map + serialize_map                 |
  | /slam_control/discard_map      | Trigger        | slam_toolbox を終了 → respawn で再起動   |
  | /map_session/open              | OpenMapSession | save: serialize→freeze / reload: freeze→deserialize / resume: deserialize して地図作成を続ける |

「地図作成停止」の意味（Spec-transit.md §4.2.1）
--------------------------------------
停止は「地図の更新を止める」であって「自己位置推定を止める」ではない。
停止後も待機・呼び寄せ・配電盤移動を行う以上、map→odom は走行中ずっと
更新され続けなければならない。

**WS-9N（2026-09-03）: map_and_localization_slam_toolbox_node による切替。**
`bringup.launch.py` で SLAM ノードを `map_and_localization_slam_toolbox_node` へ
差し替え済み。`/slam_toolbox/set_localization_mode`（`std_srvs/srv/SetBool`）により、
同一プロセスのまま地図作成（mapping, data=False）と地図凍結＋自己位置推定継続
（localization, data=True）を切り替える（実機確認済み、success=True を返す）。

地図の保存・再読込（WS-9N）————————
`/map_session/open` は route_recorder（教示の「保存」）と replay_runner（再生の
経路選択）が呼ぶ。`slot:"ROUTE"` / `session_id:<経路名>` / `mode:"save"|"reload"`。

  - save:   mapping モードのまま `serialize_map` で `<map_dir>/<session_id>` へ
    （.posegraph + .data）。localization モードでは serialize が書き出さないため
    （2026-09-03 実機確認）、保存は必ず mapping モードで行う。
    書き出し成功後に `set_localization_mode(True)` を呼んで地図を凍結する。
  - reload: 先に `set_localization_mode(True)` で地図を凍結し、次に `deserialize_map` を
    `match_type: 3`(LOCALIZE_AT_POSE) + 初期姿勢（経路の始点）で呼ぶ。
    ファイルが無ければ success=false。6.9MB のグラフ I/O が重いので専用の
    長めのタイムアウト（DESERIALIZE_TIMEOUT_SEC）を使う。
    読み込み後も localization モードのまま維持し、再生中に地図作成へ戻さない。

   2026-09-03 実機確認:
   - set_localization_mode(true): success=True
   - deserialize(match_type=3, 始点 pose): 成功、map->base_link と始点の差 1.9cm / 5.5°
   - localization モードで 40 秒後の serialize: 書き出されない（＝地図は読み取り専用）
   - mapping モードで 40 秒後の serialize: .posegraph が 27KB 増える（＝再生中に地図作成を走らせてはいけない）
   - 105 秒間の連続稼働で SIGSEGV なし

  - resume (slot:VENUE のみ。試験準備の「続きから再開」): 保存した会場地図を
    まだ持っていれば、そのまま地図作成を続ける。持っていなければ slam_toolbox を
    作り直し、**地図作成モードのまま** `match_type: 2`(START_AT_GIVEN_POSE) +
    待機場所ピンの姿勢で読み直す。localization モードで読んでから地図作成へ
    切り替えると、初期姿勢が失われて地図が壊れる（2026-12-23 に本物の
    slam_toolbox で確認）。読めたかは書き出し直した大きさで確かめる。

地図の破棄について
------------------
slam_toolbox にポーズグラフを空へ戻すサービスは無い。このためプロセスごと
終了させ、`bringup.launch.py` の `respawn=True` で真っさらに立ち上げ直す。
`map_and_localization_slam_toolbox_node` を kill する（SLAM_EXECUTABLE / _find_slam_toolbox_pids）。

クラッシュ耐性
--------------
slam_toolbox は実機で SIGSEGV を確認している。落ちたままだと map→odom が
消えて自己位置が失われるうえ、他ノードは全て生きているため気づきにくい。
`respawn` で自動復帰させ、こちらはサービスの消失→再出現を検知して
モードを再適用する（_check_slam_restart）。破棄もこの経路に相乗りしている。

スレッドモデル: config_manager.py と同じ理由（サービスコールバックの中から
別サービスを呼ぶ構成は単純な call_async 発火だけだとハングしうる）で
MultiThreadedExecutor + ReentrantCallbackGroup + spin_until_future_complete
を使う。route_recorder / replay_runner から /map_session/open を同期的に呼ぶ
側も同じ構成（MultiThreadedExecutor + ReentrantCallbackGroup + call_and_wait）
に揃えてある。
"""

STARTUP_SERVICE_TIMEOUT_SEC = 60.0  # サービスの存在待ち (wait_for_service)。
                                     # 実機/シム検証で slam_toolbox の初期化
                                     # (ソルバプラグイン読み込み等) が Gazebo 起動等
                                     # との輻輳で 25 秒以上かかるケースを確認した
                                     # ため、以前の 5 秒ではサービス出現前に
                                     # スキップしてしまい、初期状態への遷移が
                                     # 一度も実行されないまま以降の操作が全て
                                     # ずれる不具合があった
STARTUP_CALL_TIMEOUT_SEC    = 20.0  # 起動直後の初回呼び出しの応答待ち。
                                     # Gazebo spawn 等と輻輳し、サービスは既に
                                     # 存在していても応答が数秒遅れることがある
SERVICE_TIMEOUT_SEC         = 5.0   # 通常運用時(ボタン押下時)の応答待ち。
                                     # serialize はディスク I/O を伴うため
                                     # toggle より長めに取る
RESTART_CALL_TIMEOUT_SEC    = 20.0  # 再起動直後の slam_toolbox への初回呼び出しの
                                     # 応答待ち（set_localization_mode）。サービスは
                                     # 出ていても応答が数秒遅れる実績があり
                                     # (STARTUP_CALL_TIMEOUT_SEC と同事情)、通常の
                                     # 5.0 秒では再起動直後の読み直しが 1 回目で
                                     # 失敗し 2 回目で通る症状を生む（H7）
SET_LOCALIZATION_ATTEMPT_SEC = 3.0   # 再起動直後の set_localization_mode の 1 回の待ち。
                                     # 再起動直後は DDS の発見が片側だけ済んでいて、
                                     # slam_toolbox が処理済みの応答を捨てる
                                     # （"failed to send response ... (timeout)"）ため、
                                     # 長く待つより短く呼び直す方が早く通る。
                                     # 何度呼んでも同じ結果（SetBool）なので呼び直せる。
DESERIALIZE_TIMEOUT_SEC     = 60.0  # deserialize_map は 6.9MB のポーズグラフを
                                     # 読むのでディスク I/O が重い
                                     # (2026-09-03 実測 .posegraph 6.9MB + .data
                                     # 29KB)。SERVICE_TIMEOUT_SEC(5s) では足りない
                                     # 可能性があるため長めに取る。
                                     # H7: 会場地図が 8.2MB まで大きくなり、初回の
                                     # 読み込み（再起動直後・冷えたページキャッシュ）
                                     # が 30 秒を超えて 1 回目で失敗する実測があった
                                     # ため 60 秒に緩める（通常の大きさの会場地図は
                                     # 1 回目で開けること。D121）。
DESERIALIZE_WARMUP_ATTEMPT_SEC = 2.0  # #92: 作り直した直後、deserialize_map の
                                      # 返事の通り道（DDS の発見）がつながったかを
                                      # 確かめる 1 回の待ち。地図は 0.13 秒で読めて
                                      # いるのに、slam_toolbox が返事を捨てる
                                      # （"failed to send response ... (timeout)"）
                                      # ため、本物を呼ぶ前に空のファイル名で
                                      # 応答が返ることだけを短い間隔で確かめる。
                                      # 全体の上限は RESTART_CALL_TIMEOUT_SEC。
MAP_SAVE_ATTEMPTS          = 3      # A-21: 占有格子（pgm/yaml）の書き出しを
                                     # やり直す回数。2026-11-13 実機 T-21 で、
                                     # 通信が一瞬切れた瞬間の保存で map_saver が
                                     # /map を 2 秒で受け取れず失敗した。合計は
                                     # route_recorder の応答待ち（30 秒）と
                                     # SERVICE_TIMEOUT_SEC を超えない範囲にする
MAP_SAVE_RETRY_INTERVAL_SEC = 0.6    # やり直しの間隔（秒）
MAP_SAVE_CALL_TIMEOUT_SEC   = 4.0    # 1 回の save_map の応答待ち（秒）。
                                     # SERVICE_TIMEOUT_SEC(5s) で 3 回やると
                                     # 1+5 の 3 回＋間隔＋serialize(5s)＋
                                     # set_localization(5s) が route_recorder の
                                     # 応答待ち（30 秒）に迫るため、占有格子だけ
                                     # 短くする（map_saver は失敗時も約 2 秒で
                                     # 返る。2026-11-13 実機 T-21）
MAP_SAVE_WARNING_TEXT       = (      # A-21: 地図の画像を残せなかったときの警告。
    '地図の画像を保存できませんでした。この経路は途中からの再開と「地図全体から探す」'
    'が使えません（始点に置けば再生はできます）')
RESPAWN_WAIT_SEC           = 45.0   # WS-9S: reload のたび slam_toolbox を SIGTERM →
                                     # launch の respawn=True で作り直す。旧プロセス
                                     # 消失 → 新プロセスのサービス復帰までの待ち上限。
                                     # respawn_delay=2.0 + ノード初期化が Gazebo 等と
                                     # 輻輳すると 25s 超（STARTUP_SERVICE_TIMEOUT_SEC の
                                     # コメント参照）になる実績があるため長めに取る
STATUS_PUBLISH_PERIOD_SEC   = 0.5
VENUE_PICTURE_MAX_PX        = 400    # D159: 会場地図の小さな絵の長い辺
ESTIMATOR_WATCH_PERIOD_SEC  = 0.25   # Spec-safety §3.5.0 D: 推定のプロセスの見張り
                                     # （落ちた推定が起き直る前に数える。0.5 秒以下）
ESTIMATOR_UNSEEN_SCAN_SEC   = 1.0    # まだ一度も推定を見ていない間の /proc 全走査の間隔
CRASHED_WHILE_OPENING = ('地図を開いている間に slam_toolbox が落ちました。'
                         'もう一度開いてください')
VENUE_MAP_LOST_ERROR = ('地図の作成が途切れました。この地図は保存できません。'
                        '会場地図を開き直すか、地図を破棄して作り直してください')

import array
import json
import os
import signal
import threading
import time
import uuid

import rclpy
from rclpy.callback_groups import ReentrantCallbackGroup
from rclpy.executors import MultiThreadedExecutor
from rclpy.node import Node
from rclpy.qos import (QoSHistoryPolicy, QoSProfile, QoSDurabilityPolicy,
                       QoSReliabilityPolicy)

from std_msgs.msg import Bool, Float32, String, UInt32
from std_srvs.srv import SetBool, Trigger
from slam_toolbox.srv import (DeserializePoseGraph, SaveMap,
                              SerializePoseGraph)

from th_system_msgs.msg import (MapPicture, MapSessionStatus, PinList, StateEffect,
                                StateEvent, SystemState, VenueMapInfo)
from th_system_msgs.srv import OpenMapSession

from th_config_manager.estimator_watch_core import EstimatorWatch
from th_config_manager.map_freezer_core import make_anchor
from th_config_manager.map_picture_core import make_picture
from th_config_manager.venue_map_info_core import (
    picture_stamp, pin_count_for, read_saved_at, venue_map_exists, write_saved_at)
from th_config_manager.service_call import call_and_wait
from th_config_manager.stop_only_guard import (
    STATE_STALE_SEC, stop_only_allows, teach_reset_allows, venue_open_allows)
from th_config_manager.slam_control_logic import (
    deserialize_match_type, effective_reload_pose, estimator_restarting,
    graph_reloaded, localization_retry_call,
    map_instance_ids_match, map_patch_target,
    map_session_base_dir, map_session_filename, map_session_name,
    open_session_error, read_venue_view_rotation, response_retry_call,
    resume_plan, rotate_map_previous, slam_restart_complete, venue_session_mode,
    write_venue_view_rotation,
)


def _yaw_from_quat(q) -> float:
    """クォータニオン (w,x,y,z フィールドを持つ) から yaw [rad] を返す。

    pin_registrar.py / home_declarer.py と同じ式（重複だが ROS ノード間で
    共有モジュールを新設するほどの規模ではない）。
    """
    import math
    return math.atan2(
        2.0 * (q.w * q.z + q.x * q.y),
        1.0 - 2.0 * (q.y * q.y + q.z * q.z))


# slam_toolbox の deserialize_map の match_type（START_AT_GIVEN_POSE）。「続きから
# 再開」は地図作成モードで読むので、これを使う（LOCALIZE_AT_POSE は自己位置推定用）。
MATCH_START_AT_GIVEN_POSE = 2

# 破棄で終了させる対象の実行ファイル名。bringup.launch.py が起動するものと
# 一致させること。pkill -f のようなパターン照合ではなく /proc を直接見るのは、
# パターンが自分自身のコマンドラインにマッチして自滅する事故を避けるため
# (CLAUDE.md「環境の癖」参照)。現在の教示・再生で使うのは
# map_and_localization_slam_toolbox_node (WS-9N) なので、これに合わせること。
SLAM_EXECUTABLE = 'map_and_localization_slam_toolbox_node'


def _find_slam_toolbox_pids():
    """slam_toolbox の PID を /proc から探す（自分自身は必ず除外する）。"""
    me = os.getpid()
    found = []
    for entry in os.listdir('/proc'):
        if not entry.isdigit():
            continue
        pid = int(entry)
        if pid == me:
            continue
        try:
            with open(f'/proc/{pid}/cmdline', 'rb') as f:
                cmdline = f.read().replace(b'\0', b' ').decode('utf-8', 'replace')
        except OSError:
            continue   # 読む前に終了した等
        if SLAM_EXECUTABLE in cmdline:
            found.append(pid)
    return found


def _estimator_identity(pid: int):
    """pid が推定のプロセスなら (pid, 起動時刻)。違う・居ない・終了済みは None。

    見張りは grep などを推定と数えないよう、argv[0] の名前で確かめる
    （終了して回収待ちのプロセスはコマンドラインが空なので None）。
    """
    try:
        with open(f'/proc/{pid}/cmdline', 'rb') as f:
            argv0 = f.read().split(b'\0', 1)[0].decode('utf-8', 'replace')
        if os.path.basename(argv0) != SLAM_EXECUTABLE:
            return None
        with open(f'/proc/{pid}/stat', 'rb') as f:
            stat = f.read()
    except OSError:
        return None
    # 2 番目の欄（comm）は空白や括弧を含むので、最後の ')' より後ろを数える。
    # 起動時刻は stat の 22 番目の欄。
    return (pid, int(stat.rsplit(b')', 1)[1].split()[19]))


def _scan_estimators():
    found = (_estimator_identity(pid) for pid in _find_slam_toolbox_pids())
    return [i for i in found if i is not None]


def _estimator_alive(identity) -> bool:
    return _estimator_identity(identity[0]) == identity


class SlamControl(Node):
    def __init__(self):
        super().__init__('slam_control')
        # 1b-5: /system/state の最新像。未受信の間は拒否する（安全側）。
        self._state_mode = None
        self._state_name = ''
        self._jog_active = False
        self._state_at = None   # 最後に受けた時刻（monotonic 秒）
        # 鮮度の上限。registry の state_stale_ms=1500 と同じ既定
        # （jog_gate / obstacle_limiter / safety_monitor と同じ値）。
        self.declare_parameter('state_stale_ms', int(STATE_STALE_SEC * 1000.0))
        self._executor = None   # main() で MultiThreadedExecutor を渡す
        # WS-8B: enable_route_slam のとき true。起動時に localization へ倒さず
        # slam_toolbox を既定の mapping モードのまま走らせる（教示・再生で
        # map→odom を連続補正するため）。
        self.declare_parameter('startup_mapping', False)
        self._startup_mapping = bool(
            self.get_parameter('startup_mapping').value)
        self._mapping_active = self._startup_mapping   # 起動直後の状態
        # 1b-6 SG-B6: 試験場内地図の未保存（Spec-ops.md §4.1）。画面から地図作成を
        # 開始してから venue/map へ保存するまでの間と、新しい地図世代
        # （クラッシュ復帰・破棄）の直後は保存した地図と中身が違う。
        # startup_mapping（教示・再生の連続補正用）では立てない（試験場内地図を
        # 作っているのではないため）。
        self._venue_dirty = False
        # 会場地図（slot:VENUE）を読み込めているか（Spec-webui §3.11 S-21。「開いた」かどうかは
        # 機体が持つ）。True は VENUE の読み直しが成功したときだけ。起動直後・破棄・まっさらな
        # 作り直し・地図作成の開始・slam_toolbox の再起動・経路地図の読み直しで False に戻す。
        self._venue_loaded = False
        # slam_toolbox のグラフが self._instance_id の地図の続きでない（読み直しで
        # 載せ替えた・読み直しに失敗して空・破棄した）とき True。「続きから再開」が
        # 開き直さずに続けてよいかの判定に使う（経路の地図に書き足して会場地図へ
        # 保存しないため）。
        self._graph_replaced = False
        # 「失った」ことの持ち主（SM-3.1.2-166・-167）。推定が計画なしに落ちたときに
        # 立て、/map_session/status に載せて state_manager（拒否）・replay_runner・
        # 画面が同じ値を見る。
        #   _route_map_lost … 開いていた経路の地図。経路の読み直しの成功で下ろす。
        #   _venue_map_lost … 作っていた会場地図。開き直すか、破棄して作り直すまで。
        #   _venue_building … いま載っているグラフが「作っている会場地図」か。
        self._route_map_lost = False
        self._venue_map_lost = False
        self._venue_building = False
        # WS-9L: /map_session/open の保存先ディレクトリ。経路 JSON と同じ場所
        # (routes_dir) でよい。serialize_map は <name>.posegraph / <name>.data を
        # 作るが、/route/catalog は .json しか拾わないため一覧は汚れない。
        self.declare_parameter('map_dir', '/root/th_data/routes')
        self._map_dir = self.get_parameter('map_dir').value
        # WP-ONSITE-D: 試験場内地図（slot:VENUE）の保存先。CL-M-9（経路地図と
        # 物理的に別ディレクトリ）。bringup.launch.py が /root/th_data/venue を渡す。
        self.declare_parameter('venue_map_dir', '/root/th_data/venue')
        self._venue_map_dir = self.get_parameter('venue_map_dir').value
        # D118: 会場地図の表示の向き（度）。会場地図の付帯ファイル
        # （map.view_rotation_deg）に保存し、起動時・VENUE の読み直し時に読む。
        self._venue_view_rotation_deg = read_venue_view_rotation(
            os.path.join(self._venue_map_dir, 'map'))
        # WS-9Y: /onsite/pins の HOME ピン姿勢。VENUE reload で呼び出し側が
        # 初期姿勢を指定してこなかったときのフォールバックに使う（effective_reload_pose）。
        self._home_pose = None
        # WS-9AL(2026-09-11): VENUE 地図の「生存世代」。まっさらな地図作成を
        # 始めるたび新規発行し、読み直しに成功したら読み込んだ地図のものを
        # 継承する。pin_registrar 側の同名フィールド（PinList.map_instance_id）
        # と突き合わせて、bringup 再起動をまたいだピンと地図の取り違えを検知する
        # （実機事故: map.data は古い時刻、pins.yaml はそれより後の時刻に更新
        # されていて、地図と HOME ピンが一致しないまま LOCALIZE_AT_POSE していた）。
        self._instance_id = self._new_instance_id()
        self._pins_map_instance_id = ''   # 直近の /onsite/pins が持つ値
        # 1b-11 SG-B14: 最後に開いた ROUTE セッションの保存先ベース名。
        # commit_map_patch（教示再生・試験場内の「保存」）は effect に経路 id を
        # 持たないため、直近に save/reload したセッションへ書き足しを確定する。
        # 成功したときだけ更新する（失敗したセッションへ誤って上書きしない）。
        # 保存先は「最後に開いた地図」: VENUE の読み直しに成功したらここを消し、
        # ROUTE を開いたら _venue_loaded を下ろす（両方が立たない。map_patch_target）。
        self._open_route_base = ''
        # slam_toolbox のサービスが見えているか。None = まだ一度も判定していない。
        # 消失→再出現を respawn による再起動とみなす (_check_slam_restart)
        self._slam_ready = None
        # A-11①: 再起動を検知したが、まだ状態の再適用（_apply_mapping）が済んで
        # いない。ロックが取れない周期は次周期で試す。_slam_ready を戻して
        # 「再起動」を数え直すと、1 回の再起動で再適用が何度も走る。
        self._restart_pending = False
        self._resume_mark = 0   # 「続きから再開」を始めた時点の落ちの回数
        # WS-9S: 再生の地図読み直しは意図的に slam_toolbox を respawn する。その間
        # _check_slam_restart にモード再適用を走らせない（reload 側が最後まで面倒を見る）。
        self._reload_in_progress = False
        # 操作の並行実行から状態の読み取り→更新と slam_toolbox 呼び出しまでを
        # まとめて保護する。ReentrantCallbackGroup 下では連続押下等で複数の
        # 要求が並行実行されうるため（実機検証で、ロックなしでは短時間の2連続
        # 押下により slam_toolbox 側とこちらのローカル状態が不整合になる事象を
        # 確認したため）
        self._lock = threading.Lock()

        # Spec-safety §3.5.0 D: 推定が落ちて起き直った回数。localization_health が
        # 増えたのを見て LOCALIZATION_LOST にする。見張りと自分の kill は
        # 別々のスレッドで走るので、専用のロックで順番を守る（self._lock は
        # 長いサービス呼び出しの間ずっと持たれるので使わない）。
        self._estimator_watch = EstimatorWatch()
        self._watch_lock = threading.Lock()
        self._unseen_scan_at = 0.0

        cbg = ReentrantCallbackGroup()
        state_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                               durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                               history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(SystemState, '/system/state', self._cb_state,
                                 state_qos, callback_group=cbg)

        # WP-ONSITE-D: state_manager からの effect 配送（dest == 'map_session'）。
        # commit_venue_map（PREP の「保存」）で venue/map を serialize する。
        effect_qos = QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE,
                                history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(
            StateEffect, '/system/effect', self._on_effect, effect_qos,
            callback_group=cbg)
        # SM-3.1.2-052: commit_venue_map の成否を FSM へ返す（成功だけ SAVED へ進む）。
        self._pub_event = self.create_publisher(
            StateEvent, '/system/event',
            QoSProfile(depth=10, reliability=QoSReliabilityPolicy.RELIABLE))

        # WS-9Y: pin_registrar の /onsite/pins（latched）を購読し、HOME ピンの
        # 姿勢を VENUE reload の初期姿勢フォールバックに使う。
        pins_qos = QoSProfile(depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
                              durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
                              history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(
            PinList, '/onsite/pins', self._on_pins, pins_qos, callback_group=cbg)

        # WS-9N: map_and_localization_slam_toolbox_node に差し替えたため、
        # set_localization_mode サービスが存在する（2026-09-03 実機確認済み、success=True）。
        # 地図作成中 = localization オフ (False)、地図凍結 = localization オン (True)。
        self._cli_localization = self.create_client(
            SetBool, '/slam_toolbox/set_localization_mode', callback_group=cbg)
        self._cli_serialize = self.create_client(
            SerializePoseGraph, '/slam_toolbox/serialize_map', callback_group=cbg)
        self._cli_save = self.create_client(
            SaveMap, '/slam_toolbox/save_map', callback_group=cbg)
        # WS-9L: 地図の再読込。教示の地図を読み直して自己位置を経路の始点に合わせる。
        self._cli_deserialize = self.create_client(
            DeserializePoseGraph, '/slam_toolbox/deserialize_map',
            callback_group=cbg)

        status_qos = QoSProfile(
            depth=1,
            reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL)
        self._pub_active = self.create_publisher(
            Bool, '/slam_control/mapping_active', status_qos)
        # 直近の操作結果。WebUI が結果表示に使う（サービス応答を取りこぼしても
        # 状態が分かるようにするため）
        self._pub_last_result = self.create_publisher(
            String, '/slam_control/last_result', status_qos)
        # WS-9AL: VENUE 地図の生存世代（instance_id）。pin_registrar が購読し、
        # ピン保存のたび pins.yaml へ書き込む（DetailedDesign-names.md §6.4 に
        # 元から予約されていたトピック）。
        self._pub_venue_status = self.create_publisher(
            MapSessionStatus, '/map_session/status', status_qos)
        # O-e3: 計画的な推定器の再起動中であることの通知。localization_health が
        # 受けて A・C・B′ を保留する（上限つき）。mapping_active と同じ QoS
        # （RELIABLE + TRANSIENT_LOCAL + depth 1）。新しい .msg は作らない。
        self._estimator_restarting = False
        self._discard_deadline = None   # 破棄後の締切（monotonic 秒）。None＝破棄の再起動なし
        self._pub_restarting = self.create_publisher(
            Bool, '/slam_control/estimator_restarting', status_qos)
        # 起動時に一度 false を publish する（変化のたびに即 publish し、
        # 周期任せにしない。TRANSIENT_LOCAL なので後から来た購読者にも届く）。
        self._pub_restarting.publish(Bool(data=False))
        self._pub_crashes = self.create_publisher(
            UInt32, '/slam_control/estimator_crashes', status_qos)
        self._pub_crashes.publish(UInt32(data=0))
        # #81: 地図を開く段（restarting/loading/空文字）。変化したときだけ出す。
        self._open_stage = ''
        self._pub_open_stage = self.create_publisher(
            String, '/slam_control/open_stage', status_qos)
        self._pub_open_stage.publish(String(data=''))
        # Spec-onsite §4.0.2: 地図更新 OFF の間 /map を凍結する map_freezer へ、
        # 「どの地図を写しに取るか」の契機（opening/opened/saving/saved/…）を知らせる。
        # 履歴を取りこぼさないよう depth 20。boot は slam_control の起動ごとの乱数で、
        # 再起動後に seq が 1 へ戻っても受け側が古い番号と取り違えない。
        anchor_qos = QoSProfile(
            depth=20,
            reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL)
        self._anchor_boot = uuid.uuid4().hex[:8]
        self._anchor_seq = 0
        self._pub_anchor = self.create_publisher(
            String, '/map_session/freeze_anchor', anchor_qos)
        self._publish_anchor('unloaded')   # 起動直後は何も開いていない

        self.create_service(
            Trigger, '/slam_control/toggle_mapping', self._cb_toggle,
            callback_group=cbg)
        self.create_service(
            SetBool, '/slam_control/set_mapping', self._cb_set_mapping,
            callback_group=cbg)
        self.create_service(
            Trigger, '/slam_control/save_map', self._cb_save_map,
            callback_group=cbg)
        self.create_service(
            Trigger, '/slam_control/discard_map', self._cb_discard_map,
            callback_group=cbg)
        # WS-9L: 地図の保存・再読込。教示の「保存」と再生の経路選択が呼ぶ。
        # slot:ROUTE は教示・再生の最中に呼ばれるため停止中ガードの対象外
        # （slot / mode の検証だけ行う。純ロジックは slam_control_logic.py）。
        # slot:VENUE（画面からの会場地図の保存・読み直し）には停止中ガードを掛ける
        # （1b-5。_cb_map_session_open 参照）。
        self.create_service(
            OpenMapSession, '/map_session/open', self._cb_map_session_open,
            callback_group=cbg)
        # D118: 試験準備の「回す」で回した向きが WebUI から届く
        # （std_msgs/Float32、latched）。受けたら会場地図の付帯ファイルへ
        # 保存し、MapSessionStatus で画面へ戻す（別の PC から開いても同じ向き）。
        rotation_qos = QoSProfile(
            depth=1, reliability=QoSReliabilityPolicy.RELIABLE,
            durability=QoSDurabilityPolicy.TRANSIENT_LOCAL,
            history=QoSHistoryPolicy.KEEP_LAST)
        self.create_subscription(
            Float32, '/venue/map_view_rotation',
            self._on_venue_view_rotation, rotation_qos, callback_group=cbg)

        # D159: 保存してある会場地図の日時・ピンの件数・小さな絵（変わったときだけ）。
        self._venue_pin_count = 0
        self._venue_info_lock = threading.Lock()
        self._venue_info_sent = None       # 最後に出した中身の印
        self._venue_picture_cache = (None, None)   # (元ファイルの印, 絵)
        self._pub_venue_map = self.create_publisher(
            VenueMapInfo, '/map_session/venue_map', status_qos)
        self._publish_venue_map_info()

        # state_manager の /system/state と同様、定期的に現在状態を再送信する
        # (rosbridge 経由の遅延購読が変化直後の一度きりの publish を
        #  取りこぼし、WebUI の表示が古いまま固まるのを防ぐため)
        self.create_timer(STATUS_PUBLISH_PERIOD_SEC, self._publish_timer_cb,
                           callback_group=cbg)
        self.create_timer(ESTIMATOR_WATCH_PERIOD_SEC, self._watch_estimator,
                           callback_group=cbg)

        self.get_logger().info('slam_control 起動')

    # ── 共通 ────────────────────────────────────────────────
    def _cb_state(self, msg: SystemState):
        self._state_mode = msg.mode
        self._state_name = msg.state
        self._jog_active = bool(msg.jog_active)
        self._state_at = time.monotonic()

    def _on_pins(self, msg: PinList):
        home = None
        for p in msg.pins:
            if getattr(p, 'kind', '') == 'HOME':
                pos = p.pose.position
                home = (float(pos.x), float(pos.y), _yaw_from_quat(p.pose.orientation))
                break
        self._home_pose = home
        # WS-9AL: ピンが最後に保存された時点の地図の生存世代。
        self._pins_map_instance_id = getattr(msg, 'map_instance_id', '') or ''
        self._venue_pin_count = len(msg.pins)
        self._publish_venue_map_info()

    def _stop_only_reject_reason(self) -> "str | None":
        """停止中だけの条件を満たさなければ拒否理由の文言、満たせば None。"""
        received = self._state_at is not None
        age = (time.monotonic() - self._state_at) if received else None
        stale_ms = self.get_parameter('state_stale_ms').value
        allowed, reason = stop_only_allows(
            self._state_mode, self._state_name, self._jog_active,
            received, age, stale_ms / 1000.0)
        if allowed:
            return None
        detail = {
            'state_not_received': '/system/state を受信していないため',
            'state_stale': '/system/state が古いため',
            'jog_active': 'ジョグ中のため',
        }.get(reason, f'いまの状態（{self._state_mode}/{self._state_name}）では')
        return f'停止中（IDLE・PREP の地図作業中）のみ操作できます（{detail}拒否）'

    def _teach_reset_reject_reason(self) -> "str | None":
        """教示の地図リセットを受け付けてよいか。拒否なら理由の文言、可なら None。"""
        received = self._state_at is not None
        age = (time.monotonic() - self._state_at) if received else None
        stale_ms = self.get_parameter('state_stale_ms').value
        allowed, reason = teach_reset_allows(
            self._state_mode, self._state_name, self._jog_active,
            received, age, stale_ms / 1000.0)
        if allowed:
            return None
        return (f'教示の入口（待機・経路選択）でのみ地図を作り直せます '
                f'（{reason}。いまの状態 {self._state_mode}/{self._state_name}）')

    def _venue_open_reject_reason(self) -> "str | None":
        """当日の会場地図の読み直しを受け付けてよいか。拒否なら理由の文言、可なら None。"""
        received = self._state_at is not None
        age = (time.monotonic() - self._state_at) if received else None
        stale_ms = self.get_parameter('state_stale_ms').value
        allowed, reason = venue_open_allows(
            self._state_mode, self._state_name, self._jog_active,
            received, age, stale_ms / 1000.0)
        if allowed:
            return None
        detail = {
            'state_not_received': '/system/state を受信していないため',
            'state_stale': '/system/state が古いため',
            'jog_active': 'ジョグ中のため',
        }.get(reason, f'いまの状態（{self._state_mode}/{self._state_name}）では')
        return (f'停止中（IDLE・PREP の地図作業中）のみ操作できます（{detail}拒否）。'
                '会場地図の読み直しは待機場所での待機中も可')

    def _reject_if_mode_disallows(self, response):
        rejected = self._stop_only_reject_reason()
        if rejected is None:
            return None
        response.success = False
        response.message = rejected
        return response

    def _reject_if_restarting(self, response):
        """再起動の復帰を、再適用が済むまで待つ間は地図作成の開始・停止を受けない。

        受けると再起動の再適用とぶつかり、トグルが重なって逆向きに入る（A-11）。
        """
        if self._restart_pending:
            response.success = False
            response.message = 'slam_toolbox の再起動中です。少し待ってからやり直してください'
            return response
        return None

    def _set_active(self, active: bool):
        self._mapping_active = active
        self._pub_active.publish(Bool(data=self._mapping_active))

    def _publish_timer_cb(self):
        self._pub_active.publish(Bool(data=self._mapping_active))
        self._publish_venue_status()
        self._check_slam_restart()

    def _check_slam_restart(self):
        """slam_toolbox の再起動を扱い、こちらの状態を再適用する。

        slam_toolbox は SIGSEGV で落ちることが実機で確認されており
        (2026-08-07)、bringup では respawn=True で自動再起動する。再起動した
        ノードは mapping モードで立ち上がるため、こちらが「停止中」と表示して
        いても実際には地図が更新され続けることになるので、望みのモードを入れ直す。

        再起動に気づくのはプロセスの見張り（_observe_estimator）。サービスの
        消失→再出現は、起き直りが速いと見えないことがある。見張りが一度も
        プロセスを見ていないときだけ、サービスの出入りで気づく。

        空ポーズグラフも取り直す。再起動でグラフは空に戻っており、この瞬間が
        最も「空」に近いスナップショットを取れるタイミングであるため。
        """
        if self._reload_in_progress:
            return   # WS-9S: reload が respawn を意図的に起こしている最中は触らない
        # O-e3: 破棄後の再起動が終わった（サービス復帰）か締切を過ぎたら
        # estimator_restarting を下ろす。どちらでもなければ true のまま。
        self._sync_estimator_restarting()
        ready = self._cli_localization.service_is_ready()
        was_ready = self._slam_ready
        self._slam_ready = ready
        if was_ready is not None and ready != was_ready:
            if not ready:
                self.get_logger().error(
                    'slam_toolbox が応答しなくなりました (クラッシュの可能性)。'
                    ' 自己位置補正が止まります。respawn による再起動を待ちます')
                self._report('NG: slam_toolbox が停止しました (再起動待ち)')
                if not self._estimator_watch.seen:
                    self._restart_pending = False   # 再び落ちた。復帰を数え直す
                return
            # 見張りがプロセスを追えていれば、そちらで扱い済み（2 重にしない）。
            if not self._estimator_watch.seen:
                # 復帰を 1 回だけ数える。再適用が済むまで _restart_pending で持ち越す
                # （_slam_ready を戻して数え直すと、1 回の再起動が何度も「再起動」になる）。
                with self._watch_lock:
                    self._handle_estimator_replaced()
        if not self._restart_pending or not ready:
            return
        if (self._estimator_watch.seen
                and not self._estimator_watch.running(_estimator_alive)):
            # 後継がまだ居ない。居なくなった側のサービスが見えているだけなので待つ。
            return
        if not self._lock.acquire(blocking=False):
            return   # 次周期で再適用だけやり直す（再起動は数え直さない）
        try:
            self._restart_pending = False
            desired = self._mapping_active
            # 再起動直後の初回なので SERVICE_TIMEOUT_SEC(5s) ではなく
            # RESTART_CALL_TIMEOUT_SEC(20s) を使う（H7 差し戻し:
            # 「モードの再適用に失敗: set_localization_mode 呼び出し失敗:
            # 応答がタイムアウトしました」が実機ログで多発）。
            err = self._apply_mapping(desired, RESTART_CALL_TIMEOUT_SEC)
            if err:
                self.get_logger().error(f'モードの再適用に失敗: {err}')
                self._report('NG: 再起動後のモード再適用に失敗しました')
            else:
                self._report(
                    f'OK: slam_toolbox 再起動後に'
                    f'{"地図作成中" if desired else "地図作成停止"}を再適用しました')
        finally:
            self._lock.release()

    def _watch_estimator(self):
        """推定のプロセスが居なくなった・入れ替わったことを数えて知らせる。"""
        with self._watch_lock:
            self._observe_estimator(
                self._reload_in_progress or self._discard_deadline is not None)

    def _observe_estimator(self, planned: bool) -> None:
        """呼び出し側が self._watch_lock を持つこと。"""
        if not self._estimator_watch.seen:
            now = time.monotonic()
            if now - self._unseen_scan_at < ESTIMATOR_UNSEEN_SCAN_SEC:
                return
            self._unseen_scan_at = now
        if self._estimator_watch.observe(
                _scan_estimators, _estimator_alive, planned):
            self._pub_crashes.publish(
                UInt32(data=self._estimator_watch.count))
            self.get_logger().error(
                'slam_toolbox が計画なしに終了しました'
                f'（{self._estimator_watch.count} 回目）')
            self._report('NG: slam_toolbox が停止しました (再起動待ち)')
            self._handle_estimator_replaced()

    def _handle_estimator_replaced(self) -> None:
        """推定が作り直される（落ち・破棄）ことに気づいた時点の扱い。

        起き直りは待たない。モードの再適用は _restart_pending を見て
        _check_slam_restart が後継に行う。reload 経由の作り直しはここに来ない
        （読み込んだ地図の instance_id を継承する側で扱う）。
        呼び出し側が self._watch_lock を持つこと（self._lock は取らない。長い
        読み直しの間もここは走る）。
        """
        self.get_logger().warn('slam_toolbox の再起動を検知しました。状態を再適用します')
        # 何を失ったか。破棄は先に印を下ろしてから来るので、ここでは立たない。
        if self._open_route_base:
            self._route_map_lost = True
        if self._venue_building:
            self._venue_map_lost = True
        # WS-9AL: まっさらな地図作成が始まるので、生存世代を切り替える。
        self._instance_id = self._new_instance_id()
        self._venue_dirty = False   # 1b-6 SG-B6: まっさらな地図。未保存の中身は無い
        self._venue_loaded = False   # 再起動でグラフは空。読み直すまで未読込
        self._graph_replaced = False   # 新しい世代（空の地図）
        # 空の地図を経路の地図へ書き足し保存しない（開き直すまで保存先なし）。
        self._open_route_base = ''
        self._publish_anchor('unloaded')
        self._publish_venue_status()
        self._restart_pending = True

    def _crash_mark(self) -> int:
        """いままでに数えた落ちの回数（後で _crashed_since に渡す）。"""
        self._watch_estimator()
        return self._estimator_watch.count

    def _crashed_since(self, mark: int) -> bool:
        """mark の後に推定が落ちたか。呼び出し側が self._watch_lock を持つこと。

        持ったまま地図の状態を書けば、見張りの扱いが間に挟まらない。
        """
        self._observe_estimator(planned=False)
        return self._estimator_watch.count != mark

    def _report(self, text: str):
        self._pub_last_result.publish(String(data=text))

    def _set_open_stage(self, stage: str) -> None:
        if stage != self._open_stage:
            self._open_stage = stage
            self._pub_open_stage.publish(String(data=stage))

    def _sync_estimator_restarting(self, service_ready=None) -> None:
        """O-e3: 純関数 estimator_restarting() の結果を publish する。

        変化したときだけ即 publish する（周期任せにしない）。False になったら
        破棄の締切を捨てる（締切が残っていると、後のクラッシュを計画的な
        再起動と誤認して true を出してしまうため）。
        service_ready を渡さないときはサービスに問い合わせる。kill 直後は
        発見情報が残っていて True を返すため、呼び出し側は False を渡して
        「死んだものとして扱う」こと（_cb_discard_map）。
        """
        if service_ready is None:
            service_ready = (
                self._cli_localization.service_is_ready()
                and (not self._estimator_watch.seen
                     or self._estimator_watch.running(_estimator_alive)))
        value = estimator_restarting(
            self._reload_in_progress, self._discard_deadline,
            time.monotonic(), service_ready)
        if not value:
            self._discard_deadline = None
        if value != self._estimator_restarting:
            self._estimator_restarting = value
            self._pub_restarting.publish(Bool(data=value))
        if not value and self._open_stage == 'restarting':
            # 破棄の再起動待ちが終わった（復帰検知 or 締切）。reload 系は finally で戻す。
            self._set_open_stage('')

    def _set_localization(self, enabled: bool, timeout_s: float = SERVICE_TIMEOUT_SEC) -> "str | None":
        """slam_toolbox の localization モードを切り替える。エラー文字列 or None を返す。

        /slam_toolbox/set_localization_mode (std_srvs/srv/SetBool):
        - enabled=True:  localization モード（地図凍結・自己位置推定継続）
        - enabled=False: mapping モード（地図作成）

        実機確認 (2026-09-03): サービスが存在し、success=True を返す。
        応答の success を必ず確認し、False の場合はエラー文字列を返す。
        """
        if not self._cli_localization.wait_for_service(timeout_sec=1.0):
            return 'slam_toolbox に接続できません'
        req = SetBool.Request(data=enabled)
        if timeout_s > SERVICE_TIMEOUT_SEC:
            # 再起動直後（RESTART_CALL_TIMEOUT_SEC を渡す経路だけ）: 応答なしなら
            # 短い待ちで呼び直す。全体の上限は timeout_s のまま。応答が返って
            # success=False だったときは呼び直さない（下の確認でそのまま失敗にする）。
            # ふだんの切り替え（SERVICE_TIMEOUT_SEC）は今のまま 1 回。
            result, err = localization_retry_call(
                lambda attempt_timeout: call_and_wait(
                    self, self._cli_localization, req, attempt_timeout),
                total_timeout_sec=timeout_s,
                attempt_timeout_sec=SET_LOCALIZATION_ATTEMPT_SEC)
        else:
            result, err = call_and_wait(
                self, self._cli_localization, req, timeout_s)
        if err:
            return f'set_localization_mode 呼び出し失敗: {err}'
        if result is not None and not result.success:
            msg = result.message if result.message else 'success=False'
            return f'set_localization_mode 失敗: {msg}'
        return None

    def _apply_mapping(self, active: bool, timeout_s: float = SERVICE_TIMEOUT_SEC) -> "str | None":
        """マッピングの有効/無効を切り替える。エラー文字列 or None を返す。

        地図作成中 (active=True) = localization オフ (enabled=False)。
        地図作成停止 (active=False) = localization オン (enabled=True、地図凍結・自己位置推定継続)。

        timeout_s は set_localization_mode の応答待ち。ふだんの切り替えは
        SERVICE_TIMEOUT_SEC(5s) のまま。再起動後の再適用（_check_slam_restart）は
        初回呼び出しで遅れる実績があるため RESTART_CALL_TIMEOUT_SEC(20s) を渡す（H7 差し戻し）。
        """
        err = self._set_localization(not active, timeout_s)
        if err:
            return err
        self._set_active(active)
        return None

    # ── 地図作成 開始/停止 ──────────────────────────────────
    def _on_venue_mapping_started(self) -> None:
        """画面から会場地図の作成を始めた（set_mapping／toggle）。"""
        self._venue_building = True
        # ピンが 1 つも無ければ、前の地図と突き合わせる物が無い＝作り直し。
        # ピンがあるあいだは、失った印を残す（続きから再開・破棄で下ろす）。
        if self._venue_pin_count == 0:
            self._venue_map_lost = False
        if not self._venue_map_lost:
            self._venue_dirty = True   # 1b-6 SG-B6: 画面から地図作成を始めた＝未保存
        self._venue_loaded = False   # 作成中は読み込んだ地図ではない
        self._publish_venue_status()

    def _cb_toggle(self, request, response):
        rejected = self._reject_if_mode_disallows(response)
        if rejected:
            return rejected
        rejected = self._reject_if_restarting(response)
        if rejected:
            return rejected
        with self._lock:
            err = self._apply_mapping(not self._mapping_active)
            if err is None and self._mapping_active:
                self._publish_anchor('unloaded')
                self._on_venue_mapping_started()
        return self._finish(response, err,
                            f'地図作成を{"開始" if self._mapping_active else "停止"}しました')

    def _cb_set_mapping(self, request, response):
        rejected = self._reject_if_mode_disallows(response)
        if rejected:
            return rejected
        rejected = self._reject_if_restarting(response)
        if rejected:
            return rejected
        with self._lock:
            err = self._apply_mapping(request.data)
            if err is None and self._mapping_active:
                self._publish_anchor('unloaded')
                self._on_venue_mapping_started()
        return self._finish(response, err,
                            f'地図作成を{"開始" if self._mapping_active else "停止"}しました')

    # ── 地図の保存 ──────────────────────────────────────────
    def _cb_save_map(self, request, response):
        rejected = self._reject_if_mode_disallows(response)
        if rejected:
            return rejected

        with self._lock:
            # 占有格子 (pgm + yaml)。Nav2 の map_server や外部ツールで読める形式。
            if not self._cli_save.wait_for_service(timeout_sec=1.0):
                return self._finish(response, 'slam_toolbox に接続できません', '')
            os.makedirs(os.path.dirname(self._map_basename()), exist_ok=True)
            req = SaveMap.Request()
            req.name = String(data=self._map_basename())
            result, err = call_and_wait(
                self, self._cli_save, req, SERVICE_TIMEOUT_SEC)
            if err:
                return self._finish(response, f'save_map 呼び出し失敗: {err}', '')
            # 呼び出しが成功しても結果コードで失敗を返してくる
            # (地図が1枚も無い場合など)。応答を見ないと「保存した」と嘘をつく。
            if result.result != SaveMap.Response.RESULT_SUCCESS:
                reason = ('地図がまだ生成されていません'
                          if result.result == SaveMap.Response.RESULT_NO_MAP_RECEIEVD
                          else f'result={result.result}')
                return self._finish(response, f'地図の保存に失敗: {reason}', '')

            # ポーズグラフ。占有格子と違い、読み戻して SLAM を再開できる。
            err = self._serialize(self._map_basename())
            if err:
                return self._finish(response, err, '')

        return self._finish(
            response, None, f'地図を保存しました ({self._map_basename()})')

    def _map_basename(self) -> str:
        return os.path.join(
            os.path.expanduser('~'), 'th_maps', 'th_map')

    def _serialize(self, path: str) -> "str | None":
        """ポーズグラフを path.posegraph / path.data へ書き出す。

        成否は応答ではなくファイルの実在で判定する。SerializePoseGraph.Response
        の result は slam_toolbox が早期 return したとき未設定のままとなり、
        0 (=RESULT_SUCCESS) に見えてしまうため信用できない。slam_control は
        slam_toolbox と同一コンテナで動くので、書けたかどうかは直接確認できる。
        """
        if not self._cli_serialize.wait_for_service(timeout_sec=1.0):
            return 'slam_toolbox に接続できません'
        os.makedirs(os.path.dirname(path), exist_ok=True)
        graph_path = path + '.posegraph'
        before = os.path.getmtime(graph_path) if os.path.exists(graph_path) else None

        req = SerializePoseGraph.Request()
        req.filename = path
        _, err = call_and_wait(self, self._cli_serialize, req, SERVICE_TIMEOUT_SEC)
        if err:
            return f'serialize_map 呼び出し失敗: {err}'

        if not os.path.exists(graph_path):
            return (f'ポーズグラフが書き出されませんでした ({graph_path} が無い)。'
                    ' slam_toolbox のログを確認してください')
        if before is not None and os.path.getmtime(graph_path) == before:
            return (f'ポーズグラフが更新されませんでした ({graph_path} の更新時刻が'
                    ' 変わっていない)。slam_toolbox のログを確認してください')
        return None

    # ── WS-9AL: VENUE 地図の生存世代（instance_id）────────────
    def _new_instance_id(self) -> str:
        return uuid.uuid4().hex[:12]

    def _venue_instance_id_path(self, base: str) -> str:
        return base + '.instance_id'

    def _read_venue_instance_id(self, base: str) -> str:
        """保存済み地図に紐づく instance_id を読む（無ければ空文字。instance_id
        が付く前に保存された古い地図はここが空になり、map_instance_ids_match が
        安全側に倒れて False を返す）。"""
        try:
            with open(self._venue_instance_id_path(base), 'r', encoding='utf-8') as f:
                return f.read().strip()
        except OSError:
            return ''

    def _write_venue_instance_id(self, base: str, instance_id: str) -> None:
        try:
            with open(self._venue_instance_id_path(base), 'w', encoding='utf-8') as f:
                f.write(instance_id)
        except OSError as e:
            self.get_logger().warn(f'instance_id の書き出しに失敗: {e}')

    def _publish_anchor(self, event: str) -> None:
        """map_freezer への契機の通知（map_freezer_core.ANCHOR_EVENTS）。"""
        self._anchor_seq += 1
        self._pub_anchor.publish(String(
            data=make_anchor(self._anchor_boot, self._anchor_seq, event)))

    def _publish_venue_status(self) -> None:
        msg = MapSessionStatus()
        msg.header.stamp = self.get_clock().now().to_msg()
        msg.slot = 'VENUE'
        msg.session_id = 'venue'
        msg.mode = venue_session_mode(self._mapping_active, self._venue_loaded)
        msg.dirty = self._venue_dirty
        msg.instance_id = self._instance_id
        msg.view_rotation_deg = float(self._venue_view_rotation_deg)
        msg.route_map_lost = self._route_map_lost
        msg.venue_map_lost = self._venue_map_lost
        self._pub_venue_status.publish(msg)

    def _on_venue_view_rotation(self, msg: Float32):
        """WebUI の「回す」で回した向きを受けて会場地図と一緒に保存する（D118）。"""
        base = os.path.join(self._venue_map_dir, 'map')
        written = write_venue_view_rotation(base, float(msg.data))
        if written != self._venue_view_rotation_deg:
            self._venue_view_rotation_deg = written
            self.get_logger().info(
                f'会場地図の表示の向きを {written:g}° で保存しました')
            self._publish_venue_status()
            self._publish_venue_map_info()

    # ── D159: 保存してある会場地図の情報 ─────────────────────
    def _venue_picture(self, base: str):
        """保存した会場地図の小さな絵。無い・読めないときは None。"""
        stamp = picture_stamp(base)
        if stamp is None:
            return None
        if self._venue_picture_cache[0] != stamp:
            try:
                picture = make_picture(base, VENUE_PICTURE_MAX_PX)
            except (OSError, ValueError) as e:
                self.get_logger().warn(f'会場地図の画像を読めません: {e}')
                picture = None
            self._venue_picture_cache = (stamp, picture)
        return self._venue_picture_cache[1]

    def _publish_venue_map_info(self) -> None:
        base = os.path.join(self._venue_map_dir, 'map')
        with self._venue_info_lock:
            exists = venue_map_exists(base)
            saved_at = read_saved_at(base) if exists else 0
            iid = self._read_venue_instance_id(base) if exists else ''
            count = pin_count_for(
                iid, self._pins_map_instance_id, self._venue_pin_count)
            picture = self._venue_picture(base) if exists else None
            sent = (exists, saved_at, iid, count, self._venue_view_rotation_deg,
                    None if picture is None else (
                        picture['png'], picture['resolution'],
                        picture['origin_x'], picture['origin_y']))
            if sent == self._venue_info_sent:
                return
            msg = VenueMapInfo()
            msg.header.stamp = self.get_clock().now().to_msg()
            msg.exists = exists
            msg.saved_at.sec = int(saved_at // 1_000_000_000)
            msg.saved_at.nanosec = int(saved_at % 1_000_000_000)
            msg.instance_id = iid
            msg.pin_count = count
            msg.view_rotation_deg = float(self._venue_view_rotation_deg)
            if picture is not None:
                msg.picture = MapPicture(
                    png=array.array('B', picture['png']),
                    width=picture['width'], height=picture['height'],
                    resolution=picture['resolution'],
                    origin_x=picture['origin_x'], origin_y=picture['origin_y'])
            self._pub_venue_map.publish(msg)
            self._venue_info_sent = sent

    def _snapshot_venue_picture(self) -> None:
        """会場地図の保存に成功したあと、絵の元（map.pgm／.yaml）を書き直す。

        前の地図の画像は先に消す（書き出しに失敗したら「画像なし」。古い画像に
        新しいピンを重ねない）。失敗しても会場地図の保存は成功のまま。
        **呼び出し側が self._lock を保持していること。**
        """
        base = os.path.join(self._venue_map_dir, 'map')
        try:
            for ext in ('.pgm', '.yaml'):
                if os.path.exists(base + ext):
                    os.remove(base + ext)
            err = self._save_occupancy_grid_once(base)
        except OSError as e:
            err = str(e)
        if err:
            self.get_logger().warn(f'会場地図の画像を保存できませんでした: {err}')
        self._publish_venue_map_info()

    # ── 地図の保存・再読込 (WS-9L /map_session/open) ─────────
    def _map_session_base(self, slot: str, session_id: str) -> str:
        """slot に応じた保存/読込先ベース名（拡張子なし）を作る。

        ROUTE は経路地図ディレクトリ + map_session_filename（route_record_core.
        _safe_id と同じ規則で無害化済みの id）。VENUE は試験場内地図ディレクトリ +
        'map' 固定（1 枚のみ保持。CL-M-9）。
        """
        base_dir = map_session_base_dir(slot, self._map_dir, self._venue_map_dir)
        return os.path.join(base_dir, map_session_name(slot, session_id))

    def _cb_map_session_open(self, request, response):
        err = open_session_error(request.slot, request.mode, request.session_id)
        if err:
            return self._finish(response, err, '')
        # 1b-5 (SG-A6): slot:VENUE（画面からの会場地図の保存・読み直し）には
        # 停止中だけのガードを掛ける。slot:ROUTE は教示の保存・再生の読み直しが
        # TEACH / REPLAY の最中に呼ぶ内部経路のため対象外（FSM の遷移が縛る）。
        if request.slot == 'VENUE' and request.mode == 'resume':
            # 停止中だけ・再起動中でない（set_mapping と同じ条件）。
            rejected = (self._reject_if_mode_disallows(response)
                        or self._reject_if_restarting(response))
            if rejected:
                return rejected
            with self._lock:
                self._resume_mark = self._crash_mark()
                return self._handle_venue_resume(
                    response, self._map_session_base('VENUE', request.session_id),
                    request)
        if request.slot == 'VENUE':
            if request.mode == 'reload':
                # 当日の試験画面は AT_HOME／IDLE_H で開く。ここだけ読み直しを許す。
                reason = self._venue_open_reject_reason()
                if reason is not None:
                    return self._finish(response, reason, '')
            else:
                rejected = self._reject_if_mode_disallows(response)
                if rejected:
                    return rejected

        if request.mode == 'reset':
            # 教示の開始時の地図リセット。教示の入口（ROUTE_SEL）か直前の IDLE
            # のときだけ。記録に入ったあとは拒否する（経路ごと地図が壊れる）。
            rejected = self._teach_reset_reject_reason()
            if rejected is not None:
                return self._finish(response, rejected, '')
            with self._lock:
                return self._handle_map_reset(response)

        base = self._map_session_base(request.slot, request.session_id)
        with self._lock:
            if request.mode == 'save':
                # VENUE は ROUTE と違い凍結しない（PREP は保存後も地図作成を続ける）。
                if request.slot == 'VENUE':
                    return self._handle_venue_commit(response)
                # 1b-7 SG-B12: 経路地図は旧版 1 世代を残す（VENUE は 1 枚のみ保持
                # のため回さない。Spec-params.md §6）。
                saved = self._handle_map_save(response, base, keep_previous=True)
                if saved.success:
                    self._open_route_base = base
                    self._venue_building = False
                    self._venue_loaded = False   # 最後に開いた／保存した地図は経路
                    self._publish_venue_status()
                return saved
            # WS-9Y: VENUE は呼び出し側（試験画面）が初期姿勢を渡してこないため、
            # 登録済み HOME ピンの姿勢へフォールバックする（無ければ従来どおり
            # START_AT_FIRST_NODE のまま）。request を直接書き換えて
            # _handle_map_reload には手を入れない（その中身の順序は AST テストで
            # 固定されているため）。
            if request.slot == 'VENUE':
                # WS-9AL: 読み込む地図の instance_id と、ピンが最後に保存された
                # ときの instance_id が違う（＝ bringup 再起動を挟んで地図を
                # 保存し直さないまま座標系が変わった）なら、HOME ピンの姿勢を
                # 信用しない。読み直し自体は失敗にせず、従来どおり
                # START_AT_FIRST_NODE に倒すだけ（宣言時の既存のズレ警告が
                # 最終防波堤として残る）。
                map_iid = self._read_venue_instance_id(base)
                pins_match = map_instance_ids_match(map_iid, self._pins_map_instance_id)
                has, x, y, yaw = effective_reload_pose(
                    request.has_initial_pose, request.initial_x, request.initial_y,
                    request.initial_yaw,
                    self._home_pose if pins_match else None)
                request.has_initial_pose = has
                request.initial_x = x
                request.initial_y = y
                request.initial_yaw = yaw
                mark = self._crash_mark()
                result = self._handle_map_reload(response, base, request)
                if result.success:
                    with self._watch_lock:
                        # 長い読み直しの間の落ちは、ここで数え終えてから立てる。
                        if self._crashed_since(mark):
                            return self._finish(
                                response, CRASHED_WHILE_OPENING, '')
                        self._venue_dirty = False   # 1b-6 SG-B6: 保存済みを読み直した
                        # 読み込んだ地図の instance_id は _venue_loaded を立てる前に
                        # 入れる（開いている値は、その地図の id で出す。D126）。
                        if map_iid:
                            self._instance_id = map_iid
                        else:
                            # id の付く前に保存した地図: いまの id を地図に付けておく。
                            # 付けないと開くたびに別の地図に見える（着いた印が消える）。
                            self._write_venue_instance_id(base, self._instance_id)
                            self._publish_venue_map_info()
                        self._venue_loaded = True
                        self._graph_replaced = False
                        self._venue_map_lost = False   # 会場地図を開き直した
                        self._venue_building = False
                        # D118: 読み直した会場地図に保存済みの向きを読み直す
                        # （別の PC で回した向きもここで反映される）。
                        self._venue_view_rotation_deg = read_venue_view_rotation(base)
                        # 最後に開いた地図は会場地図。前に開いた経路地図へ書き足し保存を
                        # 向けない（向けると会場地図のグラフで経路地図のファイルを上書きする）
                        self._open_route_base = ''
                        self._publish_venue_status()
                        if not pins_match and self._home_pose is not None:
                            result.message += (
                                '（注意: ピンの登録時と保存済み地図が一致していない'
                                '可能性があります。自己位置がズレていないか'
                                '確認してください）')
                return result
            # reload は ROUTE のみここに到達する（VENUE は上で return 済み）。
            mark = self._crash_mark()
            reloaded = self._handle_map_reload(response, base, request)
            if reloaded.success:
                with self._watch_lock:
                    if self._crashed_since(mark):
                        # 開いている間に落ちた＝この経路の地図も載っていない。
                        self._route_map_lost = True
                        self._publish_venue_status()
                        return self._finish(response, CRASHED_WHILE_OPENING, '')
                    self._open_route_base = base
                    self._route_map_lost = False   # 経路の地図を読み直した
                    self._venue_building = False
                    self._publish_venue_status()
            return reloaded

    def _handle_venue_resume(self, response, base: str, request):
        """試験準備の「続きから再開」（Spec-onsite.md §2）。

        前回の会場地図を（持っていなければ開いて）地図作成を続ける。開けない・
        切り替えられないときは失敗を返し、地図作成を始めない。保存してある地図と
        ピンのファイルは書き換えない。**呼び出し側が self._lock を保持していること。**
        """
        saved_iid = self._read_venue_instance_id(base)
        plan = resume_plan(
            saved_iid, self._instance_id, self._graph_replaced,
            self._venue_dirty,
            map_instance_ids_match(self._instance_id, self._pins_map_instance_id),
            os.path.exists(base + '.posegraph') and os.path.exists(base + '.data'),
            map_instance_ids_match(saved_iid, self._pins_map_instance_id),
            self._home_pose is not None)
        if plan == 'no_map':
            return self._finish(
                response, '前回の会場地図が保存されていないため、続きから始められません', '')
        if plan == 'no_home':
            return self._finish(
                response,
                '前回の会場地図に合う待機場所ピンが無いため、続きから始められません', '')
        if plan == 'continue':
            err = self._apply_mapping(True)
            if err:
                return self._finish(response, err, '')
            message = '前回の会場地図のまま地図作成を続けます'
        else:
            request.has_initial_pose = True
            request.initial_x, request.initial_y, request.initial_yaw = self._home_pose
            result = self._handle_map_reload(
                response, base, request, continue_mapping=True)
            if not result.success:
                return result
            message = '前回の会場地図を開いて、地図作成を続けます'
        with self._watch_lock:
            if self._crashed_since(self._resume_mark):
                self._set_active(False)   # 空の地図で続きを始めない（再適用が止める）
                return self._finish(response, CRASHED_WHILE_OPENING, '')
            if plan != 'continue':
                self._instance_id = saved_iid
                self._graph_replaced = False
            self._venue_dirty = True   # 終了のときに保存の確認を出す
            self._venue_loaded = False   # 作成中は読み込んだ地図ではない
            self._venue_map_lost = False   # 前の地図を開き直して続ける
            self._venue_building = True
            self._open_route_base = ''
            self._venue_view_rotation_deg = read_venue_view_rotation(base)
            self._publish_anchor('unloaded')
            self._publish_venue_status()
        return self._finish(response, None, message)

    def _verify_graph_loaded(self, base: str) -> "str | None":
        """開いた直後のグラフを別名で書き出し、大きさで読めたかを確かめる。"""
        probe = base + '.resume_check'
        files = (probe + '.posegraph', probe + '.data')
        try:
            for path in files:
                if os.path.exists(path):
                    os.remove(path)
            err = self._serialize(probe)
            if err:
                return f'前回の会場地図を読めたか確かめられません: {err}'
            # 比べるのは .data（スキャンの集まり）。.posegraph は空でも 1.2MB ほどの
            # 固定分があり、読めていないことが大きさに出ない。
            if not graph_reloaded(os.path.getsize(base + '.data'),
                                  os.path.getsize(files[1])):
                return ('前回の会場地図を読み込めませんでした'
                        '（地図ファイルが壊れている可能性があります）')
            return None
        finally:
            for path in files:
                if os.path.exists(path):
                    os.remove(path)

    def _handle_venue_commit(self, response):
        """VENUE の保存（/map_session/open slot:VENUE mode:save のサービス経路）。

        ROUTE の _handle_map_save と違い、_set_localization / _set_active は呼ばず
        地図作成モードのまま（F-32: PREP は保存後も地図作成を続けられる）。
        サービス応答は _finish で返す（effect 経由の commit_venue_map は応答なし）。
        """
        err = self._commit_venue_map()
        if err:
            return self._finish(response, err, '')
        self._snapshot_venue_picture()
        return self._finish(
            response, None, '試験場内地図を保存しました (venue/map)')

    def _commit_venue_map(self) -> "str | None":
        """venue/map へ serialize（既存の _serialize を使う）。凍結しない。

        ROUTE の save と違い地図作成モードのまま（PREP は保存後も地図作成を
        続けられる）。失敗しても PREP は続くので致命ではない。ログは呼び出し側。

        **呼び出し側が self._lock を保持していること**（self._lock は
        非再入 threading.Lock。ここで取り直すと _cb_map_session_open 経由で
        デッドロックする）。
        """
        # 見張りの周期より前の落ちを、書く直前に数える（SM-3.1.2-167）。
        self._watch_estimator()
        if self._venue_map_lost:
            return VENUE_MAP_LOST_ERROR
        base = os.path.join(self._venue_map_dir, 'map')
        err = self._serialize(base)
        if err is None:
            self._venue_dirty = False   # 1b-6 SG-B6: 保存できた
            # WS-9AL: 保存できた地図に、今の生存世代を紐づける。
            self._write_venue_instance_id(base, self._instance_id)
            # D159: 保存した日時も会場地図と一緒に書く。
            try:
                write_saved_at(base, time.time_ns())
            except OSError as e:
                self.get_logger().warn(f'保存した日時の書き出しに失敗: {e}')
            self._publish_venue_status()
        return err

    def _emit_event(self, event: str, reason: str = ''):
        """FSM へ evt.* を返す（SM-3.1.2-052。成功だけ SAVED、失敗は理由つき）。"""
        ev = StateEvent()
        ev.header.stamp = self.get_clock().now().to_msg()
        ev.event = event
        ev.source_node = 'slam_control'
        ev.arg_json = json.dumps({'reason': reason}, ensure_ascii=False) if reason else '{}'
        self._pub_event.publish(ev)

    def _on_effect(self, msg: StateEffect):
        if msg.dest != 'map_session':
            return
        if msg.name == 'commit_venue_map':
            # 1b-5: 保存も停止中だけ（サービス経路と同じ条件）。遷移表 T-PREP-12
            # が PREP/* から通るため、RETURN/PAUSE 由来の effect はここで落とす。
            rejected = self._stop_only_reject_reason()
            if rejected is not None:
                self._report(f'NG: commit_venue_map を拒否 ({rejected})')
                self.get_logger().warn(f'commit_venue_map を拒否: {rejected}')
                self._emit_event('evt.venue_map_save_failed', rejected)
                return
            with self._lock:
                err = self._commit_venue_map()
                if not err:
                    # FSM を待たせないよう、結果を返してから絵の元を書き出す。
                    self._emit_event('evt.venue_map_saved')
                    self._snapshot_venue_picture()
            if err:
                self._report(f'NG: commit_venue_map 失敗 ({err})')
                self.get_logger().warn(f'commit_venue_map 失敗: {err}')
                # 失ったことは画面の帯が出し続ける。「保存に失敗」は重ねない。
                if err != VENUE_MAP_LOST_ERROR:
                    self._emit_event('evt.venue_map_save_failed', err)
            else:
                self._report('OK: commit_venue_map (venue/map をシリアライズ)')
                self.get_logger().info('commit_venue_map OK: venue/map をシリアライズ')
        elif msg.name == 'commit_map_patch':
            # 1b-11 SG-B14: 地図更新 ON のときの「保存」（T-REPLAY-08 ほか
            # SM-3.1.2-099〜-102）。最後に開いた地図へ書き足しを確定する:
            # 会場地図を開いている（S-21）なら venue/map へ（旧版は残さない）、
            # 経路地図（S-14）なら経路地図へ（旧版 1 世代を残す。1b-7 SG-B12 と同じ規則）。
            # 走行中の保存は commit_venue_map と同じ停止中ガードで縛る。
            rejected = self._stop_only_reject_reason()
            if rejected is not None:
                self._report(f'NG: commit_map_patch を拒否 ({rejected})')
                self.get_logger().warn(f'commit_map_patch を拒否: {rejected}')
                return
            with self._lock:
                # 見張りの周期より前の落ちを、保存先を決める前に数える。
                self._watch_estimator()
                target = map_patch_target(self._open_route_base, self._venue_loaded)
                if target is None:
                    err, where = '開いている地図が無い', ''
                elif target[0] == 'VENUE':
                    err, where = self._commit_venue_patch(), 'venue/map'
                else:
                    err, where = (self._commit_route_patch(target[1]), target[1])
            if target is None:
                self._report('NG: commit_map_patch（開いている地図が無い）')
                self.get_logger().warn(
                    'commit_map_patch: 開いている地図（会場／経路）が無いため保存しない')
            elif err:
                self._report(f'NG: commit_map_patch 失敗 ({err})')
                self.get_logger().warn(f'commit_map_patch 失敗: {err}')
            else:
                self._report('OK: commit_map_patch（書き足しを確定）')
                self.get_logger().info(
                    f'commit_map_patch OK: {where} へ書き足しを確定')
        elif msg.name == 'start_measure_map':
            # 8-g P5a（SM-3.1.2-120・DetailedDesign-measure.md §6.2）: 自律測定の入口。
            # 会場地図・経路地図のファイルに触れず slam_toolbox をまっさらな地図作成にする
            # （instance_id が新しくなり、dirty は立てない）
            with self._lock:
                err = self._start_fresh_measure_mapping()
            if err:
                self._report(f'NG: start_measure_map 失敗 ({err})')
                self.get_logger().warn(f'start_measure_map 失敗: {err}')
            else:
                self._report('OK: start_measure_map（まっさらな地図作成で始めました）')
                self.get_logger().info('start_measure_map OK: まっさらな地図作成で始めました')
        else:
            self.get_logger().debug(
                f'effect {msg.name} は未処理 (dest={msg.dest})')

    def _handle_map_save(self, response, base: str, keep_previous: bool = False):
        """mapping モードのまま serialize_map で保存し、書き終えてから地図を凍結する。

        localization モードでは serialize が書き出さないので保存は必ず
        mapping モードで行う（2026-09-03 実機確認）。
        W-01 P2: 粗探索に使う占有格子（pgm＋yaml）も同じ base 名で併存させる
        （_cb_save_map の SaveMap 呼び出しと同じ流儀）。A-21: SaveMap を
        MAP_SAVE_ATTEMPTS 回までやり直し、それでも失敗したら posegraph の保存は
        成功のまま、成功のメッセージに MAP_SAVE_WARNING_TEXT を添えて返す
        （画面は RouteStatus.map_save_failed で警告を出す。route_recorder が
        実際に pgm/yaml が揃ったかを見て立てる）。
        keep_previous が真のときは、先に rotate_map_previous で既存の保存を
        旧版 1 世代へ退避する（1b-7 SG-B12。経路 JSON の .prev と対になる。
        VENUE からは呼ばない＝1 枚のみ保持）。
        保存成功後に _set_localization(True) で凍結し、self._set_active(False) で
        状態を合わせる。凍結に失敗したらエラーを返す。
        """
        if keep_previous:
            rotated = rotate_map_previous(base)
            if rotated:
                self.get_logger().info(
                    f'旧版の地図を退避した: {rotated}')
        self._publish_anchor('saving')
        warn = None
        err = self._save_occupancy_grid(base)
        if err:
            warn = MAP_SAVE_WARNING_TEXT
            self.get_logger().warn(
                f'{warn}（全域ローカライズは始点決め打ちになる）: {err}')
        err = self._serialize(base)
        if err:
            self._publish_anchor('save_failed')
            return self._finish(response, err, '')
        err = self._set_localization(True)
        if err:
            self._publish_anchor('save_failed')
            return self._finish(response, f'地図の凍結に失敗: {err}', '')
        self._set_active(False)
        self._publish_anchor('saved')
        ok = f'地図を保存しました（地図を凍結しました）: {base}.posegraph'
        if warn:
            ok = f'{ok}（注意: {warn}）'
        return self._finish(response, None, ok)

    def _commit_venue_patch(self) -> "str | None":
        """会場地図（venue/map）への書き足しの確定（S-21 の「保存」）。

        会場地図を開いている間は localization モードのまま（ROUTE の
        _commit_route_patch と同じく切り替えない）。旧版は残さない（VENUE は 1 枚のみ。
        Spec-params §6）。instance_id は変えず、今の世代をそのまま書き直す
        （ピンの map_instance_id と一致し続ける。ピンは動かさない。F-41）。
        凍結の起点を保存した地図にするため saving / saved / save_failed を出す（§4.0.2）。
        **呼び出し側が self._lock を保持していること。**
        """
        self._publish_anchor('saving')
        err = self._commit_venue_map()
        if err:
            self._publish_anchor('save_failed')
            return err
        self._snapshot_venue_picture()
        self._publish_anchor('saved')
        return None

    def _commit_route_patch(self, base: str) -> "str | None":
        """書き足しの確定（effect 経路の commit_map_patch 用）。

        _handle_map_save と同じ中身（旧版 1 世代へ退避→占有格子→serialize→
        凍結）だが、サービス応答が無い effect 経路のためエラー文字列で返す。
        **呼び出し側が self._lock を保持していること**（_commit_venue_map と同じ）。
        """
        rotated = rotate_map_previous(base)
        if rotated:
            self.get_logger().info(f'旧版の地図を退避した: {rotated}')
        self._publish_anchor('saving')
        err = self._save_occupancy_grid(base)
        if err:
            # サービス応答の無い effect 経路（S-14 の地図更新の「保存」）。
            # 画面へ返す口が無いので、成功のまま警告ログに残す（A-21。
            # 応答のある ROUTE の保存は _handle_map_save が文言も返す）。
            self.get_logger().warn(
                f'{MAP_SAVE_WARNING_TEXT}（全域ローカライズは始点決め打ちに'
                f'なる）: {err}')
        err = self._serialize(base)
        if err:
            self._publish_anchor('save_failed')
            return err
        err = self._set_localization(True)
        if err:
            self._publish_anchor('save_failed')
            return f'地図の凍結に失敗: {err}'
        self._set_active(False)
        self._publish_anchor('saved')
        return None

    def _save_occupancy_grid(self, base: str) -> "str | None":
        """SaveMap で <base>.pgm / <base>.yaml を書き出す（W-01 P2）。

        A-21: 一過性の失敗（通信が一瞬切れた瞬間の map_saver の取りこぼし等）を
        拾うため、MAP_SAVE_ATTEMPTS 回まで間を置いてやり直す。全部失敗したら
        最後のエラー文字列を返す（呼び出し側が警告に落とす）。
        """
        err = None
        for attempt in range(MAP_SAVE_ATTEMPTS):
            if attempt:
                time.sleep(MAP_SAVE_RETRY_INTERVAL_SEC)
            err = self._save_occupancy_grid_once(base)
            if err is None:
                return None
            self.get_logger().warn(
                f'占有格子（pgm/yaml）の保存に失敗'
                f'（{attempt + 1}/{MAP_SAVE_ATTEMPTS}）: {err}')
        return err

    def _save_occupancy_grid_once(self, base: str) -> "str | None":
        """占有格子の書き出しを 1 回試す（_save_occupancy_grid の中身）。

        _cb_save_map の占有格子部分と同じ呼び出し（応答待ちだけはやり直しの
        合計を抑えるため MAP_SAVE_CALL_TIMEOUT_SEC）。呼び出し失敗・応答の
        失敗コードのいずれもエラー文字列で返す。
        """
        if not self._cli_save.wait_for_service(timeout_sec=1.0):
            return 'slam_toolbox に接続できません'
        os.makedirs(os.path.dirname(base) or '.', exist_ok=True)
        req = SaveMap.Request()
        req.name = String(data=base)
        result, err = call_and_wait(
            self, self._cli_save, req, MAP_SAVE_CALL_TIMEOUT_SEC)
        if err:
            return f'save_map 呼び出し失敗: {err}'
        if result.result != SaveMap.Response.RESULT_SUCCESS:
            reason = ('地図がまだ生成されていません'
                      if result.result == SaveMap.Response.RESULT_NO_MAP_RECEIEVD
                      else f'result={result.result}')
            return f'占有格子の保存に失敗: {reason}'
        return None

    def _kill_slam_toolbox(self):
        """稼働中の slam_toolbox プロセスを SIGTERM する。落とした PID の一覧を返す。

        launch の `respawn=True` が作り直す。`_cb_discard_map` と共用。
        """
        with self._watch_lock:
            # 直前に落ちていた分は、計画の kill の前に数える。
            self._observe_estimator(planned=False)
            pids = _find_slam_toolbox_pids()
            # kill より先に伝える（終了の途中のプロセスを後継と取り違えない）。
            self._estimator_watch.planned_kill(
                i for i in (_estimator_identity(p) for p in pids)
                if i is not None)
            for pid in pids:
                try:
                    os.kill(pid, signal.SIGTERM)
                    self.get_logger().warn(
                        f'slam_toolbox (pid {pid}) を終了させました。'
                        ' respawn による再起動を待ちます')
                except OSError as e:
                    self.get_logger().warn(
                        f'slam_toolbox (pid {pid}) を終了できません: {e}')
        return pids

    def _wait_for_slam_restart(self, old_pids, timeout_s: float) -> "str | None":
        """WS-9S: SIGTERM 後、旧プロセス消失 → 新プロセスのサービス復帰まで待つ。

        戻り値: エラー文字列（タイムアウト等） or None（復帰完了）。
        """
        deadline = time.monotonic() + timeout_s
        # 1. slam_toolbox の PID が総入れ替わりするまで /proc をポーリングする
        #    （ROS グラフのタイミングに依存しない。純判定は slam_restart_complete）。
        while time.monotonic() < deadline:
            if slam_restart_complete(old_pids, _find_slam_toolbox_pids()):
                break
            time.sleep(0.5)
        else:
            return 'slam_toolbox が再起動しませんでした（respawn 待ちタイムアウト）'
        # 後継をここで覚える（見張りの周期より先に落ちても数えられるように）。
        self._watch_estimator()
        # 2. 新ノードのサービスが出そろうのを待つ。
        remaining = max(1.0, deadline - time.monotonic())
        if not self._cli_deserialize.wait_for_service(timeout_sec=remaining):
            return 'slam_toolbox の deserialize_map サービスが復帰しません'
        if not self._cli_localization.wait_for_service(timeout_sec=5.0):
            return 'slam_toolbox の set_localization_mode サービスが復帰しません'
        return None

    def _monotonic(self) -> float:
        """いまの monotonic 秒。試験で時計を差し替えられるよう 1 か所にまとめる。"""
        return time.monotonic()

    def _warmup_deserialize(self, match_type: int = 3) -> "str | None":
        """deserialize_map の返事の通り道がつながるまで、空のファイル名で呼び直す。

        作り直した直後は DDS の発見が片側だけ済んでいて、slam_toolbox が処理済みの
        返事を捨てる（"failed to send response ... (timeout)"）。ファイル名を空に
        した deserialize_map は slam_toolbox 側で何もしない（地図は変わらない）ので、
        返事が返ることだけを確かめるのに使える。返事が来たら中身に関わらず止める。
        上限まで来なければエラー文字列を返す（本物は呼ばない）。
        """
        req = DeserializePoseGraph.Request()
        req.filename = ''
        req.match_type = match_type   # 空のファイル名なので何もしない
        _result, err = response_retry_call(
            lambda attempt_timeout: call_and_wait(
                self, self._cli_deserialize, req, attempt_timeout),
            total_timeout_sec=RESTART_CALL_TIMEOUT_SEC,
            attempt_timeout_sec=DESERIALIZE_WARMUP_ATTEMPT_SEC,
            now=self._monotonic)
        if err:
            return ('deserialize_map の返事が届きません'
                    f'（slam_toolbox と通じていません）: {err}')
        return None

    def _handle_map_reload(self, response, base: str, request=None,
                           continue_mapping: bool = False):
        """slam_toolbox を作り直してから deserialize_map で地図を読み直す（WS-9S）。

        順序: (ファイル存在確認) → slam_toolbox を SIGTERM して respawn を待つ
              → _set_localization(True) → 返事の通り道の確かめ（空のファイル名で
              deserialize_map を呼び直す） → deserialize_map を **1 回だけ**

        #92: 作り直した直後は deserialize_map の返事の通り道がまだつながって
        いないことがある。本物を呼ぶ前に、ファイル名を空にした deserialize_map
        （slam_toolbox 側では何もしない）で返事が返ることだけを確かめる。返事が
        来なければ本物は呼ばずに失敗にする（地図は読めているのに 60 秒待って
        失敗し、地図も捨てていた）。

        WS-9S: 経路選択のたび長寿命ノードへ deserialize を反復するとポーズグラフが
        上乗せされ、`/map` が選択のたび形を変え `map→odom` が数 m 飛ぶ（2026-09-04
        実機で確定）。まっさらなノードに deserialize を 1 回、が本来の使い方。

        LocalizationSlamToolbox 側が match_type を扱うため、localization モードに
        入ってから読み直す（2026-09-03 実機確認。順序は AST テストで固定）。

        - req.filename = base（slam_toolbox が .posegraph を付けるため拡張子なし）
        - req.match_type = deserialize_match_type(request.has_initial_pose)
        - has_initial_pose なら req.initial_pose.x/.y/.theta に経路始点を設定
        - 再生中は localization モードのまま維持し、地図作成（mapping）には戻さない
          （戻すと地図が汚れ自己位置が発散する。ここが欠陥の中心）。
        - _set_active(False) で「地図作成停止」を publish する。

        continue_mapping=True（「続きから再開」）は、localization にせず地図作成
        モードのまま START_AT_GIVEN_POSE で読み、読めたことを確かめてから
        「地図作成中」にする。失敗したら空の地図を凍結して地図作成を始めない。
        """
        graph_path = base + '.posegraph'
        data_path = base + '.data'
        # kill する前にファイルの有無を確認して fail-fast する（無いのに slam を
        # 落とすと自己位置補正が無駄に止まる）。
        if not os.path.exists(graph_path):
            return self._finish(
                response, f'地図ファイルが無いため読み直せません ({graph_path})', '')
        if not os.path.exists(data_path):
            return self._finish(
                response, f'地図データファイルが無いため読み直せません ({data_path})', '')

        # kill の前に立てる。kill 直後に _check_slam_restart が「クラッシュした」と
        # 誤認するのを防ぐ（この関数は self._lock を持って呼ばれている）。
        self._reload_in_progress = True
        # 作り直すので、いま載っている会場地図は失われる（成功時に呼び出し側が立て直す）。
        self._venue_loaded = False
        self._graph_replaced = True
        reload_ok = False
        # O-e3: kill の前に true（_reload_in_progress と同じ区間）。
        self._sync_estimator_restarting()
        self._set_open_stage('restarting')
        try:
            old_pids = self._kill_slam_toolbox()
            if not old_pids:
                self.get_logger().warn(
                    'slam_toolbox のプロセスが見つかりません。respawn 待ちに入ります'
                    '（サービス復帰を待って読み直しを試みます）')

            err = self._wait_for_slam_restart(old_pids, RESPAWN_WAIT_SEC)
            if err:
                return self._finish(response, err, '')

            # WS-9N: localization モードへ切り替えて地図を凍結する
            # (/slam_toolbox/set_localization_mode)。再起動直後の初回なので
            # SERVICE_TIMEOUT_SEC(5s) ではなく RESTART_CALL_TIMEOUT_SEC(20s) を使う（H7）。
            if continue_mapping:
                # 読んだあとに切り替えると初期姿勢が失われて地図が壊れるので、
                # 地図作成モードを先に確かめてから読む。
                err = self._set_localization(False, RESTART_CALL_TIMEOUT_SEC)
                if err:
                    return self._finish(response, f'mapping モード切替失敗: {err}', '')
            else:
                err = self._set_localization(True, RESTART_CALL_TIMEOUT_SEC)
                if err:
                    return self._finish(
                        response, f'localization モード切替失敗: {err}', '')

            # #92: 本物を呼ぶ前に、deserialize_map の返事の通り道がつながったかを
            # 空のファイル名で確かめる（slam_toolbox 側では何もしない）。ここで
            # 返事が来ないまま本物を呼ぶと、地図は読めているのに返事を捨てられ、
            # DESERIALIZE_TIMEOUT_SEC(60 秒) 待って失敗していた。
            self._set_open_stage('loading')
            err = self._warmup_deserialize(
                MATCH_START_AT_GIVEN_POSE if continue_mapping else 3)
            if err:
                return self._finish(response, err, '')

            # map_freezer: ここから deserialize が終わるまでに届く地図が、開いた地図の
            # 写しになる。respawn 済みでグラフは空なので、これより前の地図は含まれない。
            self._publish_anchor('opening')
            req = DeserializePoseGraph.Request()
            req.filename = base   # WS-9M: slam_toolbox が `.posegraph` を付けるため拡張子なし
            has_init = bool(getattr(request, 'has_initial_pose', False)) if request else False
            req.match_type = (MATCH_START_AT_GIVEN_POSE if continue_mapping
                              else deserialize_match_type(has_init))
            if has_init:
                req.initial_pose.x = float(request.initial_x)
                req.initial_pose.y = float(request.initial_y)
                req.initial_pose.theta = float(request.initial_yaw)

            _result, err = call_and_wait(
                self, self._cli_deserialize, req, DESERIALIZE_TIMEOUT_SEC)
            if err:
                return self._finish(response, f'deserialize_map 呼び出し失敗: {err}', '')

            if continue_mapping:
                err = self._verify_graph_loaded(base)
                if err:
                    return self._finish(response, err, '')
            # 再生中は localization モードのまま維持（地図作成に戻さない）。
            # 「続きから再開」は地図作成中。
            self._set_active(continue_mapping)
            # サービス復帰は確認済み。次周期の _check_slam_restart に
            # 「再起動を検知」させて余計なモード再適用を走らせない。
            self._slam_ready = True
            self._restart_pending = False   # モードはこの読み直しが後継へ入れた
            reload_ok = True
            self._publish_anchor('opened')
        finally:
            self._set_open_stage('')
            if not reload_ok:
                # kill 済みなので前の地図は無く、読み直しも済んでいない
                self._publish_anchor('unloaded')
                if continue_mapping:
                    self._freeze_blank_map()
            # 印を下ろす前に後継を覚える（直後に落ちたら数えるため）。
            self._watch_estimator()
            self._reload_in_progress = False
            # O-e3: finally で必ず下ろす（例外・タイムアウトでも true のままにしない）。
            self._sync_estimator_restarting()

        return self._finish(
            response, None,
            '地図を読み直しました（地図を凍結して自己位置推定に切り替えました）')

    def _freeze_blank_map(self) -> None:
        """「続きから再開」で開けなかったあとに、地図作成を始めない。

        作り直した slam_toolbox は地図作成モードの空の地図。凍結して停止中にする
        （凍結できなくても停止中の扱いにする。再起動の再適用がそれを入れ直す）。
        """
        err = self._set_localization(True)
        if err:
            self.get_logger().warn(f'空の地図の凍結に失敗: {err}')
        self._set_active(False)

    def _start_fresh_measure_mapping(self) -> "str | None":
        """slam_toolbox を作り直し、まっさらな地図作成から始める。

        8-g P5a（effect start_measure_map）が使う。会場地図・経路地図のファイルには
        触れず（読み込まず・書き出さず）、instance_id を新しくし、dirty は立てない。
        順序は _handle_map_reload と同じ（kill の前に再起動中を立てる → respawn を待つ）で、
        deserialize だけ行わず、mapping モードのまま始める。
        **呼び出し側が self._lock を保持していること。** エラーの文字列（または None）。
        """
        self._reload_in_progress = True
        self._venue_building = False   # 会場地図を作っているのではなくなる
        self._sync_estimator_restarting()
        self._set_open_stage('restarting')
        try:
            old_pids = self._kill_slam_toolbox()
            if not old_pids:
                self.get_logger().warn(
                    'slam_toolbox のプロセスが見つかりません。respawn 待ちに入ります')
            err = self._wait_for_slam_restart(old_pids, RESPAWN_WAIT_SEC)
            if err:
                return err
            # 再起動したノードは mapping モードで立ち上がる。明示しておく
            # （前回が localization で凍結されていても必ず作成中から始める）。
            # 再起動直後の初回なので長い待ちを使う（H7）。
            err = self._set_localization(False, RESTART_CALL_TIMEOUT_SEC)
            if err:
                return f'mapping モード切替失敗: {err}'
            self._set_active(True)
            self._slam_ready = True
            self._restart_pending = False   # モードはここで後継へ入れた
            self._open_route_base = ''   # 前の経路の地図への書き足し保存を向けない
            self._instance_id = self._new_instance_id()
            self._graph_replaced = False
            self._venue_dirty = False
            self._venue_loaded = False
            self._publish_venue_status()
            return None
        finally:
            self._set_open_stage('')
            # 途中で失敗しても、kill した時点で前の地図は無い
            self._publish_anchor('unloaded')
            self._watch_estimator()   # 印を下ろす前に後継を覚える
            self._reload_in_progress = False
            self._sync_estimator_restarting()

    # 呼び出し側（/map_session/open の reset）が _lock を保持して呼ぶ版。
    # 挙動は従来どおり（教示の開始時に slam_toolbox を作り直す）。
    def _handle_map_reset(self, response):
        err = self._start_fresh_measure_mapping()
        return self._finish(
            response, err, '地図をまっさらに戻しました（地図作成を始めました）')

    # ── 地図の破棄 ──────────────────────────────────────────
    def _cb_discard_map(self, request, response):
        """slam_toolbox を作り直して地図を捨てる。

        slam_toolbox にポーズグラフを空へ戻すサービスは無い。当初は起動直後の
        空グラフを `deserialize_map` で読み戻す方式にしていたが、2026-08-07 の
        実機で **slam_toolbox が SIGSEGV で落ちた**。空に近いグラフの読み込みは
        想定されていないと判断し廃止した。

        代わりにプロセスごと終了させ、`bringup.launch.py` の `respawn=True` で
        真っさらに立ち上げ直す。モードの再適用は後継が立ってから
        _check_slam_restart() が行うため、ここでは起き直りを待たない。
        """
        rejected = self._reject_if_mode_disallows(response)
        if rejected:
            return rejected

        with self._lock:
            if not _find_slam_toolbox_pids():
                return self._finish(
                    response, 'slam_toolbox のプロセスが見つかりません', '')
            # 破棄後は「地図作成停止」状態から始める（起動直後と同じ）。
            # 再起動した slam_toolbox は mapping モードで立ち上がるので、
            # _check_slam_restart がこの値を見て停止状態を入れ直す。
            self._set_active(False)
            self._venue_dirty = False   # 1b-6 SG-B6: 捨てた＝未保存は残らない
            self._venue_loaded = False
            self._graph_replaced = True
            # 破棄は計画した操作。先に下ろして「失った」にしない。作っていた地図の
            # 失った印も、捨てたので解ける。
            self._open_route_base = ''
            self._venue_building = False
            self._venue_map_lost = False
            self._publish_venue_status()
            self._publish_anchor('unloaded')
            # _handle_map_reload と違い、ここは respawn を待たない。再起動の検知と
            # モード再適用は _check_slam_restart() に任せる（従来どおり即返す）。
            self._kill_slam_toolbox()
            # 起き直りが速いとサービスの途切れが見えないので、ここで扱う。
            # 見張りがプロセスを追えていないときはサービスの出入りに任せる。
            with self._watch_lock:
                if self._estimator_watch.seen:
                    self._handle_estimator_replaced()
            # O-e3: kill で true。下ろすのは「サービスが戻ったのを
            # _check_slam_restart が検知したとき」または「RESPAWN_WAIT_SEC 経過」
            # の早い方（_sync_estimator_restarting が締切で下ろす）。
            # kill 直後はサービス発見情報が残っていて ready に見えるため、
            # 死んだものとして扱って即 true を出す（遅れると node_down が先に発火する）。
            self._discard_deadline = time.monotonic() + RESPAWN_WAIT_SEC
            self._sync_estimator_restarting(service_ready=False)
            self._set_open_stage('restarting')

        return self._finish(
            response, None, '地図を破棄しました（slam_toolbox を再起動中）')

    def _finish(self, response, err: "str | None", ok_message: str):
        if err:
            response.success = False
            response.message = err
            self.get_logger().warn(err)
            self._report(f'NG: {err}')
        else:
            response.success = True
            response.message = ok_message
            self.get_logger().info(ok_message)
            self._report(f'OK: {ok_message}')
        return response

    # ── 起動時の初期化 ──────────────────────────────────────
    def _startup(self):
        """起動時の初期モードを確定させる。

        既定 (startup_mapping=false): 地図作成停止（localization モード）へ倒す。
        slam_toolbox は起動直後 mapping モード（=地図作成中）で立ち上がるため、
        ここで倒さないと「停止中」と表示したまま地図が更新され続ける。Spec-transit.md §4.2.1
        §8 の「起動直後は地図作成を停止した状態にする」を満たすための処理。

        WS-8B (startup_mapping=true): 倒さず mapping のまま。教示・再生が
        map→odom の連続補正を必要とするため。ローカル状態は mapping 有効で始める。
        """
        if self._startup_mapping:
            self._set_active(True)
            self.get_logger().info(
                '初期状態: 地図作成 継続（WS-8B / startup_mapping=true。'
                '地図は再読込時に localization モードで凍結する）')
            self._slam_ready = self._cli_localization.service_is_ready()
            return

        if not self._cli_localization.wait_for_service(
                timeout_sec=STARTUP_SERVICE_TIMEOUT_SEC):
            self.get_logger().warn(
                'slam_toolbox 未起動のため初期化をスキップします '
                '(地図作成が停止されていない可能性があります。'
                'WebUI から明示的に開始/停止し直してください)')
            return

        err = self._apply_mapping(False)
        if err:
            self.get_logger().warn(f'初期モード設定に失敗: {err}')
            return
        self.get_logger().info('初期状態: 地図作成停止（自己位置推定は継続）')
        # ここまで来た＝サービスは見えている。以降の消失→再出現を再起動として
        # 扱えるよう基準を確定させる (_check_slam_restart)
        self._slam_ready = True


def main(args=None):
    rclpy.init(args=args)
    node = SlamControl()
    # WS-9U: call_and_wait はポーリング中に worker スレッドを塞ぐので下限 4 本。
    executor = MultiThreadedExecutor(num_threads=4)
    node._executor = executor
    executor.add_node(node)
    node._startup()
    try:
        executor.spin()
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
