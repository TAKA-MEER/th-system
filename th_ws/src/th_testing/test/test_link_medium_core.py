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

from th_state.link_medium_core import (best_route_iface, iface_is_up, pc_link_from,
                                       read_pc_link, wireless_ifaces)

HEADER = "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n"


def _route(iface, dest_hex, mask_hex, metric="0000", flags="0003"):
    return f"{iface}\t{dest_hex}\t00000000\t{flags}\t0\t0\t{metric}\t{mask_hex}\t0\t0\t0\n"


# 192.168.5.0/24 は dest 0005A8C0・mask 00FFFFFF（/proc/net/route の逆順表記）
SUBNET = _route("br0", "0005A8C0", "00FFFFFF")
DEFAULT = _route("wlan0", "00000000", "00000000", metric="0258")


def _up(*names):
    return lambda i: i in names


def test_subnet_route_wired():
    text = HEADER + SUBNET
    assert best_route_iface(text, "192.168.5.1") == "br0"
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}, _up("br0")) == {
        "medium": "wired", "iface": "br0", "up": True}


def test_subnet_route_wireless():
    text = HEADER + _route("wlan0", "0005A8C0", "00FFFFFF")
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}, _up("wlan0")) == {
        "medium": "wireless", "iface": "wlan0", "up": True}


def test_route_but_iface_down_is_false():
    text = HEADER + SUBNET
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}, _up()) == {
        "medium": None, "iface": None, "up": False}


def test_header_only_route_table_is_false():
    assert pc_link_from(HEADER, "192.168.5.1", {"wlan0"}, _up("wlan0")) == {
        "medium": None, "iface": None, "up": False}


def test_default_route_only_is_false_and_medium_null():
    # インターネット用の既定の経路（別の無線）はラズパイへの経路に数えない（#36）
    text = HEADER + DEFAULT
    assert best_route_iface(text, "192.168.5.1") is None
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}, _up("wlan0")) == {
        "medium": None, "iface": None, "up": False}


def test_other_subnet_route_is_false():
    # 10.42.0.0/24（有線の退路）はラズパイの 192.168.5.1 への経路ではない
    text = HEADER + _route("eth0", "00002A0A", "00FFFFFF") + DEFAULT
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}, _up("eth0", "wlan0")) == {
        "medium": None, "iface": None, "up": False}


def test_longer_match_on_other_iface_wins():
    text = HEADER + DEFAULT + SUBNET
    assert best_route_iface(text, "192.168.5.1") == "br0"
    text2 = HEADER + SUBNET + DEFAULT
    assert best_route_iface(text2, "192.168.5.1") == "br0"


def test_default_does_not_hide_down_subnet():
    # /24（br0）が down のとき、既定の経路（wlan0 が up）に逃げて up にしない
    text = HEADER + DEFAULT + SUBNET
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}, _up("wlan0")) == {
        "medium": None, "iface": None, "up": False}


def test_second_route_up_when_best_down():
    other = _route("eth1", "0005A8C0", "00FFFFFF", metric="0064")
    text = HEADER + SUBNET + other
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}, _up("eth1")) == {
        "medium": "wired", "iface": "eth1", "up": True}


def test_iface_state_unreadable_is_null_up():
    # 口の状態を読む手段が無い・読めないときは up を言わない（null）
    text = HEADER + SUBNET
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}) == {
        "medium": "wired", "iface": "br0", "up": None}
    assert pc_link_from(text, "192.168.5.1", {"wlan0"}, lambda i: None) == {
        "medium": "wired", "iface": "br0", "up": None}


def test_unreadable_text_is_null():
    for bad in (None, ""):
        assert pc_link_from(bad, "192.168.5.1", {"wlan0"}, _up("br0")) == {
            "medium": None, "iface": None, "up": None}
    # 見出しの後が壊れた行だけ → 読めた上で経路が無い
    assert pc_link_from(HEADER + "garbage\n", "192.168.5.1", {"wlan0"}, _up("br0"))["up"] is False


def test_down_route_ignored():
    text = HEADER + _route("br0", "0005A8C0", "00FFFFFF", flags="0000") + DEFAULT
    assert best_route_iface(text, "192.168.5.1") is None


def test_wireless_ifaces_from_fake_sysfs(tmp_path):
    (tmp_path / "wlan0" / "wireless").mkdir(parents=True)
    (tmp_path / "wlp2s0").mkdir()
    os.symlink("/nowhere/phy0", str(tmp_path / "wlp2s0" / "phy80211"))
    (tmp_path / "br0").mkdir()
    (tmp_path / "eth0").mkdir()
    assert wireless_ifaces(str(tmp_path)) == {"wlan0", "wlp2s0"}
    assert wireless_ifaces(str(tmp_path / "missing")) == set()


def _iface(tmp_path, name, operstate, carrier=None):
    d = tmp_path / name
    d.mkdir(parents=True, exist_ok=True)
    if operstate is not None:
        (d / "operstate").write_text(operstate + "\n")
    if carrier is not None:
        (d / "carrier").write_text(carrier + "\n")


def test_iface_is_up_operstate(tmp_path):
    _iface(tmp_path, "a", "up")
    _iface(tmp_path, "b", "down")
    _iface(tmp_path, "c", "lowerlayerdown")
    _iface(tmp_path, "d", "unknown", "1")
    _iface(tmp_path, "e", "unknown", "0")
    _iface(tmp_path, "f", "unknown")  # carrier が読めない
    _iface(tmp_path, "g", None)       # operstate が無い
    _iface(tmp_path, "h", "weird")
    got = {n: iface_is_up(str(tmp_path), n) for n in "abcdefgh"}
    assert got == {"a": True, "b": False, "c": False, "d": True, "e": False,
                   "f": None, "g": None, "h": None}
    assert iface_is_up(str(tmp_path / "missing"), "a") is None


def _write_route(tmp_path, iface):
    p = tmp_path / "route"
    p.write_text(HEADER + _route(iface, "0005A8C0", "00FFFFFF"))
    return str(p)


def test_read_pc_link_wired_up_and_down(tmp_path):
    sysfs = tmp_path / "sys"
    _iface(sysfs, "br0", "up")
    route = _write_route(tmp_path, "br0")
    assert read_pc_link(route, str(sysfs), "192.168.5.1") == {
        "medium": "wired", "iface": "br0", "up": True}
    (sysfs / "br0" / "operstate").write_text("down\n")
    assert read_pc_link(route, str(sysfs), "192.168.5.1") == {
        "medium": None, "iface": None, "up": False}


def test_read_pc_link_bridge_unknown_with_carrier_is_up(tmp_path):
    sysfs = tmp_path / "sys"
    _iface(sysfs, "br0", "unknown", "1")
    assert read_pc_link(_write_route(tmp_path, "br0"), str(sysfs), "192.168.5.1")["up"] is True


def test_read_pc_link_wireless_up(tmp_path):
    sysfs = tmp_path / "sys"
    _iface(sysfs, "wlan0", "up")
    (sysfs / "wlan0" / "wireless").mkdir()
    assert read_pc_link(_write_route(tmp_path, "wlan0"), str(sysfs), "192.168.5.1") == {
        "medium": "wireless", "iface": "wlan0", "up": True}


def test_read_pc_link_wired_retreat_only_default_wireless_is_false(tmp_path):
    # 有線の退路（10.42.0.0/24 の eth0）と既定の経路（無線）だけ: ラズパイ 192.168.5.1 へは届かない
    sysfs = tmp_path / "sys"
    _iface(sysfs, "eth0", "up")
    _iface(sysfs, "wlo1", "up")
    (sysfs / "wlo1" / "wireless").mkdir()
    p = tmp_path / "route"
    p.write_text(HEADER + _route("eth0", "00002A0A", "00FFFFFF") + _route("wlo1", "00000000", "00000000"))
    assert read_pc_link(str(p), str(sysfs), "192.168.5.1") == {
        "medium": None, "iface": None, "up": False}


def test_read_pc_link_missing_file_is_null(tmp_path):
    assert read_pc_link(str(tmp_path / "nope"), str(tmp_path), "192.168.5.1") == {
        "medium": None, "iface": None, "up": None}


def test_read_pc_link_sim_up_is_always_null(tmp_path):
    # sim（Docker のブリッジ）では 192.168.5.x への経路が無くても、口が落ちていても up は null
    sysfs = tmp_path / "sys"
    _iface(sysfs, "eth0", "up")
    p = tmp_path / "route"
    p.write_text(HEADER + _route("eth0", "000011AC", "0000FFFF") + _route("eth0", "00000000", "00000000"))
    assert read_pc_link(str(p), str(sysfs), "192.168.5.1", sim=True) == {
        "medium": None, "iface": None, "up": None}
    assert read_pc_link(str(p), str(sysfs), "192.168.5.1", sim=False)["up"] is False
    # 経路があり up でも、口が down でも sim では null。medium・iface は判定のまま
    _iface(sysfs, "br0", "up")
    route = _write_route(tmp_path, "br0")
    assert read_pc_link(route, str(sysfs), "192.168.5.1", sim=True) == {
        "medium": "wired", "iface": "br0", "up": None}
    (sysfs / "br0" / "operstate").write_text("down\n")
    assert read_pc_link(route, str(sysfs), "192.168.5.1", sim=True)["up"] is None
    assert read_pc_link(str(tmp_path / "nope"), str(sysfs), "192.168.5.1", sim=True)["up"] is None
