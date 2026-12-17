"""減速中の音源（drive_slow.wav・manual_slow.wav。#50）の試験。ROS 不要。

wav ファイルそのものから測る（make_speaker_chimes.py の関数を通さない）:
  - 長さが元の 1/0.7 倍（±1%）
  - 最初の音の主な周波数が元の 2^(-3/12) 倍（±1%）
既存の 7 本は 2026-12-18 時点（#50 の前）の SHA-256 と一致すること
（音源の作り方を変えても既存の音のバイト列は変えない）。
"""
import hashlib
import math
import struct
import wave
from pathlib import Path

import pytest

AUDIO = Path(__file__).resolve().parents[3] / "audio" / "speaker"

# audio/ は Docker コンテナにマウントされない。ホストの pytest で縛る
# （test_rpi_speaker_logic.py の wav の実在の試験と同じ扱い）。
pytestmark = pytest.mark.skipif(
    not AUDIO.is_dir(),
    reason="audio/ が見えない（Docker 内）。ホストの pytest で縛る。")

PITCH = 2.0 ** (-3.0 / 12.0)
STRETCH = 1.0 / 0.7

# #50 の前（起動完了の音 #35 まで）の既存 7 本の SHA-256。
EXISTING_SHA256 = {
    "arm.wav": "068f5d48475d76a4e7384892d30880c23b655c68dda90c265281778227a4e813",
    "blocked.wav": "c821f43eed0d6a64e15a70e6d9c7e621074cc2153f2679205d7afa23f367ebfd",
    "boot.wav": "9f591e37645e63dccf0509e295bb3be8d427a4a8d7f5a3ceac2742a505dca16a",
    "drive.wav": "2dcb5ff2aa956b28f0a24bb1540927c27b1852e29452ae68f6950168c05681c5",
    "lift.wav": "cf1ae65369aa30f463b3727cc76c2d761d1c99e22d0ed20aef2e61ebd73dfd1a",
    "manual.wav": "89e4c0058b2a72c95cb03516fab6c398301155505f598ddb21e54bb5e0336b42",
    "warning.wav": "3404d37a1309ead55dea86beb16e8e0611744cba3ccdfc2d6cb1051bac1ab609",
}


def _read(name):
    with wave.open(str(AUDIO / name), "rb") as w:
        rate = w.getframerate()
        n = w.getnframes()
        raw = w.readframes(n)
    return rate, list(struct.unpack(f"<{n}h", raw))


def _peak_hz(samples, rate, start_s, dur_s, lo, hi):
    """samples の [start, start+dur) を Hann 窓で DFT し、[lo, hi] Hz の山の周波数を返す。
    1 Hz 刻みで粗く探したあと 0.1 Hz 刻みで詰める。"""
    i0 = int(start_s * rate)
    n = int(dur_s * rate)
    seg = samples[i0:i0 + n]
    win = [seg[i] * (0.5 - 0.5 * math.cos(2 * math.pi * i / (n - 1)))
           for i in range(n)]

    def power(f):
        w = 2 * math.pi * f / rate
        re = sum(x * math.cos(w * i) for i, x in enumerate(win))
        im = sum(x * math.sin(w * i) for i, x in enumerate(win))
        return re * re + im * im

    coarse = max((lo + k * 2.0 for k in range(int((hi - lo) / 2.0) + 1)), key=power)
    fine = max((coarse - 2.0 + k * 0.1 for k in range(41)), key=power)
    return fine


def test_existing_seven_wavs_are_unchanged():
    for name, digest in EXISTING_SHA256.items():
        assert hashlib.sha256((AUDIO / name).read_bytes()).hexdigest() == digest, name


def test_slow_wavs_exist_and_are_mono_16bit():
    for name in ("drive_slow.wav", "manual_slow.wav"):
        with wave.open(str(AUDIO / name), "rb") as w:
            assert w.getnchannels() == 1 and w.getsampwidth() == 2
            assert w.getframerate() == 22050


def test_slow_length_is_1_over_0_7_of_original():
    for orig, slow in (("drive.wav", "drive_slow.wav"),
                       ("manual.wav", "manual_slow.wav")):
        _, a = _read(orig)
        _, b = _read(slow)
        ratio = len(b) / len(a)
        assert abs(ratio / STRETCH - 1.0) < 0.01, (slow, ratio)


def test_slow_first_note_is_3_semitones_lower():
    # drive の最初の音は 880 Hz（0.35 秒）、manual は 392＋784 Hz の 2 音の重なり
    # （主な低い音 392 Hz を見る。0.16 秒）。窓は音の中ほどに置く。
    for orig, slow, lo, hi, start, dur in (
            ("drive.wav", "drive_slow.wav", 700.0, 1000.0, 0.05, 0.25),
            ("manual.wav", "manual_slow.wav", 300.0, 500.0, 0.02, 0.12)):
        rate, a = _read(orig)
        _, b = _read(slow)
        f0 = _peak_hz(a, rate, start, dur, lo, hi)
        f1 = _peak_hz(b, rate, start * STRETCH, dur * STRETCH,
                      lo * PITCH * 0.8, hi * PITCH * 1.2)
        assert abs(f1 / (f0 * PITCH) - 1.0) < 0.01, (slow, f0, f1)
        # 元の音そのものが想定の高さにある（測り方の確認）
        assert lo < f0 < hi
