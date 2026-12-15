"""test_manual_sim_scripts.py — manual_sim.sh / .cmd / container_entry.sh の試験。

起動口の --dry-run（docker を起動しない）と構文検査までを確かめる。
docker・wsl は起動しない。
"""
import json
import os
import shutil
import subprocess

import pytest

_TEST_DIR = os.path.dirname(os.path.abspath(__file__))
_TH_WS = os.path.abspath(os.path.join(_TEST_DIR, '..', '..', '..'))
_SH = os.path.join(_TH_WS, 'scripts', 'manual_sim.sh')
_CMD = os.path.join(_TH_WS, 'manual_sim.cmd')
_ENTRY = os.path.join(_TH_WS, 'sim_viewer', 'container_entry.sh')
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
        for path in (_SH, _ENTRY):
            if not os.path.exists(path):
                pytest.skip(f'{path} が無い（ホストで実行すること）')
            result = subprocess.run(
                [BASH, '-n', path], stdout=subprocess.PIPE,
                stderr=subprocess.PIPE, text=True, timeout=30)
            assert result.returncode == 0, result.stderr

    def test_dry_run_prints_docker_run(self, scene_dir):
        result = _run_bash(['--scene', scene_dir, '--dry-run'])
        assert result.returncode == 0, result.stderr
        out = result.stdout
        for needle in (
            'docker run --rm --name th_manual_sim',
            '--network host --ipc host',
            'ROS_DOMAIN_ID=81',
            'FASTDDS_BUILTIN_TRANSPORTS=SHM',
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

    def test_dry_run_default_scene_and_image(self, scene_dir):
        result = _run_bash(['--dry-run', '--lan', '--image', 'example/sim:v1'])
        assert result.returncode == 0, result.stderr
        out = result.stdout
        assert 'MANUAL_SIM_ROBOT_X=-4.0' in out
        assert 'MANUAL_SIM_ROBOT_Y=-3.0' in out
        assert 'MANUAL_SIM_LAN=1' in out
        assert 'docker build --network host -t example/sim:v1 -' in out
        assert '/Dockerfile' in out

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


class TestCmdAndEntry:
    def test_cmd_converts_paths_and_passes_no_webui_build(self):
        text = open(_CMD, encoding='utf-8').read()
        assert 'wslpath -a' in text
        assert '--no-webui-build' in text
        assert 'TH_WSL_DISTRO' in text
        assert '%~dp0' in text
        assert 'npm run build' in text
        # bash -lc の文字列へ変数を埋め込む形にしない（空展開を防ぐ）。
        assert '-- bash -lc' not in text
        assert 'bash "%WSL_SCRIPT%"' in text

    def test_entry_launch_args(self):
        if not os.path.exists(_ENTRY):
            pytest.skip('container_entry.sh が無い（ホストで実行すること）')
        text = open(_ENTRY, encoding='utf-8').read()
        for needle in (
            'operator:=true',
            'gui:=false',
            'person_motion:=none',
            'person_occlusion_file:=',
            'world_prep.py',
            'sim_view_server.py',
            'colcon build --symlink-install',
            'kill -INT',
            'kill -TERM',
        ):
            assert needle in text, f'container_entry.sh に {needle} が無い'
