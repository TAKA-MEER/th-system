cmake_minimum_required(VERSION 3.8)
project(th_testing)

find_package(ament_cmake REQUIRED)
find_package(ament_cmake_pytest REQUIRED)

if(BUILD_TESTING)
  # ── 純粋単体テスト (ROS2 不要・高速) ────────────────────
  ament_add_pytest_test(test_follow_logic
    test/test_follow_planner_logic.py
    TIMEOUT 30)
  ament_add_pytest_test(test_summon_logic
    test/test_summon_logic.py
    TIMEOUT 30)
  ament_add_pytest_test(test_esp32_ws_protocol
    test/test_esp32_ws_protocol.py
    TIMEOUT 60)
  ament_add_pytest_test(test_serial_framer
    test/test_serial_framer.py
    TIMEOUT 60)
  ament_add_pytest_test(test_mapless_follow_logic
    test/test_mapless_follow_logic.py
    TIMEOUT 60)
  ament_add_pytest_test(test_target_tracker_core
    test/test_target_tracker_core.py
    TIMEOUT 60)
  ament_add_pytest_test(test_person_tracker_bridge_logic
    test/test_person_tracker_bridge_logic.py
    TIMEOUT 60)
  # #64: UI 非常停止の解除判定に使うフォルトの純関数（ROS2 不要）
  ament_add_pytest_test(test_estop_release_fault
    test/test_estop_release_fault.py
    TIMEOUT 60)
  # DC-1: sim の深度カメラと無線の遅れ（node だけ ROS2 が要る）
  ament_add_pytest_test(test_sim_link_delay_core
    test/test_sim_link_delay_core.py
    TIMEOUT 60)
  ament_add_pytest_test(test_sim_link_delay_node
    test/test_sim_link_delay_node.py
    TIMEOUT 120)
  # DC-2: 深度から障害物の点を取り出す（core は numpy、node は ROS2 が要る）
  ament_add_pytest_test(test_depth_obstacle_core
    test/test_depth_obstacle_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_depth_obstacles_node
    test/test_depth_obstacles_node.py
    TIMEOUT 120)
  # DC-3: 障害物の 3D 地図（core は numpy、node は ROS2 が要る）
  ament_add_pytest_test(test_depth_map_core
    test/test_depth_map_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_depth_color_core
    test/test_depth_color_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_depth_voxels_core
    test/test_depth_voxels_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_depth_map_node
    test/test_depth_map_node.py
    TIMEOUT 120)
  # DC-4: 3D 地図を経路計画に使う（core は g++、config は ROS 不要、node は Nav2 が要る）
  ament_add_pytest_test(test_depth_map_layer_core
    test/test_depth_map_layer_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_depth_planning_config
    test/test_depth_planning_config.py
    TIMEOUT 120)
  ament_add_pytest_test(test_depth_map_layer_node
    test/test_depth_map_layer_node.py
    TIMEOUT 180)
  # DC-5: カメラだけが見つけた障害物の警告と記録（core は numpy、node は ROS2 が要る）
  ament_add_pytest_test(test_depth_brake_core
    test/test_depth_brake_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_depth_brake_node
    test/test_depth_brake_node.py
    TIMEOUT 120)
  ament_add_pytest_test(test_depth_link_core
    test/test_depth_link_core.py
    TIMEOUT 60)
  ament_add_pytest_test(test_depth_camera_lost_fsm
    test/test_depth_camera_lost_fsm.py
    TIMEOUT 60)
  ament_add_pytest_test(test_depth_camera_lost_node
    test/test_depth_camera_lost_node.py
    TIMEOUT 120)
  ament_add_pytest_test(test_depth_sim_launch
    test/test_depth_sim_launch.py
    TIMEOUT 60)
  # #61/#62: gazebo_person_relay の is_lost 変わり目の純関数（ROS2 不要）
  ament_add_pytest_test(test_gazebo_person_relay_logic
    test/test_gazebo_person_relay_logic.py
    TIMEOUT 60)
  ament_add_pytest_test(test_scenario_configs
    test/test_scenario_configs.py
    TIMEOUT 60)
  ament_add_pytest_test(test_yaml_writer
    test/test_yaml_writer.py
    TIMEOUT 60)
  ament_add_pytest_test(test_route_record_core
    test/test_route_record_core.py
    TIMEOUT 30)
  # WS-9H: 経路ファイル保存系（.wip 自動保存 / .prev 世代退避 / 原子的書き込み。
  # route_record_core の純関数を実ファイルで検証。ROS2 不要）
  ament_add_pytest_test(test_route_record_files
    test/test_route_record_files.py
    TIMEOUT 30)
  # 1b-7 SG-B18: 記録の連続性切れの純判定（pose_gap/jump_broken）と
  # しきい値宣言・配線の AST 検証。ROS2 不要
  ament_add_pytest_test(test_teach_record_broken
    test/test_teach_record_broken.py
    TIMEOUT 30)
  # #45: 遷移表の TEACH_* ジョグ拒否集合と jog_gate 除外表の突き合わせ（ROS2 不要）
  ament_add_pytest_test(test_jog_gate_teach_exclusion
    test/test_jog_gate_teach_exclusion.py
    TIMEOUT 30)
  # WS-9K-B: 地図セッション ID。経路に記録セッションの印を付け、別セッションの
  # map 経路を再生に進ませない判定 (can_replay_route) を固定。ROS2 不要
  ament_add_pytest_test(test_route_map_session
    test/test_route_map_session.py
    TIMEOUT 30)
  # WS-9L: 地図の凍結・保存・再読込。Pause トグルの収束ロジック / /map_session/open
  # の引数検証・id 無害化（slam_control_logic 純関数）と配線の ast 静的検証。ROS2 不要
  ament_add_pytest_test(test_slam_control_logic
    test/test_slam_control_logic.py
    TIMEOUT 30)
  # #92: deserialize_map の返事の通り道を空のファイル名で確かめる呼び直し
  # （response_retry_call）の純ロジック。ROS2 不要
  ament_add_pytest_test(test_deserialize_warmup_core
    test/test_deserialize_warmup_core.py
    TIMEOUT 30)
  # Spec-onsite §4.0.2: 地図更新 OFF の間 /map を凍結する判定と状態機械
  # （map_freezer_core）と配線の静的確認。ROS2 不要
  ament_add_pytest_test(test_map_freezer_core
    test/test_map_freezer_core.py
    TIMEOUT 30)
  # 1b-5: 停止中だけのガードの純関数（stop_only_guard.py）の真理値表。
  # SD-9 の許可条件・拒否条件・鮮度境界と、3 ノードの配線の静的固定。ROS2 不要
  ament_add_pytest_test(test_stop_only_guard
    test/test_stop_only_guard.py
    TIMEOUT 30)
  # WS-9U: call_and_wait が再入 spin をやめてポーリングになったことの ast 検証と、
  # fake client での戻り値・タイムアウト挙動。ROS2 不要
  ament_add_pytest_test(test_service_call
    test/test_service_call.py
    TIMEOUT 30)
  # WS-9W: WebUI 調整対象（tunable_targets）が参照先 YAML と SettingsPanel.jsx の
  # FIELDS 配列と名前一致していることの固定。ROS2 不要
  ament_add_pytest_test(test_tunable_targets
    test/test_tunable_targets.py
    TIMEOUT 30)
  # WS-9O: 重大フォルトの保持時間（単発の誤検知で ESTOP に落ちない）と、
  # しきい値を緩める方向へ流れていないことの静的検証。ROS2 不要
  ament_add_pytest_test(test_critical_fault_hold
    test/test_critical_fault_hold.py
    TIMEOUT 30)
  # WS-9P: 一時停止の理由（RouteStatus.arrived）と障害物とみなす点数の
  # ノード側配線。gtest / playwright が届かない範囲だけ。ROS2 不要
  ament_add_pytest_test(test_pause_reason_and_min_points
    test/test_pause_reason_and_min_points.py
    TIMEOUT 30)
  # WS-9Q: /route/status を出すのは自分のモードのノードだけ（交互配信で
  # route_loaded が往復し「再生」が拒否されるのを防ぐ）。ROS2 不要
  ament_add_pytest_test(test_route_status_ownership
    test/test_route_status_ownership.py
    TIMEOUT 30)
  # WS-9F: /route/preview の帯域対策の静的テスト（decimate_polyline 適用と
  # ハートビート配信の設計判断を固定。ROS2 不要）
  ament_add_pytest_test(test_route_preview_bandwidth
    test/test_route_preview_bandwidth.py
    TIMEOUT 30)
  # WS-9G: /map を表示用に間引く純関数 downsample_occupancy のテスト（ROS2 不要）
  ament_add_pytest_test(test_map_downsample
    test/test_map_downsample.py
    TIMEOUT 30)
  # install(PROGRAMS ...) に載せたスクリプトが実際に起動できる形か（実行ビット・
  # shebang）。実機で map_downsampler.py が「libexec に無い」と言われた事故の再発防止。
  # core.fileMode=false のため chmod だけでは index に反映されない点も含めて固定する
  ament_add_pytest_test(test_installed_scripts_executable
    test/test_installed_scripts_executable.py
    TIMEOUT 30)
  # install(PROGRAMS) に載せた th_onsite のノードが bringup.launch.py から
  # 実際に起動されることを固定する。home_declarer が「ビルドされるのに
  # 誰も起動しない」状態で実機に出た事故（2026-09-08）の再発防止
  ament_add_pytest_test(test_onsite_nodes_launched
    test/test_onsite_nodes_launched.py
    TIMEOUT 30)
  # モード→状態の表が state_core.py（Python）と safety_monitor_core.cpp（C++）で
  # ずれていないことを固定する。片方だけにモードを足すと、そのモードに入った瞬間に
  # STATE_INCONSISTENT(CRITICAL) → ESTOP になる（2026-09-08 の AT_HOME で実機発生）
  ament_add_pytest_test(test_mode_states_sync
    test/test_mode_states_sync.py
    TIMEOUT 30)
  ament_add_pytest_test(test_route_replay_core
    test/test_route_replay_core.py
    TIMEOUT 30)
  # 全域ローカライズの確度スコア s・m と粗→細探索（W-01 P1。th_planning/localize_core.py）。
  # numpy / scipy が要るのでホストの素の python3 では走らない（Docker で回す。
  # CLAUDE.md の除外一覧に載せてある）。合成地図の探索を含むので TIMEOUT は長め
  ament_add_pytest_test(test_localize_core
    test/test_localize_core.py
    TIMEOUT 300)
  # 始業点検（OPCHECK）の判定コア (WP-MAINT-01。th_maintenance/check_core.py。
  # 合否判定の純粋関数。registry.yaml の WP-MAINT-01 ブロックと値が一致することは
  # test_maintenance_registry_driven が別途検証する。ROS2 不要)
  ament_add_pytest_test(test_opcheck_core
    test/test_opcheck_core.py
    TIMEOUT 60)
  # 起動時の自動点検の判定コア (Spec-ops.md §2.6。th_maintenance/auto_check_core.py。
  # ESTOP/IMU/LIDAR の自動判定・総合・開発モードの抑制判定の純粋関数。ROS2 不要)
  ament_add_pytest_test(test_auto_check_core
    test/test_auto_check_core.py
    TIMEOUT 60)
  # 校正（CALIB）の計算・許容判定コアと履歴の永続化 (WP-MAINT-02。
  # th_maintenance/calib_core.py・calib_store.py。ROS2 不要)
  ament_add_pytest_test(test_calib_core
    test/test_calib_core.py
    TIMEOUT 60)
  ament_add_pytest_test(test_calib_store
    test/test_calib_store.py
    TIMEOUT 60)
  # 校正 BLIND（死角マスク）の純粋関数（th_maintenance/blind_core.py。ROS2 不要）
  ament_add_pytest_test(test_calib_blind_core
    test/test_calib_blind_core.py
    TIMEOUT 60)
  # 校正で確定した死角マスクの起動時上書き（params_generation。ROS2 不要）
  ament_add_pytest_test(test_params_blind_override
    test/test_params_blind_override.py
    TIMEOUT 120)
  # S-31 故障診断のチェック手順（repair_hints.yaml）と WebUI 用 json の一致
  # （WP-MAINT-03。ROS2 不要）
  ament_add_pytest_test(test_repair_hints_sync
    test/test_repair_hints_sync.py
    TIMEOUT 60)
  # 自己位置源選択コア (WS-9D。EKF 出力 /odometry/filtered が新鮮ならそれ、
  # 古ければ生 /odom にフォールバック。ROS2 不要)
  ament_add_pytest_test(test_odom_source
    test/test_odom_source.py
    TIMEOUT 30)
  # 角度 → LaserScan 添字の変換規約（WP-CALIB-01a。DetailedDesign-wp2.md
  # WP-CALIB-01 §7。登録名は設計書どおり scan_geometry）
  ament_add_pytest_test(scan_geometry
    test/test_scan_geometry.py
    TIMEOUT 30)
  # esp32_bridge の純粋コア (WP-SAFE-02。DEBT-4: /cmd_vel stale タイムアウト
  # ＋ オドメトリ積分・スタンプ再同期の抽出。ROS2 不要)
  ament_add_pytest_test(keepalive_core
    test/test_keepalive_core.py
    TIMEOUT 60)
  ament_add_pytest_test(test_odom_core
    test/test_odom_core.py
    TIMEOUT 60)
  # esp32_bridge の wheel_radius_scale（車輪半径スケール）純粋コア
  # (WP-ESP32-02。O-d10: 指令 /k・実測 ×k・A10 判定。A10 は
  # th_params.assertions を再利用。ROS2 不要)
  ament_add_pytest_test(test_wheel_scale_core
    test/test_wheel_scale_core.py
    TIMEOUT 60)
  # D-1: WHEEL_CMD 送信コアレッシング (実機計測 2026-08 の受信ギャップ
  # 切り分け作業。in-flight 中の送信要求を保留フレームの上書きで束ねる。
  # ROS2 不要)
  ament_add_pytest_test(test_send_coalescer
    test/test_send_coalescer.py
    TIMEOUT 60)
  # D-2: 受信キューの有界化 (実機計測 2026-08 の受信ギャップ切り分け作業。
  # maxsize 溢れは古い方を捨て、1回の drain の処理件数にも上限を設ける。
  # ROS2 不要)
  ament_add_pytest_test(test_rx_backpressure
    test/test_rx_backpressure.py
    TIMEOUT 60)
  # D-3: 実行時計器 (実機計測 2026-08 の受信ギャップ切り分け作業。
  # drain タイマー間隔・drain 処理時間・WHEEL_FEEDBACK 到着間隔の最大値、
  # および frames/drop/invalid の累積カウントを1Hzサマリで出す。ROS2不要)
  ament_add_pytest_test(test_bridge_diagnostics
    test/test_bridge_diagnostics.py
    TIMEOUT 60)
  # WS-9J-A: 1Hz 診断サマリ (esp32_bridge_diag:) を既定で黙らせ、悪化した窓だけ
  # warn で出すゲート。diag_window_is_abnormal 純関数と esp32_bridge.py の
  # ast 静的検証 (diag_log_period_s の declare / 無条件 create_timer が無いこと)。
  # 実機ログ 2026-09-03 で 268 行中 178 行 (66%) がこのサマリだった。ROS2 不要
  ament_add_pytest_test(test_esp32_bridge_diag_gate
    test/test_esp32_bridge_diag_gate.py
    TIMEOUT 60)
  # CMakeLists.txt へのテスト登録漏れを検出するガード（このファイル自身と
  # ament_add_gtest 登録も対象。上記5本が長期間未登録だった事故の再発防止）
  ament_add_pytest_test(test_cmake_test_registration
    test/test_cmake_test_registration.py
    TIMEOUT 60)

  # ── 型定義テスト (th_system_msgs の生成物が要る・ノード起動は不要) ──
  ament_add_pytest_test(test_msg_definitions
    test/test_msg_definitions.py
    TIMEOUT 60)

  # ── 状態機械コア (th_state。ROS2 不要・純粋単体テスト。WP-STATE-01) ──
  # ホストで集めない試験の自動判定（_host_collect.py。純粋単体テスト）
  ament_add_pytest_test(test_host_collect
    test/test_host_collect.py
    TIMEOUT 60)
  ament_add_pytest_test(test_state_core
    test/test_state_core.py
    TIMEOUT 60)
  # 手動走行のリース満了（#43。SM-3.1.2-011。純粋単体テスト）
  ament_add_pytest_test(test_manual_jog_lease_core
    test/test_manual_jog_lease_core.py
    TIMEOUT 60)
  ament_add_pytest_test(test_transition_table
    test/test_transition_table.py
    TIMEOUT 60)
  # 「再生を押しても機体が動かない」の回帰試験 (2026-09-02 実機。
  #  準備状態が PAUSE へ落ちて経路選択が飛ばされる不具合)
  ament_add_pytest_test(test_replay_route_selection
    test/test_replay_route_selection.py
    TIMEOUT 60)
  # EKF 設定の整合性 (2026-09-02: imu0 のトピック指定行が欠落していて
  #  ジャイロが無言で融合されていなかった件の回帰試験)
  ament_add_pytest_test(test_ekf_config
    test/test_ekf_config.py
    TIMEOUT 60)
  ament_add_pytest_test(connectivity_core
    test/test_connectivity_core.py
    TIMEOUT 60)
  ament_add_pytest_test(link_medium_core
    test/test_link_medium_core.py
    TIMEOUT 60)
  # 自己位置推定の健全性コア＋配線 (WP-SAFE-05。純粋コア・registry・生成 yaml・
  # launch AST・msg 定義。ROS2 不要)
  ament_add_pytest_test(test_localization_health_core
    test/test_localization_health_core.py
    TIMEOUT 60)
  # Spec-safety §3.5.0 D: 推定のプロセスの落ちを数える純コア。ROS2 不要
  ament_add_pytest_test(test_estimator_watch_core
    test/test_estimator_watch_core.py
    TIMEOUT 30)
  ament_add_pytest_test(test_localization_health_launch
    test/test_localization_health_launch.py
    TIMEOUT 60)
  # B′ 閾値の実走回帰 (2026-09-21。registry 駆動・ROS2 不要。
  # 旧閾値に戻すと発火しない側が赤くなる)
  ament_add_pytest_test(test_jump_thresholds
    test/test_jump_thresholds.py
    TIMEOUT 60)
  # 開発モードの土台 (WP-DEV-01A。dev 分岐・gate 真理値表・launch AST。
  # th_state の純粋コア＋ソース検査。ROS2 不要)
  ament_add_pytest_test(test_dev_mode
    test/test_dev_mode.py
    TIMEOUT 60)
  # 開発モードのログ選択記録 (WP-DEV-01C。実効選択・state/fault 変化・
  # cmdvel 間引き・JSON 書式＋ノード配線の検査。ROS2 不要)
  ament_add_pytest_test(test_dev_log_core
    test/test_dev_log_core.py
    TIMEOUT 60)
  # ゾーン合成コア (WP-STATE-02。derive_limits() の速度上限が §4.1 の規則
  # 「合成は各画面の最小値。ゾーンの強弱では合成しない」を満たすことの担保。N-13)
  ament_add_pytest_test(test_zones
    test/test_zones.py
    TIMEOUT 60)
  # 自動ブレーキの有効／無効の純関数（1b-15 SG-B10。attributes.yaml の全モード×ゾーン×ジョグ×要求。ROS2 不要）
  ament_add_pytest_test(test_auto_brake
    test/test_auto_brake.py
    TIMEOUT 60)
  # 2点指示コア (WP-ONSITE-01。方位・点間距離・対象妥当性・base_link→map 合成。
  # th_onsite の純ロジック。ROS2 不要)
  ament_add_pytest_test(test_two_point_core
    test/test_two_point_core.py
    TIMEOUT 30)

  # 退避待ちゲートコア (WP-ONSITE-03。hold 蓄積・タイムアウト・二重発火ガード。
  # th_onsite の純ロジック。ROS2 不要)
  ament_add_pytest_test(test_wait_clear_core
    test/test_wait_clear_core.py
    TIMEOUT 30)

  # venue_navigator コア (WP-ONSITE-02。旋回誤差・旋回指令クランプ・到着判定。
  # th_onsite の純ロジック。ROS2 不要)
  ament_add_pytest_test(test_venue_nav_core
    test/test_venue_nav_core.py
    TIMEOUT 30)

  # ピン壁近接チェックコア (WS-9AB。costmap から最寄り占有セル距離・退避先。
  # th_onsite の純ロジック。ROS2 不要)
  ament_add_pytest_test(test_pin_clearance_core
    test/test_pin_clearance_core.py
    TIMEOUT 30)

  # 配電盤の順番変更の純ロジック (R-5。th_onsite の純ロジック。ROS2 不要)
  # 機体から画面へ届く文の言葉（D150・D151）
  ament_add_pytest_test(test_robot_screen_messages
    test/test_robot_screen_messages.py
  )
  ament_add_pytest_test(test_pin_order_core
    test/test_pin_order_core.py
    TIMEOUT 30)

  # 機体姿勢ピン登録コア (REG-2。HOME 置換 / PANEL 連番の pin dict 構築。
  # th_onsite の純ロジック。ROS2 不要)
  ament_add_pytest_test(test_robot_pose_register_core
    test/test_robot_pose_register_core.py
    TIMEOUT 30)

  # onsite コンテキスト派生値 (WP-ONSITE-F2。/person/targets・/onsite/pins →
  # Context の candidate_count / target_selected / target_confident / pin_kinds。
  # th_state の純ロジック。ROS2 不要)
  ament_add_pytest_test(test_onsite_context
    test/test_onsite_context.py
    TIMEOUT 30)

  # tracker_enabled の純ロジック (brief-tracker-default-off §3.1。Spec-modes.md
  # §9「動かさない」自動停止集合・§5.1 要 person（SUMMON 全状態+PREP/REGISTER）の
  # OFF 拒否。th_state の純ロジック。ROS2 不要)
  ament_add_pytest_test(test_tracker_policy
    test/test_tracker_policy.py
    TIMEOUT 30)

  # WP-TRANSIT-03 A・C: follow_core の純コア（閉ループ簡易シミュ・停止帯・
  # 障害物除外・CONFIRM・非有限）と、生成 yaml・tracker_lost_grace_ms の
  # stage 4/5 の扱い。ROS2 不要）
  ament_add_pytest_test(test_follow_core
    test/test_follow_core.py
    TIMEOUT 60)
  ament_add_pytest_test(test_follow_params_generation
    test/test_follow_params_generation.py
    TIMEOUT 120)
  # WP-TRANSIT-04 C: (モード, 状態) → 役割の表（follow_roles 純コア。ROS2 不要）
  ament_add_pytest_test(test_follow_roles
    test/test_follow_roles.py
    TIMEOUT 60)

  # 地図更新 ON の拒否判定（2026-10-22。ON は当面使えない。純ロジック・ROS2 不要）
  ament_add_pytest_test(test_map_update_policy
    test/test_map_update_policy.py
    TIMEOUT 30)
  # 地図更新 ON を state_manager が set_flag で拒否することを本体で縛る（rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_map_update_denied_node
    test/test_map_update_denied_node.py
    TIMEOUT 120)

  # 「作業中」の判定と遷移表の拒否行（1b-9 SG-A9。th_state の純ロジック。ROS2 不要）
  # 移動中・一時停止中は行き先を選べない（SM-3.1.2-118。遷移表の拒否行）
  ament_add_pytest_test(test_goto_while_nav
    test/test_goto_while_nav.py)
  # 推定が落ちて地図を失ったあとの拒否行 T-RML-*・T-VML-*（SM-3.1.2-166・-167。ROS 不要）
  ament_add_pytest_test(test_map_lost_transitions
    test/test_map_lost_transitions.py
    TIMEOUT 60)
  # 会場地図を持たない間は行き先と再開を拒否（SM-3.1.2-119。遷移表の拒否行 T-VUL-*）
  ament_add_pytest_test(test_venue_unloaded
    test/test_venue_unloaded.py)
  ament_add_pytest_test(test_working_guard
    test/test_working_guard.py
    TIMEOUT 30)

  # 方式選択の前提と地図更新の保存の遷移（1b-11 SG-B13・SG-B14・SG-B19。
  # state_core を直接 step()。ROS2 不要）
  ament_add_pytest_test(test_transit_entry_guards_1b11
    test/test_transit_entry_guards_1b11.py
    TIMEOUT 60)

  # DR-SPAAM 起動/停止判断の純ロジック (brief-tracker-default-off §3.2。
  # tracker_enabled と lifecycle 状態からの transition_id 決定。ROS2 不要)
  ament_add_pytest_test(test_dr_spaam_lifecycle_controller_core
    test/test_dr_spaam_lifecycle_controller_core.py
    TIMEOUT 30)

  # core 直書きの transition ID と lifecycle_msgs 実値の照合 (fix-tracker-lifecycle。
  # core は rclpy 非依存のため ID を直書きしており、自分自身と比べる試験だけでは
  # ずれを見逃す。lifecycle_msgs の import が要るため ROS 環境専用。rclpy 要)
  ament_add_pytest_test(test_dr_spaam_lifecycle_transition_ids
    test/test_dr_spaam_lifecycle_transition_ids.py
    TIMEOUT 30)

  # DR-SPAAM 起動/停止アクチュエータの結合テスト (brief-tracker-default-off §3.2。
  # /system/state の tracker_enabled を見て DR-SPAAM の lifecycle サービスへ
  # activate/deactivate を飛ばす本番の経路。launch_testing。rclpy 要）
  ament_add_pytest_test(test_dr_spaam_lifecycle_controller_node
    test/test_dr_spaam_lifecycle_controller_node.py
    TIMEOUT 120)

  # ── パラメータ registry コア (th_params。ROS2 不要・純粋単体テスト。WP-PARAM-01) ──
  ament_add_pytest_test(test_params_schema
    test/test_params_schema.py
    TIMEOUT 60)
  ament_add_pytest_test(test_params_derive
    test/test_params_derive.py
    TIMEOUT 60)
  ament_add_pytest_test(test_params_assertions
    test/test_params_assertions.py
    TIMEOUT 60)
  ament_add_pytest_test(test_params_export
    test/test_params_export.py
    TIMEOUT 60)
  # SG-C14: S-50 速度プリセット 3 段階の順序（低速≦中速≦高速。ROS2 不要）
  ament_add_pytest_test(test_params_preset_order
    test/test_params_preset_order.py
    TIMEOUT 60)
  # SG-A14 (1b-10): 駆動系の天井と v_max の導出・生成物の一致（ROS2 不要）。
  # §1 が A13 ブロック中のため 2 件は赤のまま（報告参照）。登録自体は正規の手順。
  ament_add_pytest_test(test_drivetrain_ceiling
    test/test_drivetrain_ceiling.py
    TIMEOUT 60)
  ament_add_pytest_test(test_params_registry
    test/test_params_registry.py
    TIMEOUT 60)
  ament_add_pytest_test(test_params_launch
    test/test_params_launch.py
    TIMEOUT 60)
  # W-03: 教示・再生・間引きの registry 駆動（値一致・生成物・launch 配線。
  # ROS2 不要）
  ament_add_pytest_test(test_w03_registry_driven
    test/test_w03_registry_driven.py
    TIMEOUT 120)
  # W-13: 試験場内・人物追跡の registry 駆動（値一致・生成物・launch 配線。
  # ROS2 不要）
  ament_add_pytest_test(test_w13_registry_driven
    test/test_w13_registry_driven.py
    TIMEOUT 120)
  # W-06 の②: DRIVE_RUNAWAY の鮮度ゲート（値一致・生成物・整合・配線。
  # ROS2 不要）
  ament_add_pytest_test(test_w06_runaway_freshness
    test/test_w06_runaway_freshness.py
    TIMEOUT 120)
  ament_add_pytest_test(test_prelaunch_guard
    test/test_prelaunch_guard.py
    TIMEOUT 60)
  # OPCHECK の registry 駆動 (WP-MAINT-01。registry.yaml の行 ↔ check_core の
  # CheckParams ↔ 生成物 opcheck_runner.yaml の 3 点一致と、placeholder 巻き込み
  # 防止。ROS2 不要)
  ament_add_pytest_test(test_maintenance_registry_driven
    test/test_maintenance_registry_driven.py
    TIMEOUT 120)
  # 保守系ノード（opcheck_runner / opcheck_auto / calib_runner）の宣言型が生成 yaml の
  # 値の型と一致すること（rclpy は INTEGER↔DOUBLE を変換せず起動時に落ちる。
  # 2026-10-02 実機で opcheck_runner が起動しなかった。ROS2 不要)
  ament_add_pytest_test(test_maintenance_param_types
    test/test_maintenance_param_types.py
    TIMEOUT 120)
  # 制動測定の解析（scripts/meas07_analyze.py。停止事象の起点と種別。ROS2 不要）
  ament_add_pytest_test(test_meas07_analyze
    test/test_meas07_analyze.py
    TIMEOUT 120)
  # SG-B21（1b-10）: consumers に挙がっていたのに読み手がいない行の除去と、
  # 点検・校正の直書きタイムアウトの registry 化（値・型・生成物の 3 点一致と、
  # 外した consumers の否定試験。ROS2 不要）
  ament_add_pytest_test(test_sgb21_registry_wiring
    test/test_sgb21_registry_wiring.py
    TIMEOUT 120)
  # W-01 P5: 全域ローカライズ 6 値の registry 化（registry ↔ ノード既定値 ↔
  # 生成物の 3 点一致、placeholder の載らなさ、stage 5 の A8 armed、宣言型の
  # 一致。ROS2 不要）
  ament_add_pytest_test(test_w01p5_localize_registry
    test/test_w01p5_localize_registry.py
    TIMEOUT 120)
  # th_state/zones.py の LIMIT_STRICTNESS と registry.yaml の
  # speed_limit_strictness_rank が一致することの機械的な照合（N-15 レビュー。
  # th_state と th_params の両方を import してよい唯一のテストコード）
  ament_add_pytest_test(test_state_registry_consistency
    test/test_state_registry_consistency.py
    TIMEOUT 60)

  # ── ROS2 ノード統合テスト ────────────────────────────────
  ament_add_pytest_test(test_mode_transitions
    test/test_mode_transitions.py
    TIMEOUT 120)
  ament_add_pytest_test(test_state_manager_node
    test/test_state_manager_node.py
    TIMEOUT 120)
  # 1b-2（SG-A5）: INIT からの非常停止の往復を state_manager と connectivity_checker
  # の同時起動で縛る（C-09b-init → T-INIT-01。link_ok 再送の境界を含む）
  ament_add_pytest_test(test_estop_init_link_resume_node
    test/test_estop_init_link_resume_node.py
    TIMEOUT 120)
  # T-6: 物理非常停止が押されたまま起動 → INIT/CHECK に留まり、案内の根拠が
  # 状態に載り、戻せば IDLE（state_manager と connectivity_checker の同時起動）
  ament_add_pytest_test(test_init_estop_held_guide_node
    test/test_init_estop_held_guide_node.py
    TIMEOUT 120)
  # SM-3.1.1-19: state_manager の実 ActiveFaults 購読から入口拒否・W-1 配線を縛る。
  ament_add_pytest_test(test_recoverable_fault_entry_guard_node
    test/test_recoverable_fault_entry_guard_node.py
    TIMEOUT 120)
  # 1b-2（SG-A5 の境界）: ESTOP に入る前に gate が真でも、INIT に戻ったあと
  # link_ok が再送されて IDLE まで進む（別 launch。同一 launch では起動直後の
  # 前提が崩れるため分ける）
  ament_add_pytest_test(test_estop_init_link_reemit_node
    test/test_estop_init_link_reemit_node.py
    TIMEOUT 120)
  # opcheck_runner ノードの振る舞い試験（WP-MAINT-01 §4-2。ノードを実際に起動し、
  # /system/state を TRANSIENT_LOCAL で流して OPCHECK 限定動作・MOTOR デッドマン・
  # 符号逆 NG・OPCHECK 離脱時の即停止を確かめる。state_manager は起動しない）
  ament_add_pytest_test(test_opcheck_runner_node
    test/test_opcheck_runner_node.py
    TIMEOUT 120)
  # opcheck_auto ノードの振る舞い試験（起動時の自動点検。ノードを実際に起動し、
  # 正常時 OK・/scan 未受信 NG・IMU 未受信 NG・押下 NG・開発モードの抑制と
  # 鮮度・/cmd_vel_behavior に非ゼロが出ないことを確かめる）
  ament_add_pytest_test(test_opcheck_auto_node
    test/test_opcheck_auto_node.py
    TIMEOUT 180)
  # calib_runner ノードの振る舞い試験（WP-MAINT-02。FSM 無しで単体の安全を縛る:
  # CALIB 以外は動かない・CALIB を抜けたら止まる・/system/state や /odom の途絶・
  # 検証に合格していない値を確定しない・IMU）
  ament_add_pytest_test(test_calib_runner_node
    test/test_calib_runner_node.py
    TIMEOUT 180)
  # 校正を本番の経路で通す試験（WP-MAINT-02。state_manager と calib_runner を同時起動し、
  # 代役の esp32_bridge と物理モデルで 直進→実測→プレビュー→適用→検証→確定・検証NGで戻る・
  # A10・中断・フォルト/非常停止・ロールバックを通す）
  ament_add_pytest_test(test_calib_wiring_node
    test/test_calib_wiring_node.py
    TIMEOUT 300)
  # 校正 BLIND（死角マスク）を本物の 5 ノードで通す試験（state_manager・calib_runner・
  # lidar_filter・obstacle_limiter・opcheck_runner。3 ノードへの同時反映・上限・適用前へ戻す）
  ament_add_pytest_test(test_calib_blind_node
    test/test_calib_blind_node.py
    TIMEOUT 600)
  # obstacle_limiter の起動時 blind_angle_ranges が上限違反ならマスクなしで起動する（観測できる振る舞い）
  ament_add_pytest_test(test_blind_startup_limit_node
    test/test_blind_startup_limit_node.py
    TIMEOUT 180)
  ament_add_pytest_test(connectivity_checker_node
    test/test_connectivity_checker_node.py
    TIMEOUT 120)
  # F-69: connectivity_checker の pc_link（有線/無線）。生成 yaml 先渡しで本物の
  # ノードを起動し偽の route/sysfs を渡す launch_testing。
  ament_add_pytest_test(link_medium_node
    test/test_link_medium_node.py
    TIMEOUT 120)
  # #36: sim=true では pc_link.up を出さない（up は null）。
  ament_add_pytest_test(link_medium_sim_node
    test/test_link_medium_sim_node.py
    TIMEOUT 120)
  # 8-g P6（DetailedDesign-measure.md §6.7）: sim=true のときは
  # /safety/estop_hw 未受信でも evt.link_ok が出る（esp32_bridge は sim に居ない）。
  # 押下中は sim でも出さない。本物の connectivity_checker の launch_testing。
  ament_add_pytest_test(test_sim_link_ok_node
    test/test_sim_link_ok_node.py
    TIMEOUT 120)
  # 8-g P6 の裏側: sim=false（通常）では従来どおり estop_hw 受信を求める。
  ament_add_pytest_test(test_no_sim_link_ok_node
    test/test_no_sim_link_ok_node.py
    TIMEOUT 120)
  # 1b-6（SG-B6・SG-B7）: sys.link_timeout → restart effect → 再起動の実呼出し
  # （kill は偽物に差し替え）と、未保存がある間の execute 拒否・解消後の印ファイル
  # （launch_testing。ROS2 要）
  ament_add_pytest_test(test_1b6_restart_shutdown_node
    test/test_1b6_restart_shutdown_node.py
    TIMEOUT 400)
  # 1b-6 SG-B6: slam_control が /map_session/status の VENUE の dirty を実際に出す
  # （launch_testing。ROS2 要）
  ament_add_pytest_test(test_1b6_restart_unset_max_node
    test/test_1b6_restart_unset_max_node.py
    TIMEOUT 200)
  ament_add_pytest_test(test_venue_dirty_node
    test/test_venue_dirty_node.py
    TIMEOUT 120)
  ament_add_pytest_test(test_venue_loaded_node
    test/test_venue_loaded_node.py
    TIMEOUT 120)
  # 「続きから再開」: 本物の slam_toolbox・slam_control・pin_registrar で、開いてから
  # 地図作成した範囲が保存に残ることを縛る（launch_testing。ROS2・numpy 要）
  ament_add_pytest_test(test_venue_resume_node
    test/test_venue_resume_node.py
    TIMEOUT 600)
  # Spec-onsite §4.0.2: 本物の map_freezer を起動し /map_live・/system/state・
  # freeze_anchor を流して購読者の見る /map を確かめる（launch_testing。ROS2 要）
  ament_add_pytest_test(test_map_freezer_node
    test/test_map_freezer_node.py
    TIMEOUT 240)
  # slam_control が map_freezer へ契機（opening/opened/saving/saved/unloaded）を
  # 実際に発行する（インプロセス。ROS2 要）
  ament_add_pytest_test(test_map_freeze_anchor_node
    test/test_map_freeze_anchor_node.py
    TIMEOUT 120)
  # commit_map_patch（地図更新 ON の「保存」）の保存先: 会場地図を開いていれば
  # venue/map、経路地図なら経路地図（インプロセス。ROS2 要）
  ament_add_pytest_test(test_venue_map_patch_node
    test/test_venue_map_patch_node.py
    TIMEOUT 120)
  # A-21: 占有格子（pgm/yaml）の書き出しのやり直しと、最後まで失敗したときの
  # 警告（応答は成功のまま message に載せる。インプロセス。ROS2 要）
  ament_add_pytest_test(test_slam_control_grid_retry_node
    test/test_slam_control_grid_retry_node.py
    TIMEOUT 120)
  # A-21: 経路の保存で地図の画像を残せなかったことを RouteStatus.map_save_failed
  # に載せる（route_recorder。インプロセス。ROS2 要）
  ament_add_pytest_test(test_route_map_save_warning_node
    test/test_route_map_save_warning_node.py
    TIMEOUT 120)
  ament_add_pytest_test(test_params_audit_node
    test/test_params_audit_node.py
    TIMEOUT 120)
  # SG-B8: overrides → 生成 → 生成 yaml → ノード起動の本番経路
  # （launch_testing。ROS2 要）
  ament_add_pytest_test(test_params_overrides_node
    test/test_params_overrides_node.py
    TIMEOUT 120)
  # A-14: bringup.launch.py の記述から取り出した params_audit が実際に起動し
  # /params/get に応答する（launch_testing。ROS2 要）
  # A-14 追補: 壊れた calib/overrides でも params_audit が起動を続け、壊れた overrides を
  # 上書きしない（launch_testing。ROS2 要）
  ament_add_pytest_test(test_params_audit_broken_files_node
    test/test_params_audit_broken_files_node.py
    TIMEOUT 120)
  ament_add_pytest_test(test_params_audit_launched_node
    test/test_params_audit_launched_node.py
    TIMEOUT 120)
  ament_add_pytest_test(test_safety_monitor
    test/test_safety_monitor.py
    TIMEOUT 90)
  # 起動時の /system/state 未受信猶予と、受信後の途絶検知（safety_monitor 本体）。
  ament_add_pytest_test(test_state_startup_deadline_node
    test/test_state_startup_deadline_node.py
    TIMEOUT 90)
  # SG-A8 フォルト集約の Docker launch テスト（1b-4。
  # 2 重フォルトで 1 つ解消しても active=true（残りの代表）・全解消で active=false、
  # state_manager 経由で「はい」が残フォルト中は拒否されること。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_fault_aggregate_node
    test/test_fault_aggregate_node.py
    TIMEOUT 300)
  # #64: 非常停止中に画面を読み込み直して UI_DISCONNECTED が立っても、解除で
  # 押下前の MANUAL へ戻れる（本物の state_manager＋safety_monitor。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_estop_ui_reload_resume_node
    test/test_estop_ui_reload_resume_node.py
    TIMEOUT 120)
  # フォルト履歴（Spec-safety §3.5.5）。safety_monitor の /safety/active_faults と、
  # それを入力にする本物の fault_recorder（rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_active_faults_node
    test/test_active_faults_node.py
    TIMEOUT 300)
  ament_add_pytest_test(test_fault_recorder_node
    test/test_fault_recorder_node.py
    TIMEOUT 300)
  # 機体スピーカーの報知判定（Spec-safety §11）。本物の speaker_announcer を
  # 起動し、/system/state と limiter_status を流して cue の変化・volume の
  # 反映と永続化・試し鳴らしを縛る（rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_speaker_announcer_node
    test/test_speaker_announcer_node.py
    TIMEOUT 300)
  # ラズパイ側も Docker 起動しない（rpi_speaker_play の SpeakerPlayer を
  # rclpy の最小スタブで起こして、_on_cue がタイマを呼ばず即座に set_want を
  # 呼ぶことを縛る。D119 の差し戻し対応）
  ament_add_pytest_test(test_rpi_speaker_on_cue
    test/test_rpi_speaker_on_cue.py
    TIMEOUT 60)
  # LOCALIZATION_LOST の Docker launch テスト（WP-SAFE-05 §完了条件1〜3。
  # 継続で発火・単発で発火せず・途絶で発火。CRITICAL の確認を含む）
  ament_add_pytest_test(test_localization_lost
    test/test_localization_lost.py
    TIMEOUT 180)
  # DRIVE_RUNAWAY の鮮度ゲートの Docker launch テスト（W-06 の② §完了条件。
  # 未受信で発火せず・新鮮な乖離で発火・発火後の途絶で解除されず。
  # CRITICAL の確認を含む）
  ament_add_pytest_test(test_runaway_freshness_node
    test/test_runaway_freshness_node.py
    TIMEOUT 180)
  # 8-g P1（DetailedDesign-measure.md §6.1）: 本物の measure_link と
  # state_manager を生成 yaml 先渡しで起動し、link_lost / version_mismatch /
  # state_not_accepting / bad_argument / 入口分離 / status の QoS を縛る。
  ament_add_pytest_test(test_measure_link_node
    test/test_measure_link_node.py
    TIMEOUT 300)
  # 8-g P5a（DetailedDesign-measure.md §6.2）: 本物の state_manager と
  # measure_link を生成 yaml 先渡しで起動し、AUTO_MEASURE の入口（link 可否）・
  # meas.* 遷移・台帳の順（id 重複は遷移せず bad_argument）・途絶の扱いを縛る。
  ament_add_pytest_test(test_auto_measure_node
    test/test_auto_measure_node.py
    TIMEOUT 300)
  # 8-g P2（DetailedDesign-measure.md §6.3）: 本物の state_manager と measure_link・
  # obstacle_limiter を生成 yaml 先渡しで起動し、お立会試験の停止命令
  # （AT_PANEL/WORKING の meas.done・ジョグ拒否・回復フォルト・非常停止・手押し・
  # 途絶・停止を解く）を縛る。
  ament_add_pytest_test(test_working_stop_node
    test/test_working_stop_node.py
    TIMEOUT 600)
  # 2026-12-07（F-66）: 本物の state_manager と measure_link・obstacle_limiter・
  # safety_monitor・measure_clearance（＋measure_adjuster・twist_mux・lidar_filter）を
  # 生成 yaml 先渡しで起動し、AT_HOME の停止命令（-148〜-150）を縛る。
  ament_add_pytest_test(test_working_at_home_node
    test/test_working_at_home_node.py
    TIMEOUT 600)
  # 8-g P5b（DetailedDesign-measure.md §6.2）: 本物の state_manager と measure_link・
  # venue_navigator（Nav2 は代役）を生成 yaml 先渡しで起動し、目的地への走行
  # （goal→NAV→ALIGN→WAIT と ARRIVED 1 回・拒否の順・停止/発進・非常停止は PAUSE・
  # 途絶・中止・/map 不明は BLOCKED）を縛る。
  ament_add_pytest_test(test_auto_measure_nav_node
    test/test_auto_measure_nav_node.py
    TIMEOUT 600)
  # 8-g P5b: 本物の measure_clearance を生成 yaml 先渡しで起動し、/measure/corner_status
  # の 5 つの理由（tf_unavailable・clear・obstacle_scan・scan_stale・obstacle_costmap）を縛る。
  ament_add_pytest_test(test_measure_clearance_node
    test/test_measure_clearance_node.py
    TIMEOUT 300)
  # 8-g P3（DetailedDesign-measure.md §6.4）: 本物の state_manager・measure_link・
  # measure_clearance・measure_adjuster・twist_mux・obstacle_limiter を生成 yaml
  # 先渡しで起動し、ADJUST の旋回・並進（閉ループ）・path/corner 拒否・
  # 非常停止/停止の台帳を縛る。lidar_filter は本物で /scan_filtered を出す。
  ament_add_pytest_test(test_adjust_node
    test/test_adjust_node.py
    TIMEOUT 900)
  # 8-g P3（§6.4 締め切り）: measure_adjuster を起動しない構成で、
  # ADJUST が adjust_timeout_ms 後に WORKING へ戻り CANCELLED になることを縛る。
  ament_add_pytest_test(test_adjust_timeout_node
    test/test_adjust_timeout_node.py
    TIMEOUT 300)
  # 8-g P4（DetailedDesign-measure.md §6.5）: 本物の state_manager・measure_link・
  # measure_clearance を生成 yaml 先渡しで起動し、腕が振れる範囲の確認
  # （/measure/check_arm_clearance）の向きの判定・受け手の状態・古いスキャン・
  # 死角・bad_argument を縛る。
  ament_add_pytest_test(test_arm_clearance_node
    test/test_arm_clearance_node.py
    TIMEOUT 600)
  # 8-g P5c（DetailedDesign-measure.md §6.6）: 本物の state_manager・measure_link・
  # twist_mux・obstacle_limiter を生成 yaml 先渡しで起動し、meas.set_limits の
  # 速度・加速度の上限（/cmd_vel への効き・非常停止で鈍らせない・続きの片付け）を縛る。
  ament_add_pytest_test(test_measure_limits_node
    test/test_measure_limits_node.py
    TIMEOUT 600)
  # 物理非常停止の間（手押し）は DRIVE_RUNAWAY を判定しない（Spec-safety §3.5.3 末尾）。
  # 押下中は出ない・離したら 0 から数え直し・立っているフォルトは解除しない・UI 非常停止では止まらない
  ament_add_pytest_test(test_runaway_carry_node
    test/test_runaway_carry_node.py
    TIMEOUT 180)
  # S-14「経路からのずれ」の Docker launch テスト（台帳 W-02 の一部。
  # 横にずらした odom で /route/status のずれが増え、load_route で 0 に戻る。
  # rclpy 要＝ホスト除外。TIMEOUT 180）
  ament_add_pytest_test(test_replay_cross_track_node
    test/test_replay_cross_track_node.py
    TIMEOUT 180)
  # 全域ローカライズの探索の実体（W-01 P2）の Docker launch テスト。
  # replay_runner を起動し、代役サービス・/scan・既知 pgm で
  # (a) 正位置で done＋探索姿勢 (b) 不一致で low (c) global 不成立で done 無し
  # を見る。rclpy 要＝ホスト除外。TIMEOUT 180）
  ament_add_pytest_test(test_replay_localize_node
    test/test_replay_localize_node.py
    TIMEOUT 180)
  # 経路の途中からの復帰（W-01 P4）の Docker launch テスト。
  # replay_runner を起動し、確定姿勢→再開 index→向き合わせ→RUN／遠すぎたら
  # 留まる・逆再生でも 1 本を見る。rclpy 要＝ホスト除外。TIMEOUT 300）
  ament_add_pytest_test(test_replay_from_index_node
    test/test_replay_from_index_node.py
    TIMEOUT 300)
  # WP-TRANSIT-03 B・§6: follow_runner 本体の launch テスト（生成 yaml 先渡しで
  # 本物を起動し、SELECT/PAUSE の沈黙・CONFIRM・RUN・is_lost・途絶・同一 stamp・
  # scan/state 途絶・入室時ロスト・laser→base 変換を見る。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_follow_runner_node
    test/test_follow_runner_node.py
    TIMEOUT 300)
  # WP-TRANSIT-03 D・E: state_manager + follow_runner + twist_mux +
  # obstacle_limiter の一連（FOLLOW 自動起動・OFF拒否・確認旋回・run・stop・
  # ESTOP 継続・IDLE 自動停止）。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_follow_chain_node
    test/test_follow_chain_node.py
    TIMEOUT 300)
  # 開発モードの項目（Spec-safety.md §10。2026-09-23 改定）の Docker launch テスト。
  # LiDAR 無しで scan_stop（MANUAL だけ v_reverse 以下で通す・AUTO は止める・
  # effective だけを読む・鮮度切れで戻る）と lidar_fault（LIDAR_LOST の抑止と再発）。
  ament_add_pytest_test(test_dev_mode_safety_node
    test/test_dev_mode_safety_node.py
    TIMEOUT 180)
  # 自動ブレーキの正本（1b-15 SG-B10）。state_manager を起動して、場外 OFF・場内 ON・
  # 切替要求・入り直しで既定へ戻る・自律系で拒否・画面途絶で ON を縛る。rclpy 要＝ホスト除外。
  ament_add_pytest_test(test_auto_brake_state_node
    test/test_auto_brake_state_node.py
    TIMEOUT 180)
  # SG-C14: S-50 で変える自動ブレーキの既定が state_manager の実効値に効くこと。
  # 逆にした既定（場外 on・場内 off）を渡して場外 ON・場内 OFF になることと、
  # ロック（自律系・待機・ゾーン NA は ON のまま）をノード本体で縛る。
  ament_add_pytest_test(test_auto_brake_defaults_node
    test/test_auto_brake_defaults_node.py
    TIMEOUT 180)
  # 手動系の自動ブレーキ ON/OFF を obstacle_limiter 本体で縛る（1b-15 SG-B10。ON は減速・
  # OFF は減速せず接近警告・state 途絶で ON・estop／fault_lock／AUTO／NA は OFF でも止める）。
  ament_add_pytest_test(test_auto_brake_limiter_node
    test/test_auto_brake_limiter_node.py
    TIMEOUT 180)
  # normal_jerk_mps3 の読み込みと update() の接続を、本物の obstacle_limiter で検証する。
  ament_add_pytest_test(test_limiter_scurve_node
    test/test_limiter_scurve_node.py
    TIMEOUT 180)
  # 開発モードの項目 auto_brake（Spec-safety.md §10。2026-10-08 改定）。自律系・場内でも
  # OFF にできる。state_manager の受け付け・失効（3 秒）と obstacle_limiter の従い方・失効を
  # ノード本体で縛る（選んだだけでは OFF にならない・NA／state 途絶／estop は変えない）。
  ament_add_pytest_test(test_auto_brake_dev_state_node
    test/test_auto_brake_dev_state_node.py
    TIMEOUT 180)
  ament_add_pytest_test(test_auto_brake_panel_node
    test/test_auto_brake_panel_node.py
    TIMEOUT 180)
  # R-3（D73・D75）。場外の手動の既定 ON・PREP の心拍なし OFF と在席途絶での戻し。
  ament_add_pytest_test(test_auto_brake_prep_node
    test/test_auto_brake_prep_node.py
    TIMEOUT 180)
  ament_add_pytest_test(test_auto_brake_dev_limiter_node
    test/test_auto_brake_dev_limiter_node.py
    TIMEOUT 180)
  # MUX_DEAD の生存確認（SG-A11）。本物の twist_mux と safety_monitor を起動し、停止中に
  # twist_mux を落として検知する・既定は記録だけ。enabled_targets は launch の値を使う。
  ament_add_pytest_test(test_mux_liveness_node
    test/test_mux_liveness_node.py
    TIMEOUT 180)
  # 停止中だけのガードの Docker launch テスト（1b-5・SG-A10/SG-A6。
  # state_manager＋slam_control＋config_manager を実際に起動し、
  # IDLE・PREP/MAPPING で通り、PREP/RETURN・MANUAL で拒否されることを縛る）
  ament_add_pytest_test(test_stop_only_guards_node
    test/test_stop_only_guards_node.py
    TIMEOUT 180)
  # 同ガードのうち state_manager では作れない条件の Docker launch テスト
  # （試験用の /system/state 発行者で、未受信・走行系・PREP/RETURN・PAUSE・
  # ジョグ中・途絶での拒否を縛る）
  ament_add_pytest_test(test_stop_only_freshness_node
    test/test_stop_only_freshness_node.py
    TIMEOUT 180)
  # PERSON_TRACKER_LOST のゲート・猶予・記録だけモードの Docker launch テスト
  # （DetailedDesign-safety.md §5.5 P-01＋P-02。
  # OFFでは出ない・ONで止めると出る（report_only=false）・
  # report_only=trueでは出ない・OFFで解除される）
  ament_add_pytest_test(test_person_tracker_lost_gate_node
    test/test_person_tracker_lost_gate_node.py
    TIMEOUT 180)
  # SM-3.1.2-166・-167: 推定が落ちたあとの再生の再開と試験準備の保存を断る
  # （本物の slam_control〜replay_runner と推定の代役。launch_testing。ROS2・numpy 要）
  ament_add_pytest_test(test_map_lost_node
    test/test_map_lost_node.py
    TIMEOUT 600)
  # SM-3.1.2-103・-167: 失っている間の pin_registrar の断りと、位置探し中の選び直し
  # （ノードのクラスを同じプロセスで作る。rclpy 要）
  ament_add_pytest_test(test_map_lost_inproc
    test/test_map_lost_inproc.py
    TIMEOUT 120)
  # 計画的な再起動の保留の Docker launch テスト（O-e3 §完了条件3。
  # 知らせ無しで検知・通知中は保留・上限超過で故障・publisher 死亡でも超過で故障）
  # 推定が落ちてすぐ起き直った場合（Spec-safety §3.5.0 D）。本物の slam_control・
  # localization_health・safety_monitor・state_manager ＋推定の代役のプロセス
  ament_add_pytest_test(test_estimator_crash_node
    test/test_estimator_crash_node.py
    TIMEOUT 180)
  ament_add_pytest_test(test_planned_restart_node
    test/test_planned_restart_node.py
    TIMEOUT 180)
  # 全域ローカライズの探索中の保留の Docker launch テスト（W-01 P5 §完了条件。
  # 知らせ無しで検知・探索通知中は global_localizing で保留・上限超過で故障・
  # 保留中は階段でも jump 無し・知らせ無しなら jump が出る対照）
  ament_add_pytest_test(test_explore_hold_node
    test/test_explore_hold_node.py
    TIMEOUT 180)
  # 全域ローカライズの数値が registry→生成 yaml→ノードへ届くことの Docker launch
  # テスト（W-01 P5 §完了条件。生成 yaml を先に渡して起動し、dict 上書きしない。
  # 6 値の読み戻し＋resume 上限が振る舞いに効くこと）
  ament_add_pytest_test(test_replay_localize_registry_node
    test/test_replay_localize_registry_node.py
    TIMEOUT 300)
  # 人物検出 OFF ゲートの Docker launch テスト（brief-tracker-default-off §3.3。
  # /system/state.tracker_enabled=false 中は /person/targets・/person/status が
  # is_lost/disabled を強制し、evt.target_lost と select サービス呼び出しを抑止
  # する本番の経路。変異②の標的）
  ament_add_pytest_test(test_person_tracker_bridge_node
    test/test_person_tracker_bridge_node.py
    TIMEOUT 180)
  # 1b-11 SG-B15: 到着許容差 0.12 の一本化（registry→生成 yaml→Nav2／venue_navigator。
  # ROS2 不要）
  ament_add_pytest_test(test_arrival_tol_registry
    test/test_arrival_tol_registry.py
    TIMEOUT 120)
  # 1b-11 SG-B15: venue_navigator の到着判定（生成 yaml の値で境界を見る launch_testing）
  ament_add_pytest_test(test_venue_nav_arrival_tol_node
    test/test_venue_nav_arrival_tol_node.py
    TIMEOUT 180)
  # A-5（2026-11-10）: 向き合わせは回すとき下限以上・許容内で 0（Spec-onsite §6.2.1。
  # 生成 yaml を先に渡し、下限だけ dict で上書きして「本当に読んでいる」ことも見る）
  ament_add_pytest_test(test_venue_nav_align_min_w_node
    test/test_venue_nav_align_min_w_node.py
    TIMEOUT 240)
  # 1b-11 SG-B16: pin_registrar のピン再登録（同じ id・同じ名前のまま位置と向きだけ。launch_testing）
  ament_add_pytest_test(test_pin_reregister_node
    test/test_pin_reregister_node.py
    TIMEOUT 480)
  # R-5（D60・D64）: 配電盤の順番変更（前へ／後へ・まとめて決める。launch_testing）
  ament_add_pytest_test(test_pin_order_node
    test/test_pin_order_node.py
    TIMEOUT 180)
  # D126・D127: 着いた配電盤の記録と次の行き先（純コア・pytest）
  ament_add_pytest_test(test_panel_progress_core
    test/test_panel_progress_core.py
    TIMEOUT 60)
  # 同じく pin_registrar の配線（再起動は respawn。launch_testing）
  ament_add_pytest_test(test_panel_progress_node
    test/test_panel_progress_node.py
    TIMEOUT 240)
  # 退避待ちゲートの disabled 結合テスト（brief-tracker-default-off §3.3。
  # /person/status が is_lost=True / lost_reason="disabled" の間 clear_ok を
  # 出さない。見えている人が十分離れると発火する対照を含む）
  ament_add_pytest_test(test_wait_clear_gate_node
    test/test_wait_clear_gate_node.py
    TIMEOUT 180)
  # mode gate の Docker launch テスト（WP-SAFE-05修正 §2。
  # IDLE で inactive（生値のまま）・PANEL_NAV で1秒以内に ng・
  # PREP/MAPPING で inactive・PREP/RETURN で ng）
  ament_add_pytest_test(test_localization_mode_gate_node
    test/test_localization_mode_gate_node.py
    TIMEOUT 180)
  # slam_control の再起動通知のインプロセス振る舞い試験（O-e3。
  # 読み直し・破棄・例外・クラッシュ。rclpy 要＝ホスト除外。TIMEOUT 60）
  ament_add_pytest_test(test_slam_control_restart
    test/test_slam_control_restart.py
    TIMEOUT 60)
  # A-11 ①: 1 回の再起動で再適用は 1 回（インプロセス・rclpy 要）
  # A-11 ②: PREP の保存は成功の通知でだけ SAVED（state_manager＋slam_control の launch_testing）
  ament_add_pytest_test(test_venue_save_result_node
    test/test_venue_save_result_node.py
    TIMEOUT 120)
  # A-11 ③: PREP の「待機場所へ」は地図が無いと拒否（state_manager の launch_testing）
  ament_add_pytest_test(test_prep_return_home_map_node
    test/test_prep_return_home_map_node.py
    TIMEOUT 120)
  # SM-3.1.2-147（D110）: PREP の登録の途中の「やめる」はピンを立てずに MAPPING へ
  # （state_manager＋pin_registrar の launch_testing）
  ament_add_pytest_test(test_prep_register_cancel_node
    test/test_prep_register_cancel_node.py
    TIMEOUT 240)
  # 8-g P5a: effect start_measure_map で slam_toolbox をまっさらな地図作成にする
  # （instance_id が新しくなり dirty が立たない。インプロセス・rclpy 要）。
  ament_add_pytest_test(test_auto_measure_map
    test/test_auto_measure_map.py
    TIMEOUT 180)
  ament_add_pytest_test(test_slam_control_restart_apply
    test/test_slam_control_restart_apply.py
    TIMEOUT 60)
  # 再起動直後の set_localization_mode 呼び直し（1 回目の応答なし → 2 回目で成功・
  # deserialize は 1 回だけ。本物の SlamControl をインプロセス生成・rclpy 要）。
  ament_add_pytest_test(test_slam_control_localization_retry_node
    test/test_slam_control_localization_retry_node.py
    TIMEOUT 60)
  ament_add_pytest_test(test_twist_mux
    test/test_twist_mux_priority.py
    TIMEOUT 60)
  ament_add_pytest_test(test_fault_detection
    test/test_fault_detection.py
    TIMEOUT 90)
  # jog_gate ノード統合テスト（WP-SAFE-04 §7。J-1 の帰結:
  # jog_gate が黙っている間に /cmd_vel_behavior=priority20 が /cmd_vel_muxed に出る）
  # TIMEOUT: 3 本のテストがそれぞれ discovery 待ち 1s ＋ stale 待ち 2.2s 等を
  # 含むため 60 では足りない（実測で 40s 前後）。
  ament_add_pytest_test(jog_gate_node
    test/test_jog_gate_node.py
    TIMEOUT 150)
  # esp32_bridge ノード統合テスト (WP-SAFE-02。故障注入12「/cmd_vel の途絶」)
  ament_add_pytest_test(esp32_bridge_node
    test/test_esp32_bridge_node.py
    TIMEOUT 90)
  # Spec-safety §6.4: 409 拒否で /esp32/bridge_blocked を出すこと（本物のノード）
  ament_add_pytest_test(esp32_bridge_blocked_node
    test/test_esp32_bridge_blocked_node.py
    TIMEOUT 90)
  # 中継の先着 1 台ゲートの純粋コア（ROS・websockets 不要）
  ament_add_pytest_test(relay_gate
    test/test_relay_gate.py)
  # 中継の実サーバーを実ソケットで確かめる（websockets／pyserial 要。Docker で回す）
  ament_add_pytest_test(pi_serial_relay_socket
    test/test_pi_serial_relay_socket.py
    TIMEOUT 60)
  # esp32_bridge の wheel_radius_scale 両方向適用 + A10 の強制 (WP-ESP32-02)
  # ノード統合テスト。偽 ESP32 で指令 /k・実測 ×k・起動時拒否・実行時拒否を確認
  ament_add_pytest_test(esp32_scale
    test/test_esp32_scale.py
    TIMEOUT 120)

  # ── 故障注入 13 項目 + 対照ケース (WP-TEST-01。fault_injection/) ──
  # DetailedDesign-safety.md §10 の 13 行が仕様。ファイル名は意図的に test_ で
  # 始めていない (test/fault_injection/conftest.py 冒頭の docstring 参照。ホストの
  # 通常 pytest 実行 (`pytest src/th_testing/test/`) に収集されないようにするための
  # 分離)。glob ではなく1本ずつ明示列挙する — ファイルを消しても colcon test が
  # 静かにスルーしないようにするため (test_cmake_test_registration.py と同じ考え方)。
  # 実機専用の 04・08・10 以外はこのパケットではプレースホルダ (中身は次パケット)。
  #
  # 01・02・11・control は Gazebo を実際に起動するため TIMEOUT 240
  # （既定の 60 では足りない。実測: gazebo.launch.py sim:=true の起動完了に
  # 40〜45 秒。内訳の見積り: sim_stack の準備完了ポーリング上限 90 秒
  # （実測値に安全側の余裕を載せた打ち切り値。合否のしきい値ではない）＋
  # ウォームアップ数秒 ＋ 停止観測窓 30 秒（_STOP_WINDOW_MS）＋ 故障注入11の
  # 追加アサーション類 約10秒 ＋ 後始末（SIGTERM の猶予。最大 30 秒＋
  # 最終手段のSIGKILL猶予10秒）。積み上げた粗い上限が約170秒なので、
  # 環境負荷のばらつきを見込んで240秒とした）。
  ament_add_pytest_test(fault_injection_01
    test/fault_injection/case_01_obstacle_limiter_forward.py
    TIMEOUT 240)
  ament_add_pytest_test(fault_injection_02
    test/fault_injection/case_02_obstacle_limiter_backward.py
    TIMEOUT 240)
  # 03 は 01/02 と同じく Gazebo を実際に起動して走行させるため TIMEOUT 240
  # (積算根拠は01/02と同じ。上のコメント参照)。
  ament_add_pytest_test(fault_injection_03
    test/fault_injection/case_03_estop_ui.py
    TIMEOUT 240)
  ament_add_pytest_test(fault_injection_04
    test/fault_injection/case_04_estop_physical.py
    TIMEOUT 60)
  # 05・06 は 01/02 と同じ Gazebo 起動コストに加え、`/scan` を止めるために
  # gzserver/gzclient を `_terminate_gazebo_processes()` で SIGINT→SIGTERM→
  # SIGKILL の順に段階的に終わらせる待ち（1段10秒×最大3段＝最悪30秒。通常は
  # SIGINT で数秒以内に終わる）が追加で乗る。01/02の見積り(約170秒)に
  # この最悪30秒と後始末での二重の gzserver 終了待ち分の余裕を足し、
  # 300秒とした（conftest.py の `cut_lidar_and_keep_clock_alive` 参照。
  # Docker 未検証のため実測に応じて見直しが要る可能性がある）。
  ament_add_pytest_test(fault_injection_05
    test/fault_injection/case_05_link_loss_fault.py
    TIMEOUT 300)
  ament_add_pytest_test(fault_injection_06
    test/fault_injection/case_06_fault_to_stop.py
    TIMEOUT 300)
  # 07 は Gazebo を立てず `state_manager` / `pin_registrar` /
  # `wait_clear_gate` / `jog_gate` を launch_testing で直接起こすだけなので
  # 起動コストは数秒。積算は 退避待ちの観測窓（`clear_timeout_ms` の
  # launch 上書き 6000ms ＋ 余裕 3 秒 ≒ 9 秒）＋ ジョグ遮断/陽性対照 各 10 秒
  # ＋ 退避の陽性対照（`clear_hold_ms` 1500ms 待ち）≒ 10 秒 ＋ 各 test の
  # 手順 1〜4（サービス待ちと遷移待ち 各 5 秒上限）≒ 40 秒 ＋ teardown
  # （rclpy.shutdown と launch_testing の SIGTERM 猶予 最大30秒）を見込み、
  # 環境負荷のばらつき分を加えた 240 秒とした（01/02/03 と同じ枠）。
  ament_add_pytest_test(fault_injection_07
    test/fault_injection/case_07_summon_retreat_wait.py
    TIMEOUT 240)
  ament_add_pytest_test(fault_injection_08
    test/fault_injection/case_08_esp32_watchdog.py
    TIMEOUT 60)
  ament_add_pytest_test(fault_injection_09
    test/fault_injection/case_09_person_detection_off.py
    TIMEOUT 240)
  ament_add_pytest_test(fault_injection_10
    test/fault_injection/case_10_physical_button_at_boot.py
    TIMEOUT 60)
  ament_add_pytest_test(fault_injection_11
    test/fault_injection/case_11_limiter_sigkill.py
    TIMEOUT 240)
  ament_add_pytest_test(fault_injection_12
    test/fault_injection/case_12_cmd_vel_stale.py
    TIMEOUT 60)
  # 13 は Gazebo を**2回**起動する（本体: REPLAY で SIGKILL→LOCALIZATION_LOST→
  # ESTOP の検証に加え、IDLE 対照: 監視が効かないことの検証も別起動で行う）。
  # 01/02 の1起動あたりの積算見積り（約170秒。上のコメント参照）を2本ぶん
  # 積むと約340秒。速度低下・後始末（gzserver の SIGINT→SIGTERM→SIGKILL の
  # 段階的終了待ち）の余裕を見て480秒とした。
  ament_add_pytest_test(fault_injection_13
    test/fault_injection/case_13_localization_loss.py
    TIMEOUT 480)
  ament_add_pytest_test(fault_injection_control
    test/fault_injection/control.py
    TIMEOUT 240)

  # ── シミュレーション統合テスト (TH_SKIP_SIM=0 で有効化) ──
  ament_add_pytest_test(test_simulation
    test/test_simulation_scenarios.py
    TIMEOUT 120
    ENV TH_SKIP_SIM=1)   # CI ではデフォルトでスキップ

  # 1b-7 SG-B1: 教示中の非常停止 → 解除 → 戻る、で「記録中」と実際の記録が
  # 一致すること（state_manager＋route_recorder の本番の経路。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_teach_estop_resume_node
    test/test_teach_estop_resume_node.py
    TIMEOUT 120)
  # D112: 教示の「終了」は保存の確認待ち FINISH で止まり、W-4 の答え（保存／破棄／
  # やめる）で IDLE／IDLE／PAUSE へ。state_manager＋route_recorder の本番の経路。
  # rclpy 要＝ホスト除外
  ament_add_pytest_test(test_teach_finish_node
    test/test_teach_finish_node.py
    TIMEOUT 150)
  # 2026-12-15（SM-3.1.2-016・-151〜-155）: 教示の保存は書き出しが終わるまで抜けられない。
  # 本物の state_manager＋route_recorder と /map_session/open の代役（遅延・pgm/yaml の有無）・
  # map→base_link の TF。SAVING／SAVING_EXIT・失敗の戻り・非常停止中の結果の出し直し。
  # rclpy 要＝ホスト除外
  ament_add_pytest_test(test_teach_save_wait_node
    test/test_teach_save_wait_node.py
    TIMEOUT 240)
  # D162: 教示（手動）の手を離したら一時停止・止まりきるまでの記録・用意の間の拒否。
  # state_manager＋route_recorder＋replay_runner と車輪の代役。rclpy 要＝ホスト除外
  ament_add_pytest_test(test_teach_lease_node
    test/test_teach_lease_node.py
    TIMEOUT 240)
  # 2026-12-15（WP-TRANSIT-04）: 教示（追従）TEACH_FOLLOW の一連の流れ。
  # 本物の state_manager＋follow_runner＋route_recorder＋twist_mux＋
  # obstacle_limiter と /map_session/open の代役（reset の遅延）・TF。
  # 対象必須・CONFIRM の旋回だけ・地図リセット中の停止・見失い→選び直し・保存。
  # rclpy 要＝ホスト除外
  ament_add_pytest_test(test_teach_follow_chain_node
    test/test_teach_follow_chain_node.py
    TIMEOUT 300)
  # 同（route_recorder を起動しない構成の締め切り teach_save_timeout_ms）。rclpy 要＝ホスト除外
  ament_add_pytest_test(test_teach_save_timeout_node
    test/test_teach_save_timeout_node.py
    TIMEOUT 120)
  # 1b-7 SG-B18: 記録の連続性切れで evt.record_broken が出ること
  # （route_recorder 単体の本番の経路。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_teach_record_broken_node
    test/test_teach_record_broken_node.py
    TIMEOUT 120)
  # D114: 経路の削除（/route/delete。route_recorder の本番の経路。
  # rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_route_delete_node
    test/test_route_delete_node.py
    TIMEOUT 150)
  # #47: 開いている経路の削除（ui.route_close → ROUTE_SEL → 削除。
  # state_manager＋route_recorder＋replay_runner の本番の経路。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_replay_route_close_delete_node
    test/test_replay_route_close_delete_node.py
    TIMEOUT 180)
  # #52: 終わりの端での再生拒否（at_end・READY からの選び直し。
  # state_manager＋route_recorder＋replay_runner の本番の経路。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_replay_at_end_node
    test/test_replay_at_end_node.py
    TIMEOUT 180)
  # #83: 行って戻る経路の順再生（折り返しのその場旋回。閉ループ。
  # state_manager＋route_recorder＋replay_runner の本番の経路。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_replay_out_and_back_node
    test/test_replay_out_and_back_node.py
    TIMEOUT 180)
  # D130: 教示再生の向き（純コアと、state_manager＋route_recorder＋replay_runner の
  # 本番の経路。起動試験は rclpy・numpy 要＝ホスト除外）
  ament_add_pytest_test(test_replay_direction_core
    test/test_replay_direction_core.py
    TIMEOUT 30)
  ament_add_pytest_test(test_replay_direction_node
    test/test_replay_direction_node.py
    TIMEOUT 600)
  # D157〜D159: 消した経路の移動・戻す・完全に消す／地図の小さな絵（ROS2 不要）
  ament_add_pytest_test(test_route_trash_core
    test/test_route_trash_core.py
    TIMEOUT 30)
  ament_add_pytest_test(test_map_picture_core
    test/test_map_picture_core.py
    TIMEOUT 60)
  # D159: /map_session/venue_map（slam_control をインプロセスで生成。rclpy 要）
  ament_add_pytest_test(test_venue_map_info_node
    test/test_venue_map_info_node.py
    TIMEOUT 120)
  # D114: 削除の純判定（plan_route_delete。ROS2 不要）
  ament_add_pytest_test(test_route_delete
    test/test_route_delete.py
    TIMEOUT 30)
  # 教示の入口で地図をまっさらに戻し、start_record はその完了を待つ
  # （2026-10-09 実機。route_recorder の本番の経路。rclpy 要＝ホスト除外）
  # Nav2 の成功の誤報を到着扱いにしない（2026-10-09 実機。venue_navigator の
  # 本番の経路。Nav2 の代役つき。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_venue_nav_spurious_success_node
    test/test_venue_nav_spurious_success_node.py
    TIMEOUT 180)
  # Nav2 controller の TF 停滞の検知（記録だけ。2026-10-10 実機。
  # venue_navigator の本番の経路。Nav2・/rosout の代役つき。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_venue_nav_tf_stall_node
    test/test_venue_nav_tf_stall_node.py
    TIMEOUT 180)
  # 経路計算に機体位置を start として明示して渡す（2026-10-10 実機。
  # venue_navigator の本番の経路。Nav2 の代役つき。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_venue_nav_start_pose_node
    test/test_venue_nav_start_pose_node.py
    TIMEOUT 180)
  # Nav2 の進捗判定は旋回も進捗に数える（2026-10-13 実機 R-41。本物の
  # controller_server を実機と同じ nav2_params.yaml で起動。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_nav2_progress_checker_node
    test/test_nav2_progress_checker_node.py
    TIMEOUT 240)
  # Nav2 の起動が途中で止まっても有効になる（#95。本物の navigation_launch.py）
  ament_add_pytest_test(test_nav2_startup_core
    test/test_nav2_startup_core.py)
  ament_add_pytest_test(test_nav2_startup_guard_node
    test/test_nav2_startup_guard_node.py
    TIMEOUT 180)
  ament_add_pytest_test(test_teach_map_reset_node
    test/test_teach_map_reset_node.py
    TIMEOUT 120)
  # 1b-7 S-13（SG-C5）: 記録開始の姿勢が /route/status.start_yaw に載ること
  # （route_recorder 単体の本番の経路。rclpy 要＝ホスト除外）
  ament_add_pytest_test(test_teach_start_yaw_node
    test/test_teach_start_yaw_node.py
    TIMEOUT 120)
  # 盤前移動の一時停止→再開（#3）・BLOCKED タイムアウトなし（#4）
  # (DetailedDesign-onsite.md §9。Gazebo・Nav2 本体なしの launch_testing。
  # 積算: 起動 discovery 10 秒 ＋ 既存 7 件 ＋ SG-A1/A15 の 6 件追加（各 10〜15 秒）
  # ＋ teardown 余裕。fault_injection_07 と同じ 240 秒枠では足りないので 400 秒)
  ament_add_pytest_test(test_venue_nav_pause_blocked_node
    test/test_venue_nav_pause_blocked_node.py
    TIMEOUT 400)

  # 塞がれた経路は先が空くまで走り直さない（Spec-onsite §6.3。launch_testing）
  ament_add_pytest_test(test_venue_nav_blocked_hold_node
    test/test_venue_nav_blocked_hold_node.py
    TIMEOUT 400)
  ament_add_pytest_test(test_venue_nav_blocked_hold_stale_node
    test/test_venue_nav_blocked_hold_stale_node.py
    TIMEOUT 200)
  # 衝突で連続して打ち切られたら走り直しの間隔を延ばし、TF 停滞に数えない
  # （Spec-onsite §6.3。launch_testing）
  ament_add_pytest_test(test_venue_nav_collision_backoff_node
    test/test_venue_nav_collision_backoff_node.py
    TIMEOUT 300)
  # 走行中に経路の先が塞がれたら止まって BLOCKED（Spec-onsite §6.3。launch_testing）
  ament_add_pytest_test(test_venue_nav_proactive_block_node
    test/test_venue_nav_proactive_block_node.py
    TIMEOUT 400)
  # 呼び寄せの POINT のやり直しと古い行き先の破棄（A-12。launch_testing）
  ament_add_pytest_test(test_venue_nav_summon_retry_node
    test/test_venue_nav_summon_retry_node.py
    TIMEOUT 400)
  # 再開のときも走り出す前に経路の先を確認する（Spec-onsite §6.3。launch_testing）
  ament_add_pytest_test(test_venue_nav_resume_check_node
    test/test_venue_nav_resume_check_node.py
    TIMEOUT 400)
  # 引いた経路を機体の形（0.55 m 角）で検査し、通れない隙間なら走らず BLOCKED（Spec-onsite §6.1.1。launch_testing）
  ament_add_pytest_test(test_venue_nav_footprint_check_node
    test/test_venue_nav_footprint_check_node.py
    TIMEOUT 400)
  # 移動中・一時停止中は行き先を選べない（SM-3.1.2-118。select_pin を拒否し保留ゴールを変えない。launch_testing）
  ament_add_pytest_test(test_venue_nav_goto_while_nav_node
    test/test_venue_nav_goto_while_nav_node.py
    TIMEOUT 400)
  # 塞がれている間に別の行き先を選ぶ（SM-3.1.2-164。別の道が無いときの案内。launch_testing）
  ament_add_pytest_test(test_venue_nav_blocked_goto_node
    test/test_venue_nav_blocked_goto_node.py
    TIMEOUT 600)
  # 盤へ（PANEL_NAV）で選んだ行き先を /onsite/panel_goal で出す（F-67。launch_testing）
  ament_add_pytest_test(test_venue_nav_panel_goal_node
    test/test_venue_nav_panel_goal_node.py
    TIMEOUT 400)
  # 会場地図を持たない間は走り出さない・行き先を選べない（SM-3.1.2-119・Spec-onsite §4.0.3。launch_testing）
  ament_add_pytest_test(test_venue_nav_venue_unloaded_node
    test/test_venue_nav_venue_unloaded_node.py
    TIMEOUT 400)

  # 方式選択の前提・地図更新の保存（1b-11 SG-B13・SG-B14）。state_manager を起動し、
  # 経路 0 本・デバイス未接続・地図の有無が本番の配線で効くことを縛る。
  ament_add_pytest_test(test_transit_entry_guards_node
    test/test_transit_entry_guards_node.py
    TIMEOUT 240)
  # 使えない経路の原因別の通知（1b-11 SG-B19）と has_map（SG-B14）。replay_runner を起動。
  ament_add_pytest_test(test_transit_route_unusable_node
    test/test_transit_route_unusable_node.py
    TIMEOUT 240)

  # 「作業中」のサーバ側ガード（1b-9 SG-A9）。state_manager を起動して、作業中の
  # ui.goto 拒否（working_in_progress）と作業終了後の許可を縛る。
  ament_add_pytest_test(test_working_guard_node
    test/test_working_guard_node.py
    TIMEOUT 240)

  # ジョグ中の速度上限: AT_HOME は v_slow・AT_PANEL は v_jog_panel（Spec-modes.md §6。
  # 2026-10-13）。本物の state_manager と obstacle_limiter を並べ、SystemState.speed_limit と
  # LimiterStatus.applied_limit_mps の両方で縛る。rclpy 要＝ホスト除外。
  ament_add_pytest_test(test_athome_jog_speed_node
    test/test_athome_jog_speed_node.py
    TIMEOUT 240)

  # 手動走行のリース満了で PAUSE へ戻る（#43。SM-3.1.2-011）。本物の state_manager を
  # 起動し /ui/jog_lease で RUN→PAUSE→RUN と jog_active が立たないことを縛る。rclpy 要。
  ament_add_pytest_test(test_manual_jog_lease_node
    test/test_manual_jog_lease_node.py
    TIMEOUT 240)

  # 別の PC の制御系の同時起動の検知（Spec-safety §6.4）。本物の safety_monitor を
  # 起動し、/cmd_vel に 2 つ目の publisher を出したときの振る舞い（止める側と
  # 記録だけ）を縛る。rclpy 要＝ホスト除外。
  ament_add_pytest_test(test_controller_conflict_node
    test/test_controller_conflict_node.py
    TIMEOUT 240)

  # 起動時の拒否の実グラフ試験（Spec-safety §6.4）。別プロセスで偽の
  # obstacle_limiter を立てて拒否の関数を本当に呼ぶ。rclpy 要＝ホスト除外。
  ament_add_pytest_test(test_single_controller_guard_node
    test/test_single_controller_guard_node.py
    TIMEOUT 180)

  # 8-g マージ（2026-12-06）: feat 側は未登録だった純粋 Python 試験群と、
  # main 側から残っていた 7 機種を、test_cmake_test_registration の集合比較で
  # 落ちていたため一括登録する。
  ament_add_pytest_test(test_adjust_core
    test/test_adjust_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_adjust_fsm
    test/test_adjust_fsm.py
    TIMEOUT 120)
  ament_add_pytest_test(test_auto_measure_fsm
    test/test_auto_measure_fsm.py
    TIMEOUT 120)
  ament_add_pytest_test(test_fault_history_core
    test/test_fault_history_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_gazebo_measure_launch
    test/test_gazebo_measure_launch.py
    TIMEOUT 120)
  ament_add_pytest_test(test_measure_clearance_core
    test/test_measure_clearance_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_measure_interfaces
    test/test_measure_interfaces.py
    TIMEOUT 120)
  ament_add_pytest_test(test_measure_ledger
    test/test_measure_ledger.py
    TIMEOUT 120)
  ament_add_pytest_test(test_measure_link_core
    test/test_measure_link_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_ring_allows_direction_shared
    test/test_ring_allows_direction_shared.py
    TIMEOUT 120)
  # #29: ラズパイの DDS の名乗り先（マルチキャストと固定の PC）。ROS2 不要
  ament_add_pytest_test(test_rpi_fastdds_peers
    test/test_rpi_fastdds_peers.py
    TIMEOUT 120)
  ament_add_pytest_test(test_rpi_rplidar_run
    test/test_rpi_rplidar_run.py
    TIMEOUT 120)
  ament_add_pytest_test(test_rpi_speaker_logic
    test/test_rpi_speaker_logic.py
    TIMEOUT 120)
  # #34 前半: ラズパイの時計の基準を選ぶ純コア（/proc の解析・SNTP・drop-in・
  # SourceSelector。時計・ソケット・入出力に触れない。ROS2 不要）
  ament_add_pytest_test(test_rpi_time_source_core
    test/test_rpi_time_source_core.py
    TIMEOUT 120)
  # #34 後半: 同じ実行部（run_cycle と周期のループ）。偽の System で本物を回し、
  # SNTP の 1 往復だけ本物の UDP（127.0.0.1）で確かめる。ROS2 不要
  ament_add_pytest_test(test_rpi_time_source_run
    test/test_rpi_time_source_run.py
    TIMEOUT 120)
  ament_add_pytest_test(test_rpi_speaker_shutdown
    test/test_rpi_speaker_shutdown.py
    TIMEOUT 120)
  ament_add_pytest_test(test_single_controller_guard
    test/test_single_controller_guard.py
    TIMEOUT 300)
  ament_add_pytest_test(test_slam_no_return_node
    test/test_slam_no_return_node.py
    TIMEOUT 300)
  ament_add_pytest_test(test_slam_scan_core
    test/test_slam_scan_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_slam_scan_node
    test/test_slam_scan_node.py
    TIMEOUT 300)
  ament_add_pytest_test(test_speaker_announce_core
    test/test_speaker_announce_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_speaker_slow_wavs
    test/test_speaker_slow_wavs.py
    TIMEOUT 120)
  ament_add_pytest_test(test_wifi_check_core
    test/test_wifi_check_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_working_stop_fsm
    test/test_working_stop_fsm.py
    TIMEOUT 120)
  ament_add_pytest_test(test_working_at_home_fsm
    test/test_working_at_home_fsm.py
    TIMEOUT 120)
  # 人が操作するシミュレーション（manual sim。DetailedDesign-manualsim.md）。
  # ROS 不要でホストの pytest で走る。sim_viewer / scripts を参照する試験は
  # コンテナにマウントされていない場合に skip する（本体はホストで確かめる）。
  ament_add_pytest_test(test_manual_sim_launch
    test/test_manual_sim_launch.py
    TIMEOUT 120)
  ament_add_pytest_test(test_manual_sim_world_prep
    test/test_manual_sim_world_prep.py
    TIMEOUT 120)
  ament_add_pytest_test(test_manual_sim_view_core
    test/test_manual_sim_view_core.py
    TIMEOUT 120)
  ament_add_pytest_test(test_manual_sim_scripts
    test/test_manual_sim_scripts.py
    TIMEOUT 120)
  ament_add_pytest_test(test_manual_sim_probe
    test/test_manual_sim_probe.py
    TIMEOUT 120)
endif()

ament_package()
