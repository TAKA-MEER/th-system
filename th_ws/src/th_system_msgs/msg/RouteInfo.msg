# 教示経路のメタ情報。配列要素として使われるため Header を持たない (M2)。

string id
string name
uint32 generation
float32 length_m
uint32 point_count
float32 start_yaw
builtin_interfaces/Time recorded_at
float32[] preview_x      # 形の絵（地図座標 m。始点から順。最大 40 点。/route/catalog と
float32[] preview_y      # /route/trash だけ。/route/status の current では空）
bool has_picture         # 地図の画像（.pgm と .yaml の両方）がある。/route/catalog と
                         # /route/trash だけ（/route/status の current では false）
