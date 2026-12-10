"""rpi_speaker_logic の試験（ROS 不要の素の pytest）。

受信 JSON → 何を鳴らすか・途絶判定・status JSON を縛る。ROS に触る部分
（rpi_speaker_play.py のスレッド・paplay 呼び出し）は対象外。
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))

from rpi_speaker_logic import (CUE_WAVS, STALE_S, make_status, parse_cue,  # noqa: E402
                               parse_status, resolve_playback)


def cue_msg(cue='drive', enabled=True, volume=60, test=False):
    return {'cue': cue, 'enabled': enabled, 'volume': volume, 'test': test}


def test_parse_valid():
    m = parse_cue(json.dumps(cue_msg()))
    assert m == {'cue': 'drive', 'enabled': True, 'volume': 60, 'test': False}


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
