"""rpi_time_source_core の試験（ROS 不要の素の pytest）。

/proc/net/tcp の中身・SNTP パケット・drop-in・SourceSelector の決まり a〜g を
期待値は手で書いて縛る。時計・ソケット・入出力には触れない。
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))

from rpi_time_source_core import (SourceSelector, clock_jumped,  # noqa: E402
                                  dropin_address, dropin_text,
                                  neigh_candidates, peers_on_port,
                                  sntp_reply_ok, sntp_request)

# 実物の /proc/net/tcp と同じ形の手書き行。
# 0105A8C0 = 192.168.5.1、3205A8C0 = 192.168.5.50、0A2A0001 = 10.42.0.1。
# ポート 223E = 8766、C350 = 50000。
ROW_P1 = ('   1: 0105A8C0:223E 3205A8C0:C350 01 00000000:00000000 '
          '00:00000000 00000000  1000        0 12345 1 '
          '0000000000000000 20 4 30 10 -1')
ROW_P1_FROM_P1 = ('   2: 0105A8C0:223E 0105A8C0:C350 01 00000000:00000000 '
                  '00:00000000 00000000  1000        0 12346 1 '
                  '0000000000000000 20 4 30 10 -1')
ROW_P1_V6 = ('   3: 00000000000000000000000000000000:223E '
             '0000000000000000FFFF00003205A8C0:C350 01 00000000:00000000 '
             '00:00000000 00000000  1000        0 12347 1 '
             '0000000000000000 20 4 30 10 -1')
ROW_P1_V6_TRUE6 = ('   4: 00000000000000000000000000000000:223E '
                   'FE800000000000000000000000000001:C350 01 '
                   '00000000:00000000 00:00000000 00000000  1000        0 '
                   '12348 1 0000000000000000 20 4 30 10 -1')
ROW_P1_LISTEN = ('   5: 00000000000000000000000000000000:223E '
                 '00000000000000000000000000000000:0000 0A 00000000:00000000 '
                 '00:00000000 00000000     0        0 12349 1 '
                 '0000000000000000 20 0 0 10 -1')
ROW_P1_BROKEN = '   6: 3205A8C0 01'


def test_peers_on_port_filters_and_sorts():
    """相手側の行・ESTABLISHED・自分以外を集めて数値順（1.1 → 50）。"""
    own = {'192.168.5.1'}
    assert peers_on_port(ROW_P1_FROM_P1 + '\n' + ROW_P1 + '\n', '', 8766,
                         own) == ['192.168.5.50']


def test_peers_on_port_tcp6_and_ignores_true_v6():
    assert peers_on_port('', ROW_P1_V6 + '\n' + ROW_P1_V6_TRUE6, 8766,
                         {'192.168.5.1'}) == ['192.168.5.50']


def test_peers_on_port_dedups_and_skips_broken_and_listen():
    text = '\n'.join([ROW_P1, ROW_P1_V6, ROW_P1_LISTEN, ROW_P1_BROKEN])
    assert peers_on_port(text, '', 8766, {'192.168.5.1'}) == ['192.168.5.50']


def test_peers_on_port_excludes_loopback():
    row_lo = ('   7: 0100007F:223E 0100007F:C350 01 00000000:00000000 '
              '00:00000000 00000000  1000        0 12350 1 '
              '0000000000000000 20 4 30 10 -1')
    assert peers_on_port(row_lo, '', 8766, {'192.168.5.1'}) == []


# ── SNTP ─────────────────────────────────────────────────
def test_sntp_request_shape():
    tx = bytes(range(8))
    packet = sntp_request(tx)
    assert len(packet) == 48
    assert packet[0] == 0x23
    assert packet[40:48] == tx
    assert all(b == 0 for b in packet[1:40])


def test_sntp_reply_ok_accepts():
    tx = b'\x11' * 8
    reply = bytearray(48)
    reply[0] = 0x24  # LI=0・版 4・mode 4
    reply[1] = 2     # stratum
    reply[24:32] = tx
    reply[40:48] = b'\xaa' * 8
    assert sntp_reply_ok(bytes(reply), tx) is True


def test_sntp_reply_ok_rejects():
    tx = b'\x11' * 8

    def reply(first=0x24, stratum=2, orig=tx, transmit=b'\xaa' * 8, size=48):
        # 48 バイトの雛形を作ってから必要な欄を上書きする（size<48 の
        # ときはスライス代入を伸ばさないよう手動で刻む）
        r = bytearray(min(size, 48))
        r[0] = first
        r[1] = stratum
        if len(r) >= 32:
            r[24:32] = orig
        if len(r) >= 48:
            r[40:48] = transmit
        return bytes(r)

    assert sntp_reply_ok(reply(size=47), tx) is False          # 短い
    assert sntp_reply_ok(reply(first=0x23), tx) is False        # mode 3
    assert sntp_reply_ok(reply(first=0xE4), tx) is False        # LI=3
    assert sntp_reply_ok(reply(stratum=0), tx) is False         # stratum 0
    assert sntp_reply_ok(reply(stratum=16), tx) is False        # stratum 16
    assert sntp_reply_ok(reply(orig=b'\x22' * 8), tx) is False  # originate 不一致
    assert sntp_reply_ok(reply(transmit=b'\x00' * 8), tx) is False  # transmit 全 0


# ── ip neigh ─────────────────────────────────────────────
NEIGH = ('\n'.join([
    '192.168.5.50 dev eth0 lladdr 00:11:22:33:44:55 REACHABLE',
    '192.168.5.1 dev eth0 lladdr 00:11:22:33:44:56 STALE',
    '192.168.5.99 dev eth0  FAILED',
    '192.168.5.98 dev eth0  INCOMPLETE',
    '192.168.6.7 dev eth0 lladdr 00:11:22:33:44:57 REACHABLE',
    '10.42.0.3 dev wlan0 lladdr 00:11:22:33:44:58 REACHABLE',
    'fe80::1 dev eth0 lladdr 00:11:22:33:44:59 STALE',
    'not-an-ip dev eth0 lladdr 00:11:22:33:44:5a REACHABLE',
]))


def test_neigh_candidates_filters_and_orders():
    # 数値順: 10.42.0.3 ＜ 192.168.5.1 ＜ 192.168.5.50
    assert neigh_candidates(NEIGH, {'192.168.5.1'}) == \
        ['10.42.0.3', '192.168.5.50']


def test_neigh_candidates_limit():
    text = '\n'.join(f'192.168.5.{n} dev eth0 lladdr 00:00:00:00:00:{n:02d} '
                     'REACHABLE' for n in range(1, 30))
    got = neigh_candidates(text, set(), limit=5)
    assert got == [f'192.168.5.{n}' for n in range(1, 6)]


# ── drop-in ──────────────────────────────────────────────
def test_dropin_text_roundtrip():
    assert dropin_text('192.168.5.50') == '[Time]\nNTP=\nNTP=192.168.5.50\n'
    assert dropin_address(dropin_text('10.42.0.3')) == '10.42.0.3'


def test_dropin_text_rejects_non_ip():
    import pytest
    for bad in ('raspberrypi.local', '192.168.5.50\n', '192.168.5. 50',
                ''):
        with pytest.raises(ValueError):
            dropin_text(bad)


def test_dropin_address_reads_none():
    assert dropin_address('[Time]\nNTP=\nNTP=192.168.5.50\n') == '192.168.5.50'
    assert dropin_address('[Time]\nNTP=\n') is None
    assert dropin_address('[Time]\nNTP=host.example\n') is None
    assert dropin_address('') is None


# ── clock_jumped ─────────────────────────────────────────
def test_clock_jumped():
    assert clock_jumped(0.0, 1.0) is True
    assert clock_jumped(0.0, -1.0) is True   # 逆方向も絶対値
    assert clock_jumped(0.5, 1.4) is False   # 差 0.9 は 1.0 未満
    assert clock_jumped(0.0, 0.999) is False
    assert clock_jumped(0.0, 3.0, threshold_s=2.0) is True
    assert clock_jumped(0.0, 1.9, threshold_s=2.0) is False


# ── SourceSelector ───────────────────────────────────────
def always(addr):
    return True


def only(*ok_addrs):
    ok = set(ok_addrs)

    def usable(addr):
        return addr in ok
    return usable


def test_selector_a_needs_confirm():
    """a: controllers は confirm 回続けて見えたものだけが ①。"""
    sel = SourceSelector()
    # 1 周期目: confirm(=2) 未満なので ① 無し → fixed に落ちる
    assert sel.step(['192.168.5.50'], [], only('192.168.5.50')) == \
        '192.168.5.50'
    assert sel.current == '192.168.5.50'
    assert sel._seen == {'192.168.5.50': 1}
    # 2 周期目: confirm 到達で ① が生きる。① が使えるなら替える
    assert sel.step(['192.168.5.50'], [], only('192.168.5.50')) == \
        '192.168.5.50'


def test_selector_b_stay_within_confirmed():
    """b: ① が複数でも current がその中で使えるなら変えない。"""
    sel = SourceSelector(current='192.168.5.1')
    sel._seen = {'192.168.5.1': 2, '192.168.5.50': 2}
    u = only('192.168.5.1')
    assert sel.step(['192.168.5.50', '192.168.5.1'], [], u) == '192.168.5.1'
    assert sel.current == '192.168.5.1'


def test_selector_c_switch_to_controller_even_from_fixed():
    """c: ① が使えるなら現状が ② でも替える。"""
    sel = SourceSelector(current='192.168.5.1')  # いまは ② を使っている
    sel._seen = {'192.168.5.50': 2}
    assert sel.step(['192.168.5.50'], [], only('192.168.5.50')) == \
        '192.168.5.50'
    assert sel.current == '192.168.5.50'


def test_selector_c_unusable_controller_treated_absent():
    """c: ① が時刻を配らないなら ① 無しとして扱い、d/e に従う。"""
    # current 無し・① の PC（192.168.5.50）は無応答 → fixed に落ちる
    sel = SourceSelector(current=None, fixed='192.168.5.1')
    sel._seen = {'192.168.5.50': 2}
    assert sel.step(['192.168.5.50'], [], only('192.168.5.1')) == '192.168.5.1'
    assert sel.current == '192.168.5.1'


def test_selector_d_visible_only_does_not_switch():
    """d: ① が見えなくなっただけでは替えない。current が使える限り維持。"""
    sel = SourceSelector(current='192.168.5.1')
    # controllers から .50 が消えた周期。current の .1 は使える。
    assert sel.step([], [], only('192.168.5.1')) == '192.168.5.1'
    assert sel.current == '192.168.5.1'


def test_selector_e_wait_then_reelect_by_priority():
    """e: current が max_miss 回連続で使えないときだけ選び直す。"""
    sel = SourceSelector(current='192.168.5.1', max_miss=3)
    # 1〜2 回目の miss は current のまま
    assert sel.step([], [], only()) == '192.168.5.1'
    assert sel.step([], [], only()) == '192.168.5.1'
    assert sel.current == '192.168.5.1'
    # 3 回目（max_miss 到達）で選び直し → ① 無し → ② fixed
    assert sel.step([], [], only('192.168.5.50')) == '192.168.5.50'
    assert sel.current == '192.168.5.50'


def test_selector_e_reset_on_success_and_keep_when_nothing_usable():
    """e: 1 回でも使えたら数え直し。使える相手が無ければ current を変えない。"""
    sel = SourceSelector(current='192.168.5.1', max_miss=2)
    u = only('192.168.5.1')
    assert sel.step([], [], only()) == '192.168.5.1'  # miss 1
    assert sel.step([], [], u) == '192.168.5.1'       # 使えた → 数え直し
    assert sel.step([], [], only()) == '192.168.5.1'  # miss 1 に戻る
    assert sel.step([], [], only()) == '192.168.5.1'  # miss 2 = max_miss。
    # 選び直しても使える相手が無い → current を変えない
    assert sel.current == '192.168.5.1'


def test_selector_e_waits_for_max_miss_even_if_something_usable():
    """e: max_miss に届く前は、使える相手がいても替えない。"""
    sel = SourceSelector(current='192.168.5.1', max_miss=3)
    # miss 1・2: fixed が使えるのにまだ替えない
    assert sel.step([], [], only('192.168.5.50')) == '192.168.5.1'
    assert sel.step([], [], only('192.168.5.50')) == '192.168.5.1'
    # miss 3（max_miss 到達）で選び直し → ② fixed へ
    assert sel.step([], [], only('192.168.5.50')) == '192.168.5.50'
    assert sel.current == '192.168.5.50'


def test_selector_e_reelect_uses_others():
    """e: 選び直しは ① → ② → ③ の先頭。③（others）にも落ちる。"""
    sel = SourceSelector(current='10.42.0.3', fixed='192.168.5.50', max_miss=1)
    assert sel.step([], ['10.42.0.3', '10.42.0.4'],
                    only('10.42.0.4')) == '10.42.0.4'
    assert sel.current == '10.42.0.4'


def test_selector_f_fixed_late_does_not_overtake_others():
    """f: current が ③ で生きている間は ② が後から使えるようになっても替えない。"""
    sel = SourceSelector(current='10.42.0.3', max_miss=3)
    assert sel.step([], ['10.42.0.3'], only('10.42.0.3')) == '10.42.0.3'
    # fixed が使えるようになっても ③ の current を維持
    assert sel.step([], ['10.42.0.3'],
                    only('10.42.0.3', '192.168.5.50')) == '10.42.0.3'
    assert sel.current == '10.42.0.3'


def test_selector_g_none_picks_first_usable_by_priority():
    """g: current が None なら使えるものを ① → ② → ③ の順。"""
    sel = SourceSelector()
    sel._seen = {'192.168.5.50': 2, '192.168.5.1': 2}
    # ① の .50 が使える → .50
    assert sel.step(['192.168.5.50', '192.168.5.1'], ['10.42.0.3'],
                    only('192.168.5.50')) == '192.168.5.50'
    # ① が使えない → ② fixed
    sel2 = SourceSelector()
    assert sel2.step([], ['10.42.0.3'],
                     only('192.168.5.50', '10.42.0.3')) == '192.168.5.50'
    # ①・② が使えない → ③ others の先頭（数値順でなくリスト順）
    sel3 = SourceSelector()
    assert sel3.step([], ['10.42.0.4', '10.42.0.3'],
                     only('10.42.0.3')) == '10.42.0.3'
    # 何も使えない → None
    sel4 = SourceSelector()
    assert sel4.step([], [], only()) is None
    assert sel4.current is None


def test_selector_probes_each_addr_at_most_once():
    """usable は同じ周期・同じアドレスで 2 回以上呼ばない。"""
    calls = []

    def usable(addr):
        calls.append(addr)
        return True

    sel = SourceSelector(current=None, fixed='192.168.5.50')
    sel._seen = {'192.168.5.50': 2, '192.168.5.1': 2}
    # ① の .50 が使える周期。それ以上の probing はしない。
    sel.step(['192.168.5.50', '192.168.5.1'], ['10.42.0.3'], usable)
    assert calls == ['192.168.5.50']
    # current が ① の中で使える周期（b ルート）。.1 は 1 回だけ。
    calls.clear()
    sel2 = SourceSelector(current='192.168.5.1')
    sel2._seen = {'192.168.5.1': 2}
    sel2.step(['192.168.5.1'], [], usable)
    assert calls == ['192.168.5.1']


# ── 試験の穴を塞ぐ（変異チェックで緑のままだった 5 件） ──────────────
def test_peers_on_port_ignores_non_established_states():
    """状態が ESTABLISHED(01) 以外（TIME_WAIT=06・CLOSE_WAIT=08）の行は、
    ポートも相手も正しくても相手に数えない。"""
    time_wait = ROW_P1.replace(' 01 ', ' 06 ', 1)
    close_wait = ROW_P1.replace(' 01 ', ' 08 ', 1)
    assert time_wait != ROW_P1 and close_wait != ROW_P1
    assert peers_on_port(time_wait + '\n' + close_wait, '', 8766,
                         {'192.168.5.1'}) == []
    assert peers_on_port('', time_wait, 8766,
                         {'192.168.5.1'}) == []
    # 同じ行が 01 なら入る（比較の対）
    assert peers_on_port(ROW_P1, '', 8766, {'192.168.5.1'}) == ['192.168.5.50']


def test_selector_a_seen_count_resets_when_controller_vanishes():
    """a: 見えた・見えない・見えた の順は「続けて」ではないので ① にならない。"""
    sel = SourceSelector(fixed='192.168.5.50')
    u = only('192.168.5.50', '10.42.0.7')
    assert sel.step(['10.42.0.7'], [], u) == '192.168.5.50'   # 1 回目（未確認）
    assert sel.step([], [], u) == '192.168.5.50'               # 見えない
    assert sel.step(['10.42.0.7'], [], u) == '192.168.5.50'   # また 1 回目
    assert sel.current == '192.168.5.50'
    # 続けてもう 1 回見えれば ①
    assert sel.step(['10.42.0.7'], [], u) == '10.42.0.7'


def test_selector_d_success_resets_miss_counter():
    """d: 使えた周期で数え直す。使えない・使えない・使える・使えない・使えない
    は 3 回続いていないので、③ が使えても ② のまま。"""
    sel = SourceSelector(current='192.168.5.50', max_miss=3)
    z = '10.42.0.9'
    for ok in (only(z), only(z), only('192.168.5.50'), only(z), only(z)):
        assert sel.step([], [z], ok) == '192.168.5.50'
    assert sel.current == '192.168.5.50'


def test_selector_e_reelect_order_is_controller_fixed_others():
    """e: 選び直しは ② が ③ より先。③ を使っていて 3 回続けて使えず、
    ② と別の ③ の両方が使えるなら ② を選ぶ。"""
    sel = SourceSelector(current='10.42.0.3', max_miss=3)
    ok = only('192.168.5.50', '10.42.0.4')
    others = ['10.42.0.3', '10.42.0.4']
    assert sel.step([], others, ok) == '10.42.0.3'
    assert sel.step([], others, ok) == '10.42.0.3'
    assert sel.step([], others, ok) == '192.168.5.50'
    assert sel.current == '192.168.5.50'


def test_selector_d_controller_vanished_keeps_it_while_it_answers():
    """d: ① が見えなくなっても、その相手が時刻の返事をする限り替えない。
    ② が使えても ① のアドレスのまま（10 周期続けても）。"""
    c = '10.42.0.7'
    sel = SourceSelector(current=None)
    u = only(c, '192.168.5.50')
    sel.step([c], [], u)
    assert sel.step([c], [], u) == c        # 2 回続けて見えて ①
    for _ in range(10):
        assert sel.step([], [], u) == c
    assert sel.current == c
