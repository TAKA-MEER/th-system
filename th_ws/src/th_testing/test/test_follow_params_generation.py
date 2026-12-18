"""
test_follow_params_generation.py — follow_runner の生成 yaml と
tracker_lost_grace_ms（TBD_MEASURE・blocking_from_stage: 5）の扱い
（WP-TRANSIT-03 C）。

registry.yaml の行が stage:=4 の生成で follow_runner.yaml に載ること、
および blocking placeholder である tracker_lost_grace_ms が
stage 4 以下では起動を止めず（A8 armed にならない）、値も段も
変えていないことを縛る。ROS2 なしで実行可能。
"""
import os
import sys

import yaml

_SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
for _p in (os.path.join(_SRC, "th_bringup", "launch"),
           os.path.join(_SRC, "th_params")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import params_generation as pg  # noqa: E402

REGISTRY_YAML = os.path.join(_SRC, "th_params", "config", "registry.yaml")

NEW_ROWS = {
    'follow_cruise_mps': 0.45, 'follow_lookahead_m': 0.6,
    'follow_stop_from_front_m': 1.0, 'follow_slow_from_front_m': 1.5,
    'follow_band_margin_m': 0.1, 'follow_avoid_clearance_m': 0.05,
    'follow_band_step_m': 0.02, 'follow_linear_accel_mps2': 0.5,
    'follow_yaw_rate_rps': 0.9, 'follow_angular_accel_rps2': 1.5,
    'follow_yaw_gain': 2.0, 'follow_face_tolerance_rad': 0.1,
    'follow_resume_band_m': 0.3, 'follow_trail_sample_interval_m': 0.05,
    'follow_target_stale_ms': 1500, 'follow_control_period_ms': 50,
    'follow_record_stale_ms': 1500,
}
SHARED_ROWS = ('scan_stale_ms', 'state_stale_ms', 'obstacle_cone_half_width_rad',
               'obstacle_min_points', 'odom_stale_ms')


def _generate(tmp_path, stage):
    out_dir = os.path.join(str(tmp_path), "generated")
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(
        [os.path.join(_SRC, "th_params")] + sys.path)
    pg.run_generation(
        stage=stage, sim=False, nodes=list(pg.REGISTRY_NODES),
        out_dir=out_dir, registry_path=REGISTRY_YAML, env=env,
        calib_dir=os.path.join(str(tmp_path), "no_calib"),
        overrides_path=os.path.join(str(tmp_path), "no_overrides.yaml"))
    with open(os.path.join(out_dir, "follow_runner.yaml")) as f:
        return yaml.safe_load(f)["follow_runner"]["ros__parameters"]


def test_follow_runner_registered_for_generation():
    assert "follow_runner" in pg.REGISTRY_NODES


def test_stage4_generation_succeeds_and_carries_new_rows(tmp_path):
    """stage:=4 でも生成が止まらず、新規行と共用行が載る（値も段も変えない）。"""
    params = _generate(tmp_path, stage=4)
    for name, value in NEW_ROWS.items():
        assert params.get(name) == value, name
    for name in SHARED_ROWS:
        assert name in params, name
    # tracker_lost_grace_ms は placeholder のため生成物に載らない（null 除去）。
    assert "tracker_lost_grace_ms" not in params


def test_follow_runner_geometry_reaches_generated_yaml(tmp_path):
    params = _generate(tmp_path, stage=4)
    assert params['body_half_length_m'] == 0.275
    assert params['body_length_m'] == 0.55
    assert params['body_width_m'] == 0.55
    assert 'follow_decel_mps2' not in params


def test_tracker_lost_grace_row_unchanged():
    with open(REGISTRY_YAML) as f:
        rows = yaml.safe_load(f)
    row = next(r for r in rows if r.get("name") == "tracker_lost_grace_ms")
    assert row["value"] == "TBD_MEASURE"
    assert row["blocking_from_stage"] == 5
    assert "follow_runner" in row["consumers"]


def test_stage5_generation_is_blocked_by_placeholder(tmp_path):
    """stage:=5 では blocking placeholder が起動を止める（段が効いている証拠）。"""
    try:
        _generate(tmp_path, stage=5)
    except pg.GenerationError:
        return
    raise AssertionError("stage=5 では tracker_lost_grace_ms で生成が止まるはず")
