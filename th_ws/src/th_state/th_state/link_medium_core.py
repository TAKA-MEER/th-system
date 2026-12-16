"""link_medium_core.py — PC↔ラズパイの経路が有線か無線かの純粋コア（F-69）。

rclpy を import しない。`/proc/net/route` の本文と無線インターフェースの集合と
ラズパイの IP から、届く経路のインターフェースと medium・口の up を返す（最長一致。
既定の経路は数えない）。

`/proc/net/route` の形式（カーネルが出す）:
    Iface Destination Gateway Flags RefCnt Use Metric Mask ...
    br0     0101A8C0  00000000  0001  0      0   0      00FFFFFF ...
Destination / Mask はホストバイト順を16進で並べたもの（先頭バイトが末尾の
オクテット）なので、逆順に戻して IP にする。Flags の bit0（RTF_UP）が立っている
経路だけが有効。
"""
import ipaddress
import os
from typing import Callable, Collection, Optional


def _hex_to_ip(hexstr: str) -> Optional[ipaddress.IPv4Address]:
    try:
        raw = bytes.fromhex(hexstr.strip())
    except (ValueError, AttributeError):
        return None
    if len(raw) != 4:
        return None
    return ipaddress.IPv4Address(raw[::-1])


def _routes_to(route_text, target_ip: str):
    """target_ip に届く経路（既定の経路を除く）を、強い順（最長一致・メトリック小）に並べた iface のリスト。

    既定の経路（マスク長 0）はインターネット用で、ラズパイへの経路ではないので数えない。
    読めない（None・空・壊れた）ときは None、読めたが該当が無いときは []。
    """
    if not route_text or not isinstance(route_text, str):
        return None
    try:
        target = ipaddress.IPv4Address(target_ip)
    except (ValueError, TypeError):
        return None
    cands = []  # (prefixlen, -metric, iface)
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
        prefixlen = bin(int(mask)).count("1")
        if prefixlen < 1:  # 既定の経路は「届く経路」に数えない
            continue
        if int(target) & int(mask) != int(dest) & int(mask):
            continue
        cands.append((prefixlen, -metric, iface))
    cands.sort(key=lambda c: c[:2], reverse=True)
    return [c[2] for c in cands]


def best_route_iface(route_text, target_ip: str) -> Optional[str]:
    """route_text（`/proc/net/route` の本文）から target_ip への最長一致経路の iface。

    既定の経路は数えない。経路が無い・読めない（None・壊れた行）場合は None。
    """
    routes = _routes_to(route_text, target_ip)
    return routes[0] if routes else None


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


def iface_is_up(sysfs_net_dir: str, iface: str) -> Optional[bool]:
    """`<sysfs>/<iface>/operstate` から口がつながっているか。読めなければ None。

    up は真。down・lowerlayerdown・notpresent・dormant・testing は偽。
    unknown（ブリッジ・仮想の口が出す）は `carrier` が 1 なら真・0 なら偽、読めなければ None。
    """
    base = os.path.join(sysfs_net_dir, iface)
    try:
        with open(os.path.join(base, "operstate"), encoding="utf-8") as f:
            state = f.read().strip().lower()
    except OSError:
        return None
    if state == "up":
        return True
    if state in ("down", "lowerlayerdown", "notpresent", "dormant", "testing"):
        return False
    if state == "unknown":
        try:
            with open(os.path.join(base, "carrier"), encoding="utf-8") as f:
                carrier = f.read().strip()
        except OSError:
            return None
        if carrier == "1":
            return True
        if carrier == "0":
            return False
    return None


_NULL = {"medium": None, "iface": None, "up": None}


def pc_link_from(route_text, target_ip: str, wireless: Collection[str],
                 iface_up: Optional[Callable[[str], Optional[bool]]] = None) -> dict:
    """S-00 が読む形: {"medium": "wired"|"wireless"|None, "iface": 名前|None, "up": bool|None}。

    up は「ラズパイへ届く（既定でない）経路があり、その口がつながっている」。
    経路が無い・口が落ちている → false（medium・iface は null）。
    経路表が読めない・口の状態が読めない（iface_up なし含む）→ null。
    """
    routes = _routes_to(route_text, target_ip)
    if routes is None:
        return dict(_NULL)
    if not routes:
        return {"medium": None, "iface": None, "up": False}
    states = [(r, iface_up(r) if iface_up else None) for r in routes]
    chosen = next((r for r, st in states if st is True), None)
    if chosen is not None:
        return {"medium": "wireless" if chosen in set(wireless) else "wired",
                "iface": chosen, "up": True}
    if any(st is None for _r, st in states):
        # 口の状態が読めない。つながっているとも落ちているとも言わず、経路の口だけ示す。
        r = routes[0]
        return {"medium": "wireless" if r in set(wireless) else "wired",
                "iface": r, "up": None}
    return {"medium": None, "iface": None, "up": False}


def read_pc_link(route_path: str, sysfs_net_dir: str, target_ip: str,
                 sim: bool = False) -> dict:
    """ファイルを読む版。読めない・壊れているときは null（呼び出し側は止めない）。

    sim のときは up を必ず null にする（sim は Docker のブリッジの中で 192.168.5.x への経路が
    無く、経路表は読めるので、そのままだと AP がいつも落ちて見える）。medium・iface は判定のまま。
    """
    try:
        with open(route_path, encoding="utf-8", errors="replace") as f:
            route_text = f.read()
    except OSError:
        return dict(_NULL)
    link = pc_link_from(route_text, target_ip, wireless_ifaces(sysfs_net_dir),
                        lambda i: iface_is_up(sysfs_net_dir, i))
    if sim:
        link["up"] = None
    return link
