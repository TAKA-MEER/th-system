# 着いた配電盤と「次の配電盤」（Spec-webui.md §3.11。D126・D127）。
# /onsite/panel_progress に pin_registrar が transient_local で出す。
# 次の行き先は機体が決め、画面はこの 1 通の値を表示し、そのまま送る。
std_msgs/Header header

string[] visited_ids   # 着いたことのある配電盤のピン id（順番の並び）
string last_id         # 最後に着いた配電盤（"" なら無い）
string next_kind       # "PANEL" / "HOME" / ""（配電盤ピンが 1 つも無い）
string next_id         # PANEL は配電盤、HOME は待機場所のピン id（ピンが無ければ ""）
