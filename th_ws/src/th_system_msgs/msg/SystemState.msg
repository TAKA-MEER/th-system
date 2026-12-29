std_msgs/Header header

string mode              # 18 モード。文字列で持つ (DetailedDesign-names.md §2.1)
string state              # サブステート。モードに状態が無ければ "NONE"
string prev_mode          # ESTOP / CARRY からの復帰先ラッチ
string prev_state         # 同上
string zone               # "IN" / "OUT" / "NA"

bool jog_active           # 手動ジョグ介入中 (リース式)
bool estop_ui             # WebUI の非常停止が押されている
bool estop_hw             # 物理非常停止が押されている
bool estop_from_ui        # 現在の ESTOP が UI ボタン起因か (重大フォルト起因と区別。SM-3.1.1-11)
bool tracker_enabled      # 人物追跡が動いている
bool auto_brake           # 自動ブレーキが有効
bool working              # 盤前の「作業中」ボタンが ON
bool map_update           # 地図の書き足しが ON

string[] unsaved          # 未保存の種別 ("venue_map" / "route" / "calib" / "map_patch")

builtin_interfaces/Time since   # 現在の mode/state に入った時刻
string last_event               # 直近に処理した evt.*
string last_reject_reason       # 直近に拒否された遷移の理由キー ("" なら無し)

string speed_limit        # 速度上限。registry のパラメータ名 or "stop"（数値ではない）
                            # 画面由来（names.md §4.1 derive_limits）とモード由来
                            # （attributes.yaml）を combine_speed_limits() で合成した
                            # 結果。obstacle_limiter はこれに v_reverse と障害物
                            # クランプを重ねる（N-13 で新設・N-15 で合成対象を拡張）

string pause_reason        # PAUSE に入った理由 ("" / "fault" / "jog" / "presence_lost" / "depth_camera_lost")。
                            # PAUSE を抜けたら ""。端末が離れていた間に PAUSE に落ちても、
                            # 戻ってきた端末は一回きりの effect を受け取れないため、
                            # 状態から再開確認（W-1）を出す（Spec-safety.md §6.2.2）。
                            # 末尾に追加（既存フィールドの順序は変えない）
bool leash_present          # 廃止（2026-11-27 D7。LINE/LEASH 廃止に伴い未使用）。
                            # 列順・互換のためフィールドだけ残す。常に false。
                            # 未受信＝未接続扱い（false）。S-01 の LEASH ボタン表示用。
                            # 末尾に追加（既存フィールドの順序は変えない）
# 測定機能の速度・加速度の上限（8-g P5c・DetailedDesign-measure.md §6.6）。
# 0 は指定なし（本システムの上限のまま）。末尾に追加（既存フィールドの順序は変えない）
float32 measure_v_cap_mps
float32 measure_w_cap_radps
float32 measure_a_cap_mps2
float32 measure_alpha_cap_radps2
# D162（SM-3.1.2-012）: 教示（手動）の記録の用意（地図のまっさら化など）が終わる
# までの間だけ true。この間はスティックを受け付けない（jog_gate が指令を通さない）。
# 末尾に追加（既存フィールドの順序は変えない）
bool record_preparing
