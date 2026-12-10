"""腕・昇降機の UDP の口の純コアの試験（ROS 不要の素の pytest）。

rpi_speaker_logic.PlaybackArbiter と parse_udp_request / make_udp_reply を縛る。
形の正本は DetailedDesign-names.md §6.2 末尾「腕・昇降機の音の口」。
優先の全組み合わせ・0.5 秒の途絶・on:false・PC の cue 途絶中も arm が鳴る・
enabled=false で muted・未受信時の既定・壊れた JSON・返事の reason を見る。
実ソケットの試験は test_rpi_speaker_udp_socket.py。
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))

from rpi_speaker_logic import (PC_CUES, PRIORITY, UDP_STALE_S,  # noqa: E402
                               PlaybackArbiter, make_udp_reply,
                               parse_cue, parse_udp_request)

ALL_CUES = ['warning', 'arm', 'lift', 'blocked', 'drive', 'manual']


def pc(cue='none', enabled=True, volume=60, at=0.0):
    return {'cue': cue, 'enabled': enabled, 'volume': volume, 'test': False}, at


def feed_pc(arb, cue='none', enabled=True, volume=60, at=0.0):
    arb.feed_pc(parse_cue(json.dumps(
        {'cue': cue, 'enabled': enabled, 'volume': volume, 'test': False})), at)


def feed_udp(arb, src, on=True, seq=1, at=0.0):
    arb.feed_udp(parse_udp_request(json.dumps(
        {'src': src, 'on': on, 'seq': seq})), at)


# --- parse_udp_request -------------------------------------------------------

def test_parse_udp_valid():
    assert parse_udp_request('{"src": "arm", "on": true, "seq": 12}') == {
        'src': 'arm', 'on': True, 'seq': 12}
    assert parse_udp_request(b'{"src": "lift", "on": false, "seq": 0}') == {
        'src': 'lift', 'on': False, 'seq': 0}


def test_parse_udp_rejects_broken():
    assert parse_udp_request('not json') is None
    assert parse_udp_request('["arm"]') is None
    assert parse_udp_request('{"src": "drive", "on": true, "seq": 1}') is None
    assert parse_udp_request('{"src": "arm", "on": 1, "seq": 1}') is None
    assert parse_udp_request('{"src": "arm", "on": "true", "seq": 1}') is None
    assert parse_udp_request('{"src": "arm", "on": true}') is None
    assert parse_udp_request('{"src": "arm", "on": true, "seq": "1"}') is None
    assert parse_udp_request('{"src": "arm", "on": true, "seq": true}') is None
    assert parse_udp_request('{"src": "arm", "on": true, "seq": 1.5}') is None
    assert parse_udp_request('{}') is None


def test_make_udp_reply_shape():
    r = json.loads(make_udp_reply('lift', 42, True, 'lift', ''))
    assert r == {'src': 'lift', 'seq': 42, 'playing': True, 'cue': 'lift', 'reason': ''}
    r2 = json.loads(make_udp_reply('arm', 3, False, None, 'muted'))
    assert r2['cue'] == 'none' and r2['reason'] == 'muted' and r2['playing'] is False


# --- 優先の全組み合わせ -------------------------------------------------------

def test_priority_order_constant():
    assert list(PRIORITY) == ALL_CUES
    assert 'arm' not in PC_CUES and 'lift' not in PC_CUES


def test_priority_all_combinations():
    """上位が勝つことを全順序で縛る（PC の cue は同時に 1 つしか来ないので
    PC 同士の組み合わせは作らない。PC 対 UDP と UDP 同士で全順序を覆う）。"""
    pc_cues = [c for c in ALL_CUES if c not in ('arm', 'lift')]
    for i, higher in enumerate(ALL_CUES):
        for lower in ALL_CUES[i + 1:]:
            if higher in pc_cues and lower in pc_cues:
                continue  # PC 同士は同時には来ない
            arb = PlaybackArbiter()
            feed_pc(arb, at=10.0)
            for cue in (higher, lower):
                if cue in ('arm', 'lift'):
                    feed_udp(arb, cue, at=10.0)
                else:
                    feed_pc(arb, cue=cue, at=10.0)
            assert arb.resolve(10.0) == higher, f'{higher} vs {lower}'
    # PC 同士の順序（warning > blocked > drive/manual）は resolve_playback が
    # 1 cue だけ選ぶ既存の挙動で、test_pc_only_behaviour_matches_resolve_playback が縛る。


def test_priority_all_active_at_once():
    arb = PlaybackArbiter()
    feed_udp(arb, 'arm', at=0.0)
    feed_udp(arb, 'lift', at=0.0)
    feed_pc(arb, cue='warning', at=0.0)
    assert arb.resolve(0.0) == 'warning'
    feed_pc(arb, cue='blocked', at=0.1)
    assert arb.resolve(0.1) == 'arm'
    feed_udp(arb, 'arm', on=False, at=0.2)
    assert arb.resolve(0.2) == 'lift'


# --- 途絶・on:false -----------------------------------------------------------

def test_udp_stale_after_half_second():
    arb = PlaybackArbiter()
    feed_udp(arb, 'arm', at=1.0)
    assert arb.resolve(1.0 + UDP_STALE_S - 0.01) == 'arm'
    assert arb.resolve(1.0 + UDP_STALE_S) is None
    assert arb.resolve(1.0 + UDP_STALE_S + 1.0) is None
    # 続けて送れば生き続ける
    arb2 = PlaybackArbiter()
    feed_udp(arb2, 'lift', at=0.0)
    feed_udp(arb2, 'lift', at=0.4)
    assert arb2.resolve(0.8) == 'lift'


def test_udp_on_false_stops_immediately():
    arb = PlaybackArbiter()
    feed_udp(arb, 'arm', at=0.0)
    feed_udp(arb, 'arm', on=False, at=0.1)
    assert arb.resolve(0.1) is None
    # ほかの送り手（lift）は止めない
    arb2 = PlaybackArbiter()
    feed_udp(arb2, 'arm', at=0.0)
    feed_udp(arb2, 'lift', at=0.0)
    feed_udp(arb2, 'arm', on=False, at=0.1)
    assert arb2.resolve(0.1) == 'lift'


def test_udp_per_source_stale_independent():
    arb = PlaybackArbiter()
    feed_udp(arb, 'arm', at=0.0)
    feed_udp(arb, 'lift', at=0.4)
    # 0.6 秒時点: arm は 0.5 秒超で切れ、lift は生きている
    assert arb.resolve(0.6) == 'lift'


# --- PC の cue との関係 -------------------------------------------------------

def test_pc_stale_does_not_stop_arm():
    """PC の cue が途絶（1 秒）しても arm は止めない。drive は止まる。"""
    arb = PlaybackArbiter()
    feed_pc(arb, cue='drive', at=0.0)
    feed_udp(arb, 'arm', at=1.5)
    assert arb.resolve(1.5) == 'arm'  # PC は古いが arm が鳴る


def test_pc_stale_stops_pc_only():
    arb = PlaybackArbiter()
    feed_pc(arb, cue='drive', volume=33, at=0.0)
    assert arb.resolve(0.5) == 'drive'
    assert arb.resolve(1.0) is None  # 既存の 1 秒の途絶（>= STALE_S）
    # 音量は途絶しても最後の値
    assert arb.volume == 33


def test_last_pc_volume_and_enabled_survive_stale():
    arb = PlaybackArbiter()
    feed_pc(arb, cue='none', enabled=False, volume=25, at=0.0)
    feed_udp(arb, 'lift', at=5.0)  # PC はずっと途絶
    assert arb.volume == 25
    assert arb.enabled is False
    assert arb.resolve(5.0) is None


def test_defaults_before_any_pc_cue():
    arb = PlaybackArbiter()
    assert arb.volume == 60
    assert arb.enabled is True
    feed_udp(arb, 'arm', at=0.0)
    assert arb.resolve(0.0) == 'arm'


def test_broken_pc_does_not_overwrite_last():
    arb = PlaybackArbiter()
    feed_pc(arb, cue='drive', volume=44, at=0.0)
    arb.feed_pc(parse_cue('broken'), 0.2)
    arb.feed_pc(None, 0.2)
    assert arb.volume == 44
    assert arb.resolve(0.2) == 'drive'


def test_pc_only_behaviour_matches_resolve_playback():
    """PC の cue だけのときは既存の resolve_playback と同じ結果になる。"""
    from rpi_speaker_logic import resolve_playback
    for cue in ('drive', 'manual', 'blocked', 'warning', 'none'):
        for enabled in (True, False):
            arb = PlaybackArbiter()
            msg = {'cue': cue, 'enabled': enabled, 'volume': 60, 'test': False}
            arb.feed_pc(dict(msg), 0.0)
            assert arb.resolve(0.1) == resolve_playback(msg, 0.1), (cue, enabled)


# --- 返事の reason ------------------------------------------------------------

def reply(arb, src, seq=1, at=0.0, available=None):
    return json.loads(arb.make_reply(src, seq, at, available_cues=available))


def test_reply_playing():
    arb = PlaybackArbiter()
    feed_udp(arb, 'arm', seq=9, at=0.0)
    assert reply(arb, 'arm', seq=9) == {
        'src': 'arm', 'seq': 9, 'playing': True, 'cue': 'arm', 'reason': ''}


def test_reply_muted_when_disabled():
    arb = PlaybackArbiter()
    feed_pc(arb, cue='none', enabled=False, at=0.0)
    feed_udp(arb, 'arm', at=0.0)
    r = reply(arb, 'arm')
    assert r['playing'] is False and r['reason'] == 'muted' and r['cue'] == 'none'
    # PC が途絶しても最後の enabled=false が効く
    feed_udp(arb, 'lift', at=5.0)
    assert reply(arb, 'lift', at=5.0)['reason'] == 'muted'


def test_reply_preempted_by_warning_and_by_arm():
    arb = PlaybackArbiter()
    feed_pc(arb, cue='warning', at=0.0)
    feed_udp(arb, 'arm', at=0.0)
    r = reply(arb, 'arm')
    assert r['playing'] is False and r['reason'] == 'preempted' and r['cue'] == 'warning'
    # arm が鳴っているとき lift は preempted
    arb2 = PlaybackArbiter()
    feed_udp(arb2, 'arm', at=0.0)
    feed_udp(arb2, 'lift', at=0.0)
    r2 = reply(arb2, 'lift')
    assert r2['reason'] == 'preempted' and r2['cue'] == 'arm' and r2['playing'] is False
    # arm 側の返事は playing
    assert reply(arb2, 'arm')['playing'] is True


def test_reply_no_audio_when_wav_missing():
    arb = PlaybackArbiter()
    feed_udp(arb, 'lift', at=0.0)
    r = reply(arb, 'lift', available={'arm', 'drive'})
    assert r['playing'] is False and r['reason'] == 'no_audio'
    # あるときは playing が戻る
    assert reply(arb, 'lift', available={'lift'})['playing'] is True


def test_reply_on_false_is_quiet():
    arb = PlaybackArbiter()
    feed_udp(arb, 'arm', at=0.0)
    feed_udp(arb, 'arm', on=False, at=0.1)
    r = reply(arb, 'arm', at=0.1)
    assert r['playing'] is False and r['reason'] == '' and r['cue'] == 'none'


def test_reply_echoes_seq_and_src():
    arb = PlaybackArbiter()
    feed_udp(arb, 'lift', seq=123, at=0.0)
    r = reply(arb, 'lift', seq=123)
    assert r['src'] == 'lift' and r['seq'] == 123
