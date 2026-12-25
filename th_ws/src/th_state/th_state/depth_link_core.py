"""depth_link_core.py — デプスカメラの映像の途絶の判定（DetailedDesign-depthcamera.md §8）。

標準ライブラリだけを使う（ROS を import しない）。
"""


class DepthLink:
    def __init__(self, lost_ms: int, back_ms: int):
        self._lost_ms = int(lost_ms)
        self._back_ms = int(back_ms)
        self.state = 'none'
        self._last_rx_ms = None
        self._cont_start_ms = None

    def on_receive(self, now_ms: int):
        now_ms = int(now_ms)
        if self._last_rx_ms is None:
            self._last_rx_ms = now_ms
            self._cont_start_ms = now_ms
            return
        prev = self._last_rx_ms
        if now_ms < prev:
            # 時計が戻った（sim のやり直し）。連続を数え直すだけ。
            self._last_rx_ms = now_ms
            self._cont_start_ms = now_ms
            return
        if now_ms - prev >= self._lost_ms:
            self._cont_start_ms = now_ms
        self._last_rx_ms = now_ms
        if self.state in ('none', 'lost'):
            if now_ms - self._cont_start_ms >= self._back_ms:
                self.state = 'ok'

    def update(self, now_ms: int) -> bool:
        if (self.state == 'ok' and self._last_rx_ms is not None
                and now_ms >= self._last_rx_ms
                and now_ms - self._last_rx_ms >= self._lost_ms):
            self.state = 'lost'
            return True
        return False

    def age_ms(self, now_ms: int):
        if self._last_rx_ms is None:
            return None
        age = int(now_ms) - self._last_rx_ms
        return age if age > 0 else 0
