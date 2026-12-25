# DC-10・DetailedDesign-depthcamera.md §11.1。記録している全部のマス（機体の高さで切らない）。
# data は zlib で縮めた並び: x が n 個 → y → z（int16・リトルエンディアンのマス番号）
# → r が n 個 → g → b。位置は（番号＋0.5）× resolution。3D 地図が無ければ count は 0・data は空。
uint32 count
float32 resolution
uint8[] data
