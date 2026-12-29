std_msgs/Header header

string slot         # "VENUE"/"ROUTE"
string session_id
string mode         # "UNLOADED"/"MAPPING"/"LOCALIZING"
bool   dirty
# WS-9AL(2026-09-11): 地図の「生存世代」を表す乱数トークン。まっさらな地図
# 作成を始めるたび新規発行し、地図を読み直せたら読み込んだ地図のものを
# 継承する。ピン（pins.yaml の同名フィールド／PinList.map_instance_id）と
# 突き合わせて、bringup 再起動をまたいだ取り違えを検知する。
string instance_id
# D118(2026-11-30): 会場地図の表示の向き（15° 刻み・度。[0, 360)）。試験準備の
# 「回す」で回した向きを会場地図と一緒に保存し、試験（当日）・再開した試験準備で
# 同じ向きで出すための値。slot:VENUE のときだけ有効で、ROUTE では 0。
float32 view_rotation_deg
# 自己位置推定が計画なしに落ちて、載っていた地図を失った（SM-3.1.2-166・-167。
# Spec-onsite.md §4.0.3）。slot に依らない値。state_manager の拒否・replay_runner の
# 速度指令の停止・画面の表示が同じ値を見る。
bool route_map_lost   # 開いていた経路の地図。経路を読み直せたら下りる
bool venue_map_lost   # 作っていた会場地図。開き直すか、破棄して作り直すまで
