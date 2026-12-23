# LocalizationHealth.msg — 自己位置推定の健全性（WP-SAFE-05）。
#
# safety_monitor の `localization` 監視の入力。比較周期（jump_window_ms。
# 既定 500 ms）で出し続け、止まったこと自体が異常（トピック途絶）の合図に
# なる（LimiterStatus と同じ流儀）。
#
# reason の文字列定義はこのコメントが正（リポジトリの流儀）:
#   ""               正常
#   "stale"          A: map→odom が localization_stale_ms 更新されない（凍結）
#   "node_down"      C: 自己位置推定のノード（localization_expected_nodes）が
#                    1 つも居ない（起動失敗・クラッシュ）
#   "jump"           B′: map→odom が比較周期に許容（jump_translation_m ／
#                    jump_rotation_rad）を超えて動いた（補正が飛んだ）
#   "restarted"      D: 推定のプロセスが計画なしに落ちて起き直った
#                    （slam_control の /slam_control/estimator_crashes が
#                    増えてから localization_unplanned_restart_hold_ms の間。
#                    "restarting"・"global_localizing" の保留より優先する）
#   "restarting"     O-e3: slam_control が示す計画的な推定器の再起動中
#                    （A・C・B′ を保留する。フォルトではない）
#   "restart_timeout" O-e3／W-01 P5: 再起動・探索の計画窓が上限
#                    （localization_restart_max_ms）を超過（立て直し・探索が
#                    終わらない本物の異常）
#   "global_localizing" W-01 P5: replay_runner が示す全域ローカライズの探索中
#                    （初期／widen／global。A・C・B′ を保留する。フォルトでは
#                    ない。探索は LOCALIZE で止まったまま行う上限付きの保留）
#   "inactive"       自律走行しないモードのため監視外。safety_monitor には
#                    ok=true として届く。transform_age_sec／node_present は生の値
#   "low_confidence" ゆっくり間違っていく用（O-e2）の予約。出さない。
#
# 優先順位は node_down・stale ＞ restarted ＞ jump（localization_health_core.py の
# docstring に理由を記載）。safety_monitor は reason の中身を見ず、
# ok==false の継続で LOCALIZATION_LOST を出す。
std_msgs/Header header

bool ok

string reason

# 判断に使った値
float32 transform_age_sec
bool node_present
