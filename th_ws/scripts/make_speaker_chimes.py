#!/usr/bin/env python3
"""make_speaker_chimes.py — 機体スピーカーの報知音の合成（Spec-safety.md §11）。

標準ライブラリだけ（numpy 無し）で wav を作る。各 22.05 kHz・モノラル・16 bit。
  drive.wav   … 穏やかなメロディ（搬送ロボット風。880→660 Hz のチャイム）
  manual.wav  … 手動のメロディ（D119。drive と聞き分けられる上昇 3 音）
  blocked.wav … drive と聞き分けられる注意音（520 Hz 系の 2 鳴り）
  warning.wav … 短い断続の警告音（1200 Hz の 3 連）
  arm.wav   … 腕の音（申し送り 34・F-68。440↔587 Hz の短い 2 音を交互に繰り返す）
  lift.wav  … 昇降機の音（同上。700 Hz を 0.24 秒鳴らして 0.16 秒休む、細かい断続ビープ）
  drive_slow.wav・manual_slow.wav … 障害物で減速している間の音（#50）。drive・manual と
              同じ曲を 3 半音下げ（周波数 × 2^(-3/12)）・長さ 1/0.7 倍（音も休みも）にしたもの。
              曲の定義は drive()・manual() の 1 か所で、倍率を渡して作る
  boot.wav  … 起動完了の音（#35。上がる 4 音の分散和音 523→659→784→1047 Hz。
              各 0.1 秒、最後だけ 0.4 秒で減衰。1 回だけ鳴らす。最下位の音）
試し鳴らしは drive.wav を 1 回鳴らす（rpi_speaker_play.py）。

使い方:
  python3 make_speaker_chimes.py [--out th_ws/audio/speaker]
"""
import argparse
import math
import os
import struct
import wave

RATE = 22050

# 障害物で減速している間の音（#50）の倍率。
SLOW_PITCH = 2.0 ** (-3.0 / 12.0)   # 3 半音下げ
SLOW_STRETCH = 1.0 / 0.7            # 長さ 1/0.7 倍


def _tone(freqs, dur, vol=0.5, attack=0.01, decay_end=0.0):
    """freqs（Hz の列）を dur 秒重ねたサンプル列。始端アタック・終端へ減衰。"""
    n = int(RATE * dur)
    out = []
    for i in range(n):
        t = i / RATE
        env = min(1.0, t / attack) * (1.0 - (1.0 - decay_end) * (i / n))
        s = sum(math.sin(2 * math.pi * f * t) for f in freqs) / len(freqs)
        out.append(int(32767 * vol * env * s))
    return out


def _silence(dur):
    return [0] * int(RATE * dur)


def drive(pitch=1.0, stretch=1.0):
    # 880 Hz 0.35 秒 → 休み → 660 Hz 0.5 秒の穏やかなチャイム
    # （pitch・stretch は減速中の音用の倍率。既定の 1.0 では元の曲とバイト一致）
    return (_tone([880.0 * pitch], 0.35 * stretch) + _silence(0.12 * stretch)
            + _tone([660.0 * pitch], 0.55 * stretch, decay_end=0.2))


def manual(pitch=1.0, stretch=1.0):
    # D119。手動のメロディは自律の走行のメロディ（drive）と別の曲にする。
    # drive（880→660 Hz の 2 音下降のチャイム）と聞き分けられるよう、
    # 下の音域から上がる 3 音（392→523.25→659.25 Hz。G-C-E の分散和音）と
    # 短い等間隔のリズムにする。blocked（523＋784 Hz の和音の 3 鳴り）・
    # warning（1175 Hz の短い連続）とも音域・リズムが重ならない。
    return (_tone([392.0 * pitch, 784.0 * pitch], 0.16 * stretch)
            + _silence(0.06 * stretch)
            + _tone([523.25 * pitch, 1046.5 * pitch], 0.16 * stretch)
            + _silence(0.06 * stretch)
            + _tone([659.25 * pitch, 1318.5 * pitch], 0.30 * stretch, decay_end=0.2))


def drive_slow():
    return drive(SLOW_PITCH, SLOW_STRETCH)


def manual_slow():
    return manual(SLOW_PITCH, SLOW_STRETCH)


def blocked():
    # 523＋784 Hz の和音を 3 鳴り（drive の単音チャイムと聞き分けられる）
    one = _tone([523.25, 784.0], 0.25) + _silence(0.15)
    return one + one + _tone([523.25, 784.0], 0.4, decay_end=0.2)


def warning():
    # 1175 Hz の短い 4 連（断続の警告）
    part = _tone([1175.0], 0.12) + _silence(0.1)
    return part + part + part + part + _tone([1175.0], 0.15, decay_end=0.2)


def arm():
    # 申し送り 34（F-68）の腕の音。440↔587 Hz の短い 2 音を交互に繰り返す
    # （交互のリズムで drive の下降チャイム・manual の上昇 3 音・blocked の
    # 和音 3 鳴り・warning の高音連続と聞き分けられる）。ループ前提で約 1 秒。
    one = _tone([440.0], 0.12) + _silence(0.05) + _tone([587.33], 0.12) + _silence(0.05)
    return one + one + _tone([440.0], 0.12) + _silence(0.05) + _tone([587.33], 0.18, decay_end=0.2)


def lift():
    # 申し送り 34（F-68）の昇降機の音。700 Hz を 0.24 秒鳴らして 0.16 秒休む
    # 細かい断続ビープ（2026-12-11 ユーザー指示で上下に滑る音から替えた）。
    # warning（1175 Hz・0.12 秒鳴らして 0.1 秒休む 5 連で、ループの間に切れ目がある）
    # よりはっきり低く、鳴る時間が長い等間隔で鳴り続ける。arm の 2 音交互・blocked の和音とも
    # 聞き分けられる。ループ前提で 1.6 秒（末尾の休みまで含め、繰り返しても間隔がそろう）。
    return (_tone([700.0], 0.24, attack=0.005) + _silence(0.16)) * 4


def boot():
    # #35 起動完了の音。C-E-G-C の上がる分散和音を短い間隔なしでつなぐ。
    # 1 回だけ鳴るので、ループ前提の drive/manual/arm/lift・断続の warning・
    # 和音の blocked と聞き分けられる（単音が詰まって上がり、最後だけ長く消える）。
    return (_tone([523.25], 0.1) + _tone([659.25], 0.1) + _tone([783.99], 0.1)
            + _tone([1046.5], 0.4))


def write_wav(path, samples):
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(struct.pack(f'<{len(samples)}h', *samples))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        'audio', 'speaker'))
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    for name, fn in (('drive.wav', drive), ('manual.wav', manual),
                     ('blocked.wav', blocked), ('warning.wav', warning),
                     ('arm.wav', arm), ('lift.wav', lift), ('boot.wav', boot),
                     ('drive_slow.wav', drive_slow),
                     ('manual_slow.wav', manual_slow)):
        path = os.path.join(args.out, name)
        write_wav(path, fn())
        print(f'{path}: {os.path.getsize(path)} bytes')


if __name__ == '__main__':
    main()
