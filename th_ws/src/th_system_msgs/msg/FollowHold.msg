# 追従（follow_runner）が止まった理由と、止めている物の点（/follow/hold。画面用）。
# reliable・depth 1（latched にしない）。CONFIRM / RUN の役の間 5 Hz、理由が
# 変わったら待たずに出し、役から外れたら reason="" を 1 回出して黙る。
std_msgs/Header header          # stamp = 判定に使った時刻、frame_id = base_link
string reason                   # "" = 止まっていない / "obstacle" = 物で止まっている（塞がりが解けて待つ間も含む）
                                # "person_close" = 対象の人に近づいて止まっている
geometry_msgs/Point32[] points  # obstacle のとき、止めている物の点（x=前・y=左。近い順に 64 点まで）。ほかは空
