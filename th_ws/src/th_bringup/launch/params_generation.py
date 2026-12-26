#!/usr/bin/env python3
"""params_generation.py — launch の OpaqueFunction から呼ぶパラメータ生成ヘルパー（WP-PARAM-02）。

DetailedDesign-params.md §5「①生成」の実体。`registry.yaml` から `th_params.export`
（WP-PARAM-01）を CLI 経由で呼び、ノード別 ROS2 パラメータ YAML と `twist_mux.yaml` を
`/root/th_data/generated/` へ書く。**生成そのもの（値の計算・アサーション判定）は
export.py / assertions.py の中身であり、ここでは作らない（呼ぶだけ）。**

不変条件:
  G-1 生成はノード起動より前に同期実行する
      → `make_opaque_function()` が返す callback は `OpaqueFunction(function=...)` に渡され、
        launch がこの関数を「その後の全アクションを展開する前」に同期的に呼ぶ。
        bringup.launch.py / gazebo.launch.py の両方で、Node(...) を1つも追加する前に
        この OpaqueFunction を最初のアクションとして登録すること。
  G-2 アサーション違反（export.py の終了コード != 0）なら例外を投げて launch を止める。
      「起動はしたが値が危険」という状態を作らない。
  G-3 twist_mux.yaml も生成対象。ただしノード実体（ros-teleop/twist_mux）が読む
      パラメータ名は `locks.<name>.timeout` / `topics.<name>.timeout` のような階層名であり、
      export.py の汎用生成（consumers ごとに `{node: {ros__parameters: {flat_name: value}}}`
      を書く）はそのままでは twist_mux に読ませられない（flat name と階層名が食い違う）。
      ロックのトピック名・優先度・ロック自体のタイムアウトは registry.yaml に持たない
      配線情報（DetailedDesign-reuse.md §2.3「値は維持」）なのでこのモジュールの定数として
      持ち、registry 由来の3つのタイムアウト値だけを export.py の生成結果から差し込んで
      組み直す（`reshape_twist_mux()`）。数値の実体は registry.yaml のまま
      （二重管理にならない）。

不変条件 P-1 に準じ、`reshape_twist_mux()` はファイル I/O をしない純粋関数にする
（`run_generation()` がファイル I/O を引き受ける）。

このモジュールは `launch` / `launch_ros` を**モジュール読み込み時にはインポートしない**
（`make_opaque_function()` の中で遅延インポートする）。これにより
`reshape_twist_mux()` / `run_generation()` は ROS2 launch 環境が無くても
（= `python3 -m pytest` から直接）テストできる。
"""
from __future__ import annotations

import math
import copy
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

import yaml

GENERATED_DIR = "/root/th_data/generated"
# SG-B8: /params/set が書く上書き（出どころ付き）。起動時の設定生成で registry の
# 既定値に重ねる（Spec-params.md §6「次の起動から効く」）。存在しなければ重ねない。
OVERRIDES_PATH = "/root/th_data/params/overrides.yaml"
# 校正の確定値（calib_runner の calib_store が書く）。BLIND の `blind_angle_ranges` は
# registry（出荷値）より優先して生成物へ重ねる（Spec-checks.md §3.5・2026-10-01 ユーザー決定）。
CALIB_DIR = "/root/th_data/calib"
BLIND_OVERRIDE_NODES: tuple[str, ...] = ("lidar_filter", "obstacle_limiter",
                                          "opcheck_runner", "opcheck_auto", "calib_runner")

# このパケット (WP-PARAM-02) の時点で実際に起動しており、かつ registry.yaml の
# consumers 語彙と名前が一致するノードだけを挙げる。
#
# th_planning (follow_planner 等) / th_config_manager 等の旧アーキテクチャのノードは
# registry.yaml の consumers が新アーキテクチャの名前（follow_runner 等）を使っており
# 1:1 で対応しない（旧ノードのコード自体を書き換える別 WP の範囲）。ここに含めない
# ノードの consumers-only な blocking placeholder 行は A8 の対象外になる
# （assertions.a8_blocking_placeholders の `nodes` 引数による絞り込み。「使わない
# ノードのパラメータで起動が止まることを防ぐ」という設計そのもの）。判断は
# WP-PARAM-02 完了報告に明記。
REGISTRY_NODES: tuple[str, ...] = (
    "params_audit",
    "esp32_bridge",
    "lidar_filter",
    "depth_obstacles",
    "depth_map",
    "depth_brake",
    "safety_monitor",
    "twist_mux",
    "state_manager",
    "connectivity_checker",
    # WP-SAFE-03: obstacle_limiter 本体が完成し launch に配線される時点で追加。
    # 実装未完成のうちに足すと A8（blocking placeholder かつ consumers に
    # 含まれる行があれば起動拒否）が armed になり stage:=2 の launch が
    # 全部止まるため、このタイミング（配線コミット）まで待った
    # （WP-SAFE-03 の指示に明記）。
    "obstacle_limiter",
    # WP-SAFE-04: jog_gate は registry.yaml の state_stale_ms 等（consumers に
    # jog_gate が入っている行）を生成 yaml に載せる。実装・launch 配線が
    # 完了したこのタイミングで追加。
    "jog_gate",
    # WP-SAFE-05: localization_health は registry.yaml の localization_* 行
    # （consumers に入っている行）を生成 yaml に載せる。実装・launch 配線が
    # 完了したこのタイミングで追加（obstacle_limiter / jog_gate と同じ判断）。
    "localization_health",
    # Spec-safety §3.5.5: フォルト履歴の記録（記録だけ。新規行のみで placeholder なし）
    "fault_recorder",
    # Spec-safety §11: 機体スピーカーの報知判定。新規行のみで blocking
    # placeholder を含まないため A8 は armed にならない（試験で縛る）。
    "speaker_announcer",
    # W-03: route_recorder / replay_runner / map_downsampler は registry.yaml の
    # 教示・再生・間引き行を生成 yaml に載せる。新規行のみで blocking
    # placeholder を含まないため A8 は armed にならない（試験で縛る）。
    "route_recorder",
    "replay_runner",
    "map_downsampler",
    # 試験場内用の 2 個目のインスタンス。同じ行を消費する（registry の consumers に併記）。
    # map_downsampler.yaml を別名ノードで読むとキーが合わず値が効かない（2026-10-04）。
    "onsite_map_downsampler",
    # W-13: pin_registrar / venue_navigator / wait_clear_gate /
    # person_tracker_bridge を足す。REGISTRY_NODES は A8 の対象を絞るだけ
    # （生成は consumers 駆動）。placeholder 行（person_position_sigma_m /
    # tracker_lost_grace_ms / replay_drift_m_per_100m）はいずれも
    # blocking_from_stage: 5 のため stage:=1/4 では armed にならない（試験で縛る）。
    "pin_registrar",
    "venue_navigator",
    "wait_clear_gate",
    "person_tracker_bridge",
    # WP-MAINT-01: opcheck_runner は registry.yaml の motor_* ほか OPCHECK 行
    # （consumers に入っている行）を生成 yaml に載せる。新規行のみで blocking
    # placeholder を含まないため A8 は armed にならない（opcheck_runner を
    # consumers に持つ placeholder 行は存在しない。試験で縛る）。
    "opcheck_runner",
    # 起動時の自動点検。opcheck_runner と同じ行を消費する（registry の consumers に併記）。
    # 2026-10-04 まで opcheck_runner.yaml を別名ノードで読んでいたため、トップレベルの
    # キー（ノード名）が合わず値が一切効いていなかった（死角マスクが空のまま比較していた）。
    "opcheck_auto",
    # 8-g P1（2026-11-23）: measure_link は measure_link_timeout_ms と
    # /measure/status の v_limit_mps 解決に使う速度パラメータ
    # （v_max / v_slow / v_jog_panel / v_leash / v_check / v_calib）を
    # 生成 yaml に載せる。新規行のみで blocking placeholder を含まないため
    # A8 は armed にならない（v_slow / v_jog_panel は placeholder 導出で
    # 生成物に載らず、ノード側の既定値に倒れる）。
    "measure_link",
    # 8-g P5b: measure_clearance は arm_clearance_scan_max_age_ms を生成 yaml に
    # 載せる。新規行のみで blocking placeholder を含まないため A8 は armed にならない。
    "measure_clearance",
    # 8-g P3: measure_adjuster は並進の速さ・許容差と向き合わせの速さの
    # registry 値と、旋回の終わりの許容差（adjust_turn_tolerance_rad。
    # 2026-12-09 に向き合わせ align_tolerance_rad から分けた）を生成 yaml に載せる。
    "measure_adjuster",
    # WP-TRANSIT-03: follow_runner は registry.yaml の follow_* 行と共用行
    # （scan_stale_ms / state_stale_ms / obstacle_cone_half_width_rad /
    # obstacle_min_points）を生成 yaml に載せる。tracker_lost_grace_ms は
    # blocking_from_stage: 5 の placeholder のままなので stage:=4 以下では
    # armed にならず起動は止まらない（値も段も変えない。試験で縛る）。
    "follow_runner",
)

# ---------------------------------------------------------------------------
# twist_mux.yaml の組み直し（G-3）
# ---------------------------------------------------------------------------
#
# ロック・トピックの配線（トピック名・優先度・ロック自体のタイムアウト）は
# registry.yaml に無い（th_safety/config/twist_mux.yaml の現行値をそのまま維持。
# DetailedDesign-reuse.md §2.3「値は維持」）。registry から生成するのは
# manual_joy / retreat(behavior) / nav の3つのタイムアウトだけ（G-3 の対象）。
TWIST_MUX_STRUCTURE: dict[str, Any] = {
    "locks": {
        "estop": {"topic": "/safety/estop", "timeout": 0.5, "priority": 255},
        "fault": {"topic": "/safety/fault_lock", "timeout": 0.5, "priority": 254},
    },
    # timeout はここでは「registry が placeholder のときのフォールバック既定値」
    # （現行 th_safety/config/twist_mux.yaml の値と同じ）。通常は resolved（給値済み）
    # なので reshape_twist_mux() が registry 由来の値で必ず上書きする。
    "topics": {
        # WP-SAFE-03: 旧 retreat トピック（優先度20）から /cmd_vel_behavior に
        # 改名（優先度は維持）。follow_planner / person_predictor は旧設計の
        # 挙動ノードで、まだ旧トピックに publish している（範囲外。
        # WP-SAFE-03 完了報告に残存箇所を記載）。
        "behavior": {"topic": "/cmd_vel_behavior", "priority": 20, "timeout": 0.5},
        "nav": {"topic": "/cmd_vel_nav", "priority": 10, "timeout": 0.5},
        "manual_joy": {"topic": "/cmd_vel_manual", "priority": 30, "timeout": 1.0},
    },
}

# registry のフラットなパラメータ名 → twist_mux の階層パスの対応
# (トップレベルの2キー分だけ = topics.<key>.timeout)
_TWIST_MUX_TIMEOUT_MAP: dict[str, str] = {
    "manual_joy_timeout": "manual_joy",
    "behavior_cmd_timeout_s": "behavior",
    "nav_cmd_timeout_s": "nav",
}


def _coerce_ms_to_int(key: str, value: Any) -> Any:
    """`*_ms` の float を整数へ切り上げる（`sanitize_node_params()` の下請け）。

    **切り上げ（floor でも round でもなく ceil）にする理由**: 対象になるのは
    `lidar_timeout_ms` / `esp32_timeout_ms` のような導出タイムアウトで、
    `timeout_from_bounds` は「下限（p99 + 余裕）を常に採る」形で値を決める
    （registry.yaml の note・`DetailedDesign-params.md` §3.3）。切り捨てると
    その下限を下回り、**導出の根拠になった不等式が生成物の上で成り立たなくなる**
    （リンク品質の裾で誤フォルトが出る側へ倒れる）。切り上げれば下限は必ず満たされ、
    代償は検知が最大 1 ms 遅れることだけで、300 ms 級のタイムアウトに対して無視できる。

    `link_gap_p99_ms` のようにキーは `_ms` で終わるが値が dict のものは対象外
    （`isinstance(value, float)` でしか発火しない）。bool は float ではないので
    巻き込まない。
    """
    if key.endswith('_ms') and isinstance(value, float):
        return int(math.ceil(value))
    return value


def sanitize_node_params(params: Mapping[str, Any]) -> dict[str, Any]:
    """export.py が書いたノード別 `ros__parameters` から、ROS2 が受け取れない値の
    キーを落とす（純粋関数。ファイル I/O をしない）。D3 対応。

    落とす理由（rcl の YAML パーサの挙動）:
      - `None`（export.build_node_outputs() が placeholder を表すのに書く `null`）。
        rcl の YAML パーサはスカラを int → double → bool → string の順に解釈するため、
        `null` は**文字列 `"null"`** になる。宣言側の型（例: DOUBLE_ARRAY）と食い違うと
        `declare_parameter` が `InvalidParameterValueException` を投げてノードが落ちる。
      - 空の list / dict（registry.yaml の `status: given, value: []` 等。
        `enabled_targets` / `required_nodes` が該当）。要素が無いと YAML パーサが型を
        決められず `No parameter value set` になる。**これはそのパラメータを宣言して
        いないノードでも起きる**（ノード生成時にオーバーライド全体を変換するため、
        当該パラメータを使わないノードの起動まで巻き込んで落ちる）。

    キーを落とすと、そのキーは生成物から消え、**静的パラメータファイル（土台）の値が
    そのまま残る**——これは G-4 の重ね書き設計（generated/ を土台の後段に重ねる）の
    意図どおりで、「registry が値を持たないなら土台の値を使う」という以上でも以下でも
    ない。未測定のまま起動してよいかどうかの判定は A8（run_assertions の
    blocking placeholder 検査）が別途行う——ここでは「壊れた YAML でノードを
    落とさない」だけを保証する。

      - `*_ms` の float。導出パラメータ（`timeout_from_bounds` 等）は float を返すため
        `lidar_timeout_ms: 308.0` のように書かれるが、**このリポジトリの `*_ms` は
        14 箇所すべて整数で宣言されている**（`safety_monitor.cpp` / `obstacle_limiter.cpp` /
        `esp32_bridge.py` / `connectivity_checker.py` / `state_manager.py`）。
        rclcpp は int 宣言に double を渡すと `InvalidParameterTypeException` を投げ、
        **ノードが起動時に abort する**（2026-08-31 に実機で `safety_monitor` が
        exit code -6 で落ちて発覚。生成 YAML を使うのは実機 bringup 経路だけで、
        Gazebo は静的な `safety_monitor_sim.yaml` を読むためこの経路が今まで
        一度も通っていなかった）。

    それ以外の値（0 / False / 空文字列を含む）はそのまま残す
    （falsy であることと「値が無い」ことは別。空文字列はまさに空リストと違って
    STRING 型として妥当に配れる）。
    """
    sanitized: dict[str, Any] = {}
    for key, value in params.items():
        if value is None:
            continue
        if isinstance(value, (list, dict)) and len(value) == 0:
            continue
        sanitized[key] = _coerce_ms_to_int(key, value)
    return sanitized


def _sanitize_node_params_file(path: Path) -> None:
    with open(path, encoding="utf-8") as f:
        doc = yaml.safe_load(f) or {}
    changed = False
    for node_name, node_body in doc.items():
        ros_params = (node_body or {}).get("ros__parameters")
        if ros_params is None:
            continue
        clean = sanitize_node_params(ros_params)
        if clean != ros_params:
            doc[node_name]["ros__parameters"] = clean
            changed = True
    if changed:
        with open(path, "w", encoding="utf-8") as f:
            yaml.safe_dump(doc, f, allow_unicode=True, sort_keys=True)


def reshape_twist_mux(flat_params: Mapping[str, Any]) -> dict[str, Any]:
    """export.py が書いた twist_mux.yaml の flat ros__parameters を、
    twist_mux ノードが実際に読む階層構造へ組み直す（純粋関数。ファイル I/O をしない）。

    `flat_params` は `{registry_param_name: value_or_None}`（export.build_node_outputs の
    出力そのもの）。値が None（= placeholder）の場合は組み直し先を上書きしない
    （静的な既定値のまま残る。placeholder のタイムアウトで twist_mux を起動させない
    判断は A8 = launch 側の仕事であり、ここでは「上書きしない」だけに留める）。
    """
    structure = copy.deepcopy(TWIST_MUX_STRUCTURE)
    for flat_name, topic_key in _TWIST_MUX_TIMEOUT_MAP.items():
        value = flat_params.get(flat_name)
        if value is not None:
            structure["topics"][topic_key]["timeout"] = value
    return {"twist_mux": {"ros__parameters": structure}}


def blind_override_flat(current_doc: Any, limits: Mapping[str, Any] | None = None
                        ) -> tuple[list[float] | None, str]:
    """calib の current.yaml（読み込み済み dict）から、確定済み BLIND の平坦配列を取り出す（純粋関数）。

    戻り値 `(flat, warning)`。確定値が無ければ `(None, "")`（registry の出荷値のまま）。
    上限（`blind_max_*`）を超える・形の崩れた確定値は**使わず**（`None`）、理由を warning で返す
    （広すぎるマスクで障害物が見えなくなるより、出荷値に戻る方が安全）。
    """
    if not isinstance(current_doc, Mapping):
        return None, ""
    entry = (current_doc.get("items") or {}).get("BLIND")
    if not isinstance(entry, Mapping):
        return None, ""
    values = entry.get("values")
    flat = values.get("blind_angle_ranges") if isinstance(values, Mapping) else None
    if not isinstance(flat, list) or not all(isinstance(x, (int, float)) for x in flat):
        return None, "calib の BLIND が読めない形（blind_angle_ranges が数の配列でない）"
    flat = [float(x) for x in flat]
    from th_maintenance import blind_core

    lim = limits or {}
    sel = blind_core.check_limits(
        blind_core.pairs_from_flat(flat),
        max_sector_deg=float(lim.get("blind_max_sector_deg", blind_core.MAX_SECTOR_DEG)),
        max_total_deg=float(lim.get("blind_max_total_deg", blind_core.MAX_TOTAL_DEG)),
        max_sectors=int(lim.get("blind_max_sectors", blind_core.MAX_SECTORS)))
    if len(flat) % 2 != 0:
        return None, "calib の BLIND が奇数長"
    if not sel.ok:
        return None, f"calib の BLIND が上限違反（{sel.reason}）"
    return flat, ""


def apply_calib_blind_override(out_dir: str = GENERATED_DIR, calib_dir: str = CALIB_DIR) -> None:
    """生成物の `blind_angle_ranges` を、確定済みの校正値で上書きする（起動時に 1 回）。

    lidar_filter / obstacle_limiter / opcheck_runner / opcheck_auto / calib_runner の**すべて**へ同じ値を入れる
    （地図用スキャンと安全判定で死角が食い違わないため）。空配列（マスクを全部外す校正）は
    `sanitize_node_params` と同じくキーを消す（ノード側の既定が空配列）。
    """
    current_path = Path(calib_dir) / "current.yaml"
    try:
        if not current_path.exists():
            return
    except OSError:      # ホストの開発機では /root 配下に入れない。校正データ無しと同じ扱い
        return
    try:
        with open(current_path, encoding="utf-8") as f:
            doc = yaml.safe_load(f)
    except (OSError, yaml.YAMLError) as e:
        print(f"[params_generation] 警告: {current_path} が読めない。registry の死角マスクを使う: {e}",
              file=sys.stderr)
        return
    limits: dict[str, Any] = {}
    calib_yaml = Path(out_dir) / "calib_runner.yaml"
    if calib_yaml.exists():
        with open(calib_yaml, encoding="utf-8") as f:
            limits = ((yaml.safe_load(f) or {}).get("calib_runner") or {}).get("ros__parameters") or {}
    flat, warning = blind_override_flat(doc, limits)
    if warning:
        print(f"[params_generation] 警告: {warning}。registry の死角マスクを使う", file=sys.stderr)
    if flat is None:
        return
    for node in BLIND_OVERRIDE_NODES:
        path = Path(out_dir) / f"{node}.yaml"
        if not path.exists():
            continue
        with open(path, encoding="utf-8") as f:
            node_doc = yaml.safe_load(f) or {}
        body = node_doc.setdefault(node, {}).setdefault("ros__parameters", {})
        if flat:
            body["blind_angle_ranges"] = flat
        else:
            body.pop("blind_angle_ranges", None)
        with open(path, "w", encoding="utf-8") as f:
            yaml.safe_dump(node_doc, f, allow_unicode=True, sort_keys=True)
    print(f"[params_generation] 校正済みの死角マスクを適用: {len(flat) // 2} 区間", file=sys.stderr)


def _reshape_twist_mux_file(path: Path) -> None:
    if not path.exists():
        return
    with open(path, encoding="utf-8") as f:
        flat_doc = yaml.safe_load(f) or {}
    flat_params = (flat_doc.get("twist_mux") or {}).get("ros__parameters") or {}
    nested = reshape_twist_mux(flat_params)
    with open(path, "w", encoding="utf-8") as f:
        yaml.safe_dump(nested, f, allow_unicode=True, sort_keys=True)


# ---------------------------------------------------------------------------
# Nav2 到着許容差: registry の arrival_xy_tol_m を実機用 nav2_params.yaml へ写す
# ---------------------------------------------------------------------------
#
# Nav2 の `params_file` は静的なフル YAML を 1 本読む作りで、registry 駆動の
# flat 生成物（`{node: {ros__parameters: {...}}}`）をそのまま重ねられない。
# よって静的ファイル（実機用 `config/nav2_params.yaml`）を複写し、
# `controller_server.general_goal_checker` の 2 値だけ registry 値で上書きした
# `generated/nav2/nav2_params.yaml` を作り、launch はこちらを読む（SG-B15）。
# xy と yaw は Spec-onsite.md §6.2 の「1 つの値」なので同じ値を入れる。
# sim 用（`nav2_params_sim.yaml` 0.25）は対象外。sim の物理が違い spec §6.2 も
# 実機の話のため（1b-11 報告に記載）。


def patch_nav2_goal_tolerance(nav2_doc: Mapping[str, Any], tol: float) -> dict[str, Any]:
    """Nav2 パラメータ dict の到着許容差 2 値を tol で上書きする（純粋関数）。
    該当節が無い・形が違う doc はそのまま返す（上書きせず。呼び出し側が警告）。"""
    doc = copy.deepcopy(dict(nav2_doc))
    try:
        checker = (doc["controller_server"]["ros__parameters"]
                   ["general_goal_checker"])
    except (KeyError, TypeError):
        return doc
    if not isinstance(checker, dict):
        return doc
    checker["xy_goal_tolerance"] = float(tol)
    checker["yaw_goal_tolerance"] = float(tol)
    return doc


def default_nav2_static_path() -> str:
    # launch/ と config/ は install 後も兄弟（share/th_bringup/）なので相対で引く。
    # ament_index に頼ると ROS 無しのホスト試験で import できず落ちる。
    return os.path.normpath(os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "config", "nav2_params.yaml"))


def apply_nav2_tol_override(out_dir: str = GENERATED_DIR,
                            nav2_static_path: str | None = None) -> None:
    """`generated/venue_navigator.yaml` の arrival 値を `generated/nav2/nav2_params.yaml`
    へ写す（起動時に 1 回）。venue 側の生成物が無ければ何もしない。"""
    venue_path = Path(out_dir) / "venue_navigator.yaml"
    try:
        with open(venue_path, encoding="utf-8") as f:
            venue_doc = yaml.safe_load(f) or {}
        tol = ((venue_doc.get("venue_navigator") or {})
               .get("ros__parameters") or {}).get("arrival_xy_tol_m")
        if tol is None:
            print("[params_generation] 警告: arrival_xy_tol_m が生成物に無い。"
                  "nav2 許容差は静的ファイルのまま", file=sys.stderr)
            return
        static_path = nav2_static_path or default_nav2_static_path()
        with open(static_path, encoding="utf-8") as f:
            nav2_doc = yaml.safe_load(f) or {}
    except OSError as e:
        print(f"[params_generation] 警告: nav2 許容差の写しを飛ばす: {e}",
              file=sys.stderr)
        return
    patched = patch_nav2_goal_tolerance(nav2_doc, float(tol))
    # サブディレクトリに置く: generated/ 直下は「1 ファイル 1 ノード」の約束
    # （{node: {ros__parameters}}）で、Nav2 のフル設定は複数ノードなので混ぜない。
    nav2_dir = Path(out_dir) / "nav2"
    nav2_dir.mkdir(parents=True, exist_ok=True)
    with open(nav2_dir / "nav2_params.yaml", "w", encoding="utf-8") as f:
        yaml.safe_dump(patched, f, allow_unicode=True, sort_keys=True)


# ---------------------------------------------------------------------------
# 3D 地図の障害物層（DC-4）: depth_planning_enabled が true のときだけ足す
# ---------------------------------------------------------------------------

_DEPTH_MAP_LAYER_NAME = "depth_map_layer"
_DEPTH_MAP_LAYER_CONFIG: dict[str, Any] = {
    "plugin": "th_costmap_layers::DepthMapLayer",
    "enabled": True,
    "topic": "/depth_map/obstacles",
}


def add_depth_map_layer(nav2_doc: Mapping[str, Any]) -> dict[str, Any]:
    """全体・局所の両方の costmap に depth_map_layer を inflation_layer の直前へ足す（純粋関数）。

    既に入っていればそのまま返す。形が違う・inflation_layer が無いときは ValueError を送出する。
    """
    if not isinstance(nav2_doc, Mapping):
        raise ValueError("nav2_doc は辞書で指定してください")
    doc = copy.deepcopy(dict(nav2_doc))
    for name in ("global_costmap", "local_costmap"):
        try:
            params = doc[name][name]["ros__parameters"]
        except (KeyError, TypeError) as exc:
            raise ValueError(
                f"{name}.{name}.ros__parameters が見つかりません") from exc
        if not isinstance(params, dict):
            raise ValueError(f"{name}.{name}.ros__parameters が辞書ではありません")
        plugins = params.get("plugins")
        if not isinstance(plugins, list):
            raise ValueError(f"{name}.plugins がリストではありません")
        if _DEPTH_MAP_LAYER_NAME in plugins:
            continue
        if "inflation_layer" not in plugins:
            raise ValueError(f"{name}.plugins に inflation_layer がありません")
        idx = plugins.index("inflation_layer")
        plugins.insert(idx, _DEPTH_MAP_LAYER_NAME)
        params[_DEPTH_MAP_LAYER_NAME] = dict(_DEPTH_MAP_LAYER_CONFIG)
    return doc


def _apply_depth_planning_layer(out_dir: str = GENERATED_DIR) -> None:
    """`depth_map.yaml` の `depth_planning_enabled` が true のときだけ Nav2 に層を足す。"""
    depth_path = Path(out_dir) / "depth_map.yaml"
    if not depth_path.exists():
        return
    with open(depth_path, encoding="utf-8") as f:
        depth_doc = yaml.safe_load(f) or {}
    enabled = ((depth_doc.get("depth_map") or {})
               .get("ros__parameters") or {}).get("depth_planning_enabled")
    if enabled is not True:
        return
    nav2_path = Path(out_dir) / "nav2" / "nav2_params.yaml"
    if not nav2_path.exists():
        raise GenerationError(
            f"depth_planning_enabled が true ですが {nav2_path} がありません")
    with open(nav2_path, encoding="utf-8") as f:
        nav2_doc = yaml.safe_load(f) or {}
    layered = add_depth_map_layer(nav2_doc)
    with open(nav2_path, "w", encoding="utf-8") as f:
        yaml.safe_dump(layered, f, allow_unicode=True, sort_keys=True)


# ---------------------------------------------------------------------------
# blind_angle_ranges: 空配列を生成物へ書き戻す reshape は撤去した（2026-08-27）
# ---------------------------------------------------------------------------
#
# 88c2ab1（N-8）は「死角なし」と「値が抜けた」を配列の形だけから区別できない
# 問題を、sanitize_node_params() が落とした blind_angle_ranges を空配列で
# 明示的に書き戻す reshape_blind_angles() で解決したことにしていた。
#
# これは**誤りだった**。Docker 実機で `gazebo.launch.py sim:=true` を起動した
# ところ obstacle_limiter・lidar_filter の両方が
# 「parameter_value_from failed for parameter 'blind_angle_ranges':
# No parameter value set」で起動失敗した（実測）。原因は
# `declare_parameter` 側の型推論ではなく、**ROS2 Humble の
# rcl_yaml_param_parser が空配列の parameter override をそもそも扱えない**
# こと——素の `tf2_ros::static_transform_publisher` に
# `{ros__parameters: {empty_arr: []}}` だけの params ファイルを渡しても
# 同じ例外で落ちることを実測で確認済み（このプロジェクトのコードは無関係）。
# rclpy 側も同様に `get_parameter(...).value` が
# `ParameterUninitializedException` を投げる。`ParameterDescriptor` で型を
# 明示しても、override 自体が「空配列」である限り解決できない。
#
# **`sanitize_node_params()` が空配列のキーを丸ごと落とす（＝override 自体を
# 発生させない）のが正しい対処**であり、reshape_blind_angles() はそれに
# 逆行して壊れた override を意図的に作っていた。「死角なし」と「値が抜けた」
# の区別は、この関数が存在するかどうかに関わらず `blind_calibrated`
# （`class: b` / `given`。N-8 で新設）という独立フラグが担っている——
# `blind_angle_ranges` というキー自体が生成物に無くても、ノード側の
# `declare_parameter` の既定値（空配列 = マスクなし。安全側）がそのまま使われる
# だけで、`blind_calibrated` の意味は変わらない。したがってこの reshape は
# 最初から不要だった（キーを残す理由が無かった）。


# ---------------------------------------------------------------------------
# 生成本体
# ---------------------------------------------------------------------------


def default_registry_path() -> str:
    from ament_index_python.packages import get_package_share_directory
    return os.path.join(get_package_share_directory("th_params"), "config", "registry.yaml")


class GenerationError(RuntimeError):
    """export.py がアサーション違反・スキーマ違反で失敗したときに送出する（G-2）。"""


def run_generation(*, stage: int, sim: bool, nodes: Sequence[str] | None = REGISTRY_NODES,
                    out_dir: str = GENERATED_DIR, registry_path: str | None = None,
                    env: Mapping[str, str] | None = None,
                    calib_dir: str = CALIB_DIR,
                    overrides_path: str | None = OVERRIDES_PATH,
                    nav2_static_path: str | None = None) -> None:
    """registry.yaml から生成物を作る。

    FMEA①: 古い generated/ が残って使われることを防ぐため、書く前に必ず削除する。
    G-2: export.py の終了コードが 0 でなければ GenerationError を投げる（launch を止める）。
    `env` はサブプロセスへ渡す環境変数（省略時は現プロセスを継承。テストが
    PYTHONPATH を差し替えるために使う。launch から呼ぶときは省略でよい —
    th_params は colcon install 済みで通常の PYTHONPATH に乗っている）。

    成功時（終了コード 0）でも export.py の stderr は握り潰さず、そのまま
    launch 側の stderr へ出す。A6（esp32_timeout_ms が WATCHDOG_MS 以下）のように
    「起動は拒否しないが黙って見過ごしてもいけない」判定があるため
    （eed7ee1 で A6 を拒否→警告に変更した際、警告の出口が launch 経路に
    無いままだった）。
    """
    registry_path = registry_path or default_registry_path()
    out = Path(out_dir)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)

    cmd = [sys.executable, "-m", "th_params.export",
           "--registry", registry_path, "--out", str(out), "--stage", str(stage)]
    if sim:
        cmd.append("--sim")
    if nodes:
        cmd += ["--nodes", ",".join(nodes)]
    # SG-B8: overrides.yaml があれば既定値に重ねる。無ければ（初回起動など）
    # 重ねない。export.py 側も存在しないパスは無視する二重の保険。
    if overrides_path and Path(overrides_path).exists():
        cmd += ["--overrides", overrides_path]

    result = subprocess.run(cmd, capture_output=True, text=True, env=env)
    if result.returncode != 0:
        raise GenerationError(
            "params 生成に失敗した（G-2: launch を止める。古い generated/ は使わない）。\n"
            f"cmd={' '.join(cmd)}\n"
            f"exit={result.returncode}\n"
            f"--- stdout ---\n{result.stdout}\n"
            f"--- stderr ---\n{result.stderr}")

    if result.stderr:
        print(f"[params_generation] export.py の警告:\n{result.stderr}", file=sys.stderr)

    # D3: export.py は `--nodes` で絞っても consumers に現れる全ノード分の YAML を書く
    # （REGISTRY_NODES の5つだけではない）。params_digest.json は ROS2 パラメータ
    # ファイルではないので対象外、それ以外の *.yaml 全てをサニタイズする。
    # reshape_twist_mux() は静的な既定値を土台に持つ設計（キーが無ければ上書きしない）
    # なので、サニタイズの後に行う。
    for yaml_path in sorted(out.glob("*.yaml")):
        _sanitize_node_params_file(yaml_path)

    _reshape_twist_mux_file(out / "twist_mux.yaml")
    # 校正で確定した死角マスクは registry の出荷値より優先（sanitize の後。空配列も正しく扱う）。
    apply_calib_blind_override(out_dir, calib_dir)
    # SG-B15: 到着許容差を Nav2 の実機用 params へ写す（sim は対象外）。
    apply_nav2_tol_override(out_dir, nav2_static_path)
    # DC-4: 3D 地図を経路計画に使うときだけ、生成済み nav2_params.yaml に層を足す。
    _apply_depth_planning_layer(out_dir)


# ---------------------------------------------------------------------------
# launch 用 OpaqueFunction ラッパ（`launch` はここで初めて import する）
# ---------------------------------------------------------------------------


def make_opaque_function(*, nodes: Sequence[str] = REGISTRY_NODES,
                          stage_arg_name: str = "stage",
                          sim_arg_name: str | None = None,
                          sim_default: bool = False) -> Callable:
    """`OpaqueFunction(function=...)` に渡すコールバックを作る。

    `sim_arg_name` を指定すると、その名前の launch 引数（'true'/'false' 文字列）を
    `--sim` の可否に使う（gazebo.launch.py 向け）。指定しなければ `sim_default`
    を使う（bringup.launch.py は実機専用launchなので常に False）。
    """
    def _opaque(context, *args, **kwargs):
        from launch.substitutions import LaunchConfiguration

        stage = int(LaunchConfiguration(stage_arg_name).perform(context))
        if sim_arg_name is not None:
            sim_str = LaunchConfiguration(sim_arg_name).perform(context).strip().lower()
            sim = sim_str in ("true", "1", "yes")
        else:
            sim = sim_default

        run_generation(stage=stage, sim=sim, nodes=nodes)
        return []

    return _opaque
