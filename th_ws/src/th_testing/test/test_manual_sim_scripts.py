"""test_manual_sim_scripts.py — manual_sim.sh / .cmd / container_entry.sh の試験。

起動口の --dry-run（docker を起動しない）と構文検査までを確かめる。
docker・wsl は起動しない。
"""
import glob
import json
import os
import shutil
import socket
import subprocess
import time

import pytest

_TEST_DIR = os.path.dirname(os.path.abspath(__file__))
_TH_WS = os.path.abspath(os.path.join(_TEST_DIR, '..', '..', '..'))
_REPO = os.path.dirname(_TH_WS)
_SH = os.path.join(_TH_WS, 'scripts', 'manual_sim.sh')
_CMD = os.path.join(_TH_WS, 'manual_sim.cmd')
_ENTRY = os.path.join(_TH_WS, 'sim_viewer', 'container_entry.sh')
_SIM_SH = os.path.join(_REPO, 'sim.sh')
_SIM_CMD = os.path.join(_REPO, 'sim.cmd')
_SIM_SETUP = os.path.join(_TH_WS, 'scripts', 'sim_setup_docker.sh')
BASH = shutil.which('bash')


def _bash_path(path):
    """Windows パスを git-bash の POSIX パスへ寄せる（cygpath があれば）。"""
    if os.name != 'nt':
        return path
    cygpath = shutil.which('cygpath')
    if cygpath:
        result = subprocess.run(
            [cygpath, '-u', path], stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, timeout=30)
        if result.returncode == 0:
            return result.stdout.strip()
    posix = path.replace('\\', '/')
    if len(posix) >= 2 and posix[1] == ':' and posix[0].isalpha():
        return '/' + posix[0].lower() + posix[2:]
    return posix


def _run_bash(args, cwd=None, env=None):
    full_env = dict(os.environ)
    full_env['PYTHONIOENCODING'] = 'utf-8'
    if env:
        full_env.update(env)
    return subprocess.run(
        [BASH, _SH] + args, cwd=cwd, env=full_env,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding='utf-8', errors='replace', timeout=60)


def _free_ports(count):
    held = []
    ports = []
    try:
        for _i in range(count):
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            sock.bind(('127.0.0.1', 0))
            held.append(sock)
            ports.append(sock.getsockname()[1])
        return ports
    finally:
        for sock in held:
            sock.close()


def _listening_blocker(host, port):
    blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    blocker.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    blocker.bind((host, port))
    blocker.listen(1)
    return blocker


def _make_fake_docker(tmp_path, run_body):
    fakebin = tmp_path / 'fakebin'
    fakebin.mkdir(exist_ok=True)
    shim = fakebin / 'docker'
    shim.write_text(
        '#!/bin/sh\n'
        'if [ -n "$FAKE_DOCKER_RECORD" ]; then '
        'echo "$*" >> "$FAKE_DOCKER_RECORD"; fi\n'
        'case "$1" in\n'
        '  ps) if [ -n "$FAKE_DOCKER_PS_OUTPUT" ]; then '
        'echo "$FAKE_DOCKER_PS_OUTPUT"; fi; exit 0 ;;\n'
        '  image) exit 0 ;;\n'
        '  volume) exit 0 ;;\n'
        f'  run) {run_body} ;;\n'
        '  stop) exit 0 ;;\n'
        'esac\n'
        'exit 0\n', encoding='utf-8')
    subprocess.run([BASH, '-c', f'chmod +x {_bash_path(str(shim))}'],
                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
    return fakebin


def _run_real(tmp_path, fakebin, scene_dir, args, env_extra=None,
              no_webui_build=True):
    wrapper = tmp_path / 'run_manual_sim.sh'
    wrapper.write_text(
        '#!/usr/bin/env bash\n'
        f'export PATH="{_bash_path(str(fakebin))}:$PATH"\n'
        f'exec bash {_bash_path(_SH)} "$@"\n', encoding='utf-8')
    env = dict(os.environ)
    env['PYTHONIOENCODING'] = 'utf-8'
    env['TH_SIM_LOG_DIR'] = _bash_path(str(tmp_path / 'logs'))
    if env_extra:
        env.update(env_extra)
    base = [BASH, _bash_path(str(wrapper)), '--scene', scene_dir]
    if no_webui_build:
        base.append('--no-webui-build')
    return subprocess.run(
        base + args,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding='utf-8', errors='replace',
        env=env, timeout=60)


def _backup_dist(tmp_path):
    dist_dir = os.path.join(_TH_WS, 'web_ui', 'dist')
    backup = tmp_path / 'dist-backup'
    had = os.path.isdir(dist_dir)
    if had:
        shutil.move(dist_dir, str(backup))
    return dist_dir, backup, had


def _restore_dist(dist_dir, backup, had):
    if os.path.isdir(dist_dir):
        shutil.rmtree(dist_dir)
    if had:
        shutil.move(str(backup), dist_dir)


def _ensure_dist():
    dist_index = os.path.join(_TH_WS, 'web_ui', 'dist', 'index.html')
    created = False
    if not os.path.exists(dist_index):
        os.makedirs(os.path.dirname(dist_index), exist_ok=True)
        with open(dist_index, 'w', encoding='utf-8') as f:
            f.write('<html></html>')
        created = True
    return dist_index, created


def _cleanup_dist(dist_index, created):
    if created:
        os.remove(dist_index)
        try:
            os.rmdir(os.path.dirname(dist_index))
        except OSError:
            pass


def _wait_for_record(path, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if path.exists() and path.stat().st_size > 0:
            return True
        time.sleep(0.05)
    return False


@pytest.fixture(scope='module', autouse=True)
def _real_sim_logs_unchanged():
    # 実走の試験は TH_SIM_LOG_DIR を一時フォルダへ寄せる。本物の
    # th_ws/sim_logs/ に試験がログを残していないことを前後で確かめる。
    log_dir = os.path.join(_TH_WS, 'sim_logs')

    def snapshot():
        if not os.path.isdir(log_dir):
            return None
        return sorted(os.listdir(log_dir))

    before = snapshot()
    yield
    after = snapshot()
    assert after == before, (
        f'試験が本物の {log_dir} にログを残した: {before} -> {after}')


@pytest.fixture()
def scene_dir(tmp_path):
    (tmp_path / 'world.world').write_text(
        '<sdf version="1.6"><world name="w"/></sdf>', encoding='utf-8')
    (tmp_path / 'scene.json').write_text(
        json.dumps({'robot': {'pose': [1.5, -2, 0.3]}}), encoding='utf-8')
    return _bash_path(str(tmp_path))


@pytest.mark.skipif(BASH is None, reason='bash が無い')
class TestManualSimSh:
    def test_bash_syntax(self):
        for path in (_SH, _ENTRY, _SIM_SH, _SIM_SETUP):
            if not os.path.exists(path):
                pytest.skip(f'{path} が無い（ホストで実行すること）')
            result = subprocess.run(
                [BASH, '-n', path], stdout=subprocess.PIPE,
                stderr=subprocess.PIPE, text=True, timeout=30)
            assert result.returncode == 0, result.stderr

    def test_sim_cmd_is_crlf(self):
        with open(_SIM_CMD, 'rb') as f:
            data = f.read()
        assert not data.startswith(b'\xef\xbb\xbf'), 'BOM なし'
        assert b'\r\n' in data
        assert b'\n' not in data.replace(b'\r\n', b''), 'CRLF だけ'
        lines = data.decode('utf-8').splitlines()
        assert lines[0].strip() == '@echo off'
        assert 'chcp 65001 >nul' in lines[1]

    def test_dry_run_prints_docker_run(self, scene_dir):
        result = _run_bash(['--scene', scene_dir, '--dry-run'])
        assert result.returncode == 0, result.stderr
        out = result.stdout
        for needle in (
            'docker run --rm --name th_manual_sim',
            '--shm-size 1g',
            'ROS_DOMAIN_ID=81',
            'GAZEBO_MODEL_DATABASE_URI=',
            'MANUAL_SIM_ROBOT_X=1.5',
            'MANUAL_SIM_ROBOT_Y=-2.0',
            'MANUAL_SIM_ROBOT_YAW=0.3',
            ':/manual_src/src:ro',
            ':/manual_src/scripts:ro',
            ':/manual_src/sim_viewer:ro',
            ':/manual_src/web_ui/dist:ro',
            ':/scene:ro',
            'th_manual_sim_ws:/root/th_ws',
            'th_manual_sim_data:/root/th_data',
            'th-manual-sim:latest',
            'container_entry.sh',
        ):
            assert needle in out, f'dry-run の出力に {needle} が無い: {out}'
        assert '--ipc' not in out
        # run は既定ブリッジで、公開は 127.0.0.1 だけ（--lan なし）。
        # 旧方式（ホストネットワーク・SHM だけの DDS）は無いこと。
        import re

        run_lines = [line for line in out.splitlines()
                     if line.startswith('+ docker run')]
        assert len(run_lines) == 1
        run_line = run_lines[0]
        assert '--network' not in run_line
        assert 'FASTDDS_BUILTIN_TRANSPORTS' not in run_line
        specs = re.findall(r'-p (\S+):(\d+):(\d+)', run_line)
        assert len(specs) == 4, specs
        assert all(host == '127.0.0.1' and left == right
                   for host, left, right in specs), specs

    def test_dry_run_default_scene_and_image(self, scene_dir, tmp_path):
        # --scene default で panel_room を強制する（既定シーンの有無に寄らない）。
        # dist の有無と時刻に結果が左右されないよう、退避してから走らせる。
        dist_dir, backup, had = _backup_dist(tmp_path)
        try:
            result = _run_bash(
                ['--scene', 'default', '--dry-run', '--lan',
                 '--image', 'example/sim:v1'])
        finally:
            _restore_dist(dist_dir, backup, had)
        assert result.returncode == 0, result.stderr
        out = result.stdout
        assert 'MANUAL_SIM_ROBOT_X=-4.0' in out
        assert 'MANUAL_SIM_ROBOT_Y=-3.0' in out
        assert 'MANUAL_SIM_LAN=1' in out
        # --lan のときだけ公開を 0.0.0.0 にする。
        import re

        run_line = [line for line in out.splitlines()
                    if line.startswith('+ docker run')][0]
        specs = re.findall(r'-p (\S+):(\d+):(\d+)', run_line)
        assert len(specs) == 4
        assert all(host == '0.0.0.0' and left == right
                   for host, left, right in specs), specs
        assert 'docker build --network host -t example/sim:v1 -' in out
        assert '/Dockerfile' in out
        # node_modules が無い環境では、ビルドの前に npm ci が出る。
        if not os.path.isdir(os.path.join(_TH_WS, 'web_ui', 'node_modules')):
            assert 'npm run build' in out and 'npm ci' in out
            assert out.index('npm ci') < out.index('npm run build')

    def test_fk_default_scene_via_fake_git(self, tmp_path):
        # 本体リポジトリの隣に fk-simulation の既定シーンがある場合に使うこと。
        # git は偽物に差し替え、シーンは一時フォルダの偽構成で作る（中身は読まない）。
        main_repo = tmp_path / 'mainrepo'
        (main_repo / '.git').mkdir(parents=True)
        fk = tmp_path / 'fk-simulation' / 'scenes' / 'site' / 'out' / 'site'
        fk.mkdir(parents=True)
        (fk / 'world.world').write_text('<sdf/>', encoding='utf-8')
        (fk / 'scene.json').write_text(
            json.dumps({'robot': {'pose': [9, 8, 0.0]}}), encoding='utf-8')
        fakebin = tmp_path / 'fakebin'
        fakebin.mkdir()
        common = _bash_path(str(main_repo / '.git'))
        shim = fakebin / 'git'
        shim.write_text(f"#!/bin/sh\necho '{common}'\n", encoding='utf-8')
        # Windows の git-bash では実行権限の付与に bash の chmod が要る。
        subprocess.run([BASH, '-c', f'chmod +x {_bash_path(str(shim))}'],
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        # PATH の差し替えは bash の中で行うラッパー経由にする
        # （Windows の環境変数 PATH では順序が保証されないため）。
        wrapper = tmp_path / 'run_manual_sim.sh'
        wrapper.write_text(
            '#!/usr/bin/env bash\n'
            f'export PATH="{_bash_path(str(fakebin))}:$PATH"\n'
            f'exec bash {_bash_path(_SH)} "$@"\n', encoding='utf-8')

        def run_wrapped(args):
            full_env = dict(os.environ)
            full_env['PYTHONIOENCODING'] = 'utf-8'
            return subprocess.run(
                [BASH, _bash_path(str(wrapper))] + args,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', errors='replace',
                env=full_env, timeout=60)

        result = run_wrapped(['--dry-run'])
        assert result.returncode == 0, result.stderr
        out = result.stdout
        assert 'fk-simulation/scenes/site/out/site' in out
        assert 'MANUAL_SIM_ROBOT_X=9.0' in out
        # --scene default で panel_room を強制できる。
        forced = run_wrapped(['--scene', 'default', '--dry-run'])
        assert forced.returncode == 0, forced.stderr
        assert 'MANUAL_SIM_ROBOT_X=-4.0' in forced.stdout
        assert 'fk-simulation/scenes/site/out/site' not in forced.stdout

    def test_dry_run_env_scene(self, scene_dir):
        result = _run_bash(['--dry-run'], env={'TH_SIM_SCENE_DIR': scene_dir})
        assert result.returncode == 0, result.stderr
        assert 'MANUAL_SIM_ROBOT_X=1.5' in result.stdout
        assert ':/scene:ro' in result.stdout

    def test_missing_world_rejected(self, tmp_path):
        (tmp_path / 'scene.json').write_text('{}', encoding='utf-8')
        result = _run_bash(['--scene', _bash_path(str(tmp_path)), '--dry-run'])
        assert result.returncode != 0
        assert 'world.world' in (result.stdout + result.stderr)

    def test_bad_robot_pose_rejected(self, tmp_path):
        (tmp_path / 'world.world').write_text('<sdf/>', encoding='utf-8')
        (tmp_path / 'scene.json').write_text(
            json.dumps({'robot': {}}), encoding='utf-8')
        result = _run_bash(['--scene', _bash_path(str(tmp_path)), '--dry-run'])
        assert result.returncode != 0

    def test_unknown_arg_rejected(self):
        result = _run_bash(['--nope'])
        assert result.returncode == 2

    def test_real_run_port_check_with_fake_docker(self, scene_dir, tmp_path):
        # docker は偽 shim にし、スクリプトを本当に動かす（--dry-run ではない）。
        fakebin = tmp_path / 'fakebin'
        fakebin.mkdir(exist_ok=True)
        shim = fakebin / 'docker'
        shim.write_text(
            '#!/bin/sh\n'
            'case "$1" in\n'
            '  ps) if [ -n "${FAKE_DOCKER_PS_OUTPUT:-}" ]; then '
            'echo "$FAKE_DOCKER_PS_OUTPUT"; fi; exit 0 ;;\n'
            '  image) exit 0 ;;\n'
            '  run) echo "fake docker run $*"; exit 0 ;;\n'
            '  stop) exit 0 ;;\n'
            'esac\n'
            'exit 0\n', encoding='utf-8')
        subprocess.run([BASH, '-c', f'chmod +x {_bash_path(str(shim))}'],
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        wrapper = tmp_path / 'run_manual_sim.sh'
        wrapper.write_text(
            '#!/usr/bin/env bash\n'
            f'export PATH="{_bash_path(str(fakebin))}:$PATH"\n'
            f'exec bash {_bash_path(_SH)} "$@"\n', encoding='utf-8')

        def free_ports(count):
            held = []
            ports = []
            try:
                for _i in range(count):
                    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                    sock.bind(('127.0.0.1', 0))
                    held.append(sock)
                    ports.append(sock.getsockname()[1])
                return ports
            finally:
                for sock in held:
                    sock.close()

        def run_script(extra_args, env_extra=None):
            env = dict(os.environ)
            env['PYTHONIOENCODING'] = 'utf-8'
            env['TH_SIM_LOG_DIR'] = _bash_path(str(tmp_path / 'logs'))
            if env_extra:
                env.update(env_extra)
            start = time.monotonic()
            result = subprocess.run(
                [BASH, _bash_path(str(wrapper)),
                 '--scene', scene_dir, '--no-webui-build'] + extra_args,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', errors='replace',
                env=env, timeout=60)
            return result, time.monotonic() - start

        # dist が無い環境でも実走できるよう、最小の index.html を一時的に置く。
        dist_index = os.path.join(_TH_WS, 'web_ui', 'dist', 'index.html')
        created_index = False
        if not os.path.exists(dist_index):
            os.makedirs(os.path.dirname(dist_index), exist_ok=True)
            with open(dist_index, 'w', encoding='utf-8') as f:
                f.write('<html></html>')
            created_index = True
        def listening_blocker(host, port):
            blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            # 実サービス（node・docker 等）と同じく SO_REUSEADDR つきで塞ぐ。
            blocker.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            blocker.bind((host, port))
            blocker.listen(1)
            return blocker

        try:
            # 空きポートなら数秒以内に偽 docker run まで進む（空き番号を使う）。
            ports = free_ports(2)
            ports_env = {'TH_MANUAL_SIM_PORTS': ' '.join(map(str, ports))}
            result, elapsed = run_script([], ports_env)
            assert result.returncode == 0, result.stderr
            assert 'fake docker run' in result.stdout
            # 偽 docker に渡った引数でも、公開は 127.0.0.1 だけ（--lan なし）。
            assert result.stdout.count('-p 127.0.0.1:') == 4, result.stdout
            assert '--network host' not in result.stdout
            assert elapsed < 10, f'空きポートなのに {elapsed:.1f} 秒かかった'

            # 実際にポートを塞ぐと、その番号を出して落ちる（--lan 含む）。
            for host, port, extra in (
                    ('127.0.0.1', ports[0], []),
                    ('0.0.0.0', ports[1], ['--lan'])):
                blocker = listening_blocker(host, port)
                try:
                    result, elapsed = run_script(extra, ports_env)
                finally:
                    blocker.close()
                assert result.returncode != 0
                assert str(port) in (result.stdout + result.stderr)
                assert 'fake docker run' not in result.stdout
                assert elapsed < 10, f'占有ポートの検出に {elapsed:.1f} 秒かかった'

            # コンテナ点検はポート点検より先（両方当たってもコンテナのエラー）。
            blocker = listening_blocker('127.0.0.1', ports[0])
            try:
                result, _elapsed = run_script(
                    [], {**ports_env, 'FAKE_DOCKER_PS_OUTPUT': 'abc123'})
            finally:
                blocker.close()
            assert result.returncode != 0
            assert 'コンテナ th_manual_sim はすでに起動中' in (
                result.stdout + result.stderr)
            assert 'fake docker run' not in result.stdout

            # bind できず接続もできない間は「後片付けを待っています」を
            # 1 回だけ出し、塞ぎが解けたら進む（待ち時間は試験用に短くする）。
            import threading

            port_wait, = free_ports(1)
            bound_only = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            bound_only.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            bound_only.bind(('127.0.0.1', port_wait))  # listen しない。
            releaser = threading.Timer(2.5, bound_only.close)
            releaser.start()
            try:
                result, elapsed = run_script([], {
                    'TH_MANUAL_SIM_PORTS': str(port_wait),
                    'TH_MANUAL_SIM_PORT_WAIT_SEC': '30',
                    'TH_MANUAL_SIM_PORT_WAIT_INTERVAL_SEC': '1',
                })
            finally:
                releaser.cancel()
                bound_only.close()
            assert result.returncode == 0, result.stderr
            assert 'fake docker run' in result.stdout
            assert result.stderr.count(
                '前回の接続の後片付けを待っています') == 1
            assert elapsed < 10

            # 待ち切っても塞ぎが解けなければ、そのポート番号で落ちる。
            port_stuck, = free_ports(1)
            stuck = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            stuck.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            stuck.bind(('127.0.0.1', port_stuck))
            try:
                result, elapsed = run_script([], {
                    'TH_MANUAL_SIM_PORTS': str(port_stuck),
                    'TH_MANUAL_SIM_PORT_WAIT_SEC': '2',
                    'TH_MANUAL_SIM_PORT_WAIT_INTERVAL_SEC': '1',
                })
            finally:
                stuck.close()
            assert result.returncode != 0
            assert str(port_stuck) in (result.stdout + result.stderr)
            assert result.stderr.count(
                '前回の接続の後片付けを待っています') == 1
            assert 'fake docker run' not in result.stdout
            assert elapsed < 10
        finally:
            if created_index:
                os.remove(dist_index)
                try:
                    os.rmdir(os.path.dirname(dist_index))
                except OSError:
                    pass

    def test_no_dev_tcp_left_in_script(self):
        text = open(_SH, encoding='utf-8').read()
        assert '/dev/tcp' not in text
        assert 'SO_REUSEADDR' in text
        assert 'bind' in text

    def test_hup_stops_container(self):
        text = open(_SH, encoding='utf-8').read()
        assert 'trap forward_stop INT TERM HUP' in text
        assert 'docker stop th_manual_sim' in text


@pytest.mark.skipif(BASH is None, reason='bash が無い')
class TestManualSimOpenAndLog:
    def _make_opener(self, tmp_path, record):
        if os.name == 'nt':
            opener = tmp_path / 'opener.cmd'
            opener.write_text(
                '@echo off\r\n'
                'echo %1 >> "%FAKE_OPEN_RECORD%"\r\n', encoding='utf-8')
        else:
            opener = tmp_path / 'opener.sh'
            opener.write_text(
                '#!/bin/sh\n'
                'echo "$1" >> "$FAKE_OPEN_RECORD"\n', encoding='utf-8')
            subprocess.run(
                [BASH, '-c', f'chmod +x {_bash_path(str(opener))}'],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        return opener

    def test_open_only_once_with_open_flag(self, scene_dir, tmp_path):
        record = tmp_path / 'opened.txt'
        opener = self._make_opener(tmp_path, record)
        port, = _free_ports(1)
        common = {
            'TH_MANUAL_SIM_PORTS': str(port),
            'TH_SIM_OPEN_CMD': str(opener),
            'FAKE_OPEN_RECORD': str(record),
            'TH_SIM_LOG_DIR': _bash_path(str(tmp_path / 'logs')),
        }
        dist_index, created = _ensure_dist()
        try:
            # 開く: が 2 回出ても、開くのは 1 回だけ。
            fakebin = _make_fake_docker(
                tmp_path,
                'echo "fake docker run $*"; '
                'echo "開く: http://localhost:8090/"; '
                'sleep 0.5; '
                'echo "開く: http://localhost:8090/"; exit 0')
            result = _run_real(tmp_path, fakebin, scene_dir, ['--open'], common)
            assert result.returncode == 0, result.stderr
            assert _wait_for_record(record), 'ブラウザを開くコマンドが呼ばれない'
            lines = [line.strip() for line in
                     record.read_text(encoding='utf-8').splitlines()
                     if line.strip()]
            assert lines == ['http://localhost:8090/'], lines

            # --open なしでは開かない。
            if record.exists():
                record.unlink()
            fakebin = _make_fake_docker(
                tmp_path,
                'echo "fake docker run $*"; '
                'echo "開く: http://localhost:8090/"; exit 0')
            result = _run_real(tmp_path, fakebin, scene_dir, [], common)
            assert result.returncode == 0, result.stderr
            time.sleep(0.5)
            assert not record.exists()
            assert '開く: http://localhost:8090/' in result.stdout

            # 開く: が出ないまま終わったら開かず、見張りのプロセスも残らない
            # （残っていれば標準出力のパイプが閉じず、ここで止まる）。
            if record.exists():
                record.unlink()
            fakebin = _make_fake_docker(
                tmp_path, 'echo "fake docker run $*"; exit 0')
            start = time.monotonic()
            result = _run_real(tmp_path, fakebin, scene_dir, ['--open'], common)
            elapsed = time.monotonic() - start
            assert result.returncode == 0, result.stderr
            assert elapsed < 20, f'見張りが残って終わらない（{elapsed:.1f} 秒）'
            assert not record.exists()
        finally:
            _cleanup_dist(dist_index, created)

    def test_open_line_split_in_middle_of_char_and_url(self, scene_dir,
                                                       tmp_path):
        record = tmp_path / 'opened.txt'
        opener = self._make_opener(tmp_path, record)
        port, = _free_ports(1)
        common = {
            'TH_MANUAL_SIM_PORTS': str(port),
            'TH_SIM_OPEN_CMD': str(opener),
            'FAKE_OPEN_RECORD': str(record),
            'TH_SIM_LOG_DIR': _bash_path(str(tmp_path / 'logs')),
        }
        dist_index, created = _ensure_dist()
        try:
            # 「開」の文字の途中と URL の途中で、0.3 秒ずつ間を空けて出す。
            fakebin = _make_fake_docker(
                tmp_path,
                'echo "fake docker run"; '
                "printf '\\351\\226'; sleep 0.3; "
                "printf '\\213\\343\\201\\217: http://localhost:'; "
                'sleep 0.3; '
                "printf '80\\n'; sleep 0.3; exit 0")
            result = _run_real(
                tmp_path, fakebin, scene_dir, ['--open'], common)
            assert result.returncode == 0, result.stderr
            assert '\ufffd' not in result.stdout, result.stdout
            assert '開く: http://localhost:80' in result.stdout
            assert _wait_for_record(record), 'ブラウザを開くコマンドが呼ばれない'
            lines = [line.strip() for line in
                     record.read_text(encoding='utf-8').splitlines()
                     if line.strip()]
            assert lines == ['http://localhost:80'], lines
        finally:
            _cleanup_dist(dist_index, created)

    def test_log_contains_output_and_exit_code(self, scene_dir, tmp_path):
        log_dir = tmp_path / 'logs'
        port, = _free_ports(1)
        common = {
            'TH_MANUAL_SIM_PORTS': str(port),
            'TH_SIM_LOG_DIR': _bash_path(str(log_dir)),
        }
        dist_index, created = _ensure_dist()
        try:
            fakebin = _make_fake_docker(
                tmp_path,
                'echo "fake docker run $*"; echo "docker-msg"; exit 3')
            result = _run_real(tmp_path, fakebin, scene_dir, [], common)
            # 終了コードは docker のものがそのまま返る（0 以外でも）。
            assert result.returncode == 3, result.stderr
            assert 'fake docker run' in result.stdout
            assert 'docker-msg' in result.stdout
            logs = sorted(log_dir.glob('*.log'))
            assert len(logs) == 1, logs
            text = logs[0].read_text(encoding='utf-8', errors='replace')
            assert 'fake docker run' in text
            assert 'docker-msg' in text
            git = shutil.which('git')
            expected = None
            if git:
                commit = subprocess.run(
                    [git, '-C', _REPO, 'rev-parse', '--short', 'HEAD'],
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    text=True, timeout=30)
                if commit.returncode == 0:
                    expected = commit.stdout.strip()
            if expected:
                assert f'コミット: {expected}' in text, text
            else:
                assert 'コミット:' in text
            assert '引数:' in text
            assert 'ログ:' in result.stdout
            assert logs[0].name in result.stdout

            # 置き場が作れなくても起動する（注意を出すだけ）。
            blocker = tmp_path / 'blocker'
            blocker.write_text('not a dir', encoding='utf-8')
            env = dict(common)
            env['TH_SIM_LOG_DIR'] = _bash_path(str(blocker / 'sub'))
            fakebin = _make_fake_docker(
                tmp_path, 'echo "fake docker run $*"; exit 0')
            result = _run_real(tmp_path, fakebin, scene_dir, [], env)
            assert result.returncode == 0, result.stderr
            assert 'fake docker run' in result.stdout
            assert 'ログの置き場を作れません' in result.stderr
            assert 'ログ:' not in result.stdout
        finally:
            _cleanup_dist(dist_index, created)


@pytest.mark.skipif(BASH is None, reason='bash が無い')
class TestManualSimReportValues:
    """画面の「バグ報告」に書く値が、コンテナとサーバまで届くこと。"""

    def test_commit_log_and_scene_are_passed_to_docker(self, scene_dir,
                                                       tmp_path):
        log_dir = tmp_path / 'logs'
        port, = _free_ports(1)
        common = {
            'TH_MANUAL_SIM_PORTS': str(port),
            'TH_SIM_LOG_DIR': _bash_path(str(log_dir)),
            'MANUAL_SIM_COMMIT': 'stale-from-shell',
            'MANUAL_SIM_LOG_NAME': 'stale-from-shell',
        }
        fakebin = _make_fake_docker(
            tmp_path,
            'echo "args: $*"; echo "commit=[$MANUAL_SIM_COMMIT]"; '
            'echo "log=[$MANUAL_SIM_LOG_NAME]"; exit 0')
        dist_index, created = _ensure_dist()
        try:
            result = _run_real(tmp_path, fakebin, scene_dir, [], common)
            assert result.returncode == 0, result.stderr
            log, = log_dir.glob('*.log')
            assert f'log=[{log.name}]' in result.stdout, result.stdout
            head = log.read_text(encoding='utf-8').splitlines()[1]
            assert head.startswith('コミット: ')
            commit = head[len('コミット: '):]
            assert commit and commit != 'stale-from-shell'
            assert f'commit=[{commit}]' in result.stdout, result.stdout
            # 値なしの -e は docker が呼び出し側の環境から写す。
            assert '-e MANUAL_SIM_COMMIT -e MANUAL_SIM_LOG_NAME ' in result.stdout
            # 渡されたシーンは公開のものと分からないので 0。
            assert 'MANUAL_SIM_DEFAULT_SCENE=0' in result.stdout

            # ログを作れなかったら、名前は空で渡す。
            blocker = tmp_path / 'blocker'
            blocker.write_text('not a dir', encoding='utf-8')
            result = _run_real(
                tmp_path, fakebin, scene_dir, [],
                {**common, 'TH_SIM_LOG_DIR': _bash_path(str(blocker / 'sub'))})
            assert result.returncode == 0, result.stderr
            assert 'log=[]' in result.stdout, result.stdout
        finally:
            _cleanup_dist(dist_index, created)

    def test_only_panel_room_is_the_default_scene(self, scene_dir):
        result = _run_bash(['--scene', 'default', '--dry-run'])
        assert 'MANUAL_SIM_DEFAULT_SCENE=1' in result.stdout, result.stderr
        result = _run_bash(['--scene', scene_dir, '--dry-run'])
        assert 'MANUAL_SIM_DEFAULT_SCENE=0' in result.stdout, result.stderr

    def test_entry_passes_values_to_server(self, tmp_path):
        # container_entry.sh のサーバの引数を組み立てる所だけを本当に動かす。
        text = open(_ENTRY, encoding='utf-8').read()
        start = text.index('SERVER_ARGS=(')
        block = text[start:text.index('python3 "$WS/sim_viewer/sim_view_server.py"')]
        driver = tmp_path / 'driver.sh'
        driver.write_text(block + '\nprintf "%s|" "${SERVER_ARGS[@]}"\n',
                          encoding='utf-8')

        def run(env):
            full_env = {k: v for k, v in os.environ.items()
                        if not k.startswith('MANUAL_SIM_')}
            full_env.update(env)
            return subprocess.run(
                [BASH, _bash_path(str(driver))], env=full_env,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                encoding='utf-8', timeout=30).stdout

        out = run({'MANUAL_SIM_COMMIT': 'abc1234',
                   'MANUAL_SIM_LOG_NAME': 'x y.log',
                   'MANUAL_SIM_DEFAULT_SCENE': '1'})
        assert '|--commit|abc1234|--log-name|x y.log|--default-scene|' in out
        for env in ({}, {'MANUAL_SIM_DEFAULT_SCENE': '0'}):
            out = run(env)
            assert '|--commit||--log-name||' in out, out
            assert '--default-scene' not in out


@pytest.mark.skipif(BASH is None, reason='bash が無い')
class TestManualSimResetData:
    def test_volume_removed_after_checks_and_before_run(self, scene_dir,
                                                        tmp_path):
        record = tmp_path / 'docker-record.txt'
        port, = _free_ports(1)
        common = {
            'TH_MANUAL_SIM_PORTS': str(port),
            'FAKE_DOCKER_RECORD': str(record),
            'TH_SIM_LOG_DIR': _bash_path(str(tmp_path / 'logs')),
        }
        dist_index, created = _ensure_dist()
        try:
            fakebin = _make_fake_docker(
                tmp_path, 'echo "fake docker run $*"; exit 0')

            # --reset-data では volume rm が run より前に 1 回だけ。
            result = _run_real(
                tmp_path, fakebin, scene_dir, ['--reset-data'], common)
            assert result.returncode == 0, result.stderr
            lines = record.read_text(encoding='utf-8').splitlines()
            removes = [i for i, line in enumerate(lines)
                       if line.startswith('volume rm ')]
            runs = [i for i, line in enumerate(lines)
                    if line.startswith('run ')]
            assert len(removes) == 1, lines
            assert lines[removes[0]] == 'volume rm th_manual_sim_data', lines
            assert runs and removes[0] < runs[0], lines
            assert not any('th_manual_sim_ws' in line for line in lines
                           if line.startswith('volume rm ')), lines

            # 付けなければ volume rm は呼ばれない。
            record.unlink()
            result = _run_real(tmp_path, fakebin, scene_dir, [], common)
            assert result.returncode == 0, result.stderr
            lines = record.read_text(encoding='utf-8').splitlines()
            assert not any(line.startswith('volume rm ') for line in lines), \
                lines

            # コンテナが起動中なら volume rm は呼ばれない。
            record.unlink()
            result = _run_real(
                tmp_path, fakebin, scene_dir, ['--reset-data'],
                {**common, 'FAKE_DOCKER_PS_OUTPUT': 'abc123'})
            assert result.returncode != 0
            lines = record.read_text(encoding='utf-8').splitlines()
            assert not any(line.startswith('volume rm ') for line in lines), \
                lines

            # ポートが使用中なら volume rm は呼ばれない。
            record.unlink()
            blocker = _listening_blocker('127.0.0.1', port)
            try:
                result = _run_real(
                    tmp_path, fakebin, scene_dir, ['--reset-data'], common)
            finally:
                blocker.close()
            assert result.returncode != 0
            lines = record.read_text(encoding='utf-8').splitlines()
            assert not any(line.startswith('volume rm ') for line in lines), \
                lines

            # --dry-run では消さずに表示だけ（docker も呼ばない）。
            record.unlink()
            result = _run_real(
                tmp_path, fakebin, scene_dir,
                ['--reset-data', '--dry-run'], common)
            assert result.returncode == 0, result.stderr
            assert 'docker volume rm th_manual_sim_data' in result.stdout
            assert not record.exists()

            # ビルドが失敗したときは volume rm を呼ばない。
            record.unlink(missing_ok=True)
            dist_dir, backup, had = _backup_dist(tmp_path)
            try:
                os.makedirs(dist_dir, exist_ok=True)
                old = os.path.join(dist_dir, 'index.html')
                with open(old, 'w', encoding='utf-8') as f:
                    f.write('<html>old-dist</html>')
                old_time = time.time() - 100000
                os.utime(old, (old_time, old_time))
                fakebin_fail = _make_fake_docker(tmp_path, 'exit 1')
                result = _run_real(
                    tmp_path, fakebin_fail, scene_dir,
                    ['--reset-data', '--webui-docker'], common,
                    no_webui_build=False)
            finally:
                _restore_dist(dist_dir, backup, had)
            assert result.returncode != 0
            lines = record.read_text(encoding='utf-8').splitlines()
            assert not any(line.startswith('volume rm ') for line in lines), \
                lines
        finally:
            _cleanup_dist(dist_index, created)


def _run_without_npm(tmp_path, fakebin, scene_dir, args, env_extra=None):
    wrapper = tmp_path / 'run_no_npm.sh'
    wrapper.write_text(
        '#!/usr/bin/env bash\n'
        f'export PATH="{_bash_path(str(fakebin))}:$PATH"\n'
        'export PATH="$(printf "%s" "$PATH" | tr ":" "\\n" '
        '| grep -vi node | paste -sd: -)"\n'
        f'exec bash {_bash_path(_SH)} "$@"\n', encoding='utf-8')
    env = dict(os.environ)
    env['PYTHONIOENCODING'] = 'utf-8'
    env['TH_SIM_LOG_DIR'] = _bash_path(str(tmp_path / 'logs'))
    if env_extra:
        env.update(env_extra)
    return subprocess.run(
        [BASH, _bash_path(str(wrapper)), '--scene', scene_dir] + args,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding='utf-8', errors='replace',
        env=env, timeout=60)


@pytest.mark.skipif(BASH is None, reason='bash が無い')
class TestManualSimWebuiDocker:
    _BUILD_BODY = (
        '__out=""\n'
        'for __a in "$@"; do\n'
        '  case "$__a" in *:/out) __out="${__a%:/out}" ;; esac\n'
        'done\n'
        'if [ -n "$__out" ]; then\n'
        '  echo "<html>new-dist</html>" > "$__out/index.html"\n'
        'fi\n'
        'exit 0\n')

    def _common(self, tmp_path, record):
        port, = _free_ports(1)
        return {
            'TH_MANUAL_SIM_PORTS': str(port),
            'FAKE_DOCKER_RECORD': str(record),
            'TH_SIM_LOG_DIR': _bash_path(str(tmp_path / 'logs')),
        }

    def test_webui_built_in_node_container(self, scene_dir, tmp_path):
        dist_dir, backup, had = _backup_dist(tmp_path)
        record = tmp_path / 'docker-record.txt'
        common = self._common(tmp_path, record)
        try:
            fakebin = _make_fake_docker(tmp_path, self._BUILD_BODY)
            result = _run_real(
                tmp_path, fakebin, scene_dir, ['--webui-docker'], common,
                no_webui_build=False)
            assert result.returncode == 0, result.stdout + result.stderr
            index = os.path.join(dist_dir, 'index.html')
            assert os.path.isfile(index), result.stdout + result.stderr
            assert 'new-dist' in open(index, encoding='utf-8').read()
            text = record.read_text(encoding='utf-8')
            assert 'node:20-bookworm-slim' in text, text
            assert 'npm ci' in text and 'npm run build' in text, text
            assert ':ro' in text and ':/out' in text, text
            assert 'run --rm --name th_manual_sim' in text, text
        finally:
            _restore_dist(dist_dir, backup, had)

    def test_webui_failure_keeps_old_dist(self, scene_dir, tmp_path):
        dist_dir, backup, had = _backup_dist(tmp_path)
        record = tmp_path / 'docker-record.txt'
        common = self._common(tmp_path, record)
        try:
            os.makedirs(dist_dir, exist_ok=True)
            old = os.path.join(dist_dir, 'index.html')
            with open(old, 'w', encoding='utf-8') as f:
                f.write('<html>old-dist</html>')
            old_time = time.time() - 100000
            os.utime(old, (old_time, old_time))
            fakebin = _make_fake_docker(tmp_path, 'exit 1')
            result = _run_real(
                tmp_path, fakebin, scene_dir, ['--webui-docker'], common,
                no_webui_build=False)
            assert result.returncode != 0
            assert 'old-dist' in open(old, encoding='utf-8').read()
            text = record.read_text(encoding='utf-8')
            assert 'run --rm --name th_manual_sim' not in text, text
            leftovers = glob.glob(os.path.join(_TH_WS, 'web_ui', '.dist.*'))
            assert not leftovers, leftovers
        finally:
            _restore_dist(dist_dir, backup, had)

    def test_webui_term_cleans_dist_temp_dir(self, scene_dir, tmp_path):
        dist_dir, backup, had = _backup_dist(tmp_path)
        record = tmp_path / 'docker-record.txt'
        common = self._common(tmp_path, record)
        try:
            os.makedirs(dist_dir, exist_ok=True)
            old = os.path.join(dist_dir, 'index.html')
            with open(old, 'w', encoding='utf-8') as f:
                f.write('<html>old-dist</html>')
            old_time = time.time() - 100000
            os.utime(old, (old_time, old_time))
            started = tmp_path / 'build-started.txt'
            fakebin = _make_fake_docker(
                tmp_path,
                'echo started > "$FAKE_BUILD_STARTED"; '
                'sleep 0.3; kill -TERM "$PPID"; sleep 0.2; exit 1')
            wrapper = tmp_path / 'run_manual_sim.sh'
            wrapper.write_text(
                '#!/usr/bin/env bash\n'
                f'export PATH="{_bash_path(str(fakebin))}:$PATH"\n'
                f'exec bash {_bash_path(_SH)} "$@"\n',
                encoding='utf-8')
            env = dict(os.environ)
            env['PYTHONIOENCODING'] = 'utf-8'
            env['TH_SIM_LOG_DIR'] = _bash_path(str(tmp_path / 'logs'))
            env['FAKE_BUILD_STARTED'] = _bash_path(str(started))
            env.update(common)
            proc = subprocess.Popen(
                [BASH, _bash_path(str(wrapper)), '--scene', scene_dir,
                 '--webui-docker'],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', errors='replace',
                env=env)
            try:
                deadline = time.monotonic() + 10
                while time.monotonic() < deadline and not started.exists():
                    if proc.poll() is not None:
                        break
                    time.sleep(0.05)
                assert started.exists(), proc.communicate(timeout=10)[0]
                out, err = proc.communicate(timeout=20)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait(timeout=10)
            assert 'old-dist' in open(old, encoding='utf-8').read()
            leftovers = glob.glob(os.path.join(_TH_WS, 'web_ui', '.dist.*'))
            assert not leftovers, (leftovers, out, err)
        finally:
            _restore_dist(dist_dir, backup, had)

    def test_without_npm_uses_docker(self, scene_dir, tmp_path):
        dist_dir, backup, had = _backup_dist(tmp_path)
        record = tmp_path / 'docker-record.txt'
        common = self._common(tmp_path, record)
        try:
            fakebin = _make_fake_docker(tmp_path, self._BUILD_BODY)
            result = _run_without_npm(
                tmp_path, fakebin, scene_dir, [], common)
            assert result.returncode == 0, result.stdout + result.stderr
            index = os.path.join(dist_dir, 'index.html')
            assert os.path.isfile(index), result.stdout + result.stderr
            text = record.read_text(encoding='utf-8')
            assert 'node:20-bookworm-slim' in text, text
        finally:
            _restore_dist(dist_dir, backup, had)


class TestCmdAndEntry:
    def test_cmd_converts_paths_and_passes_no_webui_build(self):
        text = open(_CMD, encoding='utf-8').read()
        assert 'wslpath -a' in text
        assert '--no-webui-build' in text
        assert 'TH_WSL_DISTRO' in text
        assert '%~dp0' in text
        assert 'npm run build' in text
        assert 'npm ci' in text  # node_modules が無い/古いときは先に ci する。
        # bash -lc の文字列へ変数を埋め込む形にしない（空展開を防ぐ）。
        assert '-- bash -lc' not in text
        assert 'bash "%WSL_SCRIPT%"' in text
        # TH_SIM_SCENE_DIR（Windows パス）があれば変換して渡す。
        assert 'goto :env_scene' in text
        assert 'WIN_SCENE=%TH_SIM_SCENE_DIR%' in text
        # 既定シーンは Windows の git で探す（存在だけ確かめる）。
        assert 'rev-parse --path-format=absolute --git-common-dir' in text
        assert "fk-simulation\\scenes\\site\\out\\site" in text
        assert 'Test-Path -LiteralPath $cand -PathType Container' in text

    def test_sh_has_npm_ci_and_fk_default(self):
        text = open(_SH, encoding='utf-8').read()
        assert 'npm ci' in text
        assert 'needs_ci' in text
        assert 'rev-parse' in text and '--git-common-dir' in text
        assert 'fk-simulation/scenes/site/out/site' in text
        assert 'FORCE_PANEL' in text

    def test_cmd_file_is_crlf_and_gitattributes_says_crlf(self):
        data = open(_CMD, 'rb').read()
        assert data.count(b'\r\n') > 0
        assert data.count(b'\n') == data.count(b'\r\n')  # 裸の LF が無い。
        git = shutil.which('git')
        if git:
            result = subprocess.run(
                [git, 'check-attr', 'eol', '--', 'th_ws/manual_sim.cmd'],
                cwd=os.path.dirname(_TH_WS),
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', errors='replace', timeout=30)
            assert 'th_ws/manual_sim.cmd: eol: crlf' in result.stdout

    def test_web_trail_and_iframe_attrs(self):
        app = open(os.path.join(_TH_WS, 'sim_viewer', 'web', 'app.js'),
                   encoding='utf-8').read()
        html = open(os.path.join(_TH_WS, 'sim_viewer', 'web', 'index.html'),
                    encoding='utf-8').read()
        # trail は全点を書き直さない（追加分だけ setXYZ する）。
        assert 'trailPositions.forEach' not in app
        assert 'attr.setXYZ(trailCount' in app
        assert 'allow="autoplay"' in html
        # 途切れたときは速度を出さない。
        assert "pure.formatVelocity('指令', pose.cmd, stale)" in app
        assert "pure.formatVelocity('実際', pose.vel, stale)" in app
        # glb が読めたときは自前の床を隠す（格子は出したまま）。
        assert 'floorMesh.visible = false' in app
        assert app.index('scene.add(glbGroup)') < app.index(
            'floorMesh.visible = false')
        # 読み込みに失敗したら一時グループごと片付ける（途中の物を残さない）。
        assert 'scene.remove(glbGroup)' in app
        assert 'disposeObject(glbGroup)' in app
        assert 'disposeObject(primGroup)' in app
        assert 'scene.add(primGroup)' in app
        # LiDAR の点は遠くでも見えるよう固定px・深度テストなし・手前描画にする。
        assert "color: '#00b7ff'" in app
        assert 'size: 4' in app and 'sizeAttenuation: false' in app
        assert 'depthTest: false' in app
        assert 'scanPoints.renderOrder = 10' in app
        # 追いかける視点: 光線は最大10Hz・判断は pure・位置は滑らかに寄せる。
        assert 'pure.chooseFollowCamera' in app
        assert 'now - lastRaycastMs >= 100' in app
        assert 'Math.exp(-dt / 0.2)' in app
        assert 'occluderMeshes' in app

    def test_web_report_buttons_are_wired(self):
        web = os.path.join(_TH_WS, 'sim_viewer', 'web')
        app = open(os.path.join(web, 'app.js'), encoding='utf-8').read()
        html = open(os.path.join(web, 'index.html'), encoding='utf-8').read()
        assert 'id="reportBug"' in html and 'バグ報告</button>' in html
        assert 'id="reportIdea"' in html and '機能提案</button>' in html
        assert "bugButton: $('reportBug')" in app
        assert "ideaButton: $('reportIdea')" in app
        # 押した時の状況に使う値を、受信のたびに更新している。
        assert 'config = await res.json()' in app
        assert 'lastStatus = msg' in app
        assert 'modeHistory = report.pushModeHistory(modeHistory, msg' in app
        assert 'pose: samples[samples.length - 1]' in app

    @pytest.mark.skipif(os.name != 'nt', reason='cmd の実走は Windows だけで行う')
    def test_cmd_actually_invokes_fake_wsl(self, tmp_path):
        # 偽 wsl.cmd を PATH 先頭に置き、manual_sim.cmd を本当に動かして
        # 渡った引数を見る（wsl 本体は起動しない）。
        fakebin = tmp_path / 'fakebin'
        fakebin.mkdir()
        (fakebin / 'wsl.cmd').write_text(
            '@echo off\r\n'
            '>>"%FAKE_WSL_RECORD%" echo %*\r\n'
            'if "%~4"=="bash" exit /b 0\r\n'
            'if "%~4"=="wslpath" goto :convert\r\n'
            'exit /b 0\r\n'
            ':convert\r\n'
            'for %%F in ("%~6") do echo /mnt/c/fake/%%~nxF\r\n'
            'exit /b 0\r\n', encoding='utf-8')
        record = tmp_path / 'wsl-record.txt'

        def run_cmd(args, env_extra=None, strip_node=False):
            env = dict(os.environ)
            path = str(fakebin) + os.pathsep + env.get('PATH', '')
            if strip_node:
                path = os.pathsep.join(
                    part for part in path.split(os.pathsep)
                    if 'node' not in part.lower())
            env['PATH'] = path
            env['FAKE_WSL_RECORD'] = str(record)
            env.pop('TH_SIM_SCENE_DIR', None)
            env.pop('TH_WSL_DISTRO', None)
            if env_extra:
                env.update(env_extra)
            if record.exists():
                record.unlink()
            result = subprocess.run(
                ['cmd.exe', '/c', _CMD] + args,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', errors='replace',
                env=env, timeout=60)
            lines = (record.read_text(encoding='utf-8', errors='replace')
                     .splitlines() if record.exists() else [])
            return result, lines

        # ビルド判定を通すため、dist/index.html を一時的に新しくしておく。
        dist_index = os.path.join(_TH_WS, 'web_ui', 'dist', 'index.html')
        created_index = False
        if not os.path.exists(dist_index):
            os.makedirs(os.path.dirname(dist_index), exist_ok=True)
            with open(dist_index, 'w', encoding='utf-8') as f:
                f.write('<html></html>')
            created_index = True
        os.utime(dist_index, None)
        try:
            import re

            # --scene default は変換せず、そのまま .sh へ渡る。
            result, lines = run_cmd(['--scene', 'default'])
            assert result.returncode == 0, result.stdout + result.stderr
            assert any('--scene default' in line for line in lines), lines
            assert not any(re.search(r'wslpath.*\bdefault\b', line)
                           for line in lines), lines

            # 空白を含む Windows パスは変換されて渡る。
            space_dir = tmp_path / 'my scene dir'
            space_dir.mkdir()
            result, lines = run_cmd(['--scene', str(space_dir)])
            assert result.returncode == 0, result.stdout + result.stderr
            assert any('my scene dir' in line and 'wslpath' in line
                       for line in lines), lines
            exec_lines = [line for line in lines if ' bash ' in line]
            assert exec_lines and '/mnt/c/fake/my scene dir' in exec_lines[-1], lines

            # TH_SIM_SCENE_DIR（Windows パス）も変換されて渡る。
            result, lines = run_cmd(
                [], {'TH_SIM_SCENE_DIR': str(space_dir)})
            assert result.returncode == 0, result.stdout + result.stderr
            exec_lines = [line for line in lines if ' bash ' in line]
            assert exec_lines and '/mnt/c/fake/my scene dir' in exec_lines[-1], lines

            # Windows に npm が無ければビルドを飛ばし、--webui-docker を渡す。
            result, lines = run_cmd(
                [], {'TH_SIM_SCENE_DIR': str(space_dir)}, strip_node=True)
            assert result.returncode == 0, result.stdout + result.stderr
            exec_lines = [line for line in lines if ' bash ' in line]
            assert exec_lines, lines
            assert '--webui-docker' in exec_lines[-1], lines
            assert '--no-webui-build' not in exec_lines[-1], lines
            assert 'WebUI をビルドします' not in result.stdout
        finally:
            if created_index:
                os.remove(dist_index)
                try:
                    os.rmdir(os.path.dirname(dist_index))
                except OSError:
                    pass

    def test_entry_launch_args(self):
        if not os.path.exists(_ENTRY):
            pytest.skip('container_entry.sh が無い（ホストで実行すること）')
        text = open(_ENTRY, encoding='utf-8').read()
        for needle in (
            'operator:=true',
            'gui:=false',
            'person_motion:=none',
            'person_occlusion_file:=',
            '--bind 0.0.0.0',
            'world_prep.py',
            'sim_view_server.py',
            'colcon build --symlink-install',
            'kill -INT',
            'kill -TERM',
            'trap cleanup INT TERM HUP',
            'sync_tree',
            'sllidar_ros2,2d_lidar_person_detection',
            'st_mtime_ns',
            'shutil.copy2',
            'ビューアサーバが先に落ちたので launch を止めます',
        ):
            assert needle in text, f'container_entry.sh に {needle} が無い'

    def test_entry_sync_tree_behaviour(self, tmp_path):
        if BASH is None or not os.path.exists(_ENTRY):
            pytest.skip('bash か container_entry.sh が無い')
        import re

        src_text = open(_ENTRY, encoding='utf-8').read()
        match = re.search(r'sync_tree\(\) \{.*?\n\}\n', src_text, re.S)
        assert match, 'sync_tree 関数が見つからない'
        src = tmp_path / 'src'
        dest = tmp_path / 'dest'
        (src / 'pkg').mkdir(parents=True)
        (dest / 'pkg').mkdir(parents=True)
        (dest / 'sllidar_ros2').mkdir(parents=True)
        (src / 'pkg' / 'a.txt').write_text('新しい内容', encoding='utf-8')
        (src / 'pkg' / 'same.txt').write_text('同じ', encoding='utf-8')
        (dest / 'pkg' / 'same.txt').write_text('同じ', encoding='utf-8')
        # dest 側だけの古いファイルは消え、外部パッケージは残る。
        (dest / 'pkg' / 'gone.txt').write_text('消える', encoding='utf-8')
        (dest / 'sllidar_ros2' / 'keep.txt').write_text('残る', encoding='utf-8')
        (dest / 'pkg' / 'a.txt').write_text('古い', encoding='utf-8')
        # same.txt は src と dest で mtime も揃える（変わっていない物の再現）。
        src_same = os.stat(src / 'pkg' / 'same.txt')
        os.utime(dest / 'pkg' / 'same.txt',
                 ns=(src_same.st_atime_ns, src_same.st_mtime_ns))
        same_mtime = os.stat(dest / 'pkg' / 'same.txt').st_mtime_ns
        func_file = tmp_path / 'func.sh'
        func_file.write_text(match.group(0), encoding='utf-8')
        driver = tmp_path / 'driver.sh'
        driver.write_text(
            '#!/usr/bin/env bash\n'
            f'source {_bash_path(str(func_file))}\n'
            f'sync_tree {_bash_path(str(src))} {_bash_path(str(dest))} '
            '"sllidar_ros2,2d_lidar_person_detection"\n', encoding='utf-8')
        result = subprocess.run(
            [BASH, _bash_path(str(driver))], stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, encoding='utf-8',
            errors='replace', timeout=60)
        assert result.returncode == 0, result.stderr
        assert not (dest / 'pkg' / 'gone.txt').exists()
        assert (dest / 'sllidar_ros2' / 'keep.txt').read_text(
            encoding='utf-8') == '残る'
        assert (dest / 'pkg' / 'a.txt').read_text(encoding='utf-8') == '新しい内容'
        # mtime を保つ写し（copy2）と、変わっていない物の skip（mtime 不変）。
        assert os.stat(dest / 'pkg' / 'a.txt').st_mtime_ns == \
            os.stat(src / 'pkg' / 'a.txt').st_mtime_ns
        assert os.stat(dest / 'pkg' / 'same.txt').st_mtime_ns == same_mtime


@pytest.mark.skipif(os.name != 'nt', reason='cmd の実走は Windows だけで行う')
class TestSimCmd:
    def _make_fake_wsl(self, tmp_path):
        fakebin = tmp_path / 'fakebin'
        fakebin.mkdir()
        (fakebin / 'wsl.cmd').write_text(
            '@echo off\r\n'
            '>>"%FAKE_WSL_RECORD%" echo %*\r\n'
            'if "%~4"=="true" (\r\n'
            '    if defined FAKE_WSL_TRUE_FAIL exit /b 1\r\n'
            '    exit /b 0\r\n'
            ')\r\n'
            'if "%~4"=="docker" (\r\n'
            '    if exist "%FAKE_WSL_DOCKER_BAD%" exit /b 1\r\n'
            '    exit /b 0\r\n'
            ')\r\n'
            'if "%~4"=="whoami" (\r\n'
            '    echo %FAKE_WSL_WHOAMI%\r\n'
            '    exit /b 0\r\n'
            ')\r\n'
            'if "%~4"=="wslpath" (\r\n'
            '    for %%F in ("%~6") do echo /mnt/c/fake/%%~nxF\r\n'
            '    exit /b 0\r\n'
            ')\r\n'
            'if "%~6"=="bash" (\r\n'
            '    if not defined FAKE_WSL_KEEP_BAD '
            'del "%FAKE_WSL_DOCKER_BAD%" 2>nul\r\n'
            '    exit /b %FAKE_WSL_SETUP_EXIT%\r\n'
            ')\r\n'
            'if "%~4"=="bash" exit /b %FAKE_WSL_BASH_EXIT%\r\n'
            'exit /b 0\r\n',
            encoding='utf-8')

        record = tmp_path / 'wsl-record.txt'
        docker_bad = tmp_path / 'docker-bad'

        def run_sim(args, env_extra=None, stdin_text=''):
            env = dict(os.environ)
            path = str(fakebin) + os.pathsep + env.get('PATH', '')
            path = os.pathsep.join(
                part for part in path.split(os.pathsep)
                if 'node' not in part.lower() and 'npm' not in part.lower())
            env['PATH'] = path
            env['FAKE_WSL_RECORD'] = str(record)
            env['FAKE_WSL_WHOAMI'] = 'simuser'
            env['FAKE_WSL_BASH_EXIT'] = '0'
            env['FAKE_WSL_SETUP_EXIT'] = '0'
            env['FAKE_WSL_DOCKER_BAD'] = str(docker_bad)
            env['TH_SIM_NO_PAUSE'] = '1'
            for key in ('TH_SIM_SCENE_DIR', 'TH_WSL_DISTRO',
                        'FAKE_WSL_TRUE_FAIL', 'FAKE_WSL_SETUP_EXIT',
                        'FAKE_WSL_KEEP_BAD'):
                env.pop(key, None)
            if env_extra:
                env.update(env_extra)
            if record.exists():
                record.unlink()
            result = subprocess.run(
                ['cmd.exe', '/c', _SIM_CMD] + args,
                input=stdin_text,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', errors='replace',
                env=env, timeout=60)
            lines = (record.read_text(encoding='utf-8', errors='replace')
                     .splitlines() if record.exists() else [])
            return result, lines

        return run_sim, docker_bad, record

    def test_manual_sim_gets_default_scene_and_open(self, tmp_path):
        run_sim, _, _ = self._make_fake_wsl(tmp_path)
        result, lines = run_sim([])
        assert result.returncode == 0, result.stdout + result.stderr
        bash_lines = [line for line in lines if ' bash ' in line]
        assert bash_lines, lines
        assert '--scene default' in bash_lines[-1], lines
        assert '--open' in bash_lines[-1], lines
        assert '--webui-docker' in bash_lines[-1], lines

    def test_user_scene_comes_last(self, tmp_path):
        run_sim, _, _ = self._make_fake_wsl(tmp_path)
        scene_dir = tmp_path / 'my scene dir'
        scene_dir.mkdir()
        result, lines = run_sim(['--scene', str(scene_dir)])
        assert result.returncode == 0, result.stdout + result.stderr
        bash_lines = [line for line in lines if ' bash ' in line]
        assert bash_lines, lines
        line = bash_lines[-1]
        assert '--scene default' in line, line
        assert '/mnt/c/fake/my scene dir' in line, line
        assert line.index('--scene default') < \
            line.index('/mnt/c/fake/my scene dir'), line
        assert '--open' in line

    def test_docker_missing_and_answer_n_exits_1_without_running(
            self, tmp_path):
        run_sim, docker_bad, _ = self._make_fake_wsl(tmp_path)
        docker_bad.write_text('x')
        result, lines = run_sim([], stdin_text='N\n')
        assert result.returncode == 1, result.stdout + result.stderr
        assert not any(' bash ' in line for line in lines), lines

    def test_docker_missing_and_answer_y_runs_setup_as_root(self, tmp_path):
        run_sim, docker_bad, _ = self._make_fake_wsl(tmp_path)
        docker_bad.write_text('x')
        result, lines = run_sim([], stdin_text='Y\n')
        assert result.returncode == 0, result.stdout + result.stderr
        setup_lines = [line for line in lines if '-u root' in line]
        assert setup_lines, lines
        setup = setup_lines[0]
        assert 'bash' in setup and 'sim_setup_docker.sh' in setup, setup
        assert 'simuser' in setup, setup
        assert any(' bash ' in line and '--scene default' in line
                   for line in lines), lines

    def test_setup_exit_100_shows_network_error_without_reboot(self,
                                                               tmp_path):
        run_sim, docker_bad, _ = self._make_fake_wsl(tmp_path)
        docker_bad.write_text('x')
        result, lines = run_sim(
            [], env_extra={'FAKE_WSL_SETUP_EXIT': '100',
                           'FAKE_WSL_KEEP_BAD': '1'},
            stdin_text='Y\n')
        assert result.returncode == 1, result.stdout + result.stderr
        assert ('Docker を入れられませんでした。インターネットにつながっているか'
                '確かめて、もう一度 sim.cmd を開いてください。'
                ) in result.stdout, result.stdout
        assert '再起動' not in result.stdout
        assert not any('--scene default' in line for line in lines), lines

    def test_setup_exit_3_shows_reboot_message(self, tmp_path):
        run_sim, docker_bad, _ = self._make_fake_wsl(tmp_path)
        docker_bad.write_text('x')
        result, lines = run_sim(
            [], env_extra={'FAKE_WSL_SETUP_EXIT': '3',
                           'FAKE_WSL_KEEP_BAD': '1'},
            stdin_text='Y\n')
        assert result.returncode == 1, result.stdout + result.stderr
        assert ('PC を再起動してもう一度 sim.cmd を開いてください。'
                ) in result.stdout
        assert not any('--scene default' in line for line in lines), lines

    def test_setup_exit_0_rechecks_docker_and_shows_reboot(self, tmp_path):
        run_sim, docker_bad, _ = self._make_fake_wsl(tmp_path)
        docker_bad.write_text('x')
        result, lines = run_sim(
            [], env_extra={'FAKE_WSL_KEEP_BAD': '1'}, stdin_text='Y\n')
        assert result.returncode == 1, result.stdout + result.stderr
        assert ('PC を再起動してもう一度 sim.cmd を開いてください。'
                ) in result.stdout
        version_calls = [line for line in lines if ' docker version' in line]
        assert len(version_calls) == 2, lines

    def test_exit_code_from_sh_is_returned(self, tmp_path):
        run_sim, _, _ = self._make_fake_wsl(tmp_path)
        result, _ = run_sim([], env_extra={'FAKE_WSL_BASH_EXIT': '7'})
        assert result.returncode == 7, result.stdout + result.stderr
        assert 'エラーで止まりました。上の文とログを見てください' in result.stdout

    def test_exit_code_130_is_returned_without_error_message(self, tmp_path):
        run_sim, _, _ = self._make_fake_wsl(tmp_path)
        result, _ = run_sim([], env_extra={'FAKE_WSL_BASH_EXIT': '130'})
        assert result.returncode == 130, result.stdout + result.stderr
        assert 'エラーで止まりました' not in result.stdout


@pytest.mark.skipif(BASH is None, reason='bash が無い')
class TestDepthCameraDryRun:
    """--depth-camera の値検証と、コンテナへの渡し方（dry-run）。"""

    def test_depth_mode_values_passed_to_container(self, scene_dir):
        for value in ('off', 'on', 'avoid'):
            result = _run_bash(
                ['--scene', scene_dir, '--dry-run',
                 '--depth-camera', value])
            assert result.returncode == 0, result.stderr
            assert f'MANUAL_SIM_DEPTH_MODE={value}' in result.stdout, (
                result.stdout)
            assert 'MANUAL_SIM_DEPTH_AVAILABLE=1' in result.stdout

    def test_depth_mode_equals_form_and_default(self, scene_dir):
        result = _run_bash(
            ['--scene', scene_dir, '--dry-run', '--depth-camera=on'])
        assert 'MANUAL_SIM_DEPTH_MODE=on' in result.stdout
        result = _run_bash(['--scene', scene_dir, '--dry-run'])
        assert 'MANUAL_SIM_DEPTH_MODE=off' in result.stdout

    def test_bad_depth_mode_rejected(self, scene_dir):
        for bad in ('bogus', 'ON', '', 'true'):
            result = _run_bash(
                ['--scene', scene_dir, '--dry-run',
                 f'--depth-camera={bad}'])
            assert result.returncode == 2, (bad, result.stdout)
        result = _run_bash(['--scene', scene_dir, '--dry-run',
                            '--depth-camera'])
        assert result.returncode == 2


def _write_shim(path, body):
    path.write_text(body, encoding='utf-8')
    subprocess.run([BASH, '-c', f'chmod +x {_bash_path(str(path))}'],
                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)


@pytest.mark.skipif(BASH is None, reason='bash が無い')
class TestContainerEntryDepthRestart:
    """本物の container_entry.sh を ros2 / python3 / Xvfb / colcon の
    代役で動かし、終了コード 75 の起動し直しと通常終了を確かめる。"""

    def _setup(self, tmp_path):
        fakebin = tmp_path / 'fakebin'
        fakebin.mkdir()
        real_python = shutil.which('python') or shutil.which('python3')
        assert real_python, '実 python が見つかりません'
        # python3 の代役: sim_view_server.py のときだけ代役サーバになり、
        # それ以外（sync_tree・world_prep）は実 python へ委譲する。
        _write_shim(fakebin / 'python3', '''#!/bin/sh
case " $* " in
  *"sim_view_server.py"*)
    echo "server $*" >> "$FAKE_ENTRY_RECORD"
    count=$(grep -c '^server ' "$FAKE_ENTRY_RECORD" || true)
    if [ "$count" -le 1 ]; then
      if [ -n "$FAKE_SERVER_FIRST_REQUEST" ]; then
        prev=""
        for a in "$@"; do
          if [ "$prev" = "--depth-request-file" ]; then
            printf %s "$FAKE_SERVER_FIRST_REQUEST" > "$a"
          fi
          prev="$a"
        done
      fi
      exit "${FAKE_SERVER_FIRST_EXIT:-0}"
    fi
    exit "${FAKE_SERVER_SECOND_EXIT:-0}"
    ;;
esac
exec "$FAKE_REAL_PYTHON" "$@"
''')
        _write_shim(fakebin / 'ros2', '''#!/bin/sh
echo "launch $* display=[$DISPLAY]" >> "$FAKE_ENTRY_RECORD"
if [ -n "$FAKE_LAUNCH_CHILD" ]; then
  # 前の世代の子（gzserver の代わり）が残っていれば記録し、INT・TERM を無視する子を残す。
  if [ -f "$FAKE_LAUNCH_CHILD" ] && kill -0 "$(cat "$FAKE_LAUNCH_CHILD")" 2>/dev/null; then
    echo "child-left" >> "$FAKE_ENTRY_RECORD"
  fi
  sh -c 'trap "" INT TERM; n=0; while [ $n -lt 300 ]; do sleep 0.2; n=$((n+1)); done' &
  echo $! > "$FAKE_LAUNCH_CHILD"
fi
if [ -n "$FAKE_LAUNCH_EXIT" ]; then exit "$FAKE_LAUNCH_EXIT"; fi
if [ -n "$FAKE_LAUNCH_IGNORE_INT" ]; then
  trap '' INT
else
  trap 'exit 0' INT TERM
fi
while :; do sleep 0.2; done
''')
        _write_shim(fakebin / 'Xvfb', '''#!/bin/sh
echo "xvfb $*" >> "$FAKE_ENTRY_RECORD"
if [ -n "$FAKE_XVFB_BROKEN" ]; then exit 1; fi
: > "$MANUAL_SIM_X11_DIR/X99"
trap 'echo xvfb-stopped >> "$FAKE_ENTRY_RECORD"; exit 0' INT TERM
while :; do sleep 0.2; done
''')
        _write_shim(fakebin / 'colcon', '''#!/bin/sh
echo "colcon $*" >> "$FAKE_ENTRY_RECORD"
mkdir -p "$MANUAL_SIM_WS/install"
: > "$MANUAL_SIM_WS/install/setup.bash"
exit 0
''')
        src_root = tmp_path / 'src_root'
        for name in ('src', 'scripts'):
            (src_root / name).mkdir(parents=True)
        viewer = src_root / 'sim_viewer'
        viewer.mkdir(parents=True)
        shutil.copy2(os.path.join(_TH_WS, 'sim_viewer', 'world_prep.py'),
                     viewer / 'world_prep.py')
        (viewer / 'sim_view_server.py').write_text('# 代役が止める\n',
                                                    encoding='utf-8')
        scene = tmp_path / 'scene'
        scene.mkdir()
        (scene / 'world.world').write_text(
            '<sdf version="1.6"><world name="w">'
            '<plugin name="gazebo_ros_state" '
            'filename="libgazebo_ros_state.so"/></world></sdf>',
            encoding='utf-8')
        (scene / 'scene.json').write_text('{}', encoding='utf-8')
        ros_setup = tmp_path / 'ros_setup.bash'
        ros_setup.write_text('', encoding='utf-8')
        env = dict(os.environ)
        env.pop('DISPLAY', None)
        env['FAKEBIN'] = _bash_path(str(fakebin))
        env['MANUAL_SIM_SRC_ROOT'] = _bash_path(str(src_root))
        env['MANUAL_SIM_SCENE_DIR'] = _bash_path(str(scene))
        env['MANUAL_SIM_WS'] = _bash_path(str(tmp_path / 'ws'))
        env['MANUAL_SIM_PREP_DIR'] = _bash_path(str(tmp_path / 'prep'))
        env['MANUAL_SIM_ROS_SETUP'] = _bash_path(str(ros_setup))
        x11 = tmp_path / 'x11'
        x11.mkdir()
        env['MANUAL_SIM_X11_DIR'] = _bash_path(str(x11))
        env['FAKE_ENTRY_RECORD'] = _bash_path(str(tmp_path / 'record.txt'))
        env['FAKE_REAL_PYTHON'] = _bash_path(real_python)
        env['MANUAL_SIM_DEPTH_MODE'] = 'off'
        env['MANUAL_SIM_STOP_WAIT_SEC'] = '2'
        env['MANUAL_SIM_DEPTH_AVAILABLE'] = '1'
        (tmp_path / 'ws').mkdir(exist_ok=True)
        return tmp_path, env

    def _run_entry(self, tmp_path, env, extra_env=None, timeout=90):
        full = dict(env)
        if extra_env:
            full.update(extra_env)
        # PATH の差し替えは bash の中で行う（Windows の区切りでは順序が保てない）。
        wrapper = tmp_path / 'run_entry.sh'
        wrapper.write_text(
            '#!/usr/bin/env bash\n'
            'export PATH="$FAKEBIN:$PATH"\n'
            f'exec bash {_bash_path(_ENTRY)}\n', encoding='utf-8')
        return subprocess.run(
            [BASH, _bash_path(str(wrapper))],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            encoding='utf-8', errors='replace', env=full, timeout=timeout)

    def _record(self, tmp_path):
        path = tmp_path / 'record.txt'
        if not path.exists():
            return []
        return path.read_text(encoding='utf-8', errors='replace').splitlines()

    def test_75_restarts_with_requested_depth_mode(self, tmp_path):
        tmp, env = self._setup(tmp_path)
        result = self._run_entry(tmp, env, {
            'FAKE_SERVER_FIRST_REQUEST': 'on',
            'FAKE_SERVER_FIRST_EXIT': '75',
            'FAKE_SERVER_SECOND_EXIT': '7',
        })
        record = self._record(tmp)
        launches = [line for line in record if line.startswith('launch ')]
        servers = [line for line in record if line.startswith('server ')]
        assert result.returncode == 7, result.stdout + result.stderr
        assert len(launches) == 2, record
        assert 'operator:=true' in launches[0]
        assert 'depth_camera' not in launches[0], record
        assert 'depth_camera:=true' in launches[1], record
        assert 'depth_planning:=false' in launches[1], record
        assert len(servers) == 2, record
        assert '--depth-mode off' in servers[0], servers
        assert '--depth-mode on' in servers[1], servers
        # 「なし」では DISPLAY を渡さない（今までの動きと変えない）。
        assert 'display=[]' in launches[0], record
        assert 'display=[:99]' in launches[1], record
        assert record.index(launches[0]) < next(
            i for i, l in enumerate(record) if l.startswith('xvfb ')), record
        # Xvfb は 1 回だけ起こされ、終了時に止まる。
        assert len([l for l in record if l.startswith('xvfb ')]) == 1, record
        assert 'xvfb-stopped' in record, record

    def test_avoid_restarts_with_planning_on(self, tmp_path):
        tmp, env = self._setup(tmp_path)
        result = self._run_entry(tmp, env, {
            'FAKE_SERVER_FIRST_REQUEST': 'avoid',
            'FAKE_SERVER_FIRST_EXIT': '75',
            'FAKE_SERVER_SECOND_EXIT': '7',
        })
        record = self._record(tmp)
        launches = [line for line in record if line.startswith('launch ')]
        assert result.returncode == 7, result.stdout + result.stderr
        assert len(launches) == 2, record
        assert 'depth_camera:=true' in launches[1], record
        assert 'depth_planning:=true' in launches[1], record

    def test_other_server_exit_stops_everything(self, tmp_path):
        tmp, env = self._setup(tmp_path)
        result = self._run_entry(tmp, env, {
            'MANUAL_SIM_DEPTH_MODE': 'on',
            'FAKE_SERVER_FIRST_EXIT': '3',
        })
        record = self._record(tmp)
        launches = [line for line in record if line.startswith('launch ')]
        assert result.returncode == 3, result.stdout + result.stderr
        assert len(launches) == 1, record
        assert 'xvfb-stopped' in record, record

    def test_broken_xvfb_starts_without_camera(self, tmp_path):
        tmp, env = self._setup(tmp_path)
        result = self._run_entry(tmp, env, {
            'MANUAL_SIM_DEPTH_MODE': 'on',
            'FAKE_XVFB_BROKEN': '1',
            'FAKE_SERVER_FIRST_EXIT': '3',
        })
        record = self._record(tmp)
        launches = [line for line in record if line.startswith('launch ')]
        servers = [line for line in record if line.startswith('server ')]
        assert result.returncode == 3, result.stdout + result.stderr
        assert len(launches) == 1 and 'depth_camera' not in launches[0], record
        assert '--depth-mode off' in servers[0], servers
        assert '--depth-available 0' in servers[0], servers

    @pytest.mark.skipif(shutil.which('setsid') is None,
                        reason='setsid が無い環境（Windows）では子を追えない')
    def test_children_are_gone_before_restart(self, tmp_path):
        """launch が先に終わっても子が残る場合に、消してから次を起こす。"""
        tmp, env = self._setup(tmp_path)
        result = self._run_entry(tmp, env, {
            'FAKE_SERVER_FIRST_REQUEST': 'on',
            'FAKE_SERVER_FIRST_EXIT': '75',
            'FAKE_SERVER_SECOND_EXIT': '7',
            'FAKE_LAUNCH_CHILD': _bash_path(str(tmp_path / 'child.pid')),
        })
        record = self._record(tmp)
        assert result.returncode == 7, result.stdout + result.stderr
        assert len([l for l in record if l.startswith('launch ')]) == 2, record
        assert 'child-left' not in record, record
        pid = int((tmp_path / 'child.pid').read_text())
        assert not os.path.exists(f'/proc/{pid}'), '終わったあとに子が残っている'

    def test_on_again_does_not_add_xvfb(self, tmp_path):
        tmp, env = self._setup(tmp_path)
        self._run_entry(tmp, env, {
            'MANUAL_SIM_DEPTH_MODE': 'on',
            'FAKE_SERVER_FIRST_REQUEST': 'avoid',
            'FAKE_SERVER_FIRST_EXIT': '75',
            'FAKE_SERVER_SECOND_EXIT': '7',
        })
        record = self._record(tmp)
        assert len([l for l in record if l.startswith('launch ')]) == 2, record
        assert len([l for l in record if l.startswith('xvfb ')]) == 1, record

    def test_bad_request_file_keeps_previous_mode(self, tmp_path):
        tmp, env = self._setup(tmp_path)
        result = self._run_entry(tmp, env, {
            'FAKE_SERVER_FIRST_REQUEST': 'bogus',
            'FAKE_SERVER_FIRST_EXIT': '75',
            'FAKE_SERVER_SECOND_EXIT': '7',
        })
        record = self._record(tmp)
        launches = [line for line in record if line.startswith('launch ')]
        servers = [line for line in record if line.startswith('server ')]
        assert result.returncode == 7, result.stdout + result.stderr
        assert len(launches) == 2, record
        assert 'depth_camera' not in launches[1], record
        assert '--depth-mode off' in servers[1], servers

    def test_unavailable_image_never_starts_xvfb_or_camera(self, tmp_path):
        tmp, env = self._setup(tmp_path)
        result = self._run_entry(tmp, env, {
            'MANUAL_SIM_DEPTH_AVAILABLE': '0',
            'MANUAL_SIM_DEPTH_MODE': 'on',
            'FAKE_SERVER_FIRST_EXIT': '7',
        })
        record = self._record(tmp)
        launches = [line for line in record if line.startswith('launch ')]
        servers = [line for line in record if line.startswith('server ')]
        assert result.returncode == 7, result.stdout + result.stderr
        assert not [l for l in record if l.startswith('xvfb ')], record
        assert 'depth_camera' not in launches[0], record
        assert '--depth-mode off' in servers[0], servers
        assert '--depth-available 0' in servers[0], servers

    def test_int_during_restart_wait_still_exits_130(self, tmp_path):
        # 起動し直しの途中（launch の停止待ち）で合図が来ても cleanup が効くこと。
        # 試験環境（git-bash）ではバックグラウンドプロセスへの SIGINT は届かないため、
        # 同じ trap に繋がる SIGTERM で確かめる（本番は前景で Ctrl-C が届く）。
        tmp, env = self._setup(tmp_path)
        env['MANUAL_SIM_DEPTH_MODE'] = 'on'
        env.update({
            'FAKE_SERVER_FIRST_REQUEST': 'on',
            'FAKE_SERVER_FIRST_EXIT': '75',
            'FAKE_LAUNCH_IGNORE_INT': '1',
        })
        out_file = tmp / 'entry-out.txt'
        pid_file = tmp / 'entry-pid.txt'
        rc_file = tmp / 'entry-rc.txt'
        wrapper = tmp / 'run_entry.sh'
        wrapper.write_text(
            '#!/usr/bin/env bash\n'
            'export PATH="$FAKEBIN:$PATH"\n'
            f'bash {_bash_path(_ENTRY)} > {_bash_path(str(out_file))} 2>&1 &\n'
            'echo $! > "' + _bash_path(str(pid_file)) + '"\n'
            'wait $!\n'
            'echo $? > "' + _bash_path(str(rc_file)) + '"\n',
            encoding='utf-8')
        proc = subprocess.Popen(
            [BASH, _bash_path(str(wrapper))], env=env,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            encoding='utf-8', errors='replace')
        try:
            # entry が「起動し直します」と出して launch の停止待ちに入った合図を待つ。
            deadline = time.monotonic() + 60
            seen = ''
            while time.monotonic() < deadline:
                if out_file.exists():
                    seen = out_file.read_text(encoding='utf-8', errors='replace')
                    if '起動し直します' in seen:
                        break
                if rc_file.exists():
                    break
                time.sleep(0.1)
            assert '起動し直します' in seen, seen
            entry_pid = pid_file.read_text(encoding='utf-8').strip()
            assert entry_pid.isdigit(), entry_pid
            subprocess.run(
                [BASH, '-c', f'kill -TERM {entry_pid}'],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
            proc.communicate(timeout=60)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=10)
        assert rc_file.exists(), 'entry が合図の後も終わらなかった'
        assert rc_file.read_text(encoding='utf-8').strip() == '130'
        record = self._record(tmp)
        assert 'xvfb-stopped' in record, record


@pytest.mark.skipif(BASH is None, reason='bash が無い')
class TestXvfbImagePatch:
    """前の像に Xvfb を足す補い（manual_sim.sh 実走・偽 docker）。"""

    def _make_fake_docker_x(self, tmp_path, xvfb_present, build_exit):
        fakebin = tmp_path / 'fakebin'
        fakebin.mkdir(exist_ok=True)
        record = tmp_path / 'docker-record.txt'
        shim = fakebin / 'docker'
        shim.write_text(
            '#!/bin/sh\n'
            'echo "$*" >> "$FAKE_DOCKER_X_RECORD"\n'
            'case "$1" in\n'
            f'  run) case "$*" in *"--entrypoint sh"*) exit {0 if xvfb_present else 1} ;; *) echo "fake docker run $*"; exit 0 ;; esac ;;\n'
            f'  build) exit {build_exit} ;;\n'
            '  image) exit 0 ;;\n'
            '  ps) exit 0 ;;\n'
            '  volume) exit 0 ;;\n'
            '  stop) exit 0 ;;\n'
            'esac\n'
            'exit 0\n', encoding='utf-8')
        subprocess.run([BASH, '-c', f'chmod +x {_bash_path(str(shim))}'],
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        return fakebin, record

    def _run_with_fake(self, tmp_path, fakebin, record, scene_dir, extra):
        port, = _free_ports(1)
        dist_index, created = _ensure_dist()
        try:
            env = dict(os.environ)
            env['PYTHONIOENCODING'] = 'utf-8'
            env['TH_MANUAL_SIM_PORTS'] = str(port)
            env['TH_SIM_LOG_DIR'] = _bash_path(str(tmp_path / 'logs'))
            env['FAKE_DOCKER_X_RECORD'] = _bash_path(str(record))
            wrapper = tmp_path / 'run.sh'
            wrapper.write_text(
                '#!/usr/bin/env bash\n'
                f'export PATH="{_bash_path(str(fakebin))}:$PATH"\n'
                f'exec bash {_bash_path(_SH)} "$@"\n', encoding='utf-8')
            return subprocess.run(
                [BASH, _bash_path(str(wrapper)), '--scene', scene_dir,
                 '--no-webui-build'] + extra,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                encoding='utf-8', errors='replace', env=env, timeout=60)
        finally:
            _cleanup_dist(dist_index, created)

    def test_patch_builds_derived_image_when_xvfb_missing(self, scene_dir,
                                                           tmp_path):
        fakebin, record = self._make_fake_docker_x(tmp_path, False, 0)
        result = self._run_with_fake(
            tmp_path, fakebin, record, scene_dir,
            ['--depth-camera', 'on'])
        assert result.returncode == 0, result.stdout + result.stderr
        lines = record.read_text(encoding='utf-8').splitlines()
        assert any(line.startswith('build ') and 'xvfb' in line
                   for line in lines), lines
        runs = [line for line in lines
                if line.startswith('run ') and '--name th_manual_sim' in line]
        assert runs and 'th-manual-sim:latest-xvfb' in runs[0], lines
        assert 'MANUAL_SIM_DEPTH_AVAILABLE=1' in result.stdout
        assert 'MANUAL_SIM_DEPTH_MODE=on' in result.stdout

    def test_patch_failure_falls_back_to_camera_off(self, scene_dir, tmp_path):
        fakebin, record = self._make_fake_docker_x(tmp_path, False, 1)
        result = self._run_with_fake(
            tmp_path, fakebin, record, scene_dir,
            ['--depth-camera', 'on'])
        # 起動は続ける（カメラなし）。
        assert result.returncode == 0, result.stdout + result.stderr
        assert 'MANUAL_SIM_DEPTH_AVAILABLE=0' in result.stdout, result.stdout
        assert 'MANUAL_SIM_DEPTH_MODE=off' in result.stdout, result.stdout
        assert '深度カメラなしで起動します' in (
            result.stdout + result.stderr), result.stdout + result.stderr

    def test_no_patch_when_xvfb_present(self, scene_dir, tmp_path):
        fakebin, record = self._make_fake_docker_x(tmp_path, True, 0)
        result = self._run_with_fake(
            tmp_path, fakebin, record, scene_dir,
            ['--depth-camera', 'avoid'])
        assert result.returncode == 0, result.stdout + result.stderr
        lines = record.read_text(encoding='utf-8').splitlines()
        assert not any(line.startswith('build ') for line in lines), lines
        assert 'MANUAL_SIM_DEPTH_AVAILABLE=1' in result.stdout
        assert 'MANUAL_SIM_DEPTH_MODE=avoid' in result.stdout
