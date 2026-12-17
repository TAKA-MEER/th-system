"""ラズパイの時計の基準（NTP サーバ）を選ぶための純粋コア。

時計・ソケット・ファイル入出力には一切触れない。呼んだ側が /proc の中身や
`ip neigh` の出力を文字列で渡し、SNTP パケットの組み立て・検査も bytes だけで
行う（テスト可能性のため）。ROS / rclpy 非依存・標準ライブラリのみ。
"""
from __future__ import annotations

import ipaddress

__all__ = [
    'peers_on_port', 'sntp_request', 'sntp_reply_ok', 'neigh_candidates',
    'dropin_text', 'dropin_address', 'clock_jumped', 'SourceSelector',
]

# /proc/net/tcp の状態欄で ESTABLISHED を表す値
_TCP_ESTABLISHED = '01'


def _hex_le_to_ipv4(hex8: str) -> str | None:
    """16 進 8 桁のリトルエンディアン IP をドット記法へ。壊れていれば None。"""
    try:
        raw = bytes.fromhex(hex8)
        return str(ipaddress.IPv4Address(raw[::-1]))
    except (ValueError, IndexError):
        return None


def _v4_from_hex(hex_addr: str) -> str | None:
    """16 進アドレス欄を IPv4 の文字列へ。射影・tcp6 の真の v6 は None。

    tcp は 8 桁、tcp6 は 32 桁。tcp6 は下位 4 バイトがリトルエンディアンの
    IPv4 射影だけを受け付ける。例:
    3205A8C0 → 192.168.5.50
    0000000000000000FFFF00003205A8C0 → 192.168.5.50
    """
    if len(hex_addr) == 8:
        return _hex_le_to_ipv4(hex_addr)
    if len(hex_addr) == 32:
        if hex_addr[:24] != '0000000000000000FFFF0000':
            return None
        return _hex_le_to_ipv4(hex_addr[24:])
    return None


def _proc_tcp_peers(text: str, port: int, own: set[str]) -> set[str]:
    """/proc/net/tcp(tcp6) の中身から ESTABLISHED の相手側アドレスを集める。"""
    peers: set[str] = set()
    for line in text.splitlines():
        fields = line.split()
        # 1 番目: 行番号、2 番目: ローカル、3 番目: 相手、4 番目: 状態
        if len(fields) < 4:
            continue
        local, remote, state = fields[1], fields[2], fields[3]
        if state != _TCP_ESTABLISHED:
            continue
        if ':' not in local or ':' not in remote:
            continue
        try:
            local_port = int(local.split(':')[1], 16)
        except ValueError:
            continue
        if local_port != port:
            continue
        remote_addr = _v4_from_hex(remote.split(':')[0])
        if remote_addr is None:
            continue
        ip = ipaddress.IPv4Address(remote_addr)
        # ループバックと自分自身は相手とはみなさない
        if ip.is_loopback or remote_addr in own:
            continue
        peers.add(remote_addr)
    return peers


def peers_on_port(tcp_text: str, tcp6_text: str, port: int,
                  own: set[str]) -> list[str]:
    """/proc/net/tcp・tcp6 の中身から、ローカル側のポートが port・ESTABLISHED
    の行の相手の IPv4 を重複なし・数値順で返す。

    IPv4 はリトルエンディアン（3205A8C0 → 192.168.5.50）。tcp6 は IPv4 射影
    （…FFFF0000 で始まる下位 4 バイト）だけを見る。127.0.0.0/8 と own は除く。
    壊れた行は黙って飛ばす。
    """
    peers: set[str] = set()
    for text in (tcp_text, tcp6_text):
        peers |= _proc_tcp_peers(text, port, own)
    return [str(a) for a in sorted(ipaddress.IPv4Address(p) for p in peers)]


def sntp_request(tx: bytes) -> bytes:
    """SNTP 要求 48 バイトを組み立てる。

    先頭バイトは LI=0・版 4・mode 3（client）の 0x23。tx（8 バイト）を
    transmit タイムスタンプ（40〜47 バイト目）へ入れる。
    """
    if len(tx) != 8:
        raise ValueError('tx は 8 バイト')
    packet = bytearray(48)
    packet[0] = 0x23
    packet[40:48] = tx
    return bytes(packet)


def sntp_reply_ok(data: bytes, tx: bytes) -> bool:
    """SNTP 応答が時計合わせに使えるかを確かめる。

    - 長さ 48 以上
    - 先頭バイト: mode 4（server）、LI が 3（同期不能の合図）でない
    - stratum が 1〜15
    - originate（24〜31 バイト目）が要求の tx と一致（反射防止）
    - transmit（40〜47 バイト目）が全部 0 ではない
    """
    if len(data) < 48:
        return False
    first = data[0]
    li = first >> 6
    mode = first & 0x07
    if mode != 4 or li == 3:
        return False
    if not 1 <= data[1] <= 15:  # stratum
        return False
    if bytes(data[24:32]) != tx:
        return False
    if not any(data[40:48]):
        return False
    return True


def neigh_candidates(text: str, exclude: set[str], limit: int = 16) -> list[str]:
    """`ip -4 neigh show` の出力から時計合わせの候補アドレスを並べる。

    FAILED・INCOMPLETE は除外。192.168.5.0/24 と 10.42.0.0/24 のどちらかの
    網に載るものだけ。アドレスの数値順で先頭 limit 個。
    """
    nets = (ipaddress.IPv4Network('192.168.5.0/24'),
            ipaddress.IPv4Network('10.42.0.0/24'))
    found: set[str] = set()
    for line in text.splitlines():
        fields = line.split()
        # 形: <addr> dev <if> lladdr <mac> <state>
        if len(fields) < 5 or fields[1] != 'dev':
            continue
        addr_text, state = fields[0], fields[-1]
        if state in ('FAILED', 'INCOMPLETE'):
            continue
        try:
            ip = ipaddress.IPv4Address(addr_text)
        except ValueError:
            continue
        if not any(ip in net for net in nets):
            continue
        if str(ip) in exclude:
            continue
        found.add(str(ip))
    return [str(a) for a in sorted(ipaddress.IPv4Address(a) for a in found)][:limit]


def dropin_text(address: str) -> str:
    """systemd-timesyncd の drop-in ファイルの中身を作る。

    address は IPv4 表記でなければならない（ホスト名・空白・改行は不可）。
    """
    ipaddress.IPv4Address(address)  # 読めなければ ValueError
    return f'[Time]\nNTP=\nNTP={address}\n'


def dropin_address(text: str) -> str | None:
    """drop-in の中身から NTP= のアドレスを読む。読めなければ None。"""
    for line in text.splitlines():
        if line.startswith('NTP=') and line[4:]:
            try:
                return str(ipaddress.IPv4Address(line[4:]))
            except ValueError:
                pass
    return None


def clock_jumped(before_offset: float, now_offset: float,
                 threshold_s: float = 1.0) -> bool:
    """時計のずれがしきい値以上動いたか。差の絶対値で見る。"""
    return abs(now_offset - before_offset) >= threshold_s


class SourceSelector:
    """時計の基準サーバを選ぶ状態機械。時計も通信も持たない。

    優先: ① controllers（confirm 回続けて見えた PC）＞ ② fixed ＞ ③ others。
    usable(addr) は「その相手の SNTP 応答が使えるか」を聞く関数で、
    呼んだ側が実際の確かめを担う。1 周期に 1 回 step() を呼ぶ。
    """

    def __init__(self, fixed: str = '192.168.5.50', current: str | None = None,
                 confirm: int = 2, max_miss: int = 3):
        self.fixed = fixed
        self.current = current
        self.confirm = confirm
        self.max_miss = max_miss
        self._seen: dict[str, int] = {}    # controllers の連続継続カウント
        self._miss: int = 0                # current の連続不使用カウント
        self._probed: set[str] = set()     # この周期で usable を呼んだ相手

    # ── 内部 ─────────────────────────────────────────────
    def _usable_once(self, usable, addr: str) -> bool:
        """usable を 1 周期に 1 度だけ呼ぶための窓。"""
        if addr not in self._probed:
            self._probed.add(addr)
            return bool(usable(addr))
        return False

    def _pick_first_usable(self, usable, *groups: list[str]) -> str | None:
        """① → ② → ③ の順に見て、最初に使えるアドレスを返す。"""
        for group in groups:
            for addr in group:
                if self._usable_once(usable, addr):
                    return addr
        return None

    def _switch(self, addr: str) -> str:
        """基準を替える。miss カウントは 0 に戻す。"""
        self.current = addr
        self._miss = 0
        return addr

    # ── 1 周期の判定 ─────────────────────────────────────
    def step(self, controllers: list[str], others: list[str],
             usable) -> str | None:
        """1 周期に 1 回呼ぶ。いま使うべき基準を返し current にも持つ。

        usable(addr) の返り値は「時刻の返事が使えるか」。
        """
        self._probed = set()
        cset = set(controllers)

        # a. controllers は confirm 回続けて見えたものだけを ① とみなす
        confirmed = []
        for addr in controllers:
            n = self._seen.get(addr, 0) + 1 if addr in cset else 0
            self._seen[addr] = n
            if n >= self.confirm:
                confirmed.append(addr)
        # 数え直し: 今回見えなかった contoller はカウントを落とす
        for addr in list(self._seen):
            if addr not in cset:
                del self._seen[addr]
        others = [a for a in others if a not in set(confirmed)]

        # b. ① が複数でも current がその中で使えるなら変えない
        if self.current in confirmed and self._usable_once(usable, self.current):
            self._miss = 0
            return self.current

        # c. ① が使えるなら即座に替える（現状が ②・③ でも）
        first_usable = None
        for addr in confirmed:
            if self._usable_once(usable, addr):
                first_usable = addr
                break
        if first_usable is not None:
            return self._switch(first_usable)
        # ① が使えなければ、この周期は ① が無いものとして扱う

        # d. ① が見えなくなっただけでは替えない。current が使える限り維持
        if self.current is not None and self._usable_once(usable, self.current):
            self._miss = 0
            return self.current

        # e. current が max_miss 回続けて使えないときだけ選び直す
        if self.current is not None:
            self._miss += 1
            if self._miss < self.max_miss:
                return self.current  # 使える相手が無いがまだ替えない
            # 選び直し（① → ② → ③）
            pick = self._pick_first_usable(usable, confirmed, [self.fixed],
                                           others)
            if pick is not None:
                return self._switch(pick)
            # 使える相手が 1 つも無ければ current を変えない
            return self.current

        # g. current が無い（None）なら、この周期で使えるものを選ぶ
        pick = self._pick_first_usable(usable, confirmed, [self.fixed], others)
        if pick is not None:
            self.current = pick  # _switch にしない（miss カウントはまだ無い）
        return pick  # 無ければ None
