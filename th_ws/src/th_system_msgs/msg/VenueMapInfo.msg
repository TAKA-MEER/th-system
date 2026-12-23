# 保存してある会場地図の情報（D159）。/map_session/venue_map（transient_local。変わったときだけ）。
std_msgs/Header header
bool exists                       # 保存した会場地図のファイルがあるか
builtin_interfaces/Time saved_at  # 保存に成功した日時。分からなければ 0
string instance_id                # 保存した地図の生存世代
uint32 pin_count                  # instance_id と同じ世代の保存済みのピンの件数（違えば 0）
float32 view_rotation_deg         # 表示の向き
MapPicture picture                # 長い辺は最大 400 px
