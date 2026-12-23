"""test_route_delete.py — 経路の削除（D114）の純判定の試験。ROS 不要。

route_record_core.plan_route_delete（DeleteRoute の中身）を固定する:
- パスの検査（`/`・`\\`・`..`・空の拒否。routes_dir の外は消さない）
- 存在しない経路の拒否
- 使用中の拒否（再生中・教示中）
- 正常時は JSON・地図画像（pgm/yaml・posegraph/data）が対象になる。旧版（.prev）・
  途中経過（.wip）は対象にしない（D158）
"""
import os

import sys

sys.path.insert(0, os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_planning', 'th_planning'))

from route_record_core import (  # noqa: E402
    plan_route_delete, route_delete_id_error, route_delete_targets)


def _write(routes_dir, name):
    path = os.path.join(routes_dir, name)
    with open(path, 'w', encoding='utf-8') as f:
        f.write('x')
    return path


def _mkroutes(tmp_path):
    d = tmp_path / 'routes'
    d.mkdir()
    return str(d)


def test_id_error_cases():
    for bad in ['', '  ', '../evil', 'a/b', 'a\\b', '..', 'x..y', 'a\x00b']:
        assert route_delete_id_error(bad) is not None, bad
    for good in ['r1', '試験ブロックC2', 'a.b', 'A-1_2']:
        assert route_delete_id_error(good) is None, good


def test_missing_route_is_denied(tmp_path):
    routes_dir = _mkroutes(tmp_path)
    ok, msg, files = plan_route_delete(routes_dir, 'nope')
    assert ok is False and '存在しません' in msg and files == []


def test_bad_id_is_denied_even_if_file_exists(tmp_path):
    # rutas_dir の外の同名ファイルがあっても拒否（消さない）ことの形
    routes_dir = _mkroutes(tmp_path)
    outside = tmp_path / 'evil.json'
    outside.write_text('keep', encoding='utf-8')
    ok, msg, files = plan_route_delete(routes_dir, '../evil')
    assert ok is False and '不適切' in msg and files == []
    assert outside.exists()


def test_in_use_is_denied(tmp_path):
    routes_dir = _mkroutes(tmp_path)
    _write(routes_dir, 'r1.json')
    ok, msg, files = plan_route_delete(routes_dir, 'r1', {'r1'})
    assert ok is False and '使われています' in msg and files == []
    assert os.path.exists(os.path.join(routes_dir, 'r1.json'))


def test_ok_moves_route_and_map_but_not_prev_or_wip(tmp_path):
    routes_dir = _mkroutes(tmp_path)
    for suffix in ['.json', '.prev', '.wip', '.pgm', '.yaml', '.posegraph', '.data']:
        _write(routes_dir, 'r1' + suffix)
    other = _write(routes_dir, 'r2.json')
    ok, msg, files = plan_route_delete(routes_dir, 'r1', {'r2'})
    assert ok is True
    assert files == [os.path.join(routes_dir, 'r1' + s)
                     for s in ['.data', '.json', '.pgm', '.posegraph', '.yaml']]
    assert other not in files


def test_partial_map_files(tmp_path):
    routes_dir = _mkroutes(tmp_path)
    _write(routes_dir, 'r1.json')
    assert route_delete_targets(routes_dir, 'r1') == [
        os.path.join(routes_dir, 'r1.json')]
