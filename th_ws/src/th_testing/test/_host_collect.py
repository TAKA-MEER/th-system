"""
_host_collect.py — ROS2 の無いホストで集めない試験ファイルを import から決める
==============================================================================
CLAUDE.md に手で持っていた「除外する N ファイル」の一覧の置き換え。試験ではなく
conftest.py が使う部品（ROS2 非依存）。

- rclpy があれば（コンテナ）**何も外さない**。足りない部品があれば import で落ちて気づける。
- rclpy が無ければ、下の ENV_MODULES か `*_msgs` を import していて、それがこの環境に
  無いファイルだけを外す。関数の中の import と、`_` で始まる共通部品を通した import も見る。
- ENV_MODULES に無い名前の import 失敗（打ち間違いなど）は外さない。赤くなる。
- import に表れない理由で要るときは、ファイルに `TH_REQUIRES = ('rclpy',)` と書く。
"""
import ast
import importlib.util
import os

ENV_MODULES = frozenset({
    'rclpy', 'launch', 'launch_ros', 'launch_testing', 'launch_testing_ros',
    'ament_index_python', 'tf2_ros', 'numpy', 'scipy', 'websockets',
    'termios'})  # termios は PTY を使う試験の目印（Windows に無い）


def _is_env_module(name):
    return name in ENV_MODULES or name.endswith('_msgs')


def required_modules(path, _seen=None):
    """path が（共通部品を含めて）import する環境依存のモジュール名の集合。"""
    seen = _seen if _seen is not None else set()
    path = os.path.abspath(path)
    if path in seen:
        return set()
    seen.add(path)
    with open(path, encoding='utf-8') as f:
        tree = ast.parse(f.read(), filename=path)
    roots = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            roots.update(a.name.split('.')[0] for a in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
            roots.add(node.module.split('.')[0])
        elif isinstance(node, ast.Assign) and any(
                isinstance(t, ast.Name) and t.id == 'TH_REQUIRES'
                for t in node.targets):
            roots.update(ast.literal_eval(node.value))
    found = {r for r in roots if _is_env_module(r)}
    for r in roots:
        helper = os.path.join(os.path.dirname(path), r + '.py')
        if r.startswith('_') and os.path.isfile(helper):
            found |= required_modules(helper, seen)
    return found


def _available(name):
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def files_to_ignore(test_dir, available=_available):
    """この環境では集めない test_*.py の名前（並べ替え済み）。"""
    if available('rclpy'):
        return []
    return sorted(
        f for f in os.listdir(test_dir)
        if f.startswith('test_') and f.endswith('.py')
        and any(not available(m)
                for m in required_modules(os.path.join(test_dir, f))))
