"""rpi_speaker_logic の試験（ROS 不要の素の pytest）。

受信 JSON → 何を鳴らすか・途絶判定・status JSON を縛る。ROS に触る部分
（rpi_speaker_play.py のスレッド・paplay 呼び出し）は対象外。
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))

from rpi_speaker_logic import (BOOT_WAV, PlaybackArbiter, CUE_WAVS, STALE_S, make_status, parse_cue,  # noqa: E402
                               parse_status, resolve_playback)


def cue_msg(cue='drive', enabled=True, volume=60, test=False):
    return {'cue': cue, 'enabled': enabled, 'volume': volume, 'test': test}


def test_parse_valid():
    m = parse_cue(json.dumps(cue_msg()))
    assert m == {'cue': 'drive', 'enabled': True, 'volume': 60, 'test': False,
                 'boot': False, 'slowing': False}


def test_parse_slowing_true_only_for_bool_true():
    def sl(v):
        d = cue_msg()
        d['slowing'] = v
        return parse_cue(json.dumps(d))['slowing']
    assert sl(True) is True
    assert sl(False) is False
    assert sl(1) is False
    assert sl('true') is False
    assert sl(None) is False
    assert parse_cue(json.dumps(cue_msg()))['slowing'] is False  # 欄が無い


def _arb(cue, slowing, now=10.0):
    a = PlaybackArbiter()
    d = cue_msg(cue)
    d['slowing'] = slowing
    a.feed_pc(parse_cue(json.dumps(d)), now)
    return a


def test_slowing_for_only_drive_and_manual():
    for cue, want in (('drive', True), ('manual', True), ('blocked', False),
                      ('warning', False)):
        a = _arb(cue, True)
        assert a.slowing_for(a.resolve(10.0)) is want, cue
    a = _arb('drive', False)
    assert a.slowing_for(a.resolve(10.0)) is False


def test_slowing_for_false_when_not_chosen_or_stale():
    a = _arb('drive', True)
    assert a.slowing_for(None) is False
    assert a.slowing_for('arm') is False
    assert a.resolve(12.0) is None   # 途絶
    assert a.slowing_for(a.resolve(12.0)) is False
    assert PlaybackArbiter().slowing_for('drive') is False  # 未受信


def test_slowing_does_not_change_resolve():
    a = _arb('drive', True)
    b = _arb('drive', False)
    assert a.resolve(10.0) == b.resolve(10.0) == 'drive'


def test_parse_clamps_volume():
    assert parse_cue(json.dumps(cue_msg(volume=120)))['volume'] == 100
    assert parse_cue(json.dumps(cue_msg(volume=-5)))['volume'] == 0


def test_parse_broken_is_none():
    assert parse_cue('not json') is None
    assert parse_cue(json.dumps(['drive'])) is None
    assert parse_cue(json.dumps(cue_msg(cue='loud'))) is None
    assert parse_cue(json.dumps(cue_msg(volume='60'))) is None
    assert parse_cue(json.dumps(cue_msg(volume=True))) is None


def test_resolve_switches_immediately():
    assert resolve_playback(cue_msg('drive'), 0.1) == 'drive'
    assert resolve_playback(cue_msg('manual'), 0.1) == 'manual'
    assert resolve_playback(cue_msg('blocked'), 0.1) == 'blocked'
    assert resolve_playback(cue_msg('warning'), 0.1) == 'warning'


def test_resolve_stops():
    assert resolve_playback(cue_msg('none'), 0.1) is None
    assert resolve_playback(cue_msg('drive', enabled=False), 0.1) is None
    assert resolve_playback(None, 0.1) is None
    assert resolve_playback(cue_msg('drive'), None) is None
    assert resolve_playback(cue_msg('drive'), STALE_S) is None
    assert resolve_playback(cue_msg('drive'), STALE_S + 1.0) is None


def test_every_cue_has_a_wav():
    assert set(CUE_WAVS) == {'drive', 'manual', 'blocked', 'warning', 'arm', 'lift'}
    assert set(CUE_WAVS) == {'drive', 'manual', 'blocked', 'warning', 'arm', 'lift'}


def test_parse_cue_rejects_arm_lift():
    """PC の /speaker/cue の cue 集合には arm/lift を足さない（出す側は不変）。"""
    assert parse_cue(json.dumps(cue_msg(cue='arm'))) is None
    assert parse_cue(json.dumps(cue_msg(cue='lift'))) is None


def test_status_roundtrip_arm_lift():
    """/speaker/status の cue に arm/lift が来ても壊れたとみなさない。"""
    assert parse_status(make_status('arm', 60))['cue'] == 'arm'
    assert parse_status(make_status('lift', 60))['cue'] == 'lift'


def test_every_wav_file_exists():
    """CUE_WAVS の各 wav が th_ws/audio/speaker に実在する（D119 で manual を追加）。

    audio/ は Docker コンテナにマウントされないので、ホストの pytest で縛る。
    """
    import pytest
    wav_dir = Path(__file__).resolve().parents[3] / 'audio' / 'speaker'
    if not wav_dir.is_dir():
        pytest.skip('audio/ が見えない（Docker 内）。ホストの pytest で縛る。')
    for cue, fname in CUE_WAVS.items():
        path = wav_dir / fname
        assert path.is_file(), f'{cue} の wav が無い: {path}'
        assert path.stat().st_size > 1000, f'{cue} の wav が小さい: {path}'


def test_status_roundtrip():
    s = make_status('drive', 60, '')
    assert parse_status(s)['cue'] == 'drive'
    assert make_status(None, 60) == json.dumps({'cue': 'none', 'volume': 60, 'error': ''})
    assert parse_status('broken') is None


# --- 起動完了の音（#35） -------------------------------------------------------

def boot_msg(cue='none', boot=True, enabled=True, volume=60):
    return {'cue': cue, 'enabled': enabled, 'volume': volume, 'test': False,
            'boot': boot}


def test_parse_boot_field():
    assert BOOT_WAV == 'boot.wav'
    assert parse_cue(json.dumps(cue_msg()))['boot'] is False  # 欄が無い
    j = cue_msg()
    j['boot'] = True
    assert parse_cue(json.dumps(j))['boot'] is True
    for bad in ('true', 1, None, [True]):
        j['boot'] = bad
        assert parse_cue(json.dumps(j))['boot'] is False


def test_boot_due_on_rising_edge_even_if_first_message_is_true():
    arb = PlaybackArbiter()
    arb.feed_pc(boot_msg(boot=True), 0.0)
    assert arb.boot_due(0.1) is True


def test_boot_due_only_once_while_boot_stays_true():
    arb = PlaybackArbiter()
    arb.feed_pc(boot_msg(boot=True), 0.0)
    assert arb.boot_due(0.1) is True
    for i in range(1, 20):
        arb.feed_pc(boot_msg(boot=True), i * 0.5)
        assert arb.boot_due(i * 0.5 + 0.01) is False


def test_boot_due_again_after_false_then_true():
    arb = PlaybackArbiter()
    arb.feed_pc(boot_msg(boot=True), 0.0)
    assert arb.boot_due(0.1) is True
    arb.feed_pc(boot_msg(boot=False), 0.5)
    assert arb.boot_due(0.6) is False
    arb.feed_pc(boot_msg(boot=True), 1.0)
    assert arb.boot_due(1.1) is True


def test_boot_waits_for_other_sound_then_plays():
    arb = PlaybackArbiter()
    arb.feed_pc(boot_msg(cue='drive', boot=True), 0.0)
    assert arb.boot_due(0.1) is False   # 走行の音があるので待つ
    arb.feed_pc(boot_msg(cue='drive', boot=True), 0.5)
    assert arb.boot_due(0.6) is False   # 立てたまま待つ
    arb.feed_pc(boot_msg(cue='none', boot=True), 1.0)
    assert arb.boot_due(1.1) is True    # ほかの音が無くなったので鳴らす


def test_boot_waits_for_udp_arm_sound():
    arb = PlaybackArbiter()
    arb.feed_pc(boot_msg(boot=True), 0.0)
    arb.feed_udp({'src': 'arm', 'on': True, 'seq': 1}, 0.0)
    assert arb.boot_due(0.1) is False
    arb.feed_udp({'src': 'arm', 'on': False, 'seq': 2}, 0.2)
    assert arb.boot_due(0.3) is True


def test_boot_given_up_when_boot_goes_false_while_waiting():
    arb = PlaybackArbiter()
    arb.feed_pc(boot_msg(cue='drive', boot=True), 0.0)
    assert arb.boot_due(0.1) is False
    arb.feed_pc(boot_msg(cue='none', boot=False), 0.5)
    assert arb.boot_due(0.6) is False
    arb.feed_pc(boot_msg(cue='none', boot=False), 1.0)
    assert arb.boot_due(1.1) is False


def test_boot_not_due_when_disabled():
    arb = PlaybackArbiter()
    arb.feed_pc(boot_msg(boot=True, enabled=False), 0.0)
    assert arb.boot_due(0.1) is False


def test_boot_not_due_when_pc_stale():
    arb = PlaybackArbiter()
    arb.feed_pc(boot_msg(boot=True), 0.0)
    assert arb.boot_due(STALE_S) is False


def test_boot_not_consumed_by_arbiter_before_pc_message():
    assert PlaybackArbiter().boot_due(0.0) is False
