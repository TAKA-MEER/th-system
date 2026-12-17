"""rpi_time_source（実行部）の試験（ROS 不要の素の pytest）。

偽の System（呼ばれたコマンド・書き込みを記録し、時計を手で進める）で、本物の
run_cycle と周期のループ（run_loop）を回す。期待値は手で書く。SNTP の 1 往復
だけは本物の UDP（127.0.0.1 の空きポートに立てた偽のサーバ）で確かめる。
"""
import ipaddress
import socket
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))

import rpi_time_source as rts  # noqa: E402
from rpi_time_source_core import dropin_text  # noqa: E402

CTRL = '10.42.0.7'
FIXED = '192.168.5.50'
OWN = '192.168.5.1'
GATEWAY = '192.168.5.254'


def tcp_row(remote_ip, state='01', local_port=8766):
    """/proc/net/tcp の 1 行（相手 remote_ip からのつながり）。"""
    le = bytes(reversed(ipaddress.IPv4Address(remote_ip).packed)).hex().upper()
    return (f'   1: 0105A8C0:{local_port:04X} {le}:C350 {state} '
            '00000000:00000000 00:00000000 00000000  1000        0 1 1 '
            '0000000000000000 20 4 30 10 -1')


def tcp6_row(remote_ip, state='01', local_port=8766):
    """/proc/net/tcp6 の 1 行（IPv4 射影のアドレス）。"""
    le = bytes(reversed(ipaddress.IPv4Address(remote_ip).packed)).hex().upper()
    return (f'   1: {"0" * 32}:{local_port:04X} '
            f'0000000000000000FFFF0000{le}:C350 {state} '
            '00000000:00000000 00:00000000 00000000  1000        0 1 1 '
            '0000000000000000 20 4 30 10 -1')


class FakeSystem:
    """外の世界の偽物。sleep が時計を進め、そのたびに script(self) を呼ぶ。"""

    def __init__(self, usable=(FIXED,), file_addr=None, controllers=()):
        self.files = {}
        if file_addr is not None:
            self.files[rts.DROPIN_PATH] = dropin_text(file_addr)
        self.usable_set = set(usable)
        self.controllers = list(controllers)
        self.tcp6_controllers = []
        self.own = OWN
        self.gateway = GATEWAY
        self.on_restart = None      # restart の呼び出しの最中に走らせる処理
        self.try_restart_rc = 0
        self.neigh = ''
        self.synced = False
        self.mono = 1000.0
        self.offset = 5000.0        # REALTIME - MONOTONIC
        self.writes = []            # (path, text)
        self.commands = []          # 呼ばれた argv
        self.restart_failures = 0   # 先頭から何回 restart を失敗させるか
        self.ip_raises = False
        self.write_failures = 0
        self.realtime_raises = 0
        self.script = None
        self.cycles = 0

    # ── System の口 ──
    def read_text(self, path):
        if path == '/proc/net/tcp':
            return '\n'.join(tcp_row(a) for a in self.controllers)
        if path == '/proc/net/tcp6':
            return '\n'.join(tcp6_row(a) for a in self.tcp6_controllers)
        if path not in self.files:
            raise FileNotFoundError(path)
        return self.files[path]

    def write_atomic(self, path, text):
        if self.write_failures > 0:
            self.write_failures -= 1
            raise OSError('disk full')
        self.writes.append((path, text))
        self.files[path] = text

    def run(self, argv):
        self.commands.append(list(argv))
        if argv[0] == 'ip':
            if self.ip_raises:
                raise FileNotFoundError('ip')
            if argv[1:4] == ['-4', '-o', 'addr']:
                return 0, (f'2: eth0    inet {self.own}/24 brd 192.168.5.255 '
                           'scope global eth0\n')
            if argv[1:4] == ['-4', 'route', 'show']:
                return 0, f'default via {self.gateway} dev eth0 proto dhcp\n'
            if argv[1:4] == ['-4', 'neigh', 'show']:
                return 0, self.neigh
        if argv[0] == 'timedatectl':
            return 0, 'yes\n' if self.synced else 'no\n'
        if argv[:2] == ['systemctl', 'restart']:
            if self.on_restart is not None:
                self.on_restart(self)
            if self.restart_failures > 0:
                self.restart_failures -= 1
                return 1, ''
            return 0, ''
        if argv[:2] == ['systemctl', 'try-restart']:
            return self.try_restart_rc, ''
        return 0, ''

    def sntp_usable(self, addr):
        return addr in self.usable_set

    def realtime(self):
        if self.realtime_raises > 0:
            self.realtime_raises -= 1
            raise RuntimeError('clock')
        return self.mono + self.offset

    def monotonic(self):
        return self.mono

    def sleep(self, seconds):
        self.mono += seconds
        self.cycles += 1
        if self.script is not None:
            self.script(self)

    # ── 集計 ──
    def count(self, *prefix):
        n = len(prefix)
        return sum(1 for c in self.commands if tuple(c[:n]) == prefix)

    @property
    def restarts(self):
        return self.count('systemctl', 'restart', 'systemd-timesyncd')

    @property
    def try_restarts(self):
        return self.count('systemctl', 'try-restart')


def make(system, dry_run=False):
    import io
    out = io.StringIO()
    return rts.Service(system, dry_run=dry_run, out=out), out


def loop(system, cycles, dry_run=False):
    svc, out = make(system, dry_run)
    rts.run_loop(svc, max_cycles=cycles)
    return svc, out.getvalue()


# ── (a)(b) 制御 PC を見つけたら 1 回だけ替える ───────────────
def test_a_controller_seen_twice_writes_and_restarts_once():
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=FIXED, controllers=[CTRL])
    loop(s, 7)
    assert len(s.writes) == 1
    assert s.writes[0] == (rts.DROPIN_PATH, dropin_text(CTRL))
    assert s.restarts == 1
    # 同じ相手のまま回し続けても増えない
    svc, _ = make(s)
    rts.run_loop(svc, max_cycles=5)
    assert len(s.writes) == 1 and s.restarts == 1


def test_a_first_cycle_alone_does_not_switch_to_controller():
    """1 周期だけ見えた制御 PC には替えない（confirm 2 回）。"""
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=FIXED, controllers=[CTRL])
    loop(s, 1)
    assert s.writes == [] and s.restarts == 0


def test_a_fresh_boot_writes_fixed_first_then_controller():
    """/run が空の起動直後は、まず ②、制御 PC が確かめられたら ① に替える。"""
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=None, controllers=[CTRL])
    loop(s, 4)
    assert [t for _, t in s.writes] == [dropin_text(FIXED), dropin_text(CTRL)]
    assert s.restarts == 2


def test_b_controller_vanishing_changes_nothing():
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=FIXED, controllers=[CTRL])

    def script(sys_):
        if sys_.cycles == 4:
            sys_.controllers = []
    s.script = script
    loop(s, 12)
    assert len(s.writes) == 1 and s.restarts == 1
    assert s.files[rts.DROPIN_PATH] == dropin_text(CTRL)


def test_j_unusable_controller_is_not_chosen():
    """時刻の返事をしない制御 PC には替えない。"""
    s = FakeSystem(usable=(FIXED,), file_addr=FIXED, controllers=[CTRL])
    loop(s, 6)
    assert s.writes == [] and s.restarts == 0


# ── (c) 再起動の失敗はやり直す ────────────────────────────
def test_c_restart_failure_is_retried_next_cycle_then_stops():
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=FIXED, controllers=[CTRL])
    s.restart_failures = 1
    svc, out = make(s)
    rts.run_loop(svc, max_cycles=2)   # 2 周期目で書いて、再起動に失敗
    assert (len(s.writes), s.restarts) == (1, 1)
    rts.run_loop(svc, max_cycles=1)   # 3 周期目: 書き直さず再起動だけやり直す
    assert (len(s.writes), s.restarts) == (1, 2)
    rts.run_loop(svc, max_cycles=5)   # 成功したら止まる
    assert (len(s.writes), s.restarts) == (1, 2)
    assert 'systemd-timesyncd の再起動に失敗' in out.getvalue()


def test_c_write_failure_is_retried_too():
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=FIXED, controllers=[CTRL])
    s.write_failures = 1
    svc, _ = make(s)
    rts.run_loop(svc, max_cycles=2)
    assert (len(s.writes), s.restarts) == (0, 0)
    rts.run_loop(svc, max_cycles=1)
    assert (len(s.writes), s.restarts) == (1, 1)
    rts.run_loop(svc, max_cycles=5)
    assert (len(s.writes), s.restarts) == (1, 1)


# ── (d) 時計の飛び ───────────────────────────────────
def _jump_scenario(jump_s, jump_after_s):
    """制御 PC に替えた時刻から jump_after_s 秒後に、時計を jump_s 秒進める。"""
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=FIXED, controllers=[CTRL])
    state = {'changed_at': None, 'done': False}

    def script(sys_):
        if state['changed_at'] is None and sys_.writes:
            state['changed_at'] = sys_.mono
        if (state['changed_at'] is not None and not state['done']
                and sys_.mono - state['changed_at'] >= jump_after_s):
            sys_.offset += jump_s
            state['done'] = True
    s.script = script
    loop(s, 40)
    return s


def test_d_clock_jump_after_change_restarts_clients_once():
    s = _jump_scenario(1.5, 10)
    assert s.try_restarts == 1
    assert ['systemctl', 'try-restart', 'rplidar.service',
            'rpi_speaker.service'] in s.commands


def test_d_small_jump_does_nothing():
    assert _jump_scenario(0.5, 10).try_restarts == 0


def test_d_jump_after_watch_window_does_nothing():
    assert _jump_scenario(1.5, 61).try_restarts == 0


def test_d_period_is_5s_while_watching_even_when_synced():
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=FIXED, controllers=[CTRL])
    s.synced = True
    svc, _ = make(s)
    delays = []
    orig = s.sleep
    s.sleep = lambda d: (delays.append(d), orig(d))
    rts.run_loop(svc, max_cycles=20)
    assert delays[0] == 15.0 and delays[1] == 5.0       # 替える周期から 5 秒
    assert delays[-1] == 15.0                             # 見張りが終われば 15 秒


# ── (e) dry-run ──────────────────────────────────────
def test_e_dry_run_touches_nothing():
    for file_addr in (FIXED, None):
        s = FakeSystem(usable=(FIXED, CTRL), file_addr=file_addr,
                       controllers=[CTRL])
        _, text = loop(s, 6, dry_run=True)
        assert s.writes == []
        assert s.restarts == 0 and s.try_restarts == 0
        assert 'dry-run' in text and CTRL in text


# ── (f) 起動時に前回の drop-in を引き継ぐ ─────────────────────
def test_f_startup_keeps_previous_dropin_when_usable():
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=CTRL)
    loop(s, 5)
    assert s.writes == [] and s.restarts == 0


# ── (g) 失敗しても周期が続く ────────────────────────────
def test_g_ip_command_raising_does_not_stop_cycles():
    s = FakeSystem(usable=(FIXED,), file_addr=None)
    s.ip_raises = True
    _, text = loop(s, 3)
    assert s.cycles == 2
    assert s.files[rts.DROPIN_PATH] == dropin_text(FIXED)
    assert 'に失敗' in text


def test_i_unexpected_exception_in_cycle_does_not_kill_the_loop():
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=FIXED, controllers=[CTRL])
    s.realtime_raises = 1           # 替える瞬間に時計が読めない
    svc, out = make(s)
    rts.run_loop(svc, max_cycles=2)
    assert s.restarts == 0
    rts.run_loop(svc, max_cycles=2)
    assert s.restarts == 1 and s.files[rts.DROPIN_PATH] == dropin_text(CTRL)
    assert '1 周期に失敗' in out.getvalue()


def test_log_is_throttled_to_once_a_minute():
    s = FakeSystem(usable=(), file_addr=None)   # 使える相手が居ない
    _, text = loop(s, 14)                       # 5 秒 × 13 = 65 秒
    assert text.count('使える時刻の相手が居ない') == 2
    s = FakeSystem(usable=(FIXED,), file_addr=None)
    s.ip_raises = True
    _, text2 = loop(s, 14)
    assert text2.count('自分のアドレスの取得に失敗') == 2


# ── (h) SNTP の 1 往復（本物の UDP）──────────────────────────
class FakeSntpServer:
    def __init__(self, mode):
        self.mode = mode
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.bind(('127.0.0.1', 0))
        self.sock.settimeout(3)
        self.port = self.sock.getsockname()[1]
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()

    def _serve(self):
        try:
            data, src = self.sock.recvfrom(512)
        except OSError:
            return
        if self.mode == 'silent':
            return
        r = bytearray(48)
        r[0], r[1] = 0x24, 2                 # LI=0・版 4・mode 4・stratum 2
        r[24:32] = data[40:48]               # originate = 要求の tx
        r[40:48] = b'\xaa' * 8
        if self.mode == 'li3':
            r[0] = 0xE4
        elif self.mode == 'stratum0':
            r[1] = 0
        elif self.mode == 'wrong_tx':
            r[24:32] = b'\x00' * 8
        self.sock.sendto(bytes(r), src)

    def close(self):
        self.sock.close()


def _probe(mode):
    srv = FakeSntpServer(mode)
    try:
        system = rts.System(sntp_port=srv.port, sntp_timeout_s=0.4)
        return system.sntp_usable('127.0.0.1')
    finally:
        srv.close()


def test_h_sntp_good_reply_is_usable():
    assert _probe('ok') is True


def test_h_sntp_bad_replies_are_not_usable():
    for mode in ('li3', 'stratum0', 'silent', 'wrong_tx'):
        assert _probe(mode) is False, mode


# ── 差し戻しで足した試験（実行部の配線を縛る）──────────────────
def test_k_own_address_in_controller_list_is_never_chosen():
    """制御の一覧に自分のアドレスだけが出ていて、それが時刻を返すと答えても選ばない。"""
    s = FakeSystem(usable=(FIXED, OWN), file_addr=FIXED, controllers=[OWN])
    loop(s, 6)
    assert s.writes == [] and s.restarts == 0


def _neigh_text(*addrs):
    return ''.join(f'{a} dev eth0 lladdr 00:11:22:33:44:{i:02x} REACHABLE\n'
                   for i, a in enumerate(addrs))


def test_l_other_pc_is_chosen_not_own_or_gateway():
    """① も ② も居ないとき、ip neigh の自分・ゲートウェイは除いて本物の PC を選ぶ。
    本物の PC のアドレスが 自分・ゲートウェイより大きい場合と小さい場合の両方。"""
    for own, gw, pc in (('192.168.5.1', '192.168.5.2', '192.168.5.100'),
                        ('192.168.5.200', '192.168.5.201', '192.168.5.100'),
                        ('192.168.5.1', '192.168.5.200', '192.168.5.100')):
        s = FakeSystem(usable=(own, gw, pc), file_addr=None)
        s.own, s.gateway = own, gw
        s.neigh = _neigh_text(own, gw, pc)
        loop(s, 3)
        assert s.files[rts.DROPIN_PATH] == dropin_text(pc), (own, gw, pc)
        assert len(s.writes) == 1 and s.restarts == 1


def test_m_clock_jump_during_restart_call_is_detected():
    """替える直前の時計の差を覚える。再起動の呼び出しの最中に飛んでも拾う。"""
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=FIXED, controllers=[CTRL])
    s.on_restart = lambda sys_: setattr(sys_, 'offset', sys_.offset + 1.5)
    loop(s, 10)
    assert s.restarts == 1
    assert s.try_restarts == 1


def test_n_controller_only_in_tcp6_is_used():
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=FIXED)
    s.tcp6_controllers = [CTRL]
    loop(s, 4)
    assert s.files[rts.DROPIN_PATH] == dropin_text(CTRL)
    assert len(s.writes) == 1 and s.restarts == 1


def test_o_failed_try_restart_is_not_retried():
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=FIXED, controllers=[CTRL])
    s.try_restart_rc = 1
    s.on_restart = lambda sys_: setattr(sys_, 'offset', sys_.offset + 1.5)
    _, text = loop(s, 20)
    assert s.try_restarts == 1
    assert 'try-restart' in text and '失敗' in text


def test_p_dropin_path_is_literal():
    """置き場所は文字列でじかに縛る（定数を使うと両方ずれても緑になる）。"""
    s = FakeSystem(usable=(FIXED, CTRL), file_addr=None)
    loop(s, 2)
    assert [p for p, _ in s.writes] == [
        '/run/systemd/timesyncd.conf.d/50-th-time-source.conf']


class FakeSock:
    """UDP ソケットの偽物。replies は (送り元, 作り方) の並びで、尽きたら timeout。"""
    replies = []

    def __init__(self, *a, **k):
        self.sent = None
        self.queue = list(FakeSock.replies)

    def sendto(self, data, dest):
        self.sent = data

    def settimeout(self, t):
        pass

    def recvfrom(self, n):
        if not self.queue:
            raise socket.timeout()
        src = self.queue.pop(0)
        r = bytearray(48)
        r[0], r[1] = 0x24, 2
        r[24:32] = self.sent[40:48]
        r[40:48] = b'\xaa' * 8
        return bytes(r), (src, 123)

    def close(self):
        pass


def test_q_reply_from_another_source_is_ignored(monkeypatch):
    monkeypatch.setattr(rts.socket, 'socket', FakeSock)
    system = rts.System(sntp_timeout_s=0.3)
    FakeSock.replies = ['10.0.0.9']                  # 別の相手だけ → 使えない
    assert system.sntp_usable('10.0.0.5') is False
    FakeSock.replies = ['10.0.0.9', '10.0.0.5']      # 別の相手のあと本人 → 使える
    assert system.sntp_usable('10.0.0.5') is True
