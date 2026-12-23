"""
panel_progress_core.py — 着いた配電盤の記録と「次の配電盤」の決め方（ROS2 非依存）
==================================================================================
Spec-webui.md §3.11「次の配電盤」「着いたことのある配電盤」（D126・D127）。
日付・時刻・位置はすべて引数で受ける（このモジュールは時計も TF も読まない）。
持ち主は pin_registrar（scripts/pin_registrar.py）。

残すもの（to_dict）: 着いた盤の id、最後に着いた盤、途中で止めた「向かっていた盤」、
会場地図の識別子（/map_session/status の instance_id）、日付、盤の並び。
「次の配電盤」はこの記録から決めるので、制御系の再起動や地図の開き直しの
あとも続きの番号になる（2026-12-23）。会場地図は待機場所で開くので、開いた
ときからいる待機場所は「着いた」と数えない。
"""

from __future__ import annotations

import math

ARRIVED_M = 0.5        # 盤・待機場所の「前」「上」とみなす距離（未満）
STILL_SEC = 1.0        # この時間じっとしていれば「止まっている」
STILL_M = 0.05         # じっとしているとみなす位置の揺れ

# 手動・呼び寄せで盤の前に来たのを数えるモード（試験（当日）で自律移動していない）。
# 移動中・途中の一時停止（PANEL_NAV / SUMMON / HOME_NAV）と、試験の外は数えない。
COUNT_MODES = ('AT_HOME', 'AT_PANEL')
TRAVEL_MODES = ('PANEL_NAV', 'SUMMON', 'HOME_NAV')
PASSING_MODES = ('PANEL_NAV', 'HOME_NAV')
TRAVEL_STATES = ('NAV', 'ALIGN', 'BLOCKED')

NEXT_PANEL = 'PANEL'
NEXT_HOME = 'HOME'
NEXT_NONE = ''


class PanelProgress:
    def __init__(self, saved=None):
        saved = saved if isinstance(saved, dict) else {}
        self.visited = set(_str_list(saved.get('visited')))
        self.last = _str_or_none(saved.get('last'))
        self.heading = _str_or_none(saved.get('heading'))
        self.map_id = _str_or_none(saved.get('map_instance_id')) or ''
        self.date = _str_or_none(saved.get('date')) or ''
        self.order = _str_list(saved.get('order'))
        # ── ここから下は残さない ──
        self.loaded = False         # 会場地図を開いている
        self.mode = ''
        self.state = ''
        self.pose = None            # 会場地図の上の (x, y)。分からなければ None
        self.still = False
        self._samples = []          # (t, x, y)
        self._panels = {}           # id -> (x, y)
        self._home = None           # (id, x, y)
        self._outside = set()       # 開いてから一度でも離れた所にいた盤（「来た」の判定）
        self._on_home = False
        # 会場地図を開いたときから待機場所にいて、まだ一度も離れていない。
        # None は位置も待機場所もまだ分からず、決めていない。
        self._home_from_open = None

    def to_dict(self):
        return {
            'visited': sorted(self.visited),
            'last': self.last or '',
            'heading': self.heading or '',
            'map_instance_id': self.map_id,
            'date': self.date,
            'order': list(self.order),
        }

    def _clear(self):
        """着いた盤・最後・向かっていた盤を全部消す（日付・別の会場地図）。"""
        self.visited.clear()
        self.last = None
        self.heading = None

    # ── 入力 ─────────────────────────────────────────────
    def on_date(self, today: str):
        if today != self.date:
            self._clear()
            self.date = today

    def on_venue(self, venue_mode: str, instance_id: str):
        """/map_session/status（VENUE）。開いている（LOCALIZING）値だけを信じる。

        起動直後・教示や再生で別の地図にしている間の値では消さない。
        """
        loaded = venue_mode == 'LOCALIZING'
        if loaded and not self.loaded:
            self._outside.clear()
            self._home_from_open = None
            self._samples.clear()
            self.still = False
        self.loaded = loaded
        if not loaded:
            self.pose = None
            return
        if instance_id and instance_id != self.map_id:
            if self.map_id:
                self._clear()
            self.map_id = instance_id

    def on_pins(self, pins):
        """pins: (id, kind, x, y) の列。並びが配電盤の順番。"""
        panels = {p[0]: (p[2], p[3]) for p in pins if p[1] == 'PANEL'}
        new = [p[0] for p in pins if p[1] == 'PANEL']
        home = next(((p[0], p[2], p[3]) for p in pins if p[1] == 'HOME'), None)
        old = self.order
        gone = set(old) - set(new)
        # 新しく現れた id は、前の盤の記録を引き継がない（id の使い回し）。
        added = set(new) - set(old)
        if self.last in gone:
            # 元の順番でその次だった盤へ進む＝残っている直前の盤を「最後」にする。
            before = old[:old.index(self.last)]
            self.last = next((i for i in reversed(before) if i in panels), None)
        if self.heading in gone:
            self.heading = None
        self.visited -= gone | added
        self._outside -= gone | added
        self.order = new
        self._panels = panels
        self._home = home

    def on_mode(self, mode: str, state: str):
        prev = self.mode
        self.mode, self.state = mode, state
        if not self.loaded:
            return
        if mode in TRAVEL_MODES and state in TRAVEL_STATES:
            if mode != 'PANEL_NAV':
                # 待機場所へ・呼び寄せで走り出した＝盤へ向かうのはやめた。
                self.heading = None
        if mode == 'AT_PANEL' and prev == 'PANEL_NAV' and self.heading in self._panels:
            self._arrive(self.heading)

    def on_panel_goal(self, pin_id: str):
        """/onsite/panel_goal（PANEL_NAV の行き先）。空は「行き先なし」で、忘れない。"""
        if pin_id:
            self.heading = pin_id

    def on_pose(self, now: float, pose):
        """pose: 会場地図の上の (x, y)。分からなければ None。"""
        if pose is None or not self.loaded:
            self.pose = None
            self.still = False
            self._samples.clear()
            return
        x, y = float(pose[0]), float(pose[1])
        self.pose = (x, y)
        self._samples.append((now, x, y))
        # STILL_SEC より古い点は、いちばん新しい 1 つだけ残す。
        while len(self._samples) > 1 and self._samples[1][0] <= now - STILL_SEC:
            self._samples.pop(0)
        self.still = (self._samples[0][0] <= now - STILL_SEC and all(
            math.hypot(sx - x, sy - y) <= STILL_M for _, sx, sy in self._samples))

        for pid in self._panels:
            if self._dist(pid) >= ARRIVED_M:
                self._outside.add(pid)
            elif self.mode in PASSING_MODES:
                # 盤や待機場所へ向かう途中で横を通った盤は「来た」に数えない
                # （そこで中断しても同じ。いったん離れて来直せば数える）。
                self._outside.discard(pid)

        if self._home is not None:
            near_home = self._home_dist() < ARRIVED_M
            if self._home_from_open is None:
                self._home_from_open = near_home   # 最初に分かった位置で決める
            elif not near_home:
                self._home_from_open = False       # 離れた。戻れば「着いた」

        on_home = self._is_on_home()
        if not on_home:
            self._on_home = False
        if not (self.still and self.mode in COUNT_MODES):
            return
        if on_home:
            if not (self._on_home or self._home_from_open):
                # 待機場所に着いた。2 周目は 1 番から（着いた印は残す）。
                self.last = None
                self.heading = None
                self._on_home = True
            return
        near = self._nearest_panel()
        if near in self._outside and self._dist(near) < ARRIVED_M:
            self._arrive(near)

    # ── 中の判定 ─────────────────────────────────────────
    def _dist(self, pid):
        px, py = self._panels[pid]
        return math.hypot(px - self.pose[0], py - self.pose[1])

    def _nearest_panel(self):
        if self.pose is None or not self._panels:
            return None
        return min(self.order, key=self._dist)

    def _home_dist(self):
        return math.hypot(self._home[1] - self.pose[0], self._home[2] - self.pose[1])

    def _is_on_home(self):
        if self.pose is None or self._home is None:
            return False
        d = self._home_dist()
        if d >= ARRIVED_M:
            return False
        return all(d < self._dist(pid) for pid in self._panels)

    def _arrive(self, pid):
        self.visited.add(pid)
        self.last = pid
        self.heading = None
        # いま前にいる盤は、いったん離れるまで「来た」と数え直さない。
        if self.pose is not None:
            self._outside -= {p for p in self._panels if self._dist(p) < ARRIVED_M}

    def _in_front_of_last(self):
        return (self.last in self._panels and self.still
                and self.mode in COUNT_MODES
                and self._nearest_panel() == self.last
                and self._dist(self.last) < ARRIVED_M)

    def _start_from_first(self) -> bool:
        """記録を見ずに 1 番にする判定はここだけ: 位置が分からない。

        会場地図を開いてから出発していなくても、記録（最後に着いた盤か、
        向かっていた盤）があれば続きにする。記録が無ければ next_dest が 1 番に
        するので、出発したかどうかは数えない。
        """
        return self.pose is None

    # ── 出力 ─────────────────────────────────────────────
    def next_dest(self):
        """(kind, id)。kind は 'PANEL' / 'HOME' / ''。HOME で待機場所ピン無しは id=''。"""
        if not self.order:
            return (NEXT_NONE, '')
        first = (NEXT_PANEL, self.order[0])
        if self._start_from_first():
            return first
        # 盤への経路が塞がれて待つ間は、飛ばせるようにその次の番号（D136）。
        # 一時停止と走り直しでは向かっていた盤に戻る。
        if (self.mode == 'PANEL_NAV' and self.state == 'BLOCKED'
                and self.heading in self._panels):
            i = self.order.index(self.heading) + 1
            if i < len(self.order):
                return (NEXT_PANEL, self.order[i])
            return (NEXT_HOME, self._home[0] if self._home else '')
        # 開いたときからいる待機場所では、記録の続きを出す。
        if self._is_on_home() and not self._home_from_open:
            return first
        if self.heading in self._panels and not self._in_front_of_last():
            return (NEXT_PANEL, self.heading)
        if self.last not in self._panels:
            return first
        i = self.order.index(self.last) + 1
        if i < len(self.order):
            return (NEXT_PANEL, self.order[i])
        if self._home_from_open:
            return first   # 最後の盤のあとで、もう待機場所にいる
        return (NEXT_HOME, self._home[0] if self._home else '')

    def snapshot(self):
        """画面へ出す値: (visited（順番の並び）, last, next_kind, next_id)。"""
        kind, pid = self.next_dest()
        return ([p for p in self.order if p in self.visited],
                self.last if self.last in self._panels else '', kind, pid)


def _str_list(v):
    return [s for s in v if isinstance(s, str)] if isinstance(v, list) else []


def _str_or_none(v):
    return v if isinstance(v, str) and v else None
