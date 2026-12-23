"""ラズパイの DDS プロファイル（scripts/rpi_fastdds_peers.xml）の試験（ROS 不要）。

initialPeersList を書くと既定のマルチキャストの名乗り先が置き換わる。マルチキャストが
抜けると、ラズパイは 192.168.5.50 以外の PC へ自分から名乗らない（Issue #29・
Spec-safety §6.4「どの PC からでも制御する」）。
"""
import xml.etree.ElementTree as ET
from pathlib import Path

PROFILE = Path(__file__).resolve().parents[3] / "scripts" / "rpi_fastdds_peers.xml"
NS = {"f": "http://www.eprosima.com/XMLSchemas/fastRTPS_Profiles"}


def addresses(path: str) -> list:
    root = ET.parse(PROFILE).getroot()
    return [e.text.strip() for e in root.findall(path, NS)]


def test_initial_peers_have_multicast_and_fixed_pc():
    peers = addresses(
        "f:participant/f:rtps/f:builtin/f:initialPeersList/f:locator/f:udpv4/f:address")
    assert "239.255.0.1" in peers
    assert "192.168.5.50" in peers


def test_interface_white_list_is_wireless_only():
    white = addresses(
        "f:transport_descriptors/f:transport_descriptor/f:interfaceWhiteList/f:address")
    assert white == ["192.168.5.1"]
