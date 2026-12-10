"""link_medium_core.py — PC↔ラズパイの経路が有線か無線かの純粋コア（F-69）。

rclpy を import しない。`/proc/net/route` の本文と無線インターフェースの集合と
ラズパイの IP から、届く経路のインターフェースと medium を返す（最長一致）。

`/proc/net/route` の形式（カーネルが出す）:
    Iface Destination Gateway Flags RefCnt Use Metric Mask ...
    br0     0101A8C0  00000000  0001  0      0   0      00FFFFFF ...
Destination / Mask はホストバイト順を16進で並べたもの（先頭バイトが末尾の
オクテット）なので、逆順に戻して IP にする。Flags の bit0（RTF_UP）が立っている
経路だけが有効。
"""
import ipaddress
import os
from typing import Collection, Optional


def _hex_to_ip(hexstr: str) -> Optional[ipaddress.IPv4Address]:
    try:
        raw = bytes.fromhex(hexstr.strip())
    except (ValueError, AttributeError):
        return None
    if len(raw) != 4:
        return None
    return ipaddress.IPv4Address(raw[::-1])


def best_route_iface(route_text, target_ip: str) -> Optional[str]:
    """route_text（`/proc/net/route` の本文）から target_ip への最長一致経路の iface。

    経路が無い・読めない（None・壊れた行）場合は None。
    """
    if not route_text or not isinstance(route_text, str):
        return None
    try:
        target = ipaddress.IPv4Address(target_ip)
    except (ValueError, TypeError):
        return None
    best = None  # (prefixlen, -metric, iface)
    for line in route_text.splitlines()[1:]:  # 1行目は見出し
        cols = line.split()
        if len(cols) < 8:
            continue
        iface, dest_hex, _gw, flags_hex, _ref, _use, metric_hex, mask_hex = cols[:8]
        try:
            flags = int(flags_hex, 16)
            metric = int(metric_hex, 16)
        except ValueError:
            continue
        if not (flags & 0x1):  # RTF_UP
            continue
        dest = _hex_to_ip(dest_hex)
        mask = _hex_to_ip(mask_hex)
        if dest is None or mask is None:
            continue
        if int(target) & int(mask) != int(dest) & int(mask):
            continue
        prefixlen = bin(int(mask)).count("1")
        cand = (prefixlen, -metric, iface)
        if best is None or cand[:2] > best[:2]:
            best = cand
    return best[2] if best else None


def wireless_ifaces(sysfs_net_dir: str) -> set:
    """`/sys/class/net` 配下で無線のインターフェース名の集合。

    無線の判定は `<iface>/wireless` ディレクトリか `phy80211` シンボリックリンクの
    有無（iwlwifi / brcmfmac 等）。読めなければ空集合。
    """
    out = set()
    try:
        names = os.listdir(sysfs_net_dir)
    except OSError:
        return out
    for name in names:
        base = os.path.join(sysfs_net_dir, name)
        if os.path.isdir(os.path.join(base, "wireless")) or os.path.islink(
                os.path.join(base, "phy80211")):
            out.add(name)
    return out


def pc_link_from(route_text, target_ip: str, wireless: Collection[str]) -> dict:
    """S-00 が読む形: {"medium": "wired"|"wireless"|None, "iface": 名前|None}。"""
    iface = best_route_iface(route_text, target_ip)
    if iface is None:
        return {"medium": None, "iface": None}
    return {"medium": "wireless" if iface in set(wireless) else "wired",
            "iface": iface}


def read_pc_link(route_path: str, sysfs_net_dir: str, target_ip: str) -> dict:
    """ファイルを読む版。読めない・壊れているときは null（呼び出し側は止めない）。"""
    try:
        with open(route_path, encoding="utf-8", errors="replace") as f:
            route_text = f.read()
    except OSError:
        return {"medium": None, "iface": None}
    return pc_link_from(route_text, target_ip, wireless_ifaces(sysfs_net_dir))
