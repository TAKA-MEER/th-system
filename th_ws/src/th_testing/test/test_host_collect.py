"""
test_host_collect.py — ホストで集めない試験の自動判定（_host_collect.py）
ROS2 なし・純粋 Python。
"""
import os
import subprocess
import sys

from _host_collect import files_to_ignore, required_modules

_HERE = os.path.dirname(os.path.abspath(__file__))


def _write(d, name, text):
    (d / name).write_text(text, encoding='utf-8')


def _none(_name):
    return False


def test_nothing_ignored_when_rclpy_exists(tmp_path):
    """コンテナでは numpy が欠けていても外さない（import で落ちて気づける）。"""
    _write(tmp_path, 'test_a.py', 'import rclpy\nimport numpy\n')
    assert files_to_ignore(str(tmp_path), lambda m: m == 'rclpy') == []


def test_direct_nested_and_helper_imports(tmp_path):
    _write(tmp_path, 'test_top.py', 'import rclpy\n')
    _write(tmp_path, 'test_nested.py',
           'def test_x():\n    from th_system_msgs.msg import SystemState\n')
    _write(tmp_path, '_harness.py', 'import launch_testing\n')
    _write(tmp_path, 'test_helper.py', 'from _harness import Base\n')
    _write(tmp_path, 'test_marked.py', "TH_REQUIRES = ('termios',)\n")
    _write(tmp_path, 'test_pure.py', 'import json\n# import rclpy\nS = "import rclpy"\n')
    assert files_to_ignore(str(tmp_path), _none) == [
        'test_helper.py', 'test_marked.py', 'test_nested.py', 'test_top.py']


def test_numpy_only_runs_where_numpy_exists(tmp_path):
    _write(tmp_path, 'test_np.py', 'import numpy as np\n')
    assert files_to_ignore(str(tmp_path), lambda m: m == 'numpy') == []
    assert files_to_ignore(str(tmp_path), _none) == ['test_np.py']


def test_unknown_module_is_not_hidden(tmp_path):
    """打ち間違いの import は外さず、赤くする。"""
    _write(tmp_path, 'test_typo.py', 'import th_palnning\n')
    assert files_to_ignore(str(tmp_path), _none) == []


def test_real_files():
    """本物のファイルで、ROS が要るものと要らないものを取り違えない。"""
    def need(name):
        return required_modules(os.path.join(_HERE, name))
    assert 'rclpy' in need('test_state_manager_node.py')
    assert 'rclpy' in need('test_venue_nav_footprint_check_node.py')  # 共通部品ごし
    assert need('test_state_core.py') == set()


def test_conftest_is_wired(tmp_path):
    """conftest.py が判定を collect_ignore に渡している（呼び出し側の数行）。"""
    code = ('import conftest, _host_collect, os;'
            'assert conftest.collect_ignore == _host_collect.files_to_ignore('
            'os.path.dirname(os.path.abspath(conftest.__file__)))')
    subprocess.run([sys.executable, '-c', code], cwd=_HERE, check=True)
