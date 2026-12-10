"""test_link_medium_core.py — link_medium_core の純粋試験（F-69）。

ホストの素の pytest で走る（ROS 不要・importorskip で飛ばさない）。
sys.path の都合で th_state パッケージを直接読む（既存の純コア試験と同じ流儀）。
"""
import os
import sys

import pytest

_REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))
_TH_STATE_SRC = os.path.join(_REPO, "th_ws", "src", "th_state")
if _TH_STATE_SRC not in sys.path:
    sys.path.insert(0, _TH_STATE_SRC)

from th_state.link_medium_core import (best_route_iface, pc_link_from,
                                       read_pc_link, wireless_ifaces)

HEADER = "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n"


def _route(iface, dest_hex, mask_hex, metric="0000", flags="0003"):
    return f"{iface}\t{dest_hex}\t00000000\t{flags}\t0\t0\t{metric}\t{mask_hex}\t0\t0\t0\n"


# 192.168.5.0/24 は dest 0005A8C0・mask 00FFFFFF（/proc/net/route の逆順表記）
SUBNET = _route("br0", "0005A8C0", "00FFFFFF")
DEFAULT = _route("wlan0", "00000000", "00000000", metric="0258")


def test_subnet_route_wired():
    text = HEADER + SUBNET
    assert best_route_iface(text, "192.168.5.1") == "br0"
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}) == {
        "medium": "wired", "iface": "br0"}


def test_subnet_route_wireless():
    text = HEADER + _route("wlan0", "0005A8C0", "00FFFFFF")
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}) == {
        "medium": "wireless", "iface": "wlan0"}


def test_no_route_is_null():
    assert pc_link_from(HEADER, "192.168.5.1", {"wlan0"}) == {
        "medium": None, "iface": None}


def test_default_route_only_matches_but_is_wireless():
    # /24 の経路が無く default だけのときも最長一致で default が選ばれる
    text = HEADER + DEFAULT
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}) == {
        "medium": "wireless", "iface": "wlan0"}


def test_longer_match_on_other_iface_wins():
    # default(wlan0) より /24(br0) のほうが長く、iface が別でもそちらが選ばれる
    text = HEADER + DEFAULT + SUBNET
    assert best_route_iface(text, "192.168.5.1") == "br0"
    # 行の順序を替えても同じ（最長一致で決まる）
    text2 = HEADER + SUBNET + DEFAULT
    assert best_route_iface(text2, "192.168.5.1") == "br0"


def test_unreadable_text_is_null():
    for bad in (None, "", "not a route file\n", HEADER + "garbage\n"):
        assert pc_link_from(bad, "192.168.5.1", {"wlan0"}) == {
            "medium": None, "iface": None}


def test_down_route_ignored():
    text = HEADER + _route("br0", "0005A8C0", "00FFFFFF", flags="0000") + DEFAULT
    assert best_route_iface(text, "192.168.5.1") == "wlan0"


def test_wireless_ifaces_from_fake_sysfs(tmp_path):
    (tmp_path / "wlan0" / "wireless").mkdir(parents=True)
    (tmp_path / "wlp2s0").mkdir()
    os.symlink("/nowhere/phy0", str(tmp_path / "wlp2s0" / "phy80211"))
    (tmp_path / "br0").mkdir()
    (tmp_path / "eth0").mkdir()
    assert wireless_ifaces(str(tmp_path)) == {"wlan0", "wlp2s0"}
    assert wireless_ifaces(str(tmp_path / "missing")) == set()


def test_read_pc_link_missing_file_is_null(tmp_path):
    assert read_pc_link(str(tmp_path / "nope"), str(tmp_path), "192.168.5.1") == {
        "medium": None, "iface": None}
