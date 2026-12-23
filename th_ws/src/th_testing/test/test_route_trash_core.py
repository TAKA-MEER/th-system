"""test_route_trash_core.py — 消した経路を戻せる所へ移す・戻す・完全に消す（D158）。

ROS 不要。実ファイルで、巻き込み（.prev・.wip・ほかの経路・台帳の無いもの・リンク）と
取りこぼし（途中の失敗・途中で落ちた起動）を見る。
"""
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.join(
    os.path.dirname(__file__), '..', '..', 'th_planning'))

from th_planning import route_trash_core as core  # noqa: E402
from th_planning.route_record_core import plan_route_delete  # noqa: E402

MOVED = ['.json', '.pgm', '.yaml', '.posegraph', '.data']
KEPT = ['.prev', '.wip', '.prev.pgm', '.prev.posegraph']


def _write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)


def _make(routes, rid, suffixes=MOVED + KEPT):
    for s in suffixes:
        _write(os.path.join(routes, rid + s), rid + s + ' の中身')


def _snapshot(root):
    """root の下の全ファイル {相対パス: 中身}。"""
    out = {}
    for base, _dirs, files in os.walk(root):
        for n in files:
            p = os.path.join(base, n)
            with open(p, 'rb') as f:
                out[os.path.relpath(p, root).replace(os.sep, '/')] = f.read()
    return out


def _delete(routes, rid):
    ok, msg, files = plan_route_delete(routes, rid)
    assert ok, msg
    return core.trash_route(routes, rid, files)


def _ids(routes):
    return [i for _e, i, _f in core.list_trash(routes)]


@pytest.fixture()
def routes(tmp_path):
    d = str(tmp_path / 'routes')
    _make(d, 'r1')
    _make(d, 'r2')
    _make(d, 'r1x', ['.json', '.pgm'])
    return d


def test_delete_moves_only_the_route_files(routes):
    before = _snapshot(routes)
    assert _delete(routes, 'r1')[0]
    after = _snapshot(routes)
    for s in MOVED:
        assert 'r1' + s not in after
        assert after['.trash/00000001/r1' + s] == before['r1' + s]
    for name, body in before.items():
        if name not in ['r1' + s for s in MOVED]:
            assert after[name] == body, name
    assert _ids(routes) == ['r1']


def test_two_deletes_restore_newest_first_byte_identical(routes):
    before = _snapshot(routes)
    assert _delete(routes, 'r1')[0]
    assert _delete(routes, 'r2')[0]
    assert _ids(routes) == ['r2', 'r1']
    ok, msg, _log = core.restore_newest(routes, 'r1')
    assert not ok and 'r2' in msg
    assert core.restore_newest(routes, 'r2')[0]
    assert core.restore_newest(routes, 'r1')[0]
    assert _snapshot(routes) == before
    assert _ids(routes) == []
    assert os.listdir(core.trash_dir(routes)) == []


def test_order_survives_clock_and_gaps(routes):
    """新しさは番号で決まる（フォルダの更新時刻に頼らない）。"""
    assert _delete(routes, 'r1')[0]
    assert _delete(routes, 'r2')[0]
    os.utime(os.path.join(core.trash_dir(routes), '00000001'), (4e9, 4e9))
    os.utime(os.path.join(core.trash_dir(routes), '00000002'), (1, 1))
    assert _ids(routes) == ['r2', 'r1']


@pytest.mark.parametrize('suffix', ['.json', '.pgm', '.data'])
def test_restore_never_overwrites(routes, suffix):
    assert _delete(routes, 'r1')[0]
    _write(os.path.join(routes, 'r1' + suffix), '録り直した新しい中身')
    before = _snapshot(routes)
    ok, msg, _log = core.restore_newest(routes, 'r1')
    assert not ok and '同じ名前' in msg
    assert _snapshot(routes) == before


def test_restore_refuses_in_use(routes):
    assert _delete(routes, 'r1')[0]
    ok, msg, _log = core.restore_newest(routes, 'r1', {'r1'})
    assert not ok and '使われています' in msg
    assert _ids(routes) == ['r1']


def test_restore_with_nothing_trashed(routes):
    assert core.restore_newest(routes, 'r1')[0] is False


def _fail_rename_on(monkeypatch, suffix, times=1):
    real = os.rename
    left = [times]

    def fake(src, dst):
        if src.endswith(suffix) and left[0] > 0:
            left[0] -= 1
            raise OSError('disk')
        return real(src, dst)
    monkeypatch.setattr(core.os, 'rename', fake)


def test_delete_failure_midway_leaves_nothing_moved(routes, monkeypatch):
    before = _snapshot(routes)
    _fail_rename_on(monkeypatch, 'r1.posegraph')
    ok, msg, log = _delete(routes, 'r1')
    assert not ok and msg and 'disk' in log
    assert _snapshot(routes) == before
    assert os.listdir(core.trash_dir(routes)) == []


def test_restore_failure_midway_stays_restorable(routes, monkeypatch):
    assert _delete(routes, 'r1')[0]
    before = _snapshot(routes)
    _fail_rename_on(monkeypatch, 'r1.posegraph')
    ok, _msg, log = core.restore_newest(routes, 'r1')
    assert not ok and 'disk' in log
    assert _snapshot(routes) == before
    assert _ids(routes) == ['r1']


def test_delete_rollback_failure_is_kept_and_recovered(routes, monkeypatch):
    """戻し切れなかった半端なフォルダは消さず、起動時に一覧へ戻す。"""
    before = _snapshot(routes)
    real = os.rename

    def fake(src, dst):
        entry = os.sep + '.trash' + os.sep
        if src.endswith('r1.posegraph') or (src.endswith('r1.json') and entry in src):
            raise OSError('disk')
        return real(src, dst)
    monkeypatch.setattr(core.os, 'rename', fake)
    ok, msg, _log = _delete(routes, 'r1')
    assert not ok and '戻し切れません' in msg
    assert _ids(routes) == []
    core.purge_trash(routes)   # 教示再生を終えても半端なものは消さない
    monkeypatch.setattr(core.os, 'rename', real)
    core.recover_at_startup(routes)
    assert _snapshot(routes) == before


def test_purge_removes_only_trashed_files(routes):
    assert _delete(routes, 'r1')[0]
    kept = {k: v for k, v in _snapshot(routes).items() if not k.startswith('.trash/')}
    purged, errors = core.purge_trash(routes)
    assert purged == ['r1'] and errors == []
    assert _snapshot(routes) == kept
    assert os.listdir(core.trash_dir(routes)) == []


def test_purge_leaves_foreign_things(routes, tmp_path):
    root = core.trash_dir(routes)
    _write(os.path.join(root, 'memo.txt'), 'x')                      # ファイル
    _write(os.path.join(root, 'keep', 'a.json'), 'x')                # 番号でない
    _write(os.path.join(root, '00000007', 'a.json'), 'x')            # 台帳なし
    _write(os.path.join(root, '00000008', core.MANIFEST_NAME),
           json.dumps({'id': 'a', 'files': ['../r2.json'], 'state': 'done'}))
    assert _delete(routes, 'r1')[0]
    _write(os.path.join(root, '00000009', 'extra'), 'x')   # 台帳に無いファイル
    before = _snapshot(routes)
    core.purge_trash(routes)
    core.recover_at_startup(routes)
    after = _snapshot(routes)
    for name, body in before.items():
        if name.startswith('.trash/00000009/') and name.endswith(
                tuple(MOVED) + (core.MANIFEST_NAME,)):
            continue   # 移した分と台帳は消えてよい
        assert after.get(name) == body, name
    assert '.trash/00000009/extra' in after


def _symlink(target, link, is_dir):
    try:
        os.symlink(target, link, target_is_directory=is_dir)
    except (OSError, NotImplementedError):
        pytest.skip('この環境ではシンボリックリンクを作れない')


def test_purge_does_not_follow_symlinks(routes, tmp_path):
    outside = str(tmp_path / 'outside')
    _write(os.path.join(outside, 'v.json'), 'keep')
    _write(os.path.join(outside, core.MANIFEST_NAME),
           json.dumps({'id': 'v', 'files': ['v.json'], 'state': 'done'}))
    os.makedirs(core.trash_dir(routes))
    _symlink(outside, os.path.join(core.trash_dir(routes), '00000001'), True)
    core.purge_trash(routes)
    core.recover_at_startup(routes)
    assert os.path.exists(os.path.join(outside, 'v.json'))
    assert _ids(routes) == []


def test_delete_refuses_symlinked_trash_dir(routes, tmp_path):
    outside = str(tmp_path / 'outside')
    os.makedirs(outside)
    _symlink(outside, core.trash_dir(routes), True)
    before = os.listdir(routes)
    assert _delete(routes, 'r1')[0] is False
    assert os.listdir(outside) == [] and sorted(os.listdir(routes)) == sorted(before)


@pytest.mark.parametrize('state', ['moving', 'restoring'])
def test_startup_finishes_half_done_as_kept(routes, state):
    """移している・戻している途中で落ちたら、起動時は消さずに一覧へ戻す。"""
    before = _snapshot(routes)
    entry = os.path.join(core.trash_dir(routes), '00000001')
    os.makedirs(entry)
    core._write_manifest(entry, 'r1', ['r1' + s for s in MOVED], state)
    for s in ['.json', '.pgm']:
        os.rename(os.path.join(routes, 'r1' + s), os.path.join(entry, 'r1' + s))
    purged, restored, errors = core.recover_at_startup(routes)
    assert (purged, restored, errors) == ([], ['r1'], [])
    assert _snapshot(routes) == before


def test_startup_purges_finished_and_empty(routes):
    assert _delete(routes, 'r1')[0]
    os.makedirs(os.path.join(core.trash_dir(routes), '00000002'))
    purged, _restored, errors = core.recover_at_startup(routes)
    assert purged == ['r1'] and errors == []
    assert os.listdir(core.trash_dir(routes)) == []


def test_slash_id_from_catalog_is_left_to_the_id_check(routes):
    ok, _msg, files = plan_route_delete(routes, 'a/b')
    assert not ok and files == []


@pytest.mark.parametrize('mode,prev,expected', [
    ('REPLAY', '', True), ('ESTOP', 'REPLAY', True), ('CARRY', 'REPLAY', True),
    ('ESTOP', 'IDLE', False), ('CARRY', '', False), ('IDLE', 'REPLAY', False),
    ('TEACH_MANUAL', '', False), ('INIT', '', False),
])
def test_in_replay_session(mode, prev, expected):
    assert core.in_replay_session(mode, prev) is expected
