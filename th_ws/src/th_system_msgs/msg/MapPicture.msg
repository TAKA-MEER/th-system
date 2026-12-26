# 地図の絵（D157・D159）。png が空なら画像なし。
# /depth_map/picture（カメラの色。DC-7）だけは RGBA で、色の無い所は透明。ほかの
# png はグレースケール 8 bit で、値は 0＝壁・128＝分からない・255＝空き の 3 値だけ。
# 上が +y。resolution は縮めた後の m/px。origin は画像の左下の角の地図座標（yaw は 0）。
uint8[] png
uint32 width
uint32 height
float32 resolution
float32 origin_x
float32 origin_y
