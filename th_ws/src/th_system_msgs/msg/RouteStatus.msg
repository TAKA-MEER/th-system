std_msgs/Header header

string    state
RouteInfo current
float32   recorded_m
float32   elapsed_sec       # 記録側のみ。数えた経過時間 [s]。"数える"のは記録が開いていて
                            # 教示系（TEACH_MANUAL/TEACH_FOLLOW）の REC の間だけ。一時停止・
                            # FINISH・保存中・非常停止などは進めず値を保ち、REC に戻ると
                            # そこから足す。新しい記録は 0 から。記録を開いていないときは 0。
uint32    points
int32     target_index   # 再生中の pure-pursuit 目標点の添字。記録中や未走行は -1
float32   start_yaw      # 記録側のみ使用。記録開始時の向き [rad]
                         # （S-13「開始時の向き」表示用。Spec-webui.md §3.6）。
                         # 記録を開いていないときは 0。
bool      saved          # 記録側のみ使用。finalize_route_file が成功したときだけ true。
                         # FSM の状態（SAVED）とは無関係。ファイルが書けたかどうかだけ。
bool      arrived        # 再生側のみ使用。経路の終端まで走り切ったときだけ true。
                          # PAUSE は「終端に達した」以外に「フォルト」「ジョグ介入」
                          # 「停止ボタン」でも起きる。UI がその区別に使う（WS-9P）。
float32   cross_track_m    # 再生側のみ使用。現在位置が経路から横にどれだけ外れているか [m]
                          # （最寄り区間への垂線距離・符号なし。S-14 表示用。
                          # Spec-webui.md §3.7 / Spec-transit.md §4.4）。
                          # 記録側は出さない（常に 0）。
float32   cross_track_max_m # 再生側のみ使用。この再生での cross_track_m の最大値 [m]。
                          # 停止しても残し、次の再生（load_route）で 0 に戻す。
                          # 記録側は出さない（常に 0）。
string    localize_quality  # 再生側のみ。全域ローカライズの確度（W-01 P2）。
                          # '' 未評価／'searching' 探索中／'high' 成立／
                          # 'low_margin' 成立したが m < localize_margin_low
                          # （似た場所あり。READY へは進む）／'failed' 不成立
                          # （LOCALIZE に留まる）／'unknown' pgm 無しの旧経路
                          # （始点決め打ち）。load_route で '' に戻す。
                          # READY・RUN・PAUSE 中も最後の値を出し続ける。
float32   localize_score    # 再生側のみ。最後の探索の s（0〜1）。未評価は 0。
float32   localize_margin   # 再生側のみ。最後の探索の m。未評価は 0。
bool      has_map           # 再生側のみ。読み込んだ経路に保存地図があるか（1b-11 SG-B14）。
                            # state_manager が map_update_available の材料にする。
                            # 記録側は出さない（常に false）。
                            # 末尾に追加（既存フィールドの順序は変えない）。
bool      map_save_failed   # 記録側のみ。保存したときに地図の画像（pgm/yaml）が
                            # 揃わなかったら true（＝再生で localize_quality が
                            # 'unknown' になる経路）。S-13 の「保存しました」に
                            # 警告を添える。A-21 で追加。
bool      at_end              # 再生側のみ。読み込んでからまだ走り始めていない再生で、
                              # 機体が走る向きの先の端にいる（#52）。記録側は常に false。
bool      reverse             # 再生側のみ。いまの向き。true=始点へ（逆再生）／false=終点へ。
                              # direction_decided が false の間は意味を持たない。記録側は常に false。
bool      direction_decided   # 再生側のみ。向きが決まったか（D130）。経路を開いて位置を
                              # 探している間は false。
string    robot_end           # 再生側のみ。走り始める前に、機体が端にいると判定しているか。
                              # 'start'／'end'／''（途中・端の近い経路・走行後・地図の画像なし）。
string    arrived_end         # 再生側のみ。arrived のとき、着いた端 'start'／'end'（向きを切り替えても変わらない）
string    direction_note      # 再生側のみ。''／'ambiguous'（始点側か終点側か確かめる）／
                              # 'opposite_failed'（反対の端では位置が合わなかった）。
float32   remaining_m         # 再生側のみ。向かう端まで、経路に沿った残り [m]（D139）。
                              # 直線距離でも target_index の先の長さでもなく、走行中の
                              # 区間へ射影した位置から数える。分からない間（向きが未定・
                              # 位置を探す間・経路から離れている・自己位置なし）は負の値
                              # （-1）。着いたら 0。記録側は出さない（常に 0。再生の画面は
                              # 記録中の値を使わない）。代役（試験・sim）も分からなければ
                              # -1 を明示する（未設定の 0 は「残り 0」と読まれる）。
