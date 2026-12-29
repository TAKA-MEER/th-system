"""
route_record_core.py
====================
教示経路の記録コアロジック（ROS2 非依存）

手動運転中のロボット姿勢列を、距離・角度のしきい値で間引いて経路
(RouteData) に落とす。ROS2 インポートを一切含まない純粋 Python モジュール。
ROS2 ノード側（後続パケット）がこのモジュールを import して使用する。

設計方針:
  - sample_min_dist_m: 前回サンプルからこの距離以上動いたら点を追加
  - sample_min_yaw_rad: 距離が足りなくてもこの角度以上向きが変わったら追加
  - 向き差は [-pi, pi] に正規化して比較する
"""

from __future__ import annotations

import json
import math
import os
import re
from dataclasses import dataclass, field
from typing import List, Sequence, Tuple

Pose2D = Tuple[float, float, float]   # (x, y, theta[rad])


# ──────────────────────────────────────────────────────────────────
# パラメータ群（外部から差し替え可能）
# ──────────────────────────────────────────────────────────────────
@dataclass
class RouteRecordParams:
    sample_min_dist_m:  float = 0.10   # m 前回サンプルからこの距離以上動いたら点を追加
    sample_min_yaw_rad: float = 0.20   # rad 距離が足りなくてもこの角度以上向きが変わったら追加


# ──────────────────────────────────────────────────────────────────
# 記録データ
# ──────────────────────────────────────────────────────────────────
@dataclass
class RouteData:
    id: str
    name: str
    generation: int
    start_yaw: float
    recorded_at_ms: int
    frame_id: str
    points: List[Pose2D] = field(default_factory=list)
    # WS-9K-B: この経路がどの地図セッションで記録されたかの印。odom フレーム
    # 経路では "" （地図に依存しないので制限しない）。map フレーム経路では
    # 記録時（bringup 起動）のセッション ID が入る。"" は「セッション不明」＝
    # 一致しない扱いなので、別セッションの取得で再生側が誤って追わない。
    map_session_id: str = ""


def normalize_angle(a: float) -> float:
    """角度を [-pi, pi] に正規化する"""
    return math.atan2(math.sin(a), math.cos(a))


def polyline_length(points: Sequence[Pose2D]) -> float:
    """点列の折れ線長 [m] を返す（0/1 点なら 0.0）"""
    total = 0.0
    for i in range(1, len(points)):
        total += math.hypot(points[i][0] - points[i - 1][0],
                            points[i][1] - points[i - 1][1])
    return total


def decimate_polyline(points, max_points):
    """表示用に点列を間引く。順序を保ち、始点と終点は必ず残す。

    points: [(x, y, yaw), ...] のような列（中身の型には触らない。要素をそのまま返す）
    max_points: 残す最大点数

    - len(points) <= max_points なら中身を変えずにそのまま返す
    - max_points <= 0 は間引かない（そのまま返す）とみなす
    - max_points == 1 なら始点だけ
    - それ以外は等間隔ストライドで選び、**必ず最後の要素を含める**
    - 空列は空列

    /route/preview は記録済みの全点を 2Hz で毎回 publish するため、長距離（100m 級、
    1000 点前後）になると数 Mbps の帯域を食い、直したばかりのロボット無線を圧迫する
    （WS-9F）。表示専用の間引きで帯域を抑える。順序は変えず、始点・終点は必ず残す。
    元のリストは破壊しない。
    """
    n = len(points)
    if n <= max_points or max_points <= 0:
        return points
    if max_points == 1:
        return [points[0]]
    out = []
    last_idx = -1
    for k in range(max_points):
        idx = int(round(k * (n - 1) / (max_points - 1)))
        if idx != last_idx:   # 重複を返さない（最後の点が終点と同一でも二重に入れない）
            out.append(points[idx])
            last_idx = idx
    return out


def route_to_dict(route: RouteData) -> dict:
    """RouteData を dict へ変換する。

    キーは RouteInfo.msg のフィールド並び (id/name/generation/length_m/
    point_count/start_yaw) に合わせつつ、記録に必要な frame_id / recorded_at_ms /
    points も付与する。points は [[x, y, yaw], ...] のリスト。
    """
    return {
        'id': route.id,
        'name': route.name,
        'generation': route.generation,
        'length_m': polyline_length(route.points),
        'point_count': len(route.points),
        'start_yaw': route.start_yaw,
        'recorded_at_ms': route.recorded_at_ms,
        'frame_id': route.frame_id,
        'map_session_id': route.map_session_id,
        'points': [[p[0], p[1], p[2]] for p in route.points],
    }


def route_from_dict(d: dict) -> RouteData:
    """dict を RouteData へ逆変換する。points はタプル化する。

    WS-9K-B: 古い JSON（`map_session_id` キーが無い）でも落ちない。無ければ
    `""`（＝セッション不明）として読み、can_replay_route 側で一致しない扱いにする。
    """
    points = [tuple(p) for p in d.get('points', [])]  # type: ignore[arg-type]
    return RouteData(
        id=d['id'],
        name=d['name'],
        generation=d.get('generation', 1),
        start_yaw=d['start_yaw'],
        recorded_at_ms=d.get('recorded_at_ms', 0),
        frame_id=d.get('frame_id', 'odom'),
        map_session_id=d.get('map_session_id', ''),
        points=points,
    )


def can_replay_route(route_frame: str, route_session: str,
                     current_session: str, map_frame: str) -> bool:
    """経路を再生してよいか判定する（WS-9K-B、WS-9U で緩和）。

    WS-9K-B は「地図は起動セッションごとに作り直され、別セッションで記録した
    map フレーム経路の座標は現在の in-memory 地図と合わない」ため
    `route_session == current_session` を要求していた（実機 2026-09-03: 別セッションの
    経路を再生し約 180° 旋回して壁に向かった）。

    WS-9U: 経路選択のたびに slam_toolbox を作り直し、**その経路自身の `.posegraph`**
    をディスクから deserialize（`LOCALIZE_AT_POSE`、始点合わせ）するようになったので
    （WS-9S）、地図は経路自身のもの。セッション一致は不要になった。

    - route_frame == map_frame（map フレーム経路）:
      `route_session` が非空（＝地図を保存するコードで記録された）なら True。
      `""`（WS-9K-B より前の古い経路 or 保存失敗）だけ False。実際に `.posegraph` /
      `.data` が在るかは `slam_control._handle_map_reload` がファイル存在確認して
      clean error を返す（そこで弾かれても replay_runner は落ちない）。
    - それ以外（odom フレーム経路）: 地図に依存しないので常に True。

    `current_session` は当面シグネチャに残す（呼び出し側・テストを崩さないため）。
    現在は未使用。
    """
    if route_frame != map_frame:
        return True
    return bool(route_session)


_TEACH_MODES = frozenset({'TEACH_MANUAL', 'TEACH_FOLLOW'})


def owns_route_status(mode: str, *, recorder: bool) -> bool:
    """いま /route/status を publish してよいのは自分か（WS-9Q）。

    `/route/status` には route_recorder と replay_runner の**両方**が publisher を
    持つ。どちらも無条件に 2Hz で出していたため、再生中でも記録側が
    `points=0` を交互に流していた。`state_manager._on_route_status` は届いた
    メッセージごとに `route_loaded = points > 0 and current.id` を更新するので、
    このフラグが 4Hz で真偽を往復する。`T-REPLAY-07`（PAUSE --ui.run--> RUN）の
    ガードは `route_loaded` なので、**「再生」を押した瞬間がどちらのメッセージの
    直後かで受理／拒否が変わる**（実機 2026-09-04「再生を押したが反応しなかった」）。

    実測（2026-09-04・実機）: `/route/status` は publisher 2 個・**4.002 Hz**。
    各ノードの status_period_ms は 500ms なので、両方が出していたことの裏づけ。

    `/route/preview` は WS-6.4 で同じ理由（表示の点滅）から記録側をゲート済み
    だった。`/route/status` だけが残っていた。

    自分のモードのときだけ出す。recorder=True なら教示系、False なら再生。
    """
    if recorder:
        return mode in _TEACH_MODES
    return mode == 'REPLAY'


def replay_route_should_release(prev_mode: str, prev_state: str,
                                mode: str, state: str) -> bool:
    """読み込んだ経路を手放すべき遷移か（#47 / SM-3.1.2-160）。

    `REPLAY/PAUSE` → `REPLAY/ROUTE_SEL`（いま開いている経路の削除の確定）
    のときだけ真。再生側がこの遷移を見て、読み込んだ経路・位置合わせの
    結果・到着の印・進行中の探索を手放す。 ESTOP/CARRY への退出や、
    `PAUSE` への復帰では経路を残すので真にしない。
    """
    return (prev_mode == 'REPLAY' and prev_state == 'PAUSE'
            and mode == 'REPLAY' and state == 'ROUTE_SEL')


# ──────────────────────────────────────────────────────────────────
# 経路ファイルの保存（WS-9H。ROS2 非依存・os/json のみで完結）
# ──────────────────────────────────────────────────────────────────
# 教示は 10 分前後かかる。いまは finalize（画面「保存」）の 1 回だけしかファイルに
# 書かず、その間の点列はメモリにしか無い。ルートが落ちる・コンテナ再起動・電源断で
# 10 分の成果が丸ごと消える。さらに同名で保存し直すと旧版 <id>.json が消える
# （EXCEPTION-LEDGER W-04）。ここで「途中経過の定期保存」と「旧版を 1 世代残す
# 世代管理」を担う純関数をまとめる。
#
# 命名: 完成品は <id>.json、途中経過は <id>.wip、1 世代前は <id>.prev。
# /route/catalog は routes_dir を舐めて `.json` だけを拾うので、.wip/.prev は
# 一覧に出ない（除外判定は list_finalized_route_files に一元化）。
_FILENAME_UNSAFE_RE = re.compile(r'[\\/]+')


def _safe_id(route_id):
    """経路名をファイル名用に無害化する。`/` `\\` を `_` に置換する。

    経路名に `../` や `a/b` が混じっても、routes_dir の外へ書かないための防御。
    `../evil` は `.._evil` になりディレクトリを越えられない（既存保存の
    `f'{id}.json'` を直接 join していた扱いを安全側へ揃える）。
    """
    return _FILENAME_UNSAFE_RE.sub('_', route_id)


# 経路の削除（D114・D158。DeleteRoute）。経路 JSON と、その経路の地図ファイル
# （占有格子 .pgm/.yaml・ポーズグラフ .posegraph/.data。map_dir の既定は routes_dir と
# 同じ）はすべて routes_dir 内に `<safe_id>.<ext>` の形で並んでいる（slam_control の
# 保存先 base も `<map_dir>/<session_id>`。session_id は `_safe_id(route_id)`）。
# 削除で動かすのはこの 5 種だけ。`.prev`（1 世代前）・`.wip`（途中経過）は動かさない。
ROUTE_DELETE_SUFFIXES = ('.json', '.pgm', '.yaml', '.posegraph', '.data')


def route_delete_id_error(route_id):
    """経路 id が使えない理由（日本語）。使えるなら None。

    `_safe_id` は `/`・`\\` を `_` に置換するだけなので、`..` を含む id も
    そのままでは routes_dir の外には書けない。ただし削除は「存在するファイルの
    一覧」を返すため、`/`・`\\`・`..`・NUL を含む id を拒否する（routes_dir の外を
    消さない。spec の D114 の決まり）。
    """
    if not isinstance(route_id, str) or not route_id.strip():
        return '経路名が空です'
    if '/' in route_id or '\\' in route_id or '\x00' in route_id or '..' in route_id:
        return f'経路名が不適切です: {route_id}'
    return None


def route_delete_targets(routes_dir, route_id):
    """削除で動かす既存ファイルの一覧（パスをソート済み）。"""
    safe = _safe_id(route_id)
    return sorted(
        path for suffix in ROUTE_DELETE_SUFFIXES
        if os.path.exists(path := os.path.join(routes_dir, safe + suffix)))


def plan_route_delete(routes_dir, route_id, in_use_ids=()):
    """削除可否の純判定（DeleteRoute の中身）。

    戻り値は (ok, message, files)。ok のとき files が戻せる所へ移す既存ファイル。
    拒否は id 不適切 / 経路 JSON が無い / 使われている（in_use_ids。再生中・
    教示中にその経路を使っている）の 3 条件。
    """
    err = route_delete_id_error(route_id)
    if err is not None:
        return False, err, []
    if not os.path.exists(finalized_path(routes_dir, route_id)):
        return False, f'その経路は存在しません: {route_id}', []
    if route_id in (in_use_ids or ()):
        return False, f'この経路は使われています（再生中・教示中）: {route_id}', []
    return True, '', route_delete_targets(routes_dir, route_id)


def finalized_path(routes_dir, route_id):
    """記録が確定した経路（完成品）の保存先 <id>.json。"""
    return os.path.join(routes_dir, _safe_id(route_id) + '.json')


def autosave_path(routes_dir, route_id):
    """記録中の途中経過を書く先。完成品(.json)と混ざらない .wip 名。"""
    return os.path.join(routes_dir, _safe_id(route_id) + '.wip')


def previous_path(routes_dir, route_id):
    """1 世代前を退避する先。完成品と区別できる .prev 名。"""
    return os.path.join(routes_dir, _safe_id(route_id) + '.prev')


def save_route_atomic(path, route_dict):
    """同じディレクトリの一時ファイルへ書いてから os.replace で差し替える。

    途中で落ちても、読み手が「半分だけ書かれた JSON」を掴まないようにする。
    一時ファイルは隠し名 `.<basename>.tmp` で本体と異なる名前にする。
    """
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    tmp = os.path.join(directory, f'.{os.path.basename(path)}.tmp')
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(route_dict, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)
    return path


# ──────────────────────────────────────────────────────────────────
# 記録の連続性切れの判定（1b-7 SG-B18。SM-3.1.2-019 `evt.record_broken`）
# ──────────────────────────────────────────────────────────────────
# 教示の記録は「自己位置喪失・オドメトリ途絶など」で連続性が切れたら続けず、
# IDLE へ抜けて保存可否を問う（Spec-modes.md §5・§6.1）。切れ目の検出は
# route_recorder が自己位置源の姿勢を見て行い、しきい値は registry.yaml
# （route_gap_timeout_ms・route_jump_m。ノード内リテラルにしない）。
# どちらも「切れたか」の純判定。時刻の取得・発行はノード側。


def pose_gap_broken(last_pose_ms, now_ms, gap_timeout_ms) -> bool:
    """自己位置の姿勢が途絶えたまま制限を超えたか（オドメトリ途絶・自己位置喪失）。

    last_pose_ms が None（まだ姿勢を一度も得ていない）は切れていない
    （記録開始直後の未受信と、途中で失ったものは区別する）。
    """
    if last_pose_ms is None:
        return False
    return (now_ms - last_pose_ms) > gap_timeout_ms


def pose_jump_broken(last_pose, pose, jump_threshold_m) -> bool:
    """前回姿勢からの平面移動がしきい値を超えたか（手押し・TF の飛び）。

    last_pose が None（初回・再同期直後）は切れていない。yaw の変化は見ない
    （その場旋回は連続性を切らない）。
    """
    if last_pose is None or pose is None:
        return False
    dx = pose[0] - last_pose[0]
    dy = pose[1] - last_pose[1]
    return math.hypot(dx, dy) > jump_threshold_m


def next_generation(routes_dir, route_id):
    """今回保存する経路の世代番号（1b-7 SG-B12）。

    既存の <id>.json があればその generation＋1（旧版は .prev へ退避済みか、
    これから退避される）。無ければ・読めなければ・数値でなければ 1。
    """
    try:
        with open(finalized_path(routes_dir, route_id), encoding='utf-8') as f:
            current = int(json.load(f).get('generation', 0))
    except (OSError, ValueError, TypeError, AttributeError):
        return 1
    return current + 1


def finalize_route_file(routes_dir, route_id, route_dict):
    """完成した経路を保存する。戻り値は保存先のパス。

    1. 既存の <id>.json があれば previous_path へ退避する（1 世代だけ。
       既に前の世代があれば上書きしてよい）
    2. <id>.json を save_route_atomic で書く
    3. 途中経過ファイル（autosave_path）が残っていれば消す
    """
    os.makedirs(routes_dir, exist_ok=True)
    dest = finalized_path(routes_dir, route_id)
    prev = previous_path(routes_dir, route_id)
    if os.path.exists(dest):
        os.replace(dest, prev)   # 旧版を 1 世代前へ退避
    save_route_atomic(dest, route_dict)
    wip = autosave_path(routes_dir, route_id)
    if os.path.exists(wip):
        os.remove(wip)
    return dest


def list_finalized_route_files(routes_dir):
    """/route/catalog に出す経路一覧を返す。routes_dir 内の `.json` だけを拾う。

    途中経過(.wip)・1 世代前(.prev)は一覧に出してはならない。この除外判定を
    純関数として一元化し、route_recorder 側とテスト両方から直接叩けるようにする。
    """
    if not os.path.isdir(routes_dir):
        return []
    return sorted(f for f in os.listdir(routes_dir) if f.endswith('.json'))


# ──────────────────────────────────────────────────────────────────
# 記録の経過時間（#54。RouteStatus.elapsed_sec の中身）
# ──────────────────────────────────────────────────────────────────
class RecordingClock:
    """数えるのは「記録が開いていて、状態が REC の間」だけの経過時間。

    時刻は引数で受ける（ROS 非依存）。新しい記録で 0 に戻し、REC の間だけ
    進め、REC を外れたら値を保ったまま止め、REC に戻ったらそこから足す。
    start_record の effect と REC の状態通知はどちらが先に届くか決まって
    いないため、順番に依らない。同じ状態の繰り返しでは二重に数えない。
    """

    def __init__(self):
        self._open = False          # 記録が開いているか（begin〜close）
        self._want = False          # 直近の状態通知が REC だったか
        self._counting = False      # いま数えているか
        self._accum_ms = 0          # 数え終わった区間の合計
        self._seg_start_ms = None   # いま数えている区間の開始時刻

    def _start_segment(self, now_ms):
        self._counting = True
        self._seg_start_ms = now_ms

    def _stop_segment(self, now_ms):
        if self._counting and self._seg_start_ms is not None:
            self._accum_ms += max(0, int(now_ms) - self._seg_start_ms)
        self._counting = False
        self._seg_start_ms = None

    def begin(self, now_ms):
        """新しい記録を開いて 0 に戻す。状態通知が先に REC だったら数え始める。"""
        self._open = True
        self._accum_ms = 0
        self._counting = False
        self._seg_start_ms = None
        if self._want:
            self._start_segment(now_ms)

    def close(self, now_ms):
        """記録を閉じる（数え終わった区間は保つが、開いていないので進まない）。"""
        self._stop_segment(now_ms)
        self._open = False

    def set_counting(self, want, now_ms):
        """その瞬間の状態が「REC かどうか」。同じ値の繰り返しは無視する。"""
        want = bool(want)
        if want == self._want:
            return
        self._want = want
        if want:
            if self._open and not self._counting:
                self._start_segment(now_ms)
        else:
            self._stop_segment(now_ms)

    def elapsed_sec(self, now_ms):
        """いまの経過時間 [s]。数えている間は区間の途中も含める。"""
        total_ms = self._accum_ms
        if self._counting and self._seg_start_ms is not None:
            total_ms += max(0, int(now_ms) - self._seg_start_ms)
        return total_ms / 1000.0


# ──────────────────────────────────────────────────────────────────
# 手を離した後、止まりきるまで記録する区間（D162・SM-3.1.2-165）
# ──────────────────────────────────────────────────────────────────
class StopTail:
    """REC を抜けた後も点を足し続ける区間の終わりを決める。時刻は引数。

    - 車輪の実測（オドメトリの速度）が止まりのまま settle_ms 続いたら終わる。
      途中で stale_ms より長く途切れたら数え直す。
    - 止まらない・実測が届かないときは max_ms で終わる。
    """

    def __init__(self, max_ms: int, settle_ms: int, linear_eps: float,
                 angular_eps: float, stale_ms: int):
        self.max_ms = max_ms
        self.settle_ms = settle_ms
        self.linear_eps = linear_eps
        self.angular_eps = angular_eps
        self.stale_ms = stale_ms
        self.cancel()

    def begin(self, now_ms: int) -> None:
        """区間を始める。すでに始まっていれば何もしない（上限を延ばさない）。"""
        if self.active:
            return
        self.active = True
        self._start_ms = now_ms

    def cancel(self) -> None:
        self.active = False
        self._start_ms = 0
        self._still_since_ms = None
        self._last_ms = None

    def on_speed(self, linear: float, angular: float, now_ms: int) -> None:
        if not self.active:
            return
        if self._last_ms is not None and now_ms - self._last_ms > self.stale_ms:
            self._still_since_ms = None
        self._last_ms = now_ms
        if abs(linear) >= self.linear_eps or abs(angular) >= self.angular_eps:
            self._still_since_ms = None
        elif self._still_since_ms is None:
            self._still_since_ms = now_ms

    def poll(self, now_ms: int) -> bool:
        """この呼び出しで区間が終わったら True（以後 active は False）。"""
        if not self.active:
            return False
        stopped = (self._still_since_ms is not None
                   and now_ms - self._still_since_ms >= self.settle_ms
                   and now_ms - self._last_ms <= self.stale_ms)
        if not stopped and now_ms - self._start_ms < self.max_ms:
            return False
        self.cancel()
        return True


# ──────────────────────────────────────────────────────────────────
# 記録状態マシン
# ──────────────────────────────────────────────────────────────────
class RouteRecorderCore:
    """手動運転中の姿勢列を間引いて RouteData に記録する純ロジック。"""

    def __init__(self, params: RouteRecordParams = None):
        self.params = params or RouteRecordParams()
        self._points: List[Pose2D] = []
        self._start_yaw: float = 0.0

    def start(self, x: float, y: float, yaw: float) -> None:
        """記録開始。最初の姿勢を点列の先頭に入れ、start_yaw を確定する。

        既に記録中でも再 start() は状態をリセットする。
        """
        self._points = [(x, y, yaw)]
        self._start_yaw = yaw

    def resume(self) -> None:
        """一時停止からの再開。

        点列・start_yaw は保持し、次の add_pose の間引き基準（最終点）に
        戻すだけ。実質何もしなくても成立する。
        """

    def add_pose(self, x: float, y: float, yaw: float) -> bool:
        """間引き判定。点を追加したら True を返す。"""
        if not self._points:
            self._points.append((x, y, yaw))
            return True

        last_x, last_y, last_yaw = self._points[-1]
        dist = math.hypot(x - last_x, y - last_y)
        yaw_diff = abs(normalize_angle(yaw - last_yaw))

        if dist >= self.params.sample_min_dist_m or yaw_diff >= self.params.sample_min_yaw_rad:
            self._points.append((x, y, yaw))
            return True
        return False

    def add_end(self, x: float, y: float, yaw: float) -> bool:
        """止まった所を終端に足す（D162）。間引きの半分より離れていれば足す。

        間引き（sample_min_dist_m）のままだと、離して止まった所と経路の端が
        最大でその距離だけずれる。
        """
        if not self._points:
            return self.add_pose(x, y, yaw)
        last_x, last_y, _ = self._points[-1]
        if math.hypot(x - last_x, y - last_y) < self.params.sample_min_dist_m * 0.5:
            return False
        self._points.append((x, y, yaw))
        return True

    @property
    def recorded_m(self) -> float:
        """点列の折れ線長 [m]"""
        return polyline_length(self._points)

    @property
    def point_count(self) -> int:
        return len(self._points)

    @property
    def points(self) -> List[Pose2D]:
        """記録中の点列のコピー（プレビュー描画用）。"""
        return list(self._points)

    @property
    def start_yaw(self) -> float:
        return self._start_yaw

    def finalize(
        self,
        route_id: str,
        name: str,
        recorded_at_ms: int,
        frame_id: str = "odom",
        generation: int = 1,
        map_session_id: str = "",
    ) -> RouteData:
        """記録を RouteData に落として返す。"""
        return RouteData(
            id=route_id,
            name=name,
            generation=generation,
            start_yaw=self._start_yaw,
            recorded_at_ms=recorded_at_ms,
            frame_id=frame_id,
            map_session_id=map_session_id,
            points=list(self._points),
        )
