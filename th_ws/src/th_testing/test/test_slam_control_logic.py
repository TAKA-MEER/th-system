"""
test_slam_control_logic.py
============================
WS-9L: 地図の凍結・保存・再読込の純ロジック（slam_control_logic.py）と、
配線（slam_control / route_recorder / replay_runner）の ast 静的検証。

詳しくは本家 Docstring を参照。ROS2 なし・純粋 Python。
"""

import ast
import os
import sys

import pytest

# slam_control.py のソースを ast で静的検証するためのパス
_CONF_SCRIPTS = os.path.abspath(os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_config_manager', 'scripts'))
SLAM_CONTROL = os.path.join(_CONF_SCRIPTS, 'slam_control.py')

# slam_control_logic.py（純ロジック本体）のソースを検証するためのパス
_CONF_PKG = os.path.abspath(os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_config_manager',
    'th_config_manager'))
SLAM_CONTROL_LOGIC = os.path.join(_CONF_PKG, 'slam_control_logic.py')

# route_recorder.py / replay_runner.py のソースを ast で静的検証するためのパス
_PLAN_SCRIPTS = os.path.abspath(os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_planning', 'scripts'))
ROUTE_RECORDER = os.path.join(_PLAN_SCRIPTS, 'route_recorder.py')
REPLAY_RUNNER = os.path.join(_PLAN_SCRIPTS, 'replay_runner.py')

# ── パスを通す（colcon build 前にも直接 pytest できるように）────────────
# slam_control_logic は th_config_manager パッケージのみに依存する。送る側の
# 正規化（route_record_core._safe_id）を検証するために th_planning のパスも足す
# （import はしない：slam_control_logic が th_planning を import しないことを
# ast で確認するテストがある）。
sys.path.insert(0, os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_planning', 'th_planning'))
sys.path.insert(0, os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_config_manager',
    'th_config_manager'))

from slam_control_logic import (   # noqa: E402
    deserialize_match_type, effective_reload_pose, estimator_restarting,
    graph_reloaded, localization_retry_call, map_instance_ids_match, resume_plan,
    map_previous_path, rotate_map_previous,
    map_session_base_dir, map_session_filename, map_session_name,
    open_session_error, slam_restart_complete,
)
from route_record_core import _safe_id, finalized_path   # noqa: E402


# ── 1. deserialize_match_type の判定ロジック（WS-9N）──────────────────
def test_deserialize_match_type_with_initial_pose():
    """has_initial_pose=True なら LOCALIZE_AT_POSE (3) を返す。"""
    assert deserialize_match_type(True) == 3


def test_deserialize_match_type_without_initial_pose():
    """has_initial_pose=False なら START_AT_FIRST_NODE (1) を返す。"""
    assert deserialize_match_type(False) == 1


# ── 1a. effective_reload_pose（WS-9Y: VENUE reload の初期姿勢フォールバック）
def test_effective_reload_pose_keeps_explicit_pose():
    """呼び出し側が既に has_initial_pose=True なら、それをそのまま使う。"""
    got = effective_reload_pose(True, 1.0, 2.0, 0.5, (9.0, 9.0, 9.0))
    assert got == (True, 1.0, 2.0, 0.5)


def test_effective_reload_pose_falls_back_to_home_pin():
    """has_initial_pose=False で HOME ピンがあれば、その姿勢を初期姿勢にする。

    実機事故 (2026-09-09・WS-9Y): 試験画面が has_initial_pose:false を固定送信
    していたため START_AT_FIRST_NODE に落ち、機体の実際の現在地と無関係な
    自己位置から始まり、costmap がずれて ComputePathToPose が失敗し続けた。
    """
    got = effective_reload_pose(False, 0.0, 0.0, 0.0, (-0.003, 0.0, -0.05))
    assert got == (True, -0.003, 0.0, -0.05)


def test_effective_reload_pose_no_home_pin_stays_false():
    """HOME ピンが未登録なら、従来どおり False のまま（START_AT_FIRST_NODE）。"""
    got = effective_reload_pose(False, 0.0, 0.0, 0.0, None)
    assert got == (False, 0.0, 0.0, 0.0)


# ── 1a-2. map_instance_ids_match（WS-9AL: 地図とピンの生存世代の突き合わせ）
def test_map_instance_ids_match_same_id():
    assert map_instance_ids_match('abc123', 'abc123') is True


def test_map_instance_ids_match_different_id():
    """実機事故 (2026-09-11): bringup 再起動のたび SLAM は無関係な新しい座標系
    でまっさらに始まり直すが、pins.yaml は永続化されていて再利用される。
    地図を保存し直さないまま再起動を挟むと配電盤・待機場所・自機と地図が
    ズレた。ここが不一致を検知する核心。"""
    assert map_instance_ids_match('abc123', 'xyz789') is False


def test_map_instance_ids_match_map_side_empty():
    """instance_id が付く前の古い地図保存（移行期）は確認できないので False。"""
    assert map_instance_ids_match('', 'abc123') is False


def test_map_instance_ids_match_pins_side_empty():
    """instance_id が付く前の古い pins.yaml（移行期）も同様に False。"""
    assert map_instance_ids_match('abc123', '') is False


def test_map_instance_ids_match_both_empty():
    assert map_instance_ids_match('', '') is False


# ── 1b. slam_restart_complete（WS-9S: respawn 待ちの純判定）────────────
def test_slam_restart_complete_empty_current_is_false():
    """新プロセスがまだ 1 つも無ければ「再起動未完了」。"""
    assert slam_restart_complete([100, 101], []) is False


def test_slam_restart_complete_all_new_pids_is_true():
    """PID が総入れ替わりしていれば「再起動完了」。"""
    assert slam_restart_complete([100, 101], [205]) is True
    assert slam_restart_complete([100], [205, 206]) is True


def test_slam_restart_complete_overlap_is_false():
    """旧 PID が 1 つでも残っていれば未完了（respawn 前に旧プロセスを拾っている）。"""
    assert slam_restart_complete([100, 101], [101]) is False
    assert slam_restart_complete([100], [100, 205]) is False


def test_slam_restart_complete_no_old_pids():
    """落とす前に PID が無かった場合でも、新プロセスが出れば完了とみなす。"""
    assert slam_restart_complete([], [205]) is True
    assert slam_restart_complete([], []) is False


# ── 2. /map_session/open の引数検証 ────────────────────────────────────
def test_open_session_slot_route_ok():
    assert open_session_error('ROUTE', 'save', 'r1') is None
    assert open_session_error('ROUTE', 'reload', 'r1') is None


def test_open_session_rejects_non_route_slot():
    """変異チェック 1: slot 検証を外すと赤くなる。"""
    assert open_session_error('MAP', 'save', 'r1') is not None


def test_open_session_rejects_bad_mode():
    assert open_session_error('ROUTE', 'delete', 'r1') is not None
    assert open_session_error('ROUTE', '', 'r1') is not None


def test_open_session_rejects_empty_session_id():
    assert open_session_error('ROUTE', 'save', '') is not None


def test_open_session_rejects_unsafe_session_id():
    """session_id に `/` `\\` `..`（未正規化・不正）が含まれると拒否。

    変異チェック 1: 未正規化 id の検証を外す（そのまま通す）と赤くなる。
    受ける側は「送る側が _safe_id で正規化済みの id だけ」を受け取る前提で、
    変換はせず拒否する（サニタイズを 2 か所に持たない）。
    """
    assert open_session_error('ROUTE', 'save', '9/3_kousha') is not None
    assert open_session_error('ROUTE', 'save', 'a\\b') is not None
    assert open_session_error('ROUTE', 'save', '../evil') is not None


def test_open_session_rejects_traversal_session_id():
    """`.` `.`（`..`) を含む session_id を拒否する。

    `/` `\\` を含む id は _UNSAFE_ID_RE（それより前の分岐）で弾かれるため、
    `..` だけを見る _TRAVERSAL_RE の分岐は、`/` も `\\` も含まないケースで
    初めて到達する。ここを固定しないと、`..` だけを弾く分岐が黙って消えても
    `test_open_session_rejects_unsafe_session_id`（`../evil` 含む）は、`/` で
    先に弾かれてしまうので検知できない。`..` だけでディレクトリを抜けることは
    できないが（_safe_id が `/` `\\` を `_` に正規化済み）、検証の分岐が消えるのを
    防ぐためにここで固定する。

    変異チェック: _TRAVERSAL_RE の分岐を `if False:` に潰すと赤くなる。
    """
    assert open_session_error('ROUTE', 'save', '..') is not None
    assert open_session_error('ROUTE', 'save', '..evil') is not None
    assert open_session_error('ROUTE', 'save', 'a..b') is not None
    assert open_session_error('ROUTE', 'reload', 'a..b') is not None


# ── 3. 受ける側は変換しない（検証済み id → そのままファイル名）──────────
def test_map_session_filename_passes_validated_id_through():
    """検証済み（安全な）id はそのままファイル名にする（変換しない）。

    変異チェック 1: ここで `/` や `\\` を `_` に置換する（受ける側で再サニタイズ）と
    赤くなる。サニタイズは送る側（_safe_id）が一律に行い、受ける側は不正なら
    拒否する、という役割分担に固定する。
    """
    assert map_session_filename('r1') == 'r1'
    assert map_session_filename('9_3_kousha') == '9_3_kousha'
    assert map_session_filename('a_b') == 'a_b'


# ── 2b. WP-ONSITE-D: slot:VENUE（試験場内地図）────────────────────────
def test_open_session_venue_save_reload_ok():
    """VENUE は save / reload とも受理される。"""
    assert open_session_error('VENUE', 'save', 'venue') is None
    assert open_session_error('VENUE', 'reload', 'venue') is None


def test_open_session_other_slots_still_invalid():
    """'MAP' など ROUTE/VENUE 以外は今後も無効（既存の ROUTE 専用から不変）。"""
    assert open_session_error('MAP', 'save', 'x') is not None
    assert open_session_error('', 'save', 'x') is not None


def test_open_session_venue_mode_validation_unchanged():
    """VENUE でも mode 検証は不変（save/reload 以外は拒否）。"""
    assert open_session_error('VENUE', 'delete', 'venue') is not None


def test_open_session_venue_session_id_validation_unchanged():
    """VENUE でも session_id の検証（空・未正規化）は不変。"""
    assert open_session_error('VENUE', 'save', '') is not None
    assert open_session_error('VENUE', 'save', '9/3') is not None
    assert open_session_error('VENUE', 'save', '..') is not None


def test_map_session_base_dir_venue():
    assert map_session_base_dir('VENUE', '/routes', '/venue') == '/venue'


def test_map_session_base_dir_route():
    assert map_session_base_dir('ROUTE', '/routes', '/venue') == '/routes'


def test_map_session_name_venue_fixed_map():
    """VENUE は id に関係なく 'map' 固定（1 枚のみ保持）。"""
    assert map_session_name('VENUE', 'anything') == 'map'


def test_map_session_name_route_uses_filename():
    """ROUTE は検証済み id をそのまま（map_session_filename と同じ挙動）。"""
    assert map_session_name('ROUTE', 'r9_3') == map_session_filename('r9_3') == 'r9_3'


# ── 4. ast ヘルパー ────────────────────────────────────────────────────
def _read(path: str) -> str:
    with open(path, encoding='utf-8') as f:
        return f.read()


def _tree(path: str) -> ast.AST:
    return ast.parse(_read(path), filename=path)


def _funcdef(tree: ast.AST, name: str):
    return next((n for n in ast.walk(tree)
                 if isinstance(n, ast.FunctionDef) and n.name == name), None)


def _calls(node, method_names):
    """method_names のいずれかを呼ぶ ast.Call の一覧（ソース順）。"""
    result = []
    for n in ast.walk(node):
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) \
                and n.func.attr in method_names:
            result.append(n)
    result.sort(key=lambda n: n.lineno)
    return result


def _name_calls(node, name):
    """bare 名（ast.Name）で name を呼ぶ ast.Call の一覧（属性呼び出しを除く）。"""
    return [n for n in ast.walk(node)
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
            and n.func.id == name]


# ── 5. ast: slam_control は pause_new_measurements を使わず、reload 時に凍結してから deserialize する (WS-9N) ──
def test_slam_control_has_no_pause_new_measurements():
    """WS-9N: slam_control.py に pause_new_measurements が現れないこと。

    pause_new_measurements は自己位置推定まで止めてしまう旧ノードの代用であり、
    新ノード map_and_localization_slam_toolbox_node では set_localization_mode を
    使うため一切使わない。
    """
    src = _read(SLAM_CONTROL)
    assert 'pause_new_measurements' not in src, (
        'slam_control.py に pause_new_measurements が残っている（WS-9N）')


def test_slam_control_has_localization_and_deserialize_clients():
    """slam_control が set_localization_mode / deserialize_map クライアントを持つ。"""
    src = _read(SLAM_CONTROL)
    assert 'set_localization_mode' in src
    assert 'deserialize_map' in src
    tree = _tree(SLAM_CONTROL)
    clients = [ast.get_source_segment(src, n) or ''
               for n in ast.walk(tree)
               if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
               and n.func.attr == 'create_client']
    assert any('/slam_toolbox/set_localization_mode' in c for c in clients), (
        'set_localization_mode クライアントが無い')
    assert any('/slam_toolbox/deserialize_map' in c for c in clients), (
        'deserialize_map クライアントが無い')


def test_handle_map_reload_calls_localization_before_deserialize():
    """_handle_map_reload の中で localization 切替呼び出しが deserialize の呼び出しより前に現れること。

    再生中に地図作成へ戻す一行が復活したり、deserialize の後に凍結したりすると、
    再生中に地図作成が走って自己位置が発散する（2026-09-03 実機で 1.52m / 41.8° ずれ）。
    ROS ノードなので実行時に捕まえられないため、静的 AST で順序を固定する。
    """
    tree = _tree(SLAM_CONTROL)
    funcdef = _funcdef(tree, '_handle_map_reload')
    assert funcdef is not None, '_handle_map_reload が無い'

    loc_call_lineno = None
    deser_call_lineno = None

    for n in ast.walk(funcdef):
        if isinstance(n, ast.Call):
            # _set_localization(...) または set_localization_mode を含む呼び出し
            if isinstance(n.func, ast.Attribute) and n.func.attr == '_set_localization':
                loc_call_lineno = n.lineno
            # call_and_wait(self, self._cli_deserialize, ...)
            if isinstance(n.func, ast.Name) and n.func.id == 'call_and_wait':
                if len(n.args) >= 2 and isinstance(n.args[1], ast.Attribute) \
                        and n.args[1].attr == '_cli_deserialize':
                    deser_call_lineno = n.lineno

    assert loc_call_lineno is not None, (
        '_handle_map_reload に _set_localization の呼び出しが見つからない')
    assert deser_call_lineno is not None, (
        '_handle_map_reload に _cli_deserialize の call_and_wait が見つからない')
    assert loc_call_lineno < deser_call_lineno, (
        f'_set_localization (line {loc_call_lineno}) が '
        f'deserialize (line {deser_call_lineno}) より後に呼ばれている（順序不正）')


def test_handle_map_reload_respawns_slam_before_deserialize():
    """WS-9S: _handle_map_reload が deserialize の前に slam_toolbox を作り直すこと。

    経路選択のたび長寿命ノードへ deserialize を反復するとポーズグラフが上乗せされ、
    `/map` が選択のたび形を変え `map→odom` が数 m 飛ぶ（2026-09-04 実機で確定）。
    まっさらなノードに deserialize 1 回、に固定する。

    変異チェック: `_kill_slam_toolbox()` / `_wait_for_slam_restart()` の呼び出しを
    消す、または deserialize より後ろに移すと赤くなる。
    """
    tree = _tree(SLAM_CONTROL)
    funcdef = _funcdef(tree, '_handle_map_reload')
    assert funcdef is not None, '_handle_map_reload が無い'

    kill_lineno = None
    wait_lineno = None
    deser_call_lineno = None
    for n in ast.walk(funcdef):
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute):
            if n.func.attr == '_kill_slam_toolbox':
                kill_lineno = n.lineno
            if n.func.attr == '_wait_for_slam_restart':
                wait_lineno = n.lineno
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) \
                and n.func.id == 'call_and_wait' and len(n.args) >= 2 \
                and isinstance(n.args[1], ast.Attribute) \
                and n.args[1].attr == '_cli_deserialize':
            deser_call_lineno = n.lineno

    assert kill_lineno is not None, (
        '_handle_map_reload に _kill_slam_toolbox() の呼び出しが無い（WS-9S）')
    assert wait_lineno is not None, (
        '_handle_map_reload に _wait_for_slam_restart() の呼び出しが無い（WS-9S）')
    assert deser_call_lineno is not None, (
        '_handle_map_reload に _cli_deserialize の call_and_wait が見つからない')
    assert kill_lineno < deser_call_lineno, (
        f'_kill_slam_toolbox (line {kill_lineno}) が deserialize '
        f'(line {deser_call_lineno}) より後にある（respawn してから読むこと）')
    assert wait_lineno < deser_call_lineno, (
        f'_wait_for_slam_restart (line {wait_lineno}) が deserialize '
        f'(line {deser_call_lineno}) より後にある')


def test_check_slam_restart_guards_on_reload_in_progress():
    """WS-9S: _check_slam_restart が _reload_in_progress のとき早期 return すること。

    reload が意図的に slam_toolbox を respawn している最中に、_check_slam_restart が
    「クラッシュした」と誤認してモード再適用を割り込ませると競合する。

    変異チェック: _check_slam_restart 内の _reload_in_progress 参照を消すと赤くなる。
    """
    tree = _tree(SLAM_CONTROL)
    funcdef = _funcdef(tree, '_check_slam_restart')
    assert funcdef is not None, '_check_slam_restart が無い'
    refs = [n for n in ast.walk(funcdef)
            if isinstance(n, ast.Attribute) and n.attr == '_reload_in_progress']
    assert refs, '_check_slam_restart が _reload_in_progress を見ていない（WS-9S）'


# ── 6. ast: replay_runner の localize_done が reload 成功の分岐の中 ─────
def test_replay_runner_localize_done_guarded_by_reload_success():
    """replay_runner の map 経路で evt.localize_done が reload 成功の分岐内だけ。

    変異チェック: reload 失敗時にも evt.localize_done を出す（or _localize_pending
    を立てる）と赤くなる。
    """
    tree = _tree(REPLAY_RUNNER)
    funcdef = _funcdef(tree, '_on_effect')
    assert funcdef is not None, '_on_effect が無い'

    # map 経路の分岐: `if map_route:` のうち _reload_map 呼び出しを含むもの
    map_ifs = [n for n in ast.walk(funcdef)
               if isinstance(n, ast.If)
               and isinstance(n.test, ast.Name) and n.test.id == 'map_route']
    target = None
    for mif in map_ifs:
        if _calls(mif, {'_reload_map'}):
            target = mif
            break
    assert target is not None, 'map_route 分岐に _reload_map() の呼び出しが無い'

    # reload 成功判定: `if err is None:`（map 分岐内）
    success_if = next(
        (n for n in ast.walk(target)
         if isinstance(n, ast.If)
         and isinstance(n.test, ast.Compare)
         and isinstance(n.test.left, ast.Name) and n.test.left.id == 'err'
         and any(isinstance(o, ast.Is) or isinstance(o, ast.IsNot)
                 for o in n.test.ops)
         and any(isinstance(c, ast.Constant) and c.value is None
                 for c in n.test.comparators)), None)
    assert success_if is not None, 'reload 成功判定 (if err is None) が見つからない'

    def _assigns_pending(node) -> bool:
        if node is None:
            return False
        for n in ast.walk(node):
            if isinstance(n, ast.Assign):
                for t in n.targets:
                    if isinstance(t, ast.Attribute) \
                            and t.attr == '_localize_pending':
                        return True
        return False

    # 成功側 body で _localize_pending = True すること（localize_done の前提）
    assert success_if.body and _assigns_pending(success_if.body[0]), (
        'reload 成功側で _localize_pending が立てられていない')

    # 失敗側（else）には localize_done の発行経路（_localize_pending 代入 /
    # evt.localize_done）が無いこと
    if success_if.orelse:
        assert not _assigns_pending(success_if.orelse[0]), (
            'reload 失敗側でも _localize_pending が立てられている')
        for stmt in success_if.orelse:
            for n in ast.walk(stmt):
                if _is_emit_localize_done(n):
                    raise AssertionError(
                        'reload 失敗側で evt.localize_done が発行されている')

    # 成功側 body に evt.localize_done の直接発行が無いこと（map 経路の
    # localize_done は _tick_localize_pending 経由で TF 到着後に出る）
    for n in ast.walk(success_if):
        if _is_emit_localize_done(n):
            raise AssertionError(
                'map 経路で reload 成功直後に evt.localize_done が直接発行されている'
                '（map TF 待ちが無い）。_tick_localize_pending 経由にすること')


def test_replay_runner_localize_done_still_emitted_for_odom_routes():
    """odom 経路（map 経路でない）では従来どおり即 evt.localize_done を出す。"""
    src = _read(REPLAY_RUNNER)
    assert 'evt.localize_done' in src
    # 最小限: map 経路の else（odom）で必ず発行される文脈を静的に確認する代わりに、
    # ソースに evt.localize_done の発行が残っていることだけ保証（過剰に縛らない）。


# ── 7. ast: route_recorder の save が finalize_route_file の後 ─────────
def _is_emit_localize_done(n) -> bool:
    return (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
            and n.func.attr == '_emit_event' and n.args
            and isinstance(n.args[0], ast.Constant)
            and n.args[0].value == 'evt.localize_done')


def test_route_recorder_save_map_call_after_finalize_route_file():
    """route_recorder の地図保存呼び出しが finalize_route_file の後にあること。

    変異チェック: save 呼び出しを消す（または finalize_route_file より前に移す）と
    赤くなる。
    """
    tree = _tree(ROUTE_RECORDER)
    funcdef = _funcdef(tree, '_finalize_and_close')
    assert funcdef is not None, '_finalize_and_close が無い'

    fcall = next(
        (n for n in ast.walk(funcdef)
         if isinstance(n, ast.Call)
         and isinstance(n.func, ast.Name)
         and n.func.id == 'finalize_route_file'), None)
    assert fcall is not None, 'finalize_route_file の呼び出しが無い'

    scall = next(
        (n for n in ast.walk(funcdef)
         if isinstance(n, ast.Call)
         and isinstance(n.func, ast.Attribute)
         and n.func.attr == '_save_map_for_route'), None)
    assert scall is not None, '_save_map_for_route の呼び出しが無い'

    assert scall.lineno > fcall.lineno, (
        '地図保存の呼び出しが finalize_route_file より前にある')


def test_route_recorder_map_save_guarded_by_map_frame():
    """route_recorder の地図保存が map フレーム記録時だけ呼ばれること。

    _save_map_for_route 呼び出しが map フレーム判定（self._frame_id ==
    self._map_frame）の条件内にあること。
    """
    src = _read(ROUTE_RECORDER)
    tree = _tree(ROUTE_RECORDER)
    funcdef = _funcdef(tree, '_finalize_and_close')
    assert funcdef is not None

    map_if = next(
        (n for n in ast.walk(funcdef)
         if isinstance(n, ast.If)
         and isinstance(n.test, ast.Compare)
         and isinstance(n.test.left, ast.Attribute)
         and n.test.left.attr == '_frame_id'
         and any(isinstance(c, ast.Attribute) and c.attr == '_map_frame'
                 for c in ast.walk(n.test))), None)
    assert map_if is not None, 'map フレーム判定 (if self._frame_id == self._map_frame) が無い'

    assigns_before = [a.lineno for a in _calls(map_if, {'_save_map_for_route'})]
    assert assigns_before, '_save_map_for_route 呼び出しが map フレーム判定の内側に無い'


def test_route_recorder_and_replay_use_multithreaded_executor():
    """route_recorder / replay_runner が MultiThreadedExecutor を使うこと。

    サービスコールバック内からの同期サービス呼び出しは、単一スレッド executor だと
    応答コールバックが動けずデッドロックする（ブリーフ C「スレッドの落とし穴」）。
    """
    for path, label in [(ROUTE_RECORDER, 'route_recorder'),
                        (REPLAY_RUNNER, 'replay_runner')]:
        src = _read(path)
        assert 'MultiThreadedExecutor' in src, (
            f'{label} に MultiThreadedExecutor が見つからない')
        assert 'ReentrantCallbackGroup' in src, (
            f'{label} に ReentrantCallbackGroup が見つからない')


# ── 8. ast: 依存を一方向（th_config_manager から th_planning を import しない）──
def test_slam_control_logic_does_not_import_th_planning():
    """slam_control_logic.py が th_planning を import していないこと。

    循環依存の根絶。これが破れると th_config_manager <-> th_planning の循環になり
    colcon が受け付けない。ソースに 'th_planning' の文字列が無いことでも confirm
    （import 文はもちろん、コメント・docstring に書いても余計な束縛が増えるので
    書かないことにする）。
    """
    src = _read(SLAM_CONTROL_LOGIC)
    assert 'th_planning' not in src, \
        'slam_control_logic.py が th_planning を参照している（循環依存）'


def test_senders_normalize_session_id_with_safe_id():
    """route_recorder / replay_runner が /map_session/open を呼ぶとき _safe_id を通す。

    「送る側が正規化する」役割を固定。これが外れると受ける側は未正規化 id を拒否
    するため、経路名に `/` などが入ったときに地図だけ見つからなくなる。
    OpenMapSession.Request(...) の呼び出しと同一関数内に _safe_id の呼び出しが
    あること（＝正規化された session_id を渡している）。

    変異チェック 2: 送る側の _safe_id を外す（route_id をそのまま渡す）と赤くなる。
    """
    src = _read(ROUTE_RECORDER)
    tree = _tree(ROUTE_RECORDER)
    funcdef = _funcdef(tree, '_save_map_for_route')
    assert funcdef is not None, '_save_map_for_route が無い'
    assert _name_calls(funcdef, '_safe_id'), \
        'route_recorder が /map_session/open 呼び出しで _safe_id を使っていない'

    src2 = _read(REPLAY_RUNNER)
    tree2 = _tree(REPLAY_RUNNER)
    funcdef2 = _funcdef(tree2, '_reload_map')
    assert funcdef2 is not None, '_reload_map が無い'
    assert _name_calls(funcdef2, '_safe_id'), \
        'replay_runner が /map_session/open 呼び出しで _safe_id を使っていない'


def test_replay_runner_reload_map_sends_initial_pose_and_checks_success():
    """WS-9N: replay_runner._reload_map が初期姿勢を載せて呼び、success を確認していること。

    始点 pose（has_initial_pose, initial_x, initial_y, initial_yaw）を渡さないと
    slam_toolbox が match_type 3 (LOCALIZE_AT_POSE) で自己位置を合わせられない。
    また応答の success を見ないと読み直し失敗を検知できず READY に進んでしまう。
    """
    tree = _tree(REPLAY_RUNNER)
    funcdef = _funcdef(tree, '_reload_map')
    assert funcdef is not None, '_reload_map が見つからない'

    # OpenMapSession.Request(...) のキーワード引数に initial pose 関連があること
    req_call = None
    for n in ast.walk(funcdef):
        if isinstance(n, ast.Call):
            if (isinstance(n.func, ast.Attribute) and n.func.attr == 'Request') or \
               (isinstance(n.func, ast.Name) and n.func.id == 'OpenMapSession'):
                req_call = n
                break
    assert req_call is not None, 'OpenMapSession.Request の呼び出しが見つからない'

    kw_names = {kw.arg for kw in req_call.keywords}
    assert 'has_initial_pose' in kw_names, 'has_initial_pose が渡されていない'
    assert 'initial_x' in kw_names, 'initial_x が渡されていない'
    assert 'initial_y' in kw_names, 'initial_y が渡されていない'
    assert 'initial_yaw' in kw_names, 'initial_yaw が渡されていない'

    # キーワードが「在る」だけでは足りない。定数を直接書くと、名前は揃っているのに
    # 実際には経路の始点が届かない。has_initial_pose=False を書けば match_type は
    # 1 (START_AT_FIRST_NODE) に落ち、initial_x=0.0 を書けば原点で読み込むことに
    # なる。どちらも 2026-09-03 実機で自己位置が 1.52m / 41.8° ずれた挙動そのもの。
    # 変異チェックで、値の検査が無いとこの 2 つを素通りさせることを確認した。
    for kw in req_call.keywords:
        if kw.arg in ('has_initial_pose', 'initial_x', 'initial_y', 'initial_yaw'):
            assert not isinstance(kw.value, ast.Constant), (
                f'{kw.arg} に定数 {getattr(kw.value, "value", "?")!r} を直接渡している。'
                '経路の始点から計算した値を渡すこと')

    # resp.success を見ていること
    has_success_check = any(
        isinstance(n, ast.Attribute) and n.attr == 'success'
        for n in ast.walk(funcdef))
    assert has_success_check, '_reload_map で応答の success を確認していない'


# ── 9. ast: deserialize の filename に .posegraph を足していない（WS-9M）──
def test_deserialize_filename_does_not_append_posegraph():
    """_handle_map_reload が deserialize_map に渡す filename が拡張子なしの
    `base` そのものであること。

    slam_toolbox は渡された filename に `.posegraph` を自分で付けるため、
    呼び出し側が付けると `<base>.posegraph.posegraph` を探して必ず失敗する
    （2026-09-03 実機ログ:
      serialization::Read: Failed to open requested file: .../crash_check.posegraph.
      DeserializePoseGraph: Failed to read file: .../crash_check.posegraph.）。
    しかも DeserializePoseGraph の応答は空なので call は成功として返り、
    「読み直した」と誤報告していた。

    変異チェック: `req.filename = base + '.posegraph'` や `= graph_path` に
    戻すと赤くなる。
    """
    tree = _tree(SLAM_CONTROL)
    funcdef = _funcdef(tree, '_handle_map_reload')
    assert funcdef is not None, '_handle_map_reload が無い'

    filename_assigns = [
        n for n in ast.walk(funcdef)
        if isinstance(n, ast.Assign)
        and any(isinstance(t, ast.Attribute) and t.attr == 'filename'
                for t in n.targets)
    ]
    assert filename_assigns, 'req.filename への代入が見つからない'
    for n in filename_assigns:
        # 値は拡張子なしの `base`（bare 名）そのものであること。
        #   - `base + '.posegraph'` は BinOp なので ast.Name ではない → 赤
        #   - `graph_path`（= base + '.posegraph'）は id が base でない → 赤
        assert isinstance(n.value, ast.Name) and n.value.id == 'base', (
            'req.filename は拡張子なしの base を渡すこと（現在: '
            f'{ast.get_source_segment(_read(SLAM_CONTROL), n.value)}）')


# ── 10. ast: _set_pause がトグルをループせず最大 1 回だけ叩く（WS-9M）───
# ── 10. ast: _set_localization が応答の success を確認（WS-9N）──────────
def test_set_localization_checks_response_success():
    """_set_localization が SetBool の応答の success を確認していること。

    応答を見ずに success=True を仮定すると、切替失敗を検知できず
    再生中に地図作成のまま走り出す（2026-09-03 の欠陥）。
    """
    tree = _tree(SLAM_CONTROL)
    funcdef = _funcdef(tree, '_set_localization')
    assert funcdef is not None, '_set_localization が無い'

    has_success_check = any(
        isinstance(n, ast.Attribute) and n.attr == 'success'
        for n in ast.walk(funcdef))
    assert has_success_check, '_set_localization が応答の success を見ていない'


# ── 12. ast: deserialize 前に .posegraph と .data の両方を確認（WS-9M）──
def test_handle_map_reload_checks_both_files():
    """_handle_map_reload が deserialize_map を呼ぶ前に `.posegraph` と `.data`
    の両方の存在を確認し、欠けていれば success=false で返すこと。

    DeserializePoseGraph の応答は空でフィールドが 1 つも無く、読み込み失敗でも
    call_and_wait は成功として返る（実機ログ「DeserializePoseGraph: Failed to
    read file」でも例外にならない）。戻り値で成否が分からないので、呼ぶ前に
    両方のファイルが揃っていることを実質的な成否判定にする。いまは無条件に
    成功を返しており、replay_runner が evt.localize_done を出して READY まで
    進んでしまっていた。

    変異チェック: `.data` の存在確認を消すと赤くなる。
    """
    tree = _tree(SLAM_CONTROL)
    funcdef = _funcdef(tree, '_handle_map_reload')
    assert funcdef is not None

    src = _read(SLAM_CONTROL)
    # `<var> = base + '<ext>'` で作る拡張子つきパス変数 → 拡張子の対応表
    ext_of_var = {}
    for n in ast.walk(funcdef):
        if isinstance(n, ast.Assign) and isinstance(n.value, ast.BinOp) \
                and isinstance(n.value.op, ast.Add):
            for sub in ast.walk(n.value):
                if isinstance(sub, ast.Constant) and isinstance(sub.value, str):
                    for t in n.targets:
                        if isinstance(t, ast.Name):
                            ext_of_var[t.id] = sub.value

    # os.path.exists(...) に渡している拡張子を集める
    checked_exts = set()
    for n in ast.walk(funcdef):
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) \
                and n.func.attr == 'exists' and n.args:
            arg = n.args[0]
            if isinstance(arg, ast.Name) and arg.id in ext_of_var:
                checked_exts.add(ext_of_var[arg.id])
            seg = ast.get_source_segment(src, arg) or ''
            for ext in ('.posegraph', '.data'):
                if ext in seg:
                    checked_exts.add(ext)

    assert '.posegraph' in checked_exts, (
        f'_handle_map_reload に .posegraph の存在確認が無い: {checked_exts}')
    assert '.data' in checked_exts, (
        f'_handle_map_reload に .data の存在確認が無い: {checked_exts}')
    # 存在確認に失敗したらエラー文字列つき _finish（= success=false）で返すこと
    body_src = ast.get_source_segment(src, funcdef) or ''
    assert 'return self._finish(' in body_src


# ── O-e3. estimator_restarting（計画的な再起動の区間判定。純関数）───
def test_estimator_restarting_reload_is_true():
    """読み直しの区間（kill の前から finally まで）は true。"""
    assert estimator_restarting(True, None, 0.0, True) is True
    assert estimator_restarting(True, 999.0, 0.0, False) is True


def test_estimator_restarting_normal_is_false():
    """どちらでもなければ false（finally で下りた後・平常時）。"""
    assert estimator_restarting(False, None, 0.0, True) is False
    assert estimator_restarting(False, None, 0.0, False) is False


def test_estimator_restarting_discard_until_service_back():
    """破棄後はサービスが戻るまで true、戻ったら false。"""
    assert estimator_restarting(False, 100.0, 50.0, False) is True
    assert estimator_restarting(False, 100.0, 50.0, True) is False


def test_estimator_restarting_discard_deadline_expires():
    """破棄後に締切を過ぎたら false（RESPAWN_WAIT_SEC 経過）。"""
    assert estimator_restarting(False, 100.0, 100.0, False) is False
    assert estimator_restarting(False, 100.0, 150.0, False) is False


def test_estimator_restarting_crash_is_false():
    """クラッシュ（計画されていない再起動）では true にならない。
    締切も reload も無い限り、サービスが死んでいても false。
    従来どおり A・C が検知する側の担当。"""
    assert estimator_restarting(False, None, 0.0, False) is False


# ── O-e3. estimator_restarting の配線（slam_control.py の AST 静的検証）─
def _slam_control_funcdef(name: str):
    import ast as _ast
    src = open(SLAM_CONTROL, encoding='utf-8').read()
    tree = _ast.parse(src, filename=SLAM_CONTROL)
    for node in _ast.walk(tree):
        if isinstance(node, _ast.FunctionDef) and node.name == name:
            return src, node
    raise AssertionError(f'slam_control.py に {name} が無い')


def test_restarting_publisher_uses_status_qos():
    """/slam_control/estimator_restarting を mapping_active と同じ QoS で出す。
    新しい .msg は作らない（std_msgs/Bool）。"""
    src = open(SLAM_CONTROL, encoding='utf-8').read()
    assert "'/slam_control/estimator_restarting'" in src
    assert 'estimator_restarting' in src  # 純関数の import
    seg_start = src.index("'/slam_control/estimator_restarting'")
    window = src[max(0, seg_start - 400):seg_start]
    assert 'status_qos' in window, (
        'estimator_restarting の publisher が status_qos でない')


def test_restarting_published_false_at_startup():
    """起動時に一度 false を publish する（後から来た購読者にも届く）。"""
    src, node = _slam_control_funcdef('__init__')
    import ast as _ast
    seg = _ast.get_source_segment(src, node) or ''
    assert seg.count('_pub_restarting.publish') >= 1
    assert 'Bool(data=False)' in seg


def test_reload_sets_true_before_kill_and_false_in_finally():
    """読み直しは kill の前に true、finally で false（例外時も下ろす）。
    既存の _reload_in_progress と同じ区間。"""
    src, node = _slam_control_funcdef('_handle_map_reload')
    import ast as _ast
    seg = _ast.get_source_segment(src, node) or ''
    assert 'self._reload_in_progress = True' in seg
    assert seg.index('_reload_in_progress = True') < seg.index('_sync_estimator_restarting'), (
        'フラグを立ててから true を出していない')
    assert seg.index('_sync_estimator_restarting') < seg.index('_kill_slam_toolbox()'), (
        'kill の前に true になっていない')
    assert 'finally:' in seg
    finally_seg = seg.split('finally:')[1]
    assert '_reload_in_progress = False' in finally_seg
    assert '_sync_estimator_restarting' in finally_seg, (
        'finally で下ろしていない（例外時に true のまま残る）')


def test_discard_sets_true_at_kill_with_deadline():
    """破棄は kill で true。締切（RESPAWN_WAIT_SEC）を同時に設定する。
    kill 直後は発見情報が残るため ready=False 扱いで即 true を出す。"""
    src, node = _slam_control_funcdef('_cb_discard_map')
    import ast as _ast
    seg = _ast.get_source_segment(src, node) or ''
    assert seg.index('_kill_slam_toolbox()') < seg.index('_discard_deadline'), (
        'kill 時に締切を設定していない')
    assert 'RESPAWN_WAIT_SEC' in seg
    assert 'service_ready=False' in seg, (
        'kill 直後の ready 扱いが無い（発見情報が残って true が出ない）')


def test_check_slam_restart_lowers_flag():
    """_check_slam_restart がサービス復帰・締切超過で下ろす。
    reload 中（_reload_in_progress）は触らない。"""
    src, node = _slam_control_funcdef('_check_slam_restart')
    import ast as _ast
    seg = _ast.get_source_segment(src, node) or ''
    assert seg.index('_reload_in_progress') < seg.index('_sync_estimator_restarting'), (
        'reload 中のガードより後に同期が無い')


# ── 1b-7 SG-B12: 経路地図も旧版 1 世代を残す ──────────────────────────
# 経路 JSON の .prev と対になる地図の旧版（<base>.prev.<ext>）。
# VENUE（試験場内地図）は 1 枚のみ保持のため回さない（Spec-params.md §6）。
def _write(path, text):
    import os as _os
    _os.makedirs(_os.path.dirname(path) or '.', exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)


def _read_text(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def test_map_previous_path_naming():
    """旧版は `<base>.prev<ext>`（経路 JSON の `<id>.prev` と対になる命名）。"""
    assert map_previous_path('/d/r1', '.posegraph') == '/d/r1.prev.posegraph'
    assert map_previous_path('/d/r1', '.yaml') == '/d/r1.prev.yaml'


def test_rotate_map_previous_moves_current_to_prev(tmp_path):
    """既存の 4 ファイルが旧版へ退避される。無い拡張子は飛ばす。"""
    base = str(tmp_path / 'maps' / 'r1')
    _write(base + '.posegraph', 'v1-graph')
    _write(base + '.data', 'v1-data')
    rotated = rotate_map_previous(base)
    assert sorted(rotated) == sorted([base + '.prev.posegraph', base + '.prev.data'])
    assert _read_text(base + '.prev.posegraph') == 'v1-graph'
    assert _read_text(base + '.prev.data') == 'v1-data'
    # 現行は消える（次に保存する側が書く）。
    import os as _os
    assert not _os.path.exists(base + '.posegraph')
    assert not _os.path.exists(base + '.data')


def test_rotate_map_previous_keeps_only_one_generation(tmp_path):
    """3 回回しても旧版は 1 世代だけ（古い prev は消える）。"""
    base = str(tmp_path / 'r1')
    _write(base + '.posegraph', 'v1')
    rotate_map_previous(base)
    _write(base + '.posegraph', 'v2')
    rotate_map_previous(base)
    assert _read_text(base + '.prev.posegraph') == 'v2'
    _write(base + '.posegraph', 'v3')
    rotated = rotate_map_previous(base)
    assert rotated == [base + '.prev.posegraph']
    assert _read_text(base + '.prev.posegraph') == 'v3'


def test_rotate_map_previous_without_current_is_noop(tmp_path):
    """現行が無ければ何もしない（初回保存で旧版はできない）。"""
    base = str(tmp_path / 'r1')
    assert rotate_map_previous(base) == []


def test_map_save_rotates_only_for_route_slot():
    """_handle_map_save が keep_previous で回し、VENUE 側は回さないこと。

    変異: _cb の ROUTE 側から keep_previous=True を消すと赤くなる。
    VENUE（_handle_venue_commit／_commit_venue_map）に回転が入ると赤くなる
    （試験場内地図は 1 枚のみ保持）。
    """
    src, node = _slam_control_funcdef('_cb_map_session_open')
    import ast as _ast
    seg = _ast.get_source_segment(src, node) or ''
    assert 'keep_previous=True' in seg, (
        'ROUTE の保存で旧版退避が有効になっていない')
    assert '_handle_map_save' in seg
    for name in ('_handle_venue_commit', '_commit_venue_map'):
        _, vnode = _slam_control_funcdef(name)
        vseg = _ast.get_source_segment(src, vnode) or ''
        assert 'rotate_map_previous' not in vseg, (
            f'{name} が旧版退避している（VENUE は 1 枚のみ保持）')


def test_handle_map_save_rotates_before_save():
    """_handle_map_save が保存より前に回すこと（回した後に書く）。
    変異: 回転を保存の後に移すと赤くなる（新版を旧版で潰す）。"""
    src, node = _slam_control_funcdef('_handle_map_save')
    import ast as _ast
    seg = _ast.get_source_segment(src, node) or ''
    assert 'rotate_map_previous' in seg
    assert seg.index('rotate_map_previous') < seg.index('_save_occupancy_grid'), (
        '旧版退避が保存より後に来ている')
    assert 'keep_previous' in seg, 'keep_previous フラグが無い'


# ── 教示の開始時の地図リセット（mode=reset）────────────────────────
def test_open_session_error_reset_is_route_only():
    """reset は ROUTE だけ（VENUE の地図は教示の開始で捨てない）。"""
    assert open_session_error('ROUTE', 'reset', 'teach') is None
    assert open_session_error('VENUE', 'reset', 'venue') is not None


def test_venue_session_mode_three_values():
    """/map_session/status の mode: 作成中 MAPPING / 読込済み LOCALIZING / それ以外 UNLOADED。"""
    sys.path.insert(0, _CONF_PKG + '/..')
    from th_config_manager.slam_control_logic import venue_session_mode
    assert venue_session_mode(True, False) == 'MAPPING'
    assert venue_session_mode(True, True) == 'MAPPING'
    assert venue_session_mode(False, True) == 'LOCALIZING'
    assert venue_session_mode(False, False) == 'UNLOADED'


def test_map_patch_target_all_combinations():
    """commit_map_patch の保存先: 会場 / 経路 / 無し / 曖昧（両方立つ）は拒否。"""
    sys.path.insert(0, _CONF_PKG + "/..")
    from th_config_manager.slam_control_logic import map_patch_target
    assert map_patch_target("", False) is None
    assert map_patch_target("/r/a", False) == ("ROUTE", "/r/a")
    assert map_patch_target("", True) == ("VENUE", "")
    assert map_patch_target("/r/a", True) is None


def test_commit_map_patch_effect_uses_map_patch_target():
    """effect 側が保存先を map_patch_target で決め、会場と経路の書き足しを呼び分ける（配線）。"""
    src = open(SLAM_CONTROL, encoding="utf-8").read()
    seg = src[src.index("elif msg.name == 'commit_map_patch'"):]
    seg = seg[:seg.index("self.get_logger().debug")]
    assert "map_patch_target(self._open_route_base, self._venue_loaded)" in seg
    assert "_commit_venue_patch" in seg and "_commit_route_patch" in seg


def test_venue_view_rotation_round_trip(tmp_path):
    """H2-3: 回した向きは会場地図の付帯ファイルへ保存し、読み直せる。"""
    sys.path.insert(0, _CONF_PKG + "/..")
    from th_config_manager.slam_control_logic import (
        clamp_view_rotation_deg, read_venue_view_rotation,
        venue_view_rotation_path, write_venue_view_rotation)
    base = str(tmp_path / "map")
    assert read_venue_view_rotation(base) == 0.0  # 無い古い地図は 0°
    assert write_venue_view_rotation(base, 90) == 90.0
    assert os.path.exists(venue_view_rotation_path(base))
    assert read_venue_view_rotation(base) == 90.0
    # 15° 刻みへ丸める・[0, 360) へ戻す
    assert clamp_view_rotation_deg(47) == 45.0
    assert clamp_view_rotation_deg(360) == 0.0
    assert clamp_view_rotation_deg(-15) == 345.0
    assert clamp_view_rotation_deg(float("nan")) == 0.0
    assert write_venue_view_rotation(base, 47) == 45.0
    assert read_venue_view_rotation(base) == 45.0
    # 新しい試験日（前の会場の向きを引き継がない）は 0 に戻す
    assert write_venue_view_rotation(base, 0) == 0.0
    assert read_venue_view_rotation(base) == 0.0


def test_slam_control_persists_venue_view_rotation():
    """H2-3（配線）: 回した向きを受けて保存し、MapSessionStatus で出す。"""
    src = open(SLAM_CONTROL, encoding="utf-8").read()
    assert "'/venue/map_view_rotation'" in src
    assert "write_venue_view_rotation" in src
    assert "msg.view_rotation_deg" in src
    assert "_venue_view_rotation_deg" in src


def _slam_module_constants():
    """slam_control.py のモジュール定数を読み取る（ast で数値のみ）。"""
    import ast as _ast
    src = open(SLAM_CONTROL, encoding="utf-8").read()
    tree = _ast.parse(src, filename=SLAM_CONTROL)
    consts = {}
    for node in tree.body:
        if isinstance(node, _ast.Assign) and isinstance(node.value, _ast.Constant):
            for t in node.targets:
                if isinstance(t, _ast.Name):
                    consts[t.id] = node.value.value
    return src, consts


def test_reload_deserialize_timeout_covers_large_venue_map():
    """H7: 8.2MB の会場地図の初回読み込み（冷えたキャッシュ）でも 1 回目で
    開けるよう、deserialize の待ちは 60 秒以上であること。"""
    _, c = _slam_module_constants()
    assert c["DESERIALIZE_TIMEOUT_SEC"] >= 60.0


def test_reload_localization_uses_restart_timeout():
    """H7: 再起動直後の set_localization は通常の 5 秒ではなく 20 秒の
    RESTART_CALL_TIMEOUT_SEC を使うこと（1 回目で失敗し 2 回目で通る症状の防止）。
    実機ログ（/root/.ros/log）で「localization モード切替失敗」が何度も出ていた
    ための厳密な縛り: _handle_map_reload の _set_localization(True, ...) が
    引数なしに戻ったら赤。"""
    src, c = _slam_module_constants()
    assert c["RESTART_CALL_TIMEOUT_SEC"] == 20.0
    assert "RESTART_CALL_TIMEOUT_SEC" in src
    # _handle_map_reload の本文で使うこと
    seg = src.split("def _handle_map_reload")[1].split("def _handle_map_reset")[0]
    assert "_set_localization(True, RESTART_CALL_TIMEOUT_SEC)" in seg, (
        '_handle_map_reload が 20 秒の待ちで set_localization を呼ばない'
        '（「localization モード切替失敗」が実機で多発する経路）')


def test_reset_localization_uses_restart_timeout():
    """H7: 教示の地図リセット（_handle_map_reset）の mapping モード明示も
    再起動直後の初回なので RESTART_CALL_TIMEOUT_SEC(20s) を使うこと。"""
    src, _ = _slam_module_constants()
    # 8-g マージ（2026-12-06）: feat 側が _handle_map_reset を
    # _start_fresh_measure_mapping へ薄く委譲する形に変えたため、20 秒待ちの
    # _set_localization 呼び出しはそちらに移った。H7（初回 20 秒）の意図は
    # _start_fresh_measure_mapping 内で保たれているので、移った先で縛る。
    seg = src.split("def _start_fresh_measure_mapping")[1].split("def _handle_map_reset")[0]
    assert "_set_localization(False, RESTART_CALL_TIMEOUT_SEC)" in seg, (
        '_handle_map_reset が 20 秒の待ちで set_localization を呼ばない')


def test_restart_reapply_uses_restart_timeout():
    """H7 差し戻し: 再起動後の _apply_mapping（_check_slam_restart）は
    RESTART_CALL_TIMEOUT_SEC(20s) を使うこと。ふだんの地図作成の切り替え
    （_cb_toggle / _cb_set_mapping）は 5 秒のまま。"""
    src, _ = _slam_module_constants()
    seg = src.split("def _check_slam_restart")[1].split("def _report")[0]
    assert "_apply_mapping(desired, RESTART_CALL_TIMEOUT_SEC)" in seg, (
        '再起動後の再適用が 20 秒の待ちを使っていない')
    seg_set = src.split("def _cb_set_mapping")[1].split("# ── 地図の保存")[0]
    assert "RESTART_CALL_TIMEOUT_SEC" not in seg_set, (
        'ふだんの set_mapping まで 20 秒に変えた（5 秒のままでよい）')
    seg_tog = src.split("def _cb_toggle")[1].split("def _cb_set_mapping")[0]
    assert "RESTART_CALL_TIMEOUT_SEC" not in seg_tog, (
        'ふだんの toggle まで 20 秒に変えた（5 秒のままでよい）')


# ── 再起動直後の set_localization_mode の呼び直し（localization_retry_call）──
# 再起動直後は DDS の発見が片側だけ済んでいて、slam_toolbox が処理済みの応答を
# 捨てる（"failed to send response ... (timeout)"）。呼んだ側は長く待って失敗に
# なるため、短い待ち（3 秒）で呼び直す。全体の上限は従来の 20 秒を超えない。
class _FakeClock:
    def __init__(self):
        self.t = 0.0

    def now(self):
        return self.t


def _scripted_call(clock, outcomes):
    """call_once の代役。1 回ごとに timeout_s だけ時計を進め、outcomes を順に返す。"""
    timeouts = []
    remaining = list(outcomes)

    def call_once(timeout_s):
        timeouts.append(timeout_s)
        clock.t += timeout_s
        return remaining.pop(0) if remaining else (None, '応答がタイムアウトしました')
    return call_once, timeouts


def test_localization_retry_second_attempt_succeeds():
    clock = _FakeClock()
    call_once, timeouts = _scripted_call(clock, [
        (None, '応答がタイムアウトしました'),
        ('OK', None),
    ])
    result, err = localization_retry_call(
        call_once, total_timeout_sec=20.0, attempt_timeout_sec=3.0, now=clock.now)
    assert (result, err) == ('OK', None)
    assert timeouts == [3.0, 3.0]   # 1 回 3 秒で呼び直す


def test_localization_retry_never_exceeds_total_timeout():
    clock = _FakeClock()
    call_once, timeouts = _scripted_call(clock, [])
    result, err = localization_retry_call(
        call_once, total_timeout_sec=20.0, attempt_timeout_sec=3.0, now=clock.now)
    assert result is None and err is not None
    assert sum(timeouts) == 20.0    # 上限ちょうどで打ち切る
    assert timeouts[-1] == 2.0      # 残り時間で頭打ち（3 秒のまま呼ばない）


def test_localization_retry_does_not_retry_a_response():
    """応答が返ったら（success=False の result でも）呼び直さない。"""
    clock = _FakeClock()
    call_once, timeouts = _scripted_call(clock, [('FAILED_RESULT', None)])
    result, err = localization_retry_call(
        call_once, total_timeout_sec=20.0, attempt_timeout_sec=3.0, now=clock.now)
    assert (result, err) == ('FAILED_RESULT', None)
    assert timeouts == [3.0]


# ── 「続きから再開」（Spec-onsite §2）──
def test_open_session_resume_is_venue_only():
    assert open_session_error('VENUE', 'resume', 'venue') is None
    assert open_session_error('ROUTE', 'resume', 'r1') is not None


@pytest.mark.parametrize('saved,current,replaced,dirty,pins_cur,files,match,home,plan', [
    ('a', 'a', False, False, True, True, True, True, 'continue'),
    ('a', 'a', False, False, False, False, False, False, 'continue'),  # 持っていれば何も要らない
    ('a', 'a', True, True, True, True, True, True, 'reopen'),     # 経路の地図等で載せ替えた
    ('a', 'b', False, False, False, True, True, True, 'reopen'),
    ('', '', False, False, False, True, True, True, 'reopen'),    # 空同士は同じ地図とみなさない
    ('a', 'b', False, False, False, False, True, True, 'no_map'),
    ('a', 'b', False, False, False, True, False, True, 'no_home'),
    ('a', 'b', False, False, False, True, True, False, 'no_home'),
    # 持っている未保存の地図（一度も保存していない・保存済みの A より優先）
    ('', 'b', False, True, True, False, False, False, 'continue'),
    ('a', 'b', False, True, True, True, False, True, 'continue'),
    ('a', 'b', False, True, True, True, True, True, 'continue'),
    # 当たってはいけないもの
    ('', 'b', True, True, True, False, False, False, 'no_map'),   # 載せ替えた
    ('a', 'b', True, True, True, True, True, True, 'reopen'),
    ('', 'b', False, False, True, False, False, False, 'no_map'),  # 中身が無い（空の地図）
    ('a', 'b', False, False, True, True, True, True, 'reopen'),
    ('', 'b', False, True, False, False, False, False, 'no_map'),  # ピンは別の地図のもの
    ('a', 'b', False, True, False, True, True, True, 'reopen'),
])
def test_resume_plan(saved, current, replaced, dirty, pins_cur, files, match, home, plan):
    assert resume_plan(saved, current, replaced, dirty, pins_cur,
                       files, match, home) == plan


def test_graph_reloaded():
    assert graph_reloaded(1000, 1000)
    assert graph_reloaded(1000, 1200)
    assert graph_reloaded(1000, 900)
    assert not graph_reloaded(1000, 899)
    assert not graph_reloaded(1000, 10)
