// ros/topics.js — topic/service names and rosbridge message-type strings
// used by the shell. Every name under TOPICS / SERVICES must exist in
// names.json's `endpoints` (topics union services) — see
// test/unit/topics-in-dictionary.test.js and DetailedDesign-webui.md §9.1.
// Screens (WP-UI-02+) add their own topics as those packets land; this file
// only carries what the shell itself talks to.

export const TOPICS = {
  SYSTEM_STATE: '/system/state',
  PARAMS_STATUS: '/system/params_status',
  ACTIVE_SCREEN: '/ui/active_screen',
  ESTOP_UI: '/safety/estop_ui',
  // WP-UI-02: WP-UI-01's own §3.1 already listed this sub (header fault
  // display, W-1), but it wasn't wired up -- see DetailedDesign-wp1.md
  // WP-UI-01 §11 "W-1 generalization".
  SAFETY_FAULT: '/safety/fault',
  // いま立っているフォルト種別の集合（Spec-safety.md §3.5.5）。RELIABLE＋
  // TRANSIENT_LOCAL・depth 1。/safety/fault は最新 1 件しか持たないため、
  // LIDAR_LOST と ESP32_DISCONNECTED が同時に立つと後者を取りこぼす（2026-11-10）。
  ACTIVE_FAULTS: '/safety/active_faults',
  // フォルトの履歴（Spec-safety.md §3.5.5）。RELIABLE＋TRANSIENT_LOCAL・depth 1 で
  // 最新の 1 通（直近 50 件）。**TOPICS に置くこと**（SERVICES に置いたせいで
  // TOPICS.FAULT_HISTORY が undefined のまま購読が張られず、実機で履歴が 1 件も
  // 届かなかった。2026-10-13）。
  FAULT_HISTORY: '/system/fault_history',
  // 地図の読み込み状態（slam_control。slot:VENUE の mode が MAPPING / LOCALIZING /
  // UNLOADED）。RELIABLE＋TRANSIENT_LOCAL・depth 1。**TOPICS に置くこと**（購読が
  // undefined にならないよう topics-defined.test.js で縛る）。S-21 の「会場地図を開いた」の正本。
  MAP_SESSION_STATUS: '/map_session/status',
  // D159: 保存した会場地図の絵・日時・ピンの件数（VenueMapInfo。transient_local）。
  VENUE_MAP: '/map_session/venue_map',
  // WP-UI-03 (DetailedDesign-wp3.md §3.1): the two topics useJogLease
  // publishes. /ui/jog_lease carries this client's id (not a /system/trigger
  // call -- a synchronous rosbridge round-trip 5x/s would stall on WiFi
  // gaps, DetailedDesign-webui.md §5); /cmd_vel_manual_raw is the raw
  // velocity in front of jog_gate (WebUI is the only /cmd_vel_manual_raw
  // publisher and it only ever reaches the motor through jog_gate ->
  // twist_mux -> obstacle_limiter).
  JOG_LEASE: '/ui/jog_lease',
  // A-15: W-6 を開いている間の心拍（client_id。ジョグのリースとは別。useManualPanelHeartbeat.js）。
  MANUAL_PANEL: '/ui/manual_panel',
  CMD_VEL_MANUAL_RAW: '/cmd_vel_manual_raw',
  // WP-TRANSIT-01 §3.1: obstacle_limiter の出力（action / nearest_obstacle_m /
  // applied_limit_mps）。publisher は 20Hz best_effort なので SubscribeOptions
  // も合わせる。S-11 の障害物警告表示に使う。
  LIMITER_STATUS: '/safety/limiter_status',
  // D147: 追従が自分から止まった理由と、止めている物の点（follow_runner。useFollowHold.js）。
  FOLLOW_HOLD: '/follow/hold',
  // DC-5: カメラだけが見つけた障害物の警告（std_msgs/String の JSON。機体の depth_brake。useDepthBrake.js）。
  DEPTH_BRAKE: '/depth_camera/brake',
  // DC-7: 障害物の 3D 地図の状態（JSON）と、真上から見たカメラの色の絵（機体の depth_map。useMapColor.js）。
  DEPTH_MAP_STATUS: '/depth_map/status',
  DEPTH_MAP_PICTURE: '/depth_map/picture',
  // DC-10: 3D 地図の全部のマス（parts/Map3D.jsx。3D を開いている間だけ購読する）
  DEPTH_MAP_VOXELS: '/depth_map/voxels',
  // P5 / demo-teach-replay: 教示（手動）S-13 と 教示再生 S-14 が使う経路一覧・
  // 記録状況。route_recorder（教示中）/ replay_runner（再生中）が publish する。
  ROUTE_CATALOG: '/route/catalog',
  ROUTE_STATUS: '/route/status',
  // D158: 消して、まだ元に戻せる経路（RouteList。新しく消した順。transient_local）。
  ROUTE_TRASH: '/route/trash',
  // WS-3 / demo-teach-replay: 教示・再生の経路プレビュー（nav_msgs/Path、odom フレーム、
  // reliable depth1 2Hz）。route_recorder / replay_runner が publish する。
  // /odom と /scan_filtered は辞書に載るが、useRosbridge.js が /scan_filtered を
  // 直書きしている両例に倣い、本パケットでは hook/コンポーネント側でローカル定数に
  // している（topics.js には増やさない）。
  ROUTE_PREVIEW: '/route/preview',
  // WP-UI-06: S-20 試験準備。試験場内地図のピン一覧（PinList、transient_local）。
  ONSITE_PINS: '/onsite/pins',
  // D126・D127: 着いた配電盤と次の行き先（PanelProgress、transient_local。pin_registrar）。
  // 「次の配電盤」は機体が決め、画面は表示して送るだけ。
  PANEL_PROGRESS: '/onsite/panel_progress',
  // WP-UI-06: 対象選択の候補（PersonTargets。candidates は base_link 相対）。
  PERSON_TARGETS: '/person/targets',
  // WP-UI-07: S-21 試験。呼び寄せの退避待ち状態（WaitClearStatus、5Hz・
  // wait_clear_gate が SUMMON/WAIT_CLEAR の間だけ配信）。
  WAIT_CLEAR: '/onsite/wait_clear',
  // WP-DEV-01B: 開発モードの現在状態（connectivity_checker が std_msgs/String
  // に JSON で 1Hz・transient_local 配信。names.json の endpoints にある）。
  DEV_MODE: '/system/dev_mode',
  // S-00 の機器別の行（Spec-webui.md §3.1）。connectivity_checker が項目別の状態を
  // std_msgs/String の JSON で transient_local・1Hz 配信。names.json の endpoints にある。
  LINK_STATUS: '/system/link_status',
  // WP-UI-08: S-30 始業点検。opcheck_runner が発行する判定結果（CheckStatus）。
  // reliable depth5。names.json の endpoints にある。
  OPCHECK_STATUS: '/opcheck/status',
  // 起動時の自動点検（Spec-ops.md §2.6）。opcheck_auto が総合ステータスを
  // std_msgs/String の JSON で transient_local・1Hz 配信（S-00 / S-01 用）。
  // names.json の endpoints にある。
  AUTO_CHECK: '/opcheck/auto_status',
  // WP-UI-08: S-30 項目2（モーター確認）の指令 vs 実測（ros/useWheelSpeeds.js）。
  // 型は同じ th_system_msgs/WheelFeedback を esp32_bridge が両方向に使い回す。
  WHEEL_FEEDBACK: '/esp32/wheel_feedback',
  WHEEL_CMD_SPEED: '/esp32/wheel_cmd_speed',
  // SG-C13: S-30 IMU の校正状態（std_msgs/UInt8）と LiDAR の生スキャン（死角除去前）。
  IMU_CALIB_STATUS: '/esp32/imu_calib_status',
  SCAN: '/scan',
  // WP-UI-08 / WP-MAINT-03: S-40 校正。calib_runner が発行する進行状況（CalibStatus。
  // reliable depth5。detail は JSON 文字列）。names.json の endpoints にある。
  CALIB_STATUS: '/calib/status',
  // 1b-6 (SG-B2): 機体側から WebUI 宛ての案内 (StateEffect。state_manager が
  // publish。names.json の endpoints にある)。
  SYSTEM_EFFECT: '/system/effect',
  // Spec-safety §11: 機体スピーカーの報知判定（speaker_announcer が
  // std_msgs/String の JSON で 2Hz・transient_local 配信）とラズパイの再生状態
  // （1Hz・transient_local）。**TOPICS に置くこと**（SERVICES に置くと購読が
  // undefined になる。2026-10-13 の実機の再発防止。names.json の endpoints にある）。
  SPEAKER_CUE: '/speaker/cue',
  SPEAKER_STATUS: '/speaker/status',
  // 8-g P5a-ui: 自律測定（AUTO_MEASURE）の画面（S-60）と S-01 の「自律測定」が
  // 読む測定機能の生存（/measure/status。MeasureStatus は names.json の msgs）。
  // transient_local、depth 1（DetailedDesign-measure.md §2）。
  MEASURE_STATUS: '/measure/status',
}

export const SERVICES = {
  SYSTEM_TRIGGER: '/system/trigger',
  // std_srvs/Trigger, not th_system_msgs/UiTrigger -- see ros/useStdTrigger.js.
  SHUTDOWN_PREPARE: '/shutdown/prepare',
  SHUTDOWN_EXECUTE: '/shutdown/execute',
  // WP-UI-06: S-20。2 点指示（two_point）とピンの改名/削除（edit_pin）。
  ONSITE_TWO_POINT: '/onsite/two_point',
  // 2026-11-30 D114: 経路の削除（names.json の endpoints に既にある）。
  ROUTE_DELETE: '/route/delete',
  // D158: 消した経路を元に戻す。D157: 選んだ 1 件の経路と地図の絵（同じ名前のトピックとは別）。
  ROUTE_RESTORE: '/route/restore',
  ROUTE_PREVIEW: '/route/preview',
  ONSITE_EDIT_PIN: '/onsite/edit_pin',
  // brief-onsite-register-fix REG-2: 機体姿勢での直接登録（/onsite/register_pin,
  // RegisterPin.srv, method=ROBOT_POSE）。names.json の endpoints に既にあるので
  // 辞書ゲートを通る。
  ONSITE_REGISTER_PIN: '/onsite/register_pin',
  // 2026-11-27 D58: 待機場所の宣言（/onsite/declare_home・DeclareHome）は廃止され
  // 機体側に無いので、ここにも names.json にも載せない。
  // brief-onsite-fix E: 保存した会場地図（slot:VENUE）を当日に読み直す。
  // S-21 の「保存した会場地図を開く」ボタンが呼ぶ（slam_control /map_session/open）。
  MAP_SESSION_OPEN: '/map_session/open',
  // brief-tracker-default-off §3.4: /system/set_flag（th_state のフラグ変更。
  // 「人検出を開始/停止」が tracker_enabled を切り替える。names.json の
  // endpoints に既にあるので辞書ゲートを通る）。
  SET_FLAG: '/system/set_flag',
  // WP-UI-08: S-30 の ESTOP 項目。目視確認の回答（AnswerCheck）。opcheck_runner
  // が受ける直接サービスで、FSM トリガではない。names.json の endpoints にある。
  // 項目の選択自体は /system/trigger の ui.check_item（T-OPC-01 が
  // start_monitor effect を opcheck_runner へ送る）で行う — /opcheck/run_item
  // (RunCheck) は使わない。それを呼ぶと FSM を経由せず RUNNING_CHECK に遷移
  // しないまま opcheck_runner だけが項目を開始し、画面と FSM の状態がずれる。
  OPCHECK_ANSWER: '/opcheck/answer',
  // WP-MAINT-03: S-40 校正。項目の選択・次へ・中断は /system/trigger（ui.calib_item /
  // ui.calib_next / ui.abort）で行い、ここの 3 つは FSM を経由しない直接サービス。
  // 実測値の入力（SubmitCalib）・再走行（StartCalib）・履歴のロールバック（RollbackCalib）。
  // /calib/apply は使わない（適用は FSM の ui.calib_next → apply_and_verify が進める）。
  CALIB_SUBMIT: '/calib/submit',
  CALIB_START: '/calib/start',
  CALIB_ROLLBACK: '/calib/rollback',
  // SG-B8: S-50 の速度プリセット区画。/params/get で効き値と保存済み上書きを
  // 読み、/params/set で出どころ付きで保存する（次の起動から効く）。
  // どちらも names.json の endpoints にあるので辞書ゲートを通る。
  PARAMS_GET: '/params/get',
  PARAMS_SET: '/params/set',
}

export const MSG_TYPES = {
  SYSTEM_STATE: 'th_system_msgs/SystemState',
  PARAMS_STATUS: 'th_system_msgs/ParamsStatus',
  ACTIVE_SCREEN: 'th_system_msgs/ActiveScreen',
  BOOL: 'std_msgs/Bool',
  FAULT_STATUS: 'th_system_msgs/FaultStatus',
  ACTIVE_FAULTS: 'th_system_msgs/ActiveFaults',
  FAULT_HISTORY: 'th_system_msgs/FaultHistory',
  MAP_SESSION_STATUS: 'th_system_msgs/MapSessionStatus',
  VENUE_MAP_INFO: 'th_system_msgs/VenueMapInfo',
  MAP_PICTURE: 'th_system_msgs/MapPicture',
  MAP_VOXELS: 'th_system_msgs/MapVoxels',
  PANEL_PROGRESS: 'th_system_msgs/PanelProgress',
  // WP-UI-03: geometry_msgs/Twist (roslib shorthand "geometry_msgs/Twist")
  // and std_msgs/String are both built into roslib, no custom message.
  TWIST: 'geometry_msgs/Twist',
  STRING: 'std_msgs/String',
  // WP-TRANSIT-01 §3.1: LimiterStatus は names.json の msgs にも載っている
  //（既存メッセージ型）。best_effort publisher なので subscribeOptions を
  // 使う側で合わせること（この定数は型名だけ）。
  LIMITER_STATUS: 'th_system_msgs/LimiterStatus',
  FOLLOW_HOLD: 'th_system_msgs/FollowHold',
  // P5 / demo-teach-replay: RouteList / RouteStatus は names.json に載っている
  //（P4.5 で /route/catalog・/route/status を endpoints に追加済み）。
  ROUTE_LIST: 'th_system_msgs/RouteList',
  ROUTE_STATUS: 'th_system_msgs/RouteStatus',
  // WS-3 / demo-teach-replay: /route/preview は nav_msgs/Path（names.json の
  // endpoints にある）。
  PATH: 'nav_msgs/Path',
  // WP-UI-06: S-20。PinList / PersonTargets は names.json の msgs に載っている。
  PIN_LIST: 'th_system_msgs/PinList',
  PERSON_TARGETS: 'th_system_msgs/PersonTargets',
  // WP-UI-07: S-21。待機場所宣言済み（home_declarer が latched 配信）。
  BOOL: 'std_msgs/Bool',
  WAIT_CLEAR: 'th_system_msgs/WaitClearStatus',
  // WS-9AB: S-20。壁近接警告（pin_registrar が latched 配信）。名前は
  // names.json 辞書に無いので usePinWarning.js のローカル定数で購読する。
  PIN_WARNING: 'th_system_msgs/PinWarning',
  // WP-UI-08: S-30。始業点検の判定結果。
  CHECK_STATUS: 'th_system_msgs/CheckStatus',
  // WheelFeedback は WP-UI-08 の項目2（モーター確認）で指令/実測の両方に使う
  // （esp32_bridge が同型を両方向で使い回す。DetailedDesign-webui.md §3）。
  WHEEL_FEEDBACK: 'th_system_msgs/WheelFeedback',
  // WP-MAINT-03: S-40。校正の進行状況。
  CALIB_STATUS: 'th_system_msgs/CalibStatus',
  // 1b-6 (SG-B2): /system/effect の型 (names.json の msgs にある)。
  STATE_EFFECT: 'th_system_msgs/StateEffect',
  // 8-g P5a-ui: /measure/status（MeasureStatus）。S-60 の状態表示と S-01 の
  // 「自律測定」の入口の link_ok 判定に使う。
  MEASURE_STATUS: 'th_system_msgs/MeasureStatus',
}

export const SRV_TYPES = {
  UI_TRIGGER: 'th_system_msgs/UiTrigger',
  STD_TRIGGER: 'std_srvs/Trigger',
  // WP-UI-06: S-20。2 点指示 / ピン編集。
  ONSITE_TWO_POINT: 'th_system_msgs/TwoPointPress',
  ONSITE_EDIT_PIN: 'th_system_msgs/EditPin',
  // REG-2: 機体姿勢での直接登録。
  ONSITE_REGISTER_PIN: 'th_system_msgs/RegisterPin',
  // S-21。ピン選択（select_pin はサービス名が names.json に無いため
  // S21Test 側のローカル定数で呼ぶ。型はここ）。待機場所宣言（D58 廃止）は無い。
  ONSITE_SELECT_PIN: 'th_system_msgs/GoToPanel',
  // brief-onsite-fix E: /map_session/open の SRV 型。
  MAP_SESSION_OPEN: 'th_system_msgs/OpenMapSession',
  // brief-tracker-default-off §3.4: /system/set_flag の SRV 型。
  SET_FLAG: 'th_system_msgs/SetFlag',
  // WS-9AB: 壁近接警告の 3 択（place / retreat / cancel）。名前は
  // useOnsiteService.js のローカル定数で扱う（select_pin と同型）。
  ONSITE_RESOLVE_PIN: 'th_system_msgs/ResolvePin',
  // WP-UI-08: S-30 の ESTOP 項目の目視確認回答。
  OPCHECK_ANSWER: 'th_system_msgs/AnswerCheck',
  // 2026-11-30 D114: 教示経路の削除（/route/delete。route_recorder が受ける）。
  // サービス名は names.json の endpoints に既にあるので辞書ゲートを通る。
  ROUTE_DELETE: 'th_system_msgs/DeleteRoute',
  ROUTE_RESTORE: 'th_system_msgs/RestoreRoute',
  ROUTE_PREVIEW: 'th_system_msgs/GetRoutePreview',
  // WP-MAINT-03: S-40 の直接サービス 3 つ。
  CALIB_SUBMIT: 'th_system_msgs/SubmitCalib',
  CALIB_START: 'th_system_msgs/StartCalib',
  CALIB_ROLLBACK: 'th_system_msgs/RollbackCalib',
  // SG-B8: /params/get（GetParams）・/params/set（SetParams）。
  PARAMS_GET: 'th_system_msgs/GetParams',
  PARAMS_SET: 'th_system_msgs/SetParams',
}
