"""check_core.py — 始業点検（OPCHECK）の合否判定（純粋。ROS2 非依存）。

`DetailedDesign-maintenance.md` §2 と `Spec-checks.md` §2.4 の写実。
`scripts/opcheck_runner.py` はこのモジュールを import して判定に使う。

設計方針（この関数群が守ること）:
  - ファイル・環境・ROS2 を一切触らない。引数だけで完結する（P-1 と同じ不変条件。
    ユニットテストがホストの素の pytest で直接走れるようにするため）。
  - 判定は全て CheckVerdict（OK / WARN / NG）で返す。`verdict_to_fsm_result` が
    FSM のガード語彙（OK / NG）へ写像する（WARN は NG 扱い。FSM は OK/NG しか
    受け付けない。詳細は CheckStatus.detail に残す）。
  - 判定のしきい値は全て `CheckParams`（=
    registry.yaml の `opcheck_runner` 向け生成 YAML の中身）から取る。ハードコード
    しない（写り込みとみなす近距離 `opcheck_blind_near_m` も含む。§2.4）。
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field, replace
from typing import Sequence

from th_maintenance.blind_core import (persistent_near_ranges, residual_offset_deg,
                                       shift_bands)

# 校正 BLIND の近距離判定距離（measure_blind_sectors.py の NEAR_M と同値。
# calib_runner が使う。始業点検の写り込み距離は registry の opcheck_blind_near_m）。
BLIND_NEAR_M = 0.6
# 死角帯として扱う最小幅（measure_blind_sectors.py の MARGIN に相当する
# ノイズ除去用の下限）。
BLIND_MIN_RUN_DEG = 5.0
# 複数フレームをまとめるとき、この回数以上写ったビームを「恒常的な写り込み」とみなす。
# 近距離では無効になるビームがあり、1 フレームに数本しか写らないため（2026-11-10 T-14）。
BLIND_NEAR_MIN_FRAMES = 2
# まとめた近距離帯の、無効ビームによる小さな穴を埋める幅。これを超える隙間は別の帯。
BLIND_BRIDGE_DEG = 1.5
# 死角マスク判定に集める /scan のフレーム数。校正 BLIND の検証
# （`calib_blind_verify_frames`）と同じ 15（2026-11-10 T-14）。
LIDAR_BLIND_FRAMES = 15


@dataclass(frozen=True)
class CheckVerdict:
    """1 項目の合否。`result` は "OK" / "WARN" / "NG" の 3 値。

    `basis` は判定に使った測定値と基準の組（`basis_item` で作る dict の列）。
    画面が「測った値 ／ 基準」を並べるための材料で、合否には関与しない。
    そのため `compare=False`（`== OK()` のような比較は basis を無視する）。
    """

    result: str
    reason: str = ""
    basis: tuple = field(default=(), compare=False)


def OK(basis: Sequence[dict] = ()) -> CheckVerdict:
    return CheckVerdict("OK", "", tuple(basis))


def WARN(reason: str, basis: Sequence[dict] = ()) -> CheckVerdict:
    return CheckVerdict("WARN", reason, tuple(basis))


def NG(reason: str, basis: Sequence[dict] = ()) -> CheckVerdict:
    return CheckVerdict("NG", reason, tuple(basis))


def with_basis(verdict: CheckVerdict, *extra: Sequence[dict]) -> CheckVerdict:
    """verdict の basis の後ろへ extra を足した新しい verdict を返す。"""
    merged = list(verdict.basis)
    for e in extra:
        merged.extend(e)
    return replace(verdict, basis=tuple(merged))


# 判定の根拠 1 件の比較種別。画面は cmp を見て「基準 20 未満」「基準 5 以内」のように書く。
#   lt: value < threshold が合格 / le: value <= threshold / ge: value >= threshold
_CMP_OK = {
    "lt": lambda v, t: v < t,
    "le": lambda v, t: v <= t,
    "ge": lambda v, t: v >= t,
}


def basis_item(key: str, value: float | None, threshold: float, unit: str,
               cmp: str, *, ok: bool | None = None) -> dict:
    """判定の根拠 1 件（測った値と基準）。

    キー→日本語ラベルは機体側では持たない（WebUI の i18n が持つ。表記は画面側で
    直せるようにするため）。`value` が None は「測れなかった」で、`ok` を省くと
    合格扱い（その項目では不合格にしない＝他の項目が理由を担う）。
    """
    if ok is None:
        ok = True if value is None else bool(_CMP_OK[cmp](value, threshold))
    return {
        "key": key,
        "value": None if value is None else round(float(value), 4),
        "threshold": round(float(threshold), 4),
        "unit": unit,
        "cmp": cmp,
        "ok": bool(ok),
    }


def basis_to_json(basis: Sequence[dict]) -> str:
    """CheckStatus.basis_json に載せる文字列。根拠なしは空文字（古い画面と同じ見え方）。"""
    if not basis:
        return ""
    return json.dumps(list(basis), ensure_ascii=False, separators=(",", ":"))


def verdict_to_fsm_result(verdict: CheckVerdict) -> str:
    """CheckVerdict を FSM のガード語彙（2 値: "OK" / "NG"）へ写像する。

    WARN は NG として扱う（`evt.check_result` は OK/NG しか遷移条件に持たない
    [DetailedDesign-state.md]。WARN の内容は CheckStatus.detail に reason を残し、
    画面側が「校正に誘導する NG」と「故障の NG」を区別できるようにする）。
    """
    if verdict.result == "OK":
        return "OK"
    return "NG"


@dataclass(frozen=True)
class CheckParams:
    """registry.yaml の opcheck_runner 向け行の写し。

    `registry.yaml の該当行 <-> この dataclass <-> opcheck_runner のパラメータ宣言`
    の 3 点が一致していることは `test_maintenance_registry_driven` が機械的に
    突き合わせる（W-03 / W-13 と同じ流儀）。
    """

    motor_deadband_mps: float          # 指令がこれ未満なら追従判定しない
    motor_follow_min_ratio: float      # |実測| ≥ |指令| × この比率 を満たさないと NG
    imu_bias_max_rad_s: float          # 静止角速度（≒バイアス）の許容上限
    imu_wz_implausible_rad_s: float    # |wz| がこれを超えたらジャイロ単位の取り違えを疑う
    opcheck_imu_window_s: float        # IMU の静止観測窓（ジャイロの最大値・バイアス平均の区間）
    opcheck_deadman_timeout_s: float   # /opcheck/motor_hold の途絶を「離し」扱いにする時間
    opcheck_spin_w_rad_s: float        # モーター確認の超信地旋回角速度
    opcheck_blind_tolerance_deg: float # 死角帯のズレ許容（設定 ↔ 推定）
    opcheck_blind_near_m: float        # 写り込み（死角）とみなす近距離の上限（§2.4 #30）
    opcheck_scan_coverage_gap_deg: float  # 無効ビーム連続帯の許容幅
    v_check: float                     # モーター確認の直進速度
    scan_stale_ms: float               # /scan の死活・周期（obstacle_limiter と同じ行）


def unpack_calib(calib_status: int) -> tuple[int, int, int, int]:
    """BNO055 の校正ステータス（sys / gyro / accel / mag、各 2 bit）を分解する。

    `calib_status` は `/esp32/imu_calib_status`（std_msgs/UInt8）の値そのもの。
    bit 配分: [1:0]=mag / [3:2]=accel / [5:4]=gyro / [7:6]=sys（BNO055 の
    CALIB_STAT レジスタ準拠）。
    """
    mag = calib_status & 0x03
    accel = (calib_status >> 2) & 0x03
    gyro = (calib_status >> 4) & 0x03
    sys = (calib_status >> 6) & 0x03
    return (sys, gyro, accel, mag)


# ── 項目 1: 物理非常停止ボタン ──────────────────────────────────────────────

def judge_estop(estop_alive: bool, saw_press: bool, saw_release: bool) -> CheckVerdict:
    """物理非常停止ボタンがシステムに正しく届いているか（maintenance.md §2.2）。

    - `estop_alive`: 点検中に `/safety/estop_hw` が途絶していないか（届いていれば真）
    - `saw_press`: 押下フェーズで pressed=True を観測できたか
    - `saw_release`: 解除フェーズで pressed=False を観測できたか

    押す・離すの両方を試す（片方だけでは断線・短絡を区別できない。§2.2）。
    """
    if not estop_alive:
        return NG("no_data")           # ボタン状態自体が届いていない（GPIO・配線）
    if not saw_press:
        return NG("no_press")          # 押下が検出できない（導通・ボタン・バイパス）
    if not saw_release:
        return NG("stuck_release")     # 解除が検出できない（短絡・固着）
    return OK()


# ── 項目 2: モーター・エンコーダ ────────────────────────────────────────────

def judge_motor(cmd_l: float, meas_l: float, cmd_r: float, meas_r: float,
                p: CheckParams) -> CheckVerdict:
    """単一サンプルの符号一致と追従率（maintenance.md §2.3・`def judge_motor`）。

    左右それぞれ:
      - 指令がデッドバンド未満の間は判定しない
      - 符号が不一致（`cmd * meas <= 0`）なら NG（左右入れ替え／極性逆／動かない）
      - |実測| が |指令| × motor_follow_min_ratio 未満なら NG（片輪だけ追従しない）
    """
    for c, m, side in ((cmd_l, meas_l, "L"), (cmd_r, meas_r, "R")):
        if abs(c) < p.motor_deadband_mps:
            continue
        if c * m <= 0:
            return NG(f"sign_mismatch_{side}")
        if abs(m) < abs(c) * p.motor_follow_min_ratio:
            return NG(f"no_follow_{side}")
    return OK()


def judge_motor_samples(samples: Sequence[tuple[float, float, float, float]],
                        p: CheckParams) -> CheckVerdict:
    """押下期間に集めたサンプルの集合から、モーター項目を判定する。

    `samples` は `(cmd_l, meas_l, cmd_r, meas_r)` の列。1 回の押下中に複数
    サンプルが届くので、以下の要領で 1 個の verdict にまとめる:
      - サンプルが 1 つも無い（指令すら通らなかった）→ NG("no_samples")
      - 指令（`/esp32/wheel_cmd_speed`＝ESP32 へ実際に届いた値）が全サンプルで
        デッドバンド未満 → NG("no_command")。安全装置（obstacle_limiter 等）が
        指令を 0 にしていて車輪へ届いていない。全行を「判定しない」で素通しすると
        何も試していないのに OK になる（2026-10-04 に発見。LiDAR 無しで /cmd_vel が
        0 のまま MOTOR が OK になった）
      - いずれかのサンプルで符号不一致 → NG（左右入れ替え等の構造的なエラー）
      - 追従率は「最も良く動いた瞬間」（左右実測の絶対値和が最大のサンプル）で
        判定する。立ち上がり等の一時的な低実測で誤 NG しないため。
    """
    if not samples:
        return NG("no_samples")
    if all(abs(cl) < p.motor_deadband_mps and abs(cr) < p.motor_deadband_mps
           for cl, _, cr, _ in samples):
        return NG("no_command")
    # 符号の突き合わせ（遅れを許す）。実機の機体は指令に対し実測が数百 ms 遅れて
    # 追従する。押下直後は「指令は出たが実測はまだ 0（または前の押下の残り）」なので、
    # `cmd * meas <= 0` を全サンプルに当てると正常な機体が毎回 sign_mismatch になる
    # （2026-10-10 T-8 実機）。そこで:
    #   - 「逆符号」と見なすのは、実測がデッドバンド以上の大きさで指令と逆向きに
    #     動いたサンプルだけ（0 付近の揺れは符号違いと見ない）
    #   - さらに、その輪が一度も指令の向きへ動き出していない間（立ち上がりの遅れ・
    #     前の押下の残り）の逆符号は捨てる。極性が逆の輪は最初から最後まで逆に動く
    #     ので、追従後の逆符号か、最良サンプルの符号で必ず捕まる。
    # 追従率は従来どおり最良サンプルだけで見る（立ち上がりの低実測で誤 NG しない）。
    followed = {"L": False, "R": False}
    for cmd_l, meas_l, cmd_r, meas_r in samples:
        for c, m, side in ((cmd_l, meas_l, "L"), (cmd_r, meas_r, "R")):
            if abs(c) < p.motor_deadband_mps:
                continue
            if c * m > 0 and abs(m) >= p.motor_deadband_mps:
                followed[side] = True
            elif c * m < 0 and abs(m) >= p.motor_deadband_mps and followed[side]:
                return NG(f"sign_mismatch_{side}")
    peak = max(samples, key=lambda s: abs(s[1]) + abs(s[3]))
    return judge_motor(peak[0], peak[1], peak[2], peak[3], p)


# ── 項目 3: IMU ─────────────────────────────────────────────────────────────

def judge_imu(calib_status: int, gyro_bias_rad_s: float, alive: bool,
              p: CheckParams) -> CheckVerdict:
    """IMU データの生死・バイアス・校正状態（maintenance.md §2.4・`def judge_imu`）。

    合否に使うのは **ジャイロの校正状態と静止時バイアスだけ**（Spec-checks.md
    §2.4・2026-11-10 T-11）。BNO055 の sys/accel/mag はこの機体では 3 にならず
    （実機は mag 2・sys 0）、全軸を要求すると毎回「要確認」になっていた。
    sys/accel/mag は画面で状態を見せるため basis に載せるが、`ok` は常に True
    （表示だけ。web_ui は `ok: false` の行だけ赤くするため）。

    未校正（gyro < 3）は WARN（画面が人に校正を促す。故障扱いにはしない）。
    """
    sys_, gyro, accel, mag = unpack_calib(calib_status)
    basis = []
    if not alive:
        basis.append(basis_item("imu_alive", 0, 1, "", "ge"))
    basis.append(basis_item("imu_bias", gyro_bias_rad_s, p.imu_bias_max_rad_s,
                            "rad/s", "le",
                            ok=abs(gyro_bias_rad_s) <= p.imu_bias_max_rad_s))
    basis.append(basis_item("calib_gyro", gyro, 3, "", "ge"))
    for key, val in (("calib_sys", sys_), ("calib_accel", accel), ("calib_mag", mag)):
        basis.append(basis_item(key, val, 3, "", "ge", ok=True))
    if not alive:
        return NG("no_data", basis)
    if abs(gyro_bias_rad_s) > p.imu_bias_max_rad_s:
        return NG("bias_too_large", basis)
    if gyro < 3:
        return WARN("needs_calibration", basis)
    return OK(basis)


def judge_gyro_unit(max_wz_rad_s: float | None, p: CheckParams) -> CheckVerdict:
    """ジャイロの単位取り違え（dps のまま）を検知する（maintenance.md §2.4 注）。

    esp32_bridge の `|wz| > 10` 警告（`_IMU_WZ_IMPLAUSIBLE_RAD_S`）と同じ判定を
    始業点検でも行う。この機体の最大ヨーレートは 1 rad/s 程度なので、静止観測
    窓（opcheck_imu_window_s）内の |wz| 最大値が `imu_wz_implausible_rad_s` を
    超えたら、ファームが 2026-08-06 修正前の dps 送信のままの可能性が高い。

    `max_wz_rad_s` が None（窓内サンプル無し）なら WARN（生死は judge_imu が判定）。
    """
    if max_wz_rad_s is None:
        return WARN("no_samples", [basis_item(
            "imu_max_wz", None, p.imu_wz_implausible_rad_s, "rad/s", "le", ok=False)])
    basis = [basis_item("imu_max_wz", abs(max_wz_rad_s), p.imu_wz_implausible_rad_s,
                        "rad/s", "le")]
    if abs(max_wz_rad_s) > p.imu_wz_implausible_rad_s:
        return NG("wz_implausible", basis)
    return OK(basis)


# ── 項目 4: LiDAR ───────────────────────────────────────────────────────────

def pairs_from_flat(flat: Sequence[float]) -> list[tuple[float, float]]:
    """registry の `blind_angle_ranges`（deg の平坦配列 `[a0,a1,a2,a3, ...]`）を
    (start, end) のペア列へ変換する。奇数個は末尾を無視する。"""
    pairs: list[tuple[float, float]] = []
    step = 2
    for i in range(0, len(flat) - 1, step):
        pairs.append((float(flat[i]), float(flat[i + 1])))
    return pairs


def scan_coverage_gap_deg(ranges: Sequence[float], angle_increment_deg: float) -> float:
    """全周のうち、無効（∞ / NaN / 0 / 負）なビームが連続する最大幅（度）。

    LiDAR が「届かない」角度帯を検出する（`/scan` の欠損）。先頭末尾の巡回
    連結も考慮する。死角（アルミパイプ等）は近距離**有効値**として写るため
    ここでは検出されない（死角は `estimate_blind_sectors` と
    `opcheck_blind_tolerance_deg` の比較で扱う）。
    """
    n = len(ranges)
    if n == 0 or angle_increment_deg <= 0.0:
        return 360.0
    valid = [math.isfinite(r) and r > 0.0 for r in ranges]
    if all(valid):
        return 0.0
    k = next(i for i, v in enumerate(valid) if not v)  # 無効の場所から回転
    rot = valid[k:] + valid[:k]
    # rot を 2 連結して 0..360 をまたぐ欠損（末尾→先頭）を 1 本の連続として数える。
    # 全周欠損は worst がビーム数 n に達するので、そこで 360.0 と確定する。
    worst = 0
    run = 0
    for v in rot + rot:
        if not v:
            run += 1
            if run > worst:
                worst = run
        else:
            run = 0
    if worst >= n:
        return 360.0
    return min(worst * angle_increment_deg, 360.0)


def _bridge_near_gaps(near: Sequence[bool], angle_increment_deg: float,
                      bridge_deg: float) -> list[bool]:
    """近距離ビームの小さな穴（無効値になったビーム）を埋める。

    円周上で隣り合う近距離ビームの間の欠けが `bridge_deg` 以下なら、
    その間を近距離扱いにする（＝無効ビーム 1〜数本の穴を閉じる）。
    """
    n = len(near)
    if n == 0 or angle_increment_deg <= 0.0 or bridge_deg <= 0.0:
        return list(near)
    near_idx = [i for i, v in enumerate(near) if v]
    if not near_idx or len(near_idx) == n:
        return list(near)
    out = list(near)
    for k, a in enumerate(near_idx):
        b = near_idx[(k + 1) % len(near_idx)]
        missing = (b - a - 1) % n
        if 0 < missing and missing * angle_increment_deg <= bridge_deg + 1e-9:
            for d in range(1, missing + 1):
                out[(a + d) % n] = True
    return out


def estimate_blind_sectors(ranges: Sequence[float], angle_increment_deg: float,
                           near_m: float = BLIND_NEAR_M,
                           min_run_deg: float = BLIND_MIN_RUN_DEG,
                           bridge_deg: float = 0.0) -> list[tuple[float, float]]:
    """恒常的に近距離（0 < r < near_m）を返す連続角度帯を推定する。

    `scripts/measure_blind_sectors.py`（NEAR_M / MARGIN）と同じ思想のスナップ
    ショット近似。`/scan` 1 フレームから近距離連続帯を列挙し、幅が
    `min_run_deg` 未満の帯はノイズとして捨てる。`bridge_deg` を指定すると、
    その幅以下の穴（近距離で無効になったビーム）を埋めてから幅を見る。

    戻り値: `(start_deg, end_deg)` のリスト。0..360 をまたぐ帯は 2 つに分割して
    返す。死角なしは `[]`、全周死角は `[(0.0, 360.0)]`。
    """
    n = len(ranges)
    if n == 0 or angle_increment_deg <= 0.0:
        return []
    near = [0.0 < r < near_m for r in ranges]
    if not any(near):
        return []
    if all(near):
        return [(0.0, 360.0)]
    near = _bridge_near_gaps(near, angle_increment_deg, bridge_deg)
    k = next(i for i, v in enumerate(near) if not v)  # False の場所から回転
    rot = near[k:] + near[:k]
    sectors: list[tuple[float, float]] = []
    i = 0
    while i < n:
        if not rot[i]:
            i += 1
            continue
        j = i
        while j < n and rot[j]:
            j += 1
        width = (j - i) * angle_increment_deg
        if width + 1e-9 >= min_run_deg:
            start = (((k + i) % n) * angle_increment_deg) % 360.0
            if (k + i) < n and (k + j - 1) >= n:
                # 帯が配列末尾→先頭（角度 0）をまたぐ。0 またぎ部分は lead 本が
                # 末尾側、残りが先頭側なので 2 つに分割して返す（設定
                # blind_angle_ranges の (start, end) 書式に合わせる）。
                lead_count = n - (k + i)
                end = start + lead_count * angle_increment_deg
                sectors.append((start, min(end, 360.0)))
                rest = width - lead_count * angle_increment_deg
                sectors.append((0.0, max(rest, 0.0)))
            else:
                end = start + width
                sectors.append((start, min(end, 360.0)))
        i = j
    return sectors


def merge_seam_split(
        bands: Sequence[tuple[float, float]],
        angle_min_deg: float) -> list[tuple[float, float]]:
    """シフト後の帯のうち、継ぎ目（`angle_min`）で接するペアを 1 本に戻す。

    `estimate_blind_sectors` は添字 0（＝ `angle_min`）をまたぐ帯を 2 つに
    割る。シフト後はその割れ目が `angle_min` 上の人工的な境界として残り、
    `blind_offset_deg`（境界点集合の比較）に混ざって誤 NG を出す。割れ目で
    接するペアだけを結合し直す（推定が返す極大ラン同士は 1 ビーム以上の隙間
    があるため、mod 360 で接するのは継ぎ目割れのペアだけ）。
    """
    out = [(float(s), float(e)) for s, e in bands]
    if len(out) < 2:
        return out
    eps = 1e-9
    seam = angle_min_deg % 360.0
    merged = True
    while merged:
        merged = False
        for i in range(len(out)):
            for j in range(len(out)):
                if i == j:
                    continue
                s1, e1 = out[i]
                s2, e2 = out[j]
                # i の終端と j の始端がどちらも継ぎ目上 → 継ぎ目割れのペア
                if min((e1 - seam) % 360.0, (seam - e1) % 360.0) <= eps \
                        and min((s2 - seam) % 360.0, (seam - s2) % 360.0) <= eps:
                    w = (e1 - s1) + (e2 - s2)
                    new = (s1, s1 + w)
                    # i, j を除き new を足す（順序は比較に使わない）
                    out = [b for k, b in enumerate(out) if k not in (i, j)]
                    out.append(new)
                    merged = True
                    break
            if merged:
                break
    return out


def blind_offset_deg(estimated: Sequence[tuple[float, float]],
                     configured_flat: Sequence[float]) -> float | None:
    """推定した写り込み帯のうち、設定済み `blind_angle_ranges` の外に残る幅（最大、度）。

    2026-11-10 T-14: 以前は「境界点ごとに相手側の最近傍境界までの距離の最大」を
    見ていたため、写らなかった死角の境界が遠い別の境界まで測られて 80〜171° の
    誤 NG になった。いまは**写り込みがマスクの外へはみ出している角度**だけを見る
    （校正 BLIND の検証 `blind_core.verify_blind` と同じ考え方）。設定の外に
    近距離帯が無ければ 0。どちらかが空（設定なし・写り込みを観測できず）なら
    None（比較不能。NG にはしない）。
    """
    configured = pairs_from_flat(configured_flat)
    if not estimated or not configured:
        return None
    return residual_offset_deg(estimated, configured)


def judge_lidar(alive: bool, period_s: float | None, frames: Sequence[Sequence[float]],
                angle_increment_deg: float, configured_ranges: Sequence[float],
                p: CheckParams, *, angle_min_deg: float, near_m: float) -> CheckVerdict:
    """LiDAR の死活・周期・カバレッジ・死角マスクのズレ（maintenance.md §2.5）。

    順に: データが届いているか → 周期が `scan_stale_ms` 以内か → 全周に欠損が
    無いか → 推定した写り込み帯が設定 `blind_angle_ranges` の外へ
    `opcheck_blind_tolerance_deg` 以上はみ出していないか。

    `frames` は判定に使う `/scan` の `ranges` 列（複数フレーム）。写り込みは
    1 フレームでは数本しか写らないことがあるため、`BLIND_NEAR_MIN_FRAMES` 回
    以上写ったビームをまとめて推定する（2026-11-10 T-14。写らなかった死角だけ
    では NG にしない）。カバレッジと周期は最新フレームで見る。

    `angle_min_deg`（必須キーワード。`LaserScan.angle_min` の度数。既定値を
    付けると呼び忘れが黙って通るため付けない）: `estimate_blind_sectors` は
    添字 × 刻み＝0..360° で帯を返すが、`configured_ranges`（registry の
    `blind_angle_ranges`）は laser_link 基準の実角度なので、比べる前に
    `angle_min` 起点へ直す（校正 BLIND の `shift_bands` と同じ考え方）。
    継ぎ目（添字 0）で割れた帯は 1 本に戻してから比べる。

    `near_m`（必須キーワード。写り込みとみなす近距離の上限。`opcheck_blind_near_m`）:
    死角の写り込みとみなすのは LiDAR 中心からこの距離までの点だけ（§2.4 #30）。
    """
    if not alive:
        return NG("no_data", [basis_item("scan_alive", 0, 1, "", "ge")])
    ranges = frames[-1] if frames else []
    gap = scan_coverage_gap_deg(ranges, angle_increment_deg)
    persistent = persistent_near_ranges(
        frames, near_m, min_frames=BLIND_NEAR_MIN_FRAMES)
    estimated = estimate_blind_sectors(
        persistent, angle_increment_deg, near_m=near_m,
        min_run_deg=BLIND_MIN_RUN_DEG, bridge_deg=BLIND_BRIDGE_DEG)
    estimated = merge_seam_split(shift_bands(estimated, angle_min_deg), angle_min_deg)
    offset = blind_offset_deg(estimated, configured_ranges)
    # 根拠は途中で NG が決まっても 3 件とも載せる（どの項目が基準を外れたかを
    # 画面で見比べられるように）。判定の順序は reason 側が担う。
    basis = [
        basis_item("coverage_gap_deg", gap, p.opcheck_scan_coverage_gap_deg, "deg", "lt"),
        basis_item("scan_period_s", period_s, p.scan_stale_ms / 1000.0, "s", "le"),
        basis_item("blind_offset_deg", offset, p.opcheck_blind_tolerance_deg, "deg", "le"),
    ]
    if period_s is not None and period_s > (p.scan_stale_ms / 1000.0):
        return NG("scan_stale", basis)
    if gap >= p.opcheck_scan_coverage_gap_deg:
        return NG("coverage_gap", basis)
    if offset is not None and offset > p.opcheck_blind_tolerance_deg:
        return NG("blind_mismatch", basis)
    return OK(basis)
