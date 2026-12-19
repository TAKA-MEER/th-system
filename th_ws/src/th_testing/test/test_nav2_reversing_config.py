"""Nav2 Humble の RPP では heading rotation 有効時に reverse は無効化する。"""
from pathlib import Path

import yaml


_CONFIG_DIR = Path(__file__).resolve().parents[2] / "th_bringup" / "config"


def test_nav2_sim_and_robot_both_rotate_without_reversing():
    for filename in ("nav2_params_sim.yaml", "nav2_params.yaml"):
        with (_CONFIG_DIR / filename).open(encoding="utf-8") as stream:
            config = yaml.safe_load(stream)
        follow_path = config["controller_server"]["ros__parameters"]["FollowPath"]
        assert follow_path["use_rotate_to_heading"] is True, filename
        assert follow_path["allow_reversing"] is False, filename
