#!/usr/bin/env python3
"""ラズパイの時計の基準（NTP サーバ）を自動で選ぶサービス（#34 の実行部）。

root で systemd から動く。標準ライブラリと rpi_time_source_core だけを使う。
時計を合わせるのは systemd-timesyncd に任せ、このサービスは「誰に聞くか」を
`/run/systemd/timesyncd.conf.d/50-th-time-source.conf` に書いて timesyncd を
再起動するだけで、自前では時計を動かさない。

基準の優先順: ① 機体を制御している PC（8766 に ESTABLISHED でつながっている相手）
＞ ② 192.168.5.50 ＞ ③ 同じネットワークのほかの PC。選び方は core の
SourceSelector が持つ。このファイルは「外の世界に触れて 1 周期を回す」係。

外の世界（ファイル・コマンド・SNTP・時計・眠る）は System クラスに集めてあり、
run_cycle / run_loop はそれを引数で受ける（試験で偽物に差し替える）。

  python3 -u rpi_time_source.py [--once] [--dry-run]
"""
from __future__ import annotations

import argparse
import os
import socket
import subprocess
import sys
import time

from rpi_time_source_core import (SourceSelector, clock_jumped, dropin_address,
                                  dropin_text, neigh_candidates, peers_on_port,
                                  sntp_reply_ok, sntp_request)

DROPIN_PATH = '/run/systemd/timesyncd.conf.d/50-th-time-source.conf'
CONTROL_PORT = 8766            # 制御中の PC がつなぐ pi_serial_relay の待ち受け
SNTP_PORT = 123
SNTP_TIMEOUT_S = 1.0
COMMAND_TIMEOUT_S = 10.0
PERIOD_SYNCED_S = 15.0         # 時計が合っているときの周期
PERIOD_UNSYNCED_S = 5.0        # 合っていない・時計の飛びを見張っているときの周期
JUMP_WATCH_S = 60.0            # 基準を替えてから時計の飛びを見張る長さ
LOG_THROTTLE_S = 60.0          # 同じ内容のログを出す最短の間隔
RESTART_UNITS = ['rplidar.service', 'rpi_speaker.service']


class System:
    """外の世界への窓口。試験ではこれを偽物に差し替える。"""

    def __init__(self, sntp_port: int = SNTP_PORT,
                 sntp_timeout_s: float = SNTP_TIMEOUT_S):
        self.sntp_port = sntp_port
        self.sntp_timeout_s = sntp_timeout_s

    # ファイル
    def read_text(self, path: str) -> str:
        with open(path, encoding='utf-8') as f:
            return f.read()

    def write_atomic(self, path: str, text: str) -> None:
        """一時ファイルへ書いて os.replace する（0644。フォルダが無ければ作る）。"""
        folder = os.path.dirname(path)
        os.makedirs(folder, exist_ok=True)
        tmp = os.path.join(folder, '.' + os.path.basename(path) + '.tmp')
        with open(tmp, 'w', encoding='utf-8') as f:
            f.write(text)
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)

    # コマンド（引数の配列。shell は使わない）。(終了コード, 標準出力) を返す。
    def run(self, argv: list[str]) -> tuple[int, str]:
        p = subprocess.run(argv, capture_output=True, text=True,
                           timeout=COMMAND_TIMEOUT_S, check=False)
        return p.returncode, p.stdout

    # SNTP を 1 往復して、返事が時計合わせに使えるかを返す
    def sntp_usable(self, addr: str) -> bool:
        tx = os.urandom(8)
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.sendto(sntp_request(tx), (addr, self.sntp_port))
            deadline = time.monotonic() + self.sntp_timeout_s
            while True:
                left = deadline - time.monotonic()
                if left <= 0:
                    return False
                sock.settimeout(left)
                try:
                    data, src = sock.recvfrom(512)
                except socket.timeout:
                    return False
                if src[0] != addr:      # 別の相手の返事は数えない
                    continue
                return sntp_reply_ok(data, tx)
        finally:
            sock.close()

    # 時計
    def realtime(self) -> float:
        return time.clock_gettime(time.CLOCK_REALTIME)

    def monotonic(self) -> float:
        return time.clock_gettime(time.CLOCK_MONOTONIC)

    def sleep(self, seconds: float) -> None:
        time.sleep(seconds)


class Service:
    """周期をまたいで持つ状態。"""

    def __init__(self, system: System, dry_run: bool = False,
                 out=None):
        self.system = system
        self.dry_run = dry_run
        self.out = out if out is not None else sys.stdout
        self.selector = SourceSelector(current=self._read_dropin())
        self.restart_pending = False      # 書いたが timesyncd の再起動が済んでいない
        self.watch_base: float | None = None   # 替える直前の REALTIME-MONOTONIC
        self.watch_until: float | None = None  # 見張りの終わり（MONOTONIC）
        self._last_logged: dict[str, float] = {}

    # ── ログ ──
    def log(self, msg: str, key: str | None = None) -> None:
        """key があれば、同じ key は LOG_THROTTLE_S 秒に 1 回まで。"""
        if key is not None:
            now = self.system.monotonic()
            last = self._last_logged.get(key)
            if last is not None and now - last < LOG_THROTTLE_S:
                return
            self._last_logged[key] = now
        print(f'[time_source] {msg}', file=self.out, flush=True)

    def fail(self, what: str, exc: BaseException) -> None:
        text = f'{what}に失敗: {type(exc).__name__}: {exc}'
        self.log(text, key=text)

    # ── 読み取り（どれも失敗しても落とさない）──
    def _read_dropin(self) -> str | None:
        try:
            return dropin_address(self.system.read_text(DROPIN_PATH))
        except Exception:
            return None

    def _cmd(self, argv: list[str]) -> str:
        rc, out = self.system.run(argv)
        if rc != 0:
            raise RuntimeError(f'{" ".join(argv)} が終了コード {rc}')
        return out

    def _own_addresses(self) -> set[str]:
        out = self._cmd(['ip', '-4', '-o', 'addr', 'show'])
        own: set[str] = set()
        for line in out.splitlines():
            fields = line.split()
            if 'inet' in fields:
                i = fields.index('inet')
                if i + 1 < len(fields):
                    own.add(fields[i + 1].split('/')[0])
        return own

    def _default_gateway(self) -> set[str]:
        out = self._cmd(['ip', '-4', 'route', 'show', 'default'])
        for line in out.splitlines():
            fields = line.split()
            if 'via' in fields:
                i = fields.index('via')
                if i + 1 < len(fields):
                    return {fields[i + 1]}
        return set()

    def _guarded(self, what: str, fn, default):
        try:
            return fn()
        except Exception as e:  # noqa: BLE001 - 何が失敗しても周期を続ける
            self.fail(what, e)
            return default

    def _read_proc(self, path: str) -> str:
        return self._guarded(f'{path} の読み取り',
                             lambda: self.system.read_text(path), '')

    def usable(self, addr: str) -> bool:
        try:
            return bool(self.system.sntp_usable(addr))
        except Exception:  # noqa: BLE001
            return False

    # ── 書き込みと再起動 ──
    def _apply(self, addr: str, file_addr: str | None) -> None:
        """基準を addr にする。書き込みと再起動の両方が済むまで「済み」にしない。"""
        # 替える直前の時計の差を覚える（やり直しのときも取り直す）
        self.watch_base = self.system.realtime() - self.system.monotonic()
        if file_addr != addr:
            try:
                self.system.write_atomic(DROPIN_PATH, dropin_text(addr))
            except Exception as e:  # noqa: BLE001
                self.fail('drop-in の書き込み', e)
                return
            self.restart_pending = True
            self.log(f'基準を {file_addr or "(なし)"} から {addr} に替えた')
        try:
            self._cmd(['systemctl', 'restart', 'systemd-timesyncd'])
        except Exception as e:  # noqa: BLE001
            self.fail('systemd-timesyncd の再起動', e)
            return
        self.restart_pending = False
        self.watch_until = self.system.monotonic() + JUMP_WATCH_S

    def _watch_jump(self) -> bool:
        """見張り中なら 1 回比べる。見張り中なら True。"""
        if self.watch_base is None or self.watch_until is None:
            return False
        now_mono = self.system.monotonic()
        if now_mono > self.watch_until:
            self.watch_base = self.watch_until = None
            return False
        offset = self.system.realtime() - now_mono
        if clock_jumped(self.watch_base, offset):
            self.log(f'時計が {offset - self.watch_base:+.1f} 秒飛んだ。'
                     'rplidar・rpi_speaker を再起動する')
            try:
                self._cmd(['systemctl', 'try-restart', *RESTART_UNITS])
            except Exception as e:  # noqa: BLE001
                self.fail('try-restart', e)
            self.watch_base = self.watch_until = None   # 1 回だけ
            return False
        return True

    def _period(self, watching: bool) -> float:
        if watching:
            return PERIOD_UNSYNCED_S
        try:
            out = self._cmd(['timedatectl', 'show', '-p', 'NTPSynchronized',
                             '--value'])
        except Exception as e:  # noqa: BLE001
            self.fail('timedatectl', e)
            return PERIOD_UNSYNCED_S
        return PERIOD_SYNCED_S if out.strip() == 'yes' else PERIOD_UNSYNCED_S


def run_cycle(svc: Service) -> float:
    """1 周期。次の周期までの待ち秒を返す。何が失敗しても例外を外へ出さない。"""
    try:
        watching = svc._watch_jump()

        own = svc._guarded('自分のアドレスの取得', svc._own_addresses, set())
        controllers = peers_on_port(svc._read_proc('/proc/net/tcp'),
                                    svc._read_proc('/proc/net/tcp6'),
                                    CONTROL_PORT, own)
        gateway = svc._guarded('既定ゲートウェイの取得', svc._default_gateway,
                               set())
        neigh = svc._guarded('ip neigh の取得',
                             lambda: svc._cmd(['ip', '-4', 'neigh', 'show']), '')
        others = neigh_candidates(neigh, own | gateway)

        selected = svc.selector.step(controllers, others, svc.usable)
        file_addr = svc._read_dropin()

        if svc.dry_run:
            svc.log(f'dry-run: 制御中の PC={controllers} 候補={others} '
                    f'選んだ相手={selected} 書いてある相手={file_addr}')
        elif selected is None:
            svc.log('使える時刻の相手が居ない', key='no-source')
        elif selected != file_addr or svc.restart_pending:
            svc._apply(selected, file_addr)
            watching = svc.watch_until is not None

        return svc._period(watching)
    except Exception as e:  # noqa: BLE001 - 最後の砦。落ちずに次の周期へ
        svc.fail('1 周期', e)
        return PERIOD_UNSYNCED_S


def run_loop(svc: Service, once: bool = False,
             max_cycles: int | None = None) -> None:
    n = 0
    while True:
        delay = run_cycle(svc)
        n += 1
        if once or (max_cycles is not None and n >= max_cycles):
            return
        svc.system.sleep(delay)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--once', action='store_true', help='1 周期だけ回して終わる')
    ap.add_argument('--dry-run', action='store_true',
                    help='調べた結果を表示するだけ（書き込み・再起動をしない）')
    args = ap.parse_args(argv)
    svc = Service(System(), dry_run=args.dry_run)
    try:
        run_loop(svc, once=args.once)
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == '__main__':
    sys.exit(main())
