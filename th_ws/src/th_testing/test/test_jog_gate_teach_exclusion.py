"""test_jog_gate_teach_exclusion.py — 遷移表と jog_gate 除外表の突き合わせ（#45）

状態機械は TEACH_* の FINISH/SAVING/SAVING_EXIT/SAVED で ``ui.jog.hold`` を
拒否する（T-TEACH-05J/-05M/-11/-16。SM-3.1.2-017/-018/-154）が、速度指令は
``/cmd_vel_manual_raw`` → ``jog_gate`` → ``/cmd_vel_manual`` と別経路で流れる。
#45 の修正で ``jog_gate_core.cpp`` の ``jog_passes()`` 除外表にも同じ組が入った。

この試験はホストの pytest で走る純粋な試験である。C++ の表は文字列では読まず
（ソース文字列検査にしない）、下の ``JOG_GATE_TEACH_EXCLUSION`` を試験側の表として
書き、gtest ``JogGateCore.TeachExcludedStatesBlocked`` および
``jog_gate_core.cpp`` の除外表と**同じ組**であることをここで結ぶ。
遷移表側は transitions.yaml から機械的に展開するので、遷移表の拒否集合が
変わればここで赤くなる（表の片方だけがずれた場合の検出点）。
ROS2 不要。
"""

import yaml

import conftest

_CONFIG_DIR = conftest.th_state_config_dir()

# jog_gate の除外表のうち TEACH_* の組（試験側の写し）。
# jog_gate_core.cpp の jog_passes() 条件 3 および gtest
# TeachExcludedStatesBlocked が縛る組とまったく同じ 8 組である
# （2 モード × FINISH/SAVING/SAVING_EXIT/SAVED）。
JOG_GATE_TEACH_EXCLUSION = {
    (mode, state)
    for mode in ("TEACH_FOLLOW", "TEACH_MANUAL")
    for state in ("FINISH", "SAVING", "SAVING_EXIT", "SAVED")
}


def _as_list(value):
    return value if isinstance(value, list) else [value]


def _teach_jog_reject_pairs():
    """transitions.yaml で TEACH_* の ui.jog.hold を reject: true にしている組。"""
    with open(_CONFIG_DIR / "transitions.yaml", encoding="utf-8") as f:
        rows = yaml.safe_load(f)
    pairs = set()
    for row in rows:
        # D162: 記録の用意中の拒否（-03MX）は状態でなく
        # /system/state.record_preparing で塞ぐ（gtest RecordPreparingBlocked と
        # test_teach_lease_node.py が縛る）。状態の組の表には入れない。
        if not row.get("reject") or row.get("guard") == "teach_preparing":
            continue
        if "ui.jog.hold" not in _as_list(row.get("event")):
            continue
        for mode in _as_list(row.get("mode")):
            if isinstance(mode, str) and mode.startswith("TEACH_"):
                for state in _as_list(row.get("state")):
                    pairs.add((mode, state))
    return pairs


def test_teach_jog_reject_set_matches_jog_gate_exclusion_table():
    """遷移表の TEACH_* ジョグ拒否集合 = jog_gate 除外表（#45）。"""
    assert _teach_jog_reject_pairs() == JOG_GATE_TEACH_EXCLUSION


def test_non_teach_saved_is_not_in_teach_reject_set():
    """REPLAY/SAVED・PREP/SAVED は拒否集合に入っていない（塞がない側）。"""
    pairs = _teach_jog_reject_pairs()
    assert ("REPLAY", "SAVED") not in pairs
    assert ("PREP", "SAVED") not in pairs
    assert all(mode.startswith("TEACH_") for mode, _state in pairs)
