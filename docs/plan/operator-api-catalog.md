# 操作 API — 操作と情報の一覧

[operator-api.md](operator-api.md) の詳細。2026-12-26 に WebUI のソース（`web_ui/src`）が使っている名前と、ノードが出している名前を拾って作った。
**抜けが無いことは、作るときに試験で確かめる**（§4）。レベルは案。

## 1. 操作

| 種類 | 操作 | いまの入口 | レベル |
| --- | --- | --- | --- |
| 止める | 停止 | `ui.stop` | 1 |
| | 非常停止を押す | `/safety/estop_ui` | 1 |
| 発進と行き先 | 行き先を選ぶ（地点・待機場所・呼び寄せ） | `ui.goto`・`/onsite/select_pin`・`/onsite/two_point` | 4 |
| | 走行・再開・別の道を探す・中断・終了 | `ui.run`・`ui.reroute`・`ui.abort`・`ui.finish` | 4 |
| | モードに入る（走行方式・試験準備・始業点検。自律測定を含む） | `ui.enter_mode`・`ui.goto` | 4（校正は 5） |
| 手で動かす | スティック | `/cmd_vel_manual_raw`＋`/ui/jog_lease` | 4 |
| 人を追う | 対象を選ぶ・選び直す・確認・距離の一時停止 | `ui.select_target`・`ui.confirm`・`/person_tracker/reset_tracking`・`/follow/hold` | 4 |
| 教示と再生 | 経路を選ぶ・閉じる・向き・位置を探す・再生の速さ | `ui.route_select`・`ui.route_close`・`ui.replay_direction`・`ui.localize_global`・`/replay/speed_scale` | 4 |
| | 保存・破棄・やめる | `ui.save`・`ui.discard`・`ui.finish_cancel` | 4 |
| | 経路を削除・元に戻す | `/route/delete`・`/route/restore` | 4 |
| 試験準備 | 地図作成の開始と停止・保存・破棄・開く | `/slam_control/set_mapping`・`save_map`・`discard_map`・`/map_session/open` | 4 |
| | 登録・位置の直し・名前・順番・消去・待機場所へ戻す | `ui.register`・`ui.cancel`・`ui.return_home`・`/onsite/register_pin`・`resolve_pin`・`edit_pin`・`reset_pins` ほか | 4 |
| 異常への応答 | 確認・はい・いいえ | `ui.resume_ack`・`resume_yes`・`resume_no` | 4 |
| | 非常停止の解除・手押しからの再開 | `/safety/estop_ui`・`ui.carry_resume` | 4 |
| 測定機能へ | 停止命令の入と切 | `ui.working` | 4 |
| 切り替え | 人物追跡・自動ブレーキ・地図の書き足し | `/system/set_flag` | 4 |
| 始業点検 | 項目を始める・答える・モーターを回す | `ui.check_item`・`/opcheck/answer`・`/opcheck/motor_hold` | 4 |
| 校正 | 始める・次へ・結果を入れる・採用・戻す | `ui.calib_item`・`ui.calib_next`・`/calib/*` | 5 |
| 設定 | 値の変更と保存・スピーカーの音量 | `/params/set`・`/params/save` ほか | 5 |
| 開発モード | 入切・無視する項目 | `connectivity_checker` のパラメータ | 5 |
| 制御系 | 停止（`/shutdown/*`）・**起動・ビルド（いまは PC の `start.sh` だけ）** | — | 5 |

**まだ無いもの**: 地図から人の映り込みを消す操作（仕様にあるが、型だけで未実装）。できたら足す。

**入れないもの**: `/cmd_vel` への直接の指令・フォルトや位置の偽装・状態機械の内部の事象（`evt.*`）。**人も WebUI からできない**ので、「人と同等」の外。

## 2. 画面の中にしか無いもの（そのままでは API から使えない）

| もの | 対応 |
| --- | --- |
| **複数の手順をまとめた操作。**例: 「新しい試験日として開始」は地図の破棄 → ピンの消去の順、「続きから再開」は地図を開く → 地図作成の開始の順（`S20Prep.jsx`） | 窓口に 1 つの操作として置く。**できれば機体側へ移し、画面も同じものを使う**（二重に持つと食い違う） |
| **押す前の確認の窓と注意の文**（保存していない・腕の格納など） | `do` の返事に入れる |
| **どの画面を開いているか**（速度の上限と場内・場外が決まる） | 窓口が、いまの操作に当たる画面を申告する。人と同じ上限になる |
| 図や色で伝えているもの（障害物の向き・塞がれた所・位置合わせの具合） | 数字と短い文にする |
| 次に何をすべきかの案内（試験準備の手順の帯） | `state` に入れる |

## 3. 情報

| 種類 | 中身 | いまの出どころ |
| --- | --- | --- |
| 状況 | モード・状態・停止の理由・速度の上限・未保存・画面を見ている端末 | `/system/state`・`/safety/limiter_status` |
| 異常 | 出ている異常・履歴・つながり・有線か無線か・開発モード | `/safety/active_faults`・`/system/fault_history`・`/system/link_status`・`/system/dev_mode` |
| 位置と動き | 自己位置・速さ（指令と実測）・自己位置の健全さ | TF・`/odom`・`/esp32/wheel_*`・`/safety/localization_health` |
| 周り | スキャン・カメラが見つけた障害物・人の候補・塞がれた所 | `/scan_filtered`・`/depth_map/*`・`/depth_camera/brake`・`/person/targets`・`/global_costmap/costmap` |
| **画面に出ていないもの** | **前面カメラのカラーと深度**・IMU・ログ・上限の由来・走行の内部の事象 | `/depth_camera/color`・`/depth_camera/depth`・`/esp32/imu_*`・`/rosout`・`/system/event` |
| 地図と行き先 | 地図・会場地図・ピン・着いた地点・経路の計画 | `/map`・`/map_session/*`・`/onsite/*`・`/plan` |
| 経路 | 一覧・中身・記録と再生の進み・ごみ箱 | `/route/*` |
| 点検・校正・設定 | 結果と根拠・いまの値と既定値 | `/opcheck/*`・`/calib/status`・`/params/get` |
| 使い方 | `docs/使い方.md` の検索 | 文書 |

カメラの映像・昇降機・測定の結果は hve-system・fk-system が持つ。**th の API は th の分だけ**にし、同じ形の窓口を各システムに置いて LLM の側で束ねる。

## 4. 抜けを止める試験

* WebUI が送る名前（`ui.*`・サービス・送信するトピック）を集め、上の一覧に無いものがあれば落とす。
* 遷移表の `ui.*` も同じに照合する。
* すべての操作にレベルが付いていることを確かめる。付け忘れは「使えない」に倒す。
