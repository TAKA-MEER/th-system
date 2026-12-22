"""
slam_control_logic.py
====================
slam_control.py の pure 関数。ROS 依存なし。
"""

import math
import os
import re
import time
from typing import List, Optional, Tuple

# 経路名・セッション ID として不正な文字。送る側（経路記録側）は
# route_record_core._safe_id で `/` `\` を `_` に正規化して送ってくる。ここは
# 受け取った id が**未正規化でないか**を検証する（検証はしつつ変換はしない。
# サニタイズを 2 か所に持つと片方だけ変えて食い違うため、「送る側が正規化し、
# 受ける側は不正なら拒否」に役割を分ける）。
_UNSAFE_ID_RE = re.compile(r'[/\\]')
_TRAVERSAL_RE = re.compile(r'\.\.')


def deserialize_match_type(has_initial_pose: bool) -> int:
    """deserialize_map に渡す match_type を決める（純関数）。

    - has_initial_pose=True: 3 (LOCALIZE_AT_POSE)
      経路の始点 (initial_x, initial_y, initial_yaw) を初期姿勢として
      slam_toolbox に渡し、その位置でスキャンマッチングさせて自己位置を推定する。
      実機確認 (2026-09-03): match_type 3 + initial_pose で読み込み成功。
      読み込み後の map->base_link は始点との差 1.9 cm / 5.5° で整合し、
      SIGSEGV も発生しない。
    - has_initial_pose=False: 1 (START_AT_FIRST_NODE)
      初期姿勢が無い場合は地図の最初のノードで開始するフォールバック。
    """
    return 3 if has_initial_pose else 1


def slam_restart_complete(old_pids, current_pids) -> bool:
    """respawn 後、slam_toolbox の PID が総入れ替わりしたか（純関数）。

    WS-9S: 再生の地図読み直しは毎回 slam_toolbox を SIGTERM → launch の
    `respawn=True` で作り直してから `deserialize_map` する。旧プロセスが消えて
    新プロセスが立つまで待つ判定に使う。

    - current_pids が空 → まだ立ち上がっていない（False）
    - current_pids が old_pids と 1 つでも重なる → まだ旧プロセスが残っている（False）
    - current_pids が非空で old_pids と互いに素 → 総入れ替わり済み（True）
    """
    cur = set(current_pids)
    if not cur:
        return False
    return cur.isdisjoint(set(old_pids))


def open_session_error(slot: str, mode: str, session_id: str) -> "str | None":
    """/map_session/open の引数検証（純関数）。

    - slot は "ROUTE"（経路地図）と "VENUE"（試験場内地図）のみ受け付ける
    - mode は "save" / "reload" / "reset" / "resume"（reset は ROUTE のみ。教示の
      開始時に地図をまっさらに戻す。resume は VENUE のみ。試験準備の「続きから
      再開」で前回の会場地図を開いて地図作成を続ける）
    - session_id が空は拒否
    - session_id に `/` `\\` `..` が含まれる（未正規化）は拒否

    問題なければ None、あればエラー文字列を返す。
    """
    if slot not in ('ROUTE', 'VENUE'):
        return f'slot は ROUTE / VENUE のみ対応 (given {slot!r})'
    if mode not in ('save', 'reload', 'reset', 'resume'):
        return f'mode は save/reload/reset/resume のみ対応 (given {mode!r})'
    if mode == 'resume' and slot != 'VENUE':
        return f'mode=resume は slot=VENUE のみ対応 (given {slot!r})'
    if mode == 'reset' and slot != 'ROUTE':
        return f'mode=reset は slot=ROUTE のみ対応 (given {slot!r})'
    if not session_id:
        return 'session_id が空'
    if _UNSAFE_ID_RE.search(session_id):
        return (f'session_id に `/` か `\\` が含まれる（未正規化）: '
                f'{session_id!r}')
    if _TRAVERSAL_RE.search(session_id):
        return f'session_id に `..` が含まれる（不正）: {session_id!r}'
    return None


def map_session_filename(session_id: str) -> str:
    """セッション ID から地図ファイル名を作る（純関数）。

    呼び出し元（/map_session/open ハンドラ）は open_session_error で検証済みの
    id だけを渡す（変換はしない）。ここはそのまま join に使える値を返す。
    """
    return session_id


def map_session_base_dir(slot: str, route_map_dir: str, venue_map_dir: str) -> str:
    """slot に応じた地図の保存先ディレクトリを返す（純関数）。

    'VENUE' なら venue_map_dir（試験場内地図）、それ以外（'ROUTE'）なら
    route_map_dir（経路地図）を返す。slot は open_session_error で検証済み前提。
    """
    if slot == 'VENUE':
        return venue_map_dir
    return route_map_dir


def map_session_name(slot: str, session_id: str) -> str:
    """slot に応じた地図ファイル名（拡張子なし）を返す（純関数）。

    'VENUE' は 'map' 固定（1 枚のみ保持。CL-M-9）。それ以外（'ROUTE'）は
    map_session_filename(session_id)。id は open_session_error で検証済み前提。
    """
    if slot == 'VENUE':
        return 'map'
    return map_session_filename(session_id)


def effective_reload_pose(has_initial_pose: bool, initial_x: float, initial_y: float,
                          initial_yaw: float, home_pose) -> "tuple":
    """VENUE の reload で使う実際の初期姿勢を決める（純関数）。

    実機事故 (2026-09-09・WS-9Y): 試験画面（VENUE）は has_initial_pose=false を
    固定送信していた。deserialize_match_type(False) は match_type=1
    (START_AT_FIRST_NODE) にフォールバックし、機体の実際の現在地とは無関係に
    「ポーズグラフの最初のノードにいる」と決め打ちで自己位置推定を始める。
    ずれた自己位置のまま /map の静的レイヤが重なり、costmap 上に実在しない
    障害物が出て ComputePathToPose が失敗し続け、ピンへ一歩も動かなくなった
    （実機確認: map->base_link と HOME ピンが 0.8m ずれ、/cmd_vel が完全に無音）。

    呼び出し側が既に has_initial_pose=True で明示的な姿勢を渡しているなら
    それを優先する（将来 VENUE 以外や別の呼び出し元が明示指定してきても壊さない）。
    呼び出し側が指定せず（False）、登録済み HOME ピンの姿勢（home_pose、
    (x, y, yaw) または None）があれば、それを初期姿勢として使う
    （match_type=3 LOCALIZE_AT_POSE に切り替わる。deserialize_match_type 経由）。
    HOME ピンも無ければ何もしない（False のまま。従来どおり START_AT_FIRST_NODE）。

    Returns: (has_initial_pose, x, y, yaw)
    """
    if has_initial_pose:
        return (True, initial_x, initial_y, initial_yaw)
    if home_pose is not None:
        hx, hy, hyaw = home_pose
        return (True, hx, hy, hyaw)
    return (False, initial_x, initial_y, initial_yaw)


def map_instance_ids_match(map_instance_id: str, pins_instance_id: str) -> bool:
    """WS-9AL(2026-09-11): 読み込む地図の instance_id と、ピンが最後に保存
    された時点の instance_id が同じ地図の生存世代を指しているかを判定する
    （純関数）。

    実機事故 (2026-09-11): bringup を再起動するたび SLAM は無関係な新しい
    座標系でまっさらに始まり直すが、pins.yaml はファイルとして永続化されて
    いて次回起動時にそのまま再利用される。地図を保存し直さないまま再起動を
    挟むと、ピンの数値は「もう存在しない古い座標系」のまま残り、次に地図を
    開いたとき HOME ピンの姿勢を無条件で信用してしまい、配電盤・待機場所・
    自機と地図がズレた（本人確認: map.data は古い時刻、pins.yaml はそれより
    後の時刻に更新されていた）。

    どちらか一方でも空（instance_id が付く前の古い保存・未登録）なら
    「確認できない」ので False（安全側 = HOME ピンの姿勢を信用しない）。
    """
    if not map_instance_id or not pins_instance_id:
        return False
    return map_instance_id == pins_instance_id


def resume_plan(saved_instance_id: str, instance_id: str, graph_replaced: bool,
                dirty: bool, pins_on_current: bool,
                files_exist: bool, pins_match: bool, has_home_pose: bool) -> str:
    """「続きから再開」で何をするかを決める（純関数。Spec-onsite.md §2）。

    - 'continue': 前回の地図をまだ持っている → 開き直さない（未保存の続きを
      捨てない）。経路地図の読み直し等で載せ替えていなくて、(a) 保存した地図と
      同じ生存世代、または (b) 未保存の中身があり（dirty）ピンがいまの地図の
      ものである（pins_on_current。一度も保存していない地図・前の保存より後に
      作っている地図。保存した地図より優先）
    - 'reopen':   保存した会場地図を、待機場所ピンの姿勢から開いて続ける
    - 'no_map':   保存した地図が無い
    - 'no_home':  地図に合う待機場所ピンの姿勢が無い。地図作成のモードでは、
      初期姿勢を与えずに開くとオドメトリの値をそのまま自己位置にして書き足し、
      地図が壊れる（実機の slam_toolbox で確認）ので開かない
    """
    held_saved = bool(saved_instance_id) and saved_instance_id == instance_id
    held_unsaved = dirty and pins_on_current
    if not graph_replaced and (held_saved or held_unsaved):
        return 'continue'
    if not files_exist:
        return 'no_map'
    if not (pins_match and has_home_pose):
        return 'no_home'
    return 'reopen'


def graph_reloaded(saved_bytes: int, reserialized_bytes: int) -> bool:
    """開いた直後に書き出し直した大きさから、地図が本当に読めたかを見る（純関数）。

    slam_toolbox の deserialize_map は、壊れたファイルを読めなくても応答を返し、
    まっさらなグラフで動き続ける（応答に成否の欄が無い）。渡すのは .data
    （スキャンの集まり）の大きさ。読めていれば書き出し直しは元と同じか、足した
    スキャンのぶん大きく、読めていなければ起動後の数枚ぶんしかない。
    """
    return reserialized_bytes >= saved_bytes * 0.9


def estimator_restarting(reload_in_progress: bool,
                          discard_deadline_monotonic: Optional[float],
                          now_monotonic: float,
                          slam_service_ready: bool) -> bool:
    """O-e3: /slam_control/estimator_restarting に載せる「再起動中か」（純関数）。

    True になるのはシステムが意図的に起こした再起動の区間だけ:
    - 地図の読み直し中（reload_in_progress。kill の前から finally まで。
      呼び出し側が kill の前に立て、finally で下ろす）
    - 地図の破棄後（discard_deadline_monotonic 設定済み）で、サービスが
      まだ戻らず締切前。サービスが戻るか締切を過ぎたら False
    - それ以外（締切なし）は False。**クラッシュでは True にしない**
      （計画されていない再起動は従来どおり A・C が検知する）。
    """
    if reload_in_progress:
        return True
    if discard_deadline_monotonic is None:
        return False
    if slam_service_ready:
        return False
    return now_monotonic < discard_deadline_monotonic


# 経路地図の保存ファイル拡張子（1b-7 SG-B12）。_serialize が .posegraph／.data、
# SaveMap が .pgm／.yaml を同じ base 名で書く。
MAP_SAVE_EXTENSIONS: Tuple[str, ...] = ('.posegraph', '.data', '.pgm', '.yaml')


def map_previous_path(base: str, ext: str) -> str:
    """旧版 1 世代の退避先（`<base>.prev<ext>`。例: `<base>.prev.posegraph`）。

    経路 JSON の `<id>.prev` と対になる命名（旧版であることが一目でわかる）。
    """
    return base + '.prev' + ext


def rotate_map_previous(base: str,
                        extensions: Tuple[str, ...] = MAP_SAVE_EXTENSIONS) -> List[str]:
    """既存の地図保存ファイルを旧版 1 世代へ退避する（純関数。os のみ）。

    各 ext について: 古い `<base>.prev<ext>` があれば消し、`<base><ext>` が
    あれば `<base>.prev<ext>` へ移す（1 世代だけ残し、積み上げない）。
    戻り値は退避した旧版パスの列。ファイルが無ければ何もしない。
    """
    rotated: List[str] = []
    directory = os.path.dirname(base)
    if directory:
        os.makedirs(directory, exist_ok=True)
    for ext in extensions:
        current = base + ext
        previous = map_previous_path(base, ext)
        if os.path.exists(previous):
            os.remove(previous)
        if os.path.exists(current):
            os.replace(current, previous)
            rotated.append(previous)
    return rotated


# 会場地図の表示の向き（試験準備の「回す」）。画面は 15° ずつ回し、
# 回した向きは会場地図と一緒に機体へ保存する（D118）。保存先は会場地図の
# 付帯ファイル（map.instance_id と同じ置き方。地図ファイルと同じディレクトリ）。
VIEW_ROTATION_STEP_DEG = 15


def venue_view_rotation_path(base: str) -> str:
    """会場地図の表示の向きの保存先（`<base>.view_rotation_deg`）。"""
    return base + '.view_rotation_deg'


def clamp_view_rotation_deg(deg: float) -> float:
    """表示の向きを 15° 刻み・[0, 360) の範囲へ丸める（純関数）。

    読めない値（NaN・無限大）は 0（回していない）。
    """
    try:
        value = float(deg)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(value):
        return 0.0
    steps = round(value / VIEW_ROTATION_STEP_DEG) % 24
    return float(steps * VIEW_ROTATION_STEP_DEG)


def read_venue_view_rotation(base: str) -> float:
    """保存済みの表示の向きを読む（純関数。os のみ。無ければ 0）。"""
    try:
        with open(venue_view_rotation_path(base), 'r', encoding='utf-8') as f:
            return clamp_view_rotation_deg(float(f.read().strip()))
    except (OSError, ValueError):
        return 0.0


def write_venue_view_rotation(base: str, deg: float) -> float:
    """表示の向きを保存する（純関数。os のみ）。実際に書いた値を返す。"""
    value = clamp_view_rotation_deg(deg)
    try:
        directory = os.path.dirname(base)
        if directory:
            os.makedirs(directory, exist_ok=True)
        with open(venue_view_rotation_path(base), 'w', encoding='utf-8') as f:
            f.write(f'{value:g}')
    except OSError:
        pass
    return value


def venue_session_mode(mapping_active: bool, venue_loaded: bool) -> str:
    """/map_session/status（slot:VENUE）の mode を決める。

    MAPPING = 地図作成中 / LOCALIZING = 会場地図を読み込めていて作成していない /
    UNLOADED = それ以外（起動直後・破棄後・再起動後など、会場地図が載っていない）。
    WebUI（S-21）は LOCALIZING だけを「会場地図を開いた」とみなす。
    """
    if mapping_active:
        return 'MAPPING'
    return 'LOCALIZING' if venue_loaded else 'UNLOADED'


def map_patch_target(open_route_base: str, venue_loaded: bool) -> "tuple[str, str] | None":
    """commit_map_patch（地図更新 ON の「保存」）の書き込み先を決める。

    ('VENUE', '') = 開いている会場地図（venue/map）へ / ('ROUTE', base) = 最後に開いた
    経路地図へ / None = 保存先が無い、または曖昧（拒否する）。
    slam_control は VENUE を開いたら経路の保存先を消し、ROUTE を開いたら会場地図を
    「開いていない」にして、両方が立たないようにしている。両方立っていたら
    どちらへ書くべきか分からないので、取り違えて上書きするより拒否する。
    """
    if open_route_base and venue_loaded:
        return None
    if venue_loaded:
        return ('VENUE', '')
    if open_route_base:
        return ('ROUTE', open_route_base)
    return None


def response_retry_call(call_once, *, total_timeout_sec: float,
                        attempt_timeout_sec: float, now=time.monotonic):
    """応答が返るまで（上限つきで）呼び直す汎用ロジック（ROS なしで試験できる）。

    set_localization_mode と deserialize_map（返事の通り道の確かめ）が共用する。
    call_once(timeout_s) -> (result, err)。err は「応答なし（タイムアウト）」を表し、
    result が返った場合（success=False など中身が失敗でも）は err=None になる。

    - 1 回の待ちは attempt_timeout_sec（ただし残り時間で頭打ち）。
    - 応答なしのときだけ呼び直し、全体は total_timeout_sec を超えない。
    - 応答が返ったら（中身が失敗でも）呼び直さない。そのまま返す。
    """
    start = now()
    result, err = None, '応答がタイムアウトしました'
    while True:
        remaining = total_timeout_sec - (now() - start)
        if remaining <= 0:
            return result, err
        result, err = call_once(min(attempt_timeout_sec, remaining))
        if err is None:
            return result, err


def localization_retry_call(call_once, *, total_timeout_sec: float,
                            attempt_timeout_sec: float, now=time.monotonic):
    """set_localization_mode の呼び直し（汎用の response_retry_call へ委譲）。

    名前は既存の呼び出し・試験との互換のため残す。挙動は response_retry_call と同じ。
    """
    return response_retry_call(
        call_once, total_timeout_sec=total_timeout_sec,
        attempt_timeout_sec=attempt_timeout_sec, now=now)
