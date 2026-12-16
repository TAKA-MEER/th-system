"""test_calib_core.py — 校正の計算・合否判定（純粋関数。ホストの素の pytest で走る）。

DetailedDesign-maintenance.md §7 の #4（sanity を通らない値で Step 3 へ進めない）・
#5（検証で許容範囲を超えたら適用前に戻る。判定部）・#8（A10）に対応する。
"""
import math
import os
import sys

import pytest

_MAINT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "th_maintenance"))
sys.path.insert(0, _MAINT)

from th_maintenance import calib_core as cc  # noqa: E402


def test_commanded_value_picks_by_item_and_rejects_missing():
    # #56: 案内の段の状態配信に載せる指令値。運動項目だけ値を返し、不正値は None。
    assert cc.commanded_value("LINEAR", 1.0, 180.0) == 1.0
    assert cc.commanded_value("ROTATION", 1.0, 180.0) == 180.0
    assert cc.commanded_value("BLIND", 1.0, 180.0) is None
    assert cc.commanded_value("IMU", 1.0, 180.0) is None
    assert cc.commanded_value("", 1.0, 180.0) is None
    assert cc.commanded_value("LINEAR", None, 180.0) is None
    assert cc.commanded_value("LINEAR", 0.0, 180.0) is None
    assert cc.commanded_value("ROTATION", 1.0, math.nan) is None
    assert cc.commanded_value("ROTATION", 1.0, "x") is None


def test_sanity_rejects_nan_inf_and_out_of_range():
    assert cc.sanity(1.0, 0.5, 2.0)
    assert not cc.sanity(math.nan, 0.5, 2.0)
    assert not cc.sanity(math.inf, 0.5, 2.0)
    assert not cc.sanity(0.0, 0.5, 2.0)
    assert not cc.sanity(10.0, 0.5, 2.0)


def test_corrected_wheel_radius_scale_short_run_shrinks_scale():
    # 1.0 m 走ったつもりが 0.98 m しか進んでいない → スケールを 0.98 倍
    assert cc.corrected_wheel_radius_scale(1.0, 1.0, 0.98) == pytest.approx(0.98)
    # 現在のスケールが 0.99 なら掛け合わせる
    assert cc.corrected_wheel_radius_scale(0.99, 2.0, 1.96) == pytest.approx(0.99 * 0.98)


def test_corrected_values_nan_on_invalid_input():
    assert math.isnan(cc.corrected_wheel_radius_scale(1.0, 0.0, 1.0))
    assert math.isnan(cc.corrected_wheel_radius_scale(1.0, 1.0, 0.0))
    assert math.isnan(cc.corrected_wheel_radius_scale(1.0, 1.0, -1.0))
    assert math.isnan(cc.corrected_wheel_base(0.39, 0.0, 180.0))
    assert math.isnan(cc.corrected_wheel_base(0.39, 180.0, math.nan))


def test_corrected_wheel_base_overrotation_shrinks_base():
    # 回りすぎた（実測 190 > 指令 180）→ base_param が過大。小さくする（設計書 §3.4 とは逆数）
    assert cc.corrected_wheel_base(0.39, 180.0, 190.0) == pytest.approx(0.39 * 180.0 / 190.0)


def test_wheel_base_correction_converges_in_physical_model():
    """物理モデルで補正の向きを固定する（設計書の式のままだと発散する）。

    オドメトリ角 = 弧長差 / base_param、実際の角 = 弧長差 / base_real。
    オドメトリ角が指令に達したら止まる → 実際の角 = 指令 × base_param / base_real。
    """
    base_real, base_param, cmd = 0.38, 0.39, 180.0
    for _ in range(3):
        measured = cmd * base_param / base_real
        base_param = cc.corrected_wheel_base(base_param, cmd, measured)
    assert base_param == pytest.approx(base_real, rel=1e-9)
    # 設計書の式（measured/commanded）を使うと遠ざかる
    base_param = 0.39
    measured = cmd * base_param / base_real
    wrong = base_param * measured / cmd
    assert abs(wrong - base_real) > abs(base_param - base_real)


def test_linear_scale_correction_converges_in_physical_model():
    """LINEAR も同様。止まった地点の実距離 = 指令 × k_true / k_param。"""
    k_true, k_param, cmd = 0.95, 1.0, 1.0
    for _ in range(3):
        measured = cmd * k_true / k_param
        k_param = cc.corrected_wheel_radius_scale(k_param, cmd, measured)
    assert k_param == pytest.approx(k_true, rel=1e-9)


def test_corrected_wheel_radius_matches_design_formula():
    assert cc.corrected_wheel_radius(0.05, 1.0, 0.9) == pytest.approx(0.045)


@pytest.mark.parametrize("scale,ok", [
    (1.0, True), (1.10, True), (0.90, True),           # 境界ちょうどは合格（丸め許容）
    (1.1001, False), (0.8999, False), (1.5, False),
    (0.0, False), (-1.0, False), (math.nan, False),
])
def test_a10_boundary(scale, ok):
    assert cc.a10_ok(scale, 0.10) is ok


def test_linear_preview_not_sane_when_a10_exceeded():
    # 比は sanity の範囲（0.85）だが A10 を超える → 適用しない
    new = cc.corrected_wheel_radius_scale(1.0, 1.0, 0.85)
    assert cc.ratio_sane(0.85, 1.0)
    assert not cc.linear_preview_sane(1.0, 0.85, new, 0.10)
    new_ok = cc.corrected_wheel_radius_scale(1.0, 1.0, 0.95)
    assert cc.linear_preview_sane(1.0, 0.95, new_ok, 0.10)


def test_linear_preview_not_sane_for_orders_of_magnitude():
    # cm と m の取り違え（100 と入れた）
    assert not cc.linear_preview_sane(1.0, 100.0, 100.0, 0.10)
    assert not cc.linear_preview_sane(1.0, 0.0, math.nan, 0.10)


def test_rotation_preview_sane():
    new = cc.corrected_wheel_base(0.39, 180.0, 190.0)
    assert cc.rotation_preview_sane(180.0, 190.0, new, 0.39)
    assert not cc.rotation_preview_sane(180.0, 18.0, cc.corrected_wheel_base(0.39, 180.0, 18.0), 0.39)
    assert not cc.rotation_preview_sane(180.0, math.nan, math.nan, 0.39)


def test_verify_linear_within_and_exceeding_tolerance():
    assert cc.verify_linear(1.0, 1.01, 0.02).ok
    v = cc.verify_linear(1.0, 1.05, 0.02)
    assert not v.ok and v.reason.startswith("error_exceeds_tolerance")


def test_verify_rotation_within_and_exceeding_tolerance():
    assert cc.verify_rotation(180.0, 181.5, 3.0).ok
    assert not cc.verify_rotation(180.0, 185.0, 3.0).ok


@pytest.mark.parametrize("tol", [None, math.nan, 0.0, -1.0])
def test_verify_fails_safe_when_tolerance_undefined(tol):
    """許容範囲が未確定（placeholder）なら合格にしない。"""
    assert cc.verify_linear(1.0, 1.0, tol) == cc.Verdict(False, "tolerance_undefined")
    assert cc.verify_rotation(180.0, 180.0, tol) == cc.Verdict(False, "tolerance_undefined")


def test_verify_rejects_invalid_measurement():
    assert not cc.verify_linear(1.0, 0.0, 0.02).ok
    assert not cc.verify_rotation(180.0, math.nan, 3.0).ok


def test_imu_all_calibrated_requires_all_four_at_3():
    assert cc.imu_all_calibrated(0xFF)
    assert not cc.imu_all_calibrated(0xFE)          # mag=2
    assert not cc.imu_all_calibrated(0xBF)          # sys=2
    assert not cc.imu_all_calibrated(0x00)


def test_calibrated_at_now_has_jst_offset():
    """コンテナが UTC でも「前回」が 9 時間ずれない（2026-11-10 T-11）。"""
    from datetime import datetime, timezone
    s = cc.calibrated_at_now()
    t = datetime.fromisoformat(s)
    assert t.utcoffset() is not None
    assert t.utcoffset().total_seconds() == 9 * 3600
    # 明示の UTC 時刻も日本時間へ直して記録する
    utc = datetime(2026, 11, 10, 8, 35, 55, tzinfo=timezone.utc)
    assert cc.calibrated_at_now(utc) == "2026-11-10T17:35:55+09:00"


class TestRotationIdealSeconds:
    def test_matches_numeric_integration(self):
        import math
        w, taper, mn = 0.77, math.radians(15.0), 0.15
        target = math.radians(180.0)
        r, t, dt = target, 0.0, 1e-4
        while r > 0:
            ww = max(mn, w * r / taper) if r < taper else w
            r -= ww * dt
            t += dt
        assert abs(cc.rotation_ideal_seconds(180.0, w, taper, mn) - t) < 0.02

    def test_capped_rate_is_far_slower_than_ideal(self):
        import math
        ideal = cc.rotation_ideal_seconds(180.0, 0.77, math.radians(15.0), 0.15)
        assert 4.0 < ideal < 5.0          # 実機の 6.8〜12.5 秒は 1.3 倍超 → 警告対象
        assert 6.8 > 1.3 * ideal

    def test_zero_inputs(self):
        assert cc.rotation_ideal_seconds(0.0, 0.5, 0.26, 0.15) == 0.0

    def test_field_values_positive_and_about_7s(self):
        # A-5（2026-11-10）の実値: 巡航 0.45・終端の下限 0.40（不感帯の上）。
        import math
        t = cc.rotation_ideal_seconds(180.0, 0.45, math.radians(15.0), 0.40)
        assert 6.5 < t < 7.5

    def test_min_at_or_above_cruise_stays_finite_and_positive(self):
        # 下限 >= 巡航ではテーパーが「減速」にならない。log(taper/r_knee) が 0 以下に
        # なって負の時間を返さないこと。指令 max(min_w, w*r/taper) の積分と一致する。
        import math
        w, taper = 0.45, math.radians(15.0)
        target = math.radians(180.0)
        for mn in (0.45, 0.60):
            t = cc.rotation_ideal_seconds(180.0, w, taper, mn)
            assert math.isfinite(t) and t > 0.0
            r, ref, dt = target, 0.0, 1e-4
            while r > 0:
                ww = max(mn, w * r / taper) if r < taper else w
                r -= ww * dt
                ref += dt
            assert abs(t - ref) < 0.05


def test_rotation_duration_log_does_not_warn_on_elapsed_time_ratio():
    """#25: 車輪の立ち上がりで所要時間は毎回目安を超える。時間の比での「絞られた疑い」の
    警告は出さない（絞られたかは _rotation_throttled の /cmd_vel の比較だけで判定する）。
    ノードは rclpy が要るのでホストではソースで縛る（実起動の試験は無い）。"""
    import os
    src = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..',
                       'th_maintenance', 'scripts', 'calib_runner.py')
    text = open(src, encoding='utf-8').read()
    start = text.index('def _log_run_duration')
    end = text.index('def _run_finished')
    body = text[start:end]
    assert '.warn' not in body
    assert '絞られた疑い' not in body
    assert '1.3 *' not in body
    assert '.info' in body
    # 判定の側は残っている
    assert '_rotation_throttled' in text and '_THROTTLE_REASON' in text
