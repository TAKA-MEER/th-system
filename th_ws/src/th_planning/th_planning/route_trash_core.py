"""
route_trash_core.py
===================
経路の削除を元に戻せる形にする（D158）。ROS2 非依存（os・json のみ）。

消した経路は `<routes_dir>/.trash/<番号>/` へ 1 件 1 フォルダで移す。番号は
大きいほど新しく消した（再起動や時計のずれに頼らない）。フォルダの中の
台帳（MANIFEST）の state:

- moving    … 移している途中。起動時に一覧側へ戻す
- done      … 移し終えた（戻せる）
- restoring … 戻している途中。起動時に戻し切る
- purging   … 完全に消している途中。起動時に消し切る

完全に消すのは done と purging だけで、台帳に名前の載ったファイルだけを消す。
台帳の無い・読めないフォルダ、シンボリックリンクには触れない。
`.prev`・`.wip` はここでは扱わない（動かさない・消さない・上書きしない）。

呼び出し側が同時に 2 つ呼ばないこと（ノードは 1 つのロックで直列にする）。
"""

import json
import os
import re

from .route_record_core import ROUTE_DELETE_SUFFIXES, _safe_id

TRASH_DIR_NAME = '.trash'
# 経路のファイル名（<id><拡張子>）と重ならない名前にする。
MANIFEST_NAME = '_manifest.trash'
_ENTRY_RE = re.compile(r'^[0-9]{8,}$')


def trash_dir(routes_dir):
    return os.path.join(routes_dir, TRASH_DIR_NAME)


def _fsync_dir(path):
    try:
        fd = os.open(path, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def _write_manifest(entry, route_id, files, state):
    path = os.path.join(entry, MANIFEST_NAME)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump({'id': route_id, 'files': files, 'state': state}, f,
                  ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
    _fsync_dir(entry)


def _read_manifest(entry):
    """この仕組みが作った台帳なら (id, files, state)。そうでなければ None。"""
    try:
        with open(os.path.join(entry, MANIFEST_NAME), encoding='utf-8') as f:
            data = json.load(f)
        route_id, files, state = data['id'], data['files'], data['state']
        if not isinstance(route_id, str) or not isinstance(files, list):
            return None
        allowed = {_safe_id(route_id) + s for s in ROUTE_DELETE_SUFFIXES}
        if not all(isinstance(n, str) and n in allowed for n in files):
            return None
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return route_id, files, state


def _entries(routes_dir):
    """(番号, フォルダ) を新しい順に返す。リンクは数えるが辿らない（下で飛ばす）。"""
    root = trash_dir(routes_dir)
    if os.path.islink(root) or not os.path.isdir(root):
        return []
    out = [(int(n), os.path.join(root, n))
           for n in os.listdir(root) if _ENTRY_RE.match(n)]
    return sorted(out, reverse=True)


def _usable(entry):
    return os.path.isdir(entry) and not os.path.islink(entry)


def _json_last(files):
    return sorted(files, key=lambda n: (n.endswith('.json'), n))


def _move_all(src_dir, dst_dir, names):
    """names を src から dst へ移す。dst に同じ名前があれば上書きせず失敗。

    src に無いもの（移し終えている）は飛ばす。戻り値は移した名前の列。
    失敗は OSError（`.moved` にそこまで移した名前が載る）。
    """
    moved = []
    try:
        for name in names:
            src = os.path.join(src_dir, name)
            dst = os.path.join(dst_dir, name)
            if not os.path.lexists(src):
                continue
            if os.path.lexists(dst):
                raise FileExistsError(f'同じ名前のファイルがある: {dst}')
            os.rename(src, dst)
            moved.append(name)
    except OSError as e:
        e.moved = moved
        raise
    _fsync_dir(src_dir)
    _fsync_dir(dst_dir)
    return moved


def _discard_entry(entry):
    """経路のファイルが残っていないフォルダを片付ける（残っていれば残す）。"""
    for name in (MANIFEST_NAME + '.tmp', MANIFEST_NAME):
        path = os.path.join(entry, name)
        if os.path.lexists(path):
            os.remove(path)
    os.rmdir(entry)


def _next_entry(routes_dir):
    root = trash_dir(routes_dir)
    if os.path.islink(root):
        raise OSError(f'戻せる所がリンクになっている: {root}')
    os.makedirs(root, exist_ok=True)
    entries = _entries(routes_dir)
    seq = entries[0][0] + 1 if entries else 1
    entry = os.path.join(root, f'{seq:08d}')
    os.mkdir(entry)
    _fsync_dir(root)
    return entry


def trash_route(routes_dir, route_id, paths):
    """経路のファイル paths（plan_route_delete の結果）を戻せる所へ移す。

    戻り値は (ok, message, log)。log は残すべき詳しい理由（無ければ ''）。
    途中で失敗したら移した分を戻す。
    """
    # .json を最初に移す（一覧から先に消える。戻すときは最後）。
    names = list(reversed(_json_last([os.path.basename(p) for p in paths])))
    entry = None
    try:
        entry = _next_entry(routes_dir)
        _write_manifest(entry, route_id, names, 'moving')
        _move_all(routes_dir, entry, names)
        _write_manifest(entry, route_id, names, 'done')
    except OSError as e:
        message = f'削除に失敗しました: {route_id}'
        log = f'{e}'
        if entry is not None:
            try:
                _move_all(entry, routes_dir, _json_last(names))
                _discard_entry(entry)
            except OSError as e2:
                message = (f'削除に失敗し、元に戻し切れませんでした: {route_id}'
                           f'（機体を起動し直すと戻します）')
                log = f'{e} / 戻すのにも失敗: {e2}（{entry} に残っている）'
        return False, message, log
    return True, '', ''


def list_trash(routes_dir):
    """戻せるものを新しく消した順に返す: [(フォルダ, id, files), ...]。"""
    out = []
    for _seq, entry in _entries(routes_dir):
        if not _usable(entry):
            continue
        manifest = _read_manifest(entry)
        if manifest is not None and manifest[2] == 'done':
            out.append((entry, manifest[0], manifest[1]))
    return out


def restore_newest(routes_dir, route_id, in_use_ids=()):
    """いちばん新しく消したものが route_id なら戻す。

    戻り値は (ok, message, log)。
    """
    items = list_trash(routes_dir)
    if not items:
        return False, '元に戻せる経路はありません', ''
    entry, newest_id, names = items[0]
    if newest_id != route_id:
        return False, (f'いちばん新しく消した経路が変わっています: {newest_id}'), ''
    if newest_id in (in_use_ids or ()):
        return False, f'この経路は使われています（再生中・教示中）: {newest_id}', ''
    # 同じ名前の経路（録り直しなど）があれば、1 つも動かさずに断る。
    safe = _safe_id(newest_id)
    if any(os.path.lexists(os.path.join(routes_dir, safe + s))
           for s in ROUTE_DELETE_SUFFIXES):
        return False, f'同じ名前の経路があるため戻せません: {newest_id}', ''
    if not all(os.path.lexists(os.path.join(entry, n)) for n in names):
        return False, f'戻すファイルが欠けています: {newest_id}', f'{entry}'
    try:
        _write_manifest(entry, newest_id, names, 'restoring')
        _move_all(entry, routes_dir, _json_last(names))
    except OSError as e:
        log = f'{e}'
        try:
            _move_all(routes_dir, entry, getattr(e, 'moved', []))
            _write_manifest(entry, newest_id, names, 'done')
        except OSError as e2:
            log = f'{e} / 消した状態へ戻すのにも失敗: {e2}（{entry}）'
        return False, f'元に戻せませんでした: {newest_id}', log
    try:
        _discard_entry(entry)
    except OSError as e:
        return True, '', f'戻したあとの片付けに失敗: {e}（{entry}）'
    return True, '', ''


def _purge_entry(entry, route_id, files):
    _write_manifest(entry, route_id, files, 'purging')
    for name in files:
        path = os.path.join(entry, name)
        if os.path.lexists(path):
            os.remove(path)
    _discard_entry(entry)


def purge_trash(routes_dir):
    """戻せるものを完全に消す。戻り値は (消した id の列, 失敗の説明の列)。"""
    purged, errors = [], []
    for _seq, entry in _entries(routes_dir):
        if not _usable(entry):
            continue
        manifest = _read_manifest(entry)
        if manifest is None or manifest[2] not in ('done', 'purging'):
            continue
        try:
            _purge_entry(entry, manifest[0], manifest[1])
            purged.append(manifest[0])
        except OSError as e:
            errors.append(f'{entry}: {e}')
    return purged, errors


def recover_at_startup(routes_dir):
    """起動時の片付け。

    途中で終わった削除・戻すは一覧側へ戻し、移し終えていたものは完全に消す。
    戻り値は (消した id の列, 戻した id の列, 失敗の説明の列)。
    """
    restored, errors = [], []
    for _seq, entry in _entries(routes_dir):
        if not _usable(entry):
            errors.append(f'{entry}: フォルダでないので触らない')
            continue
        manifest = _read_manifest(entry)
        if manifest is None:
            # 作った直後に落ちた空のフォルダだけ片付ける。
            try:
                if set(os.listdir(entry)) <= {MANIFEST_NAME + '.tmp'}:
                    _discard_entry(entry)
                else:
                    errors.append(f'{entry}: 台帳が読めないので残す')
            except OSError as e:
                errors.append(f'{entry}: {e}')
            continue
        route_id, files, state = manifest
        if state in ('moving', 'restoring'):
            try:
                _move_all(entry, routes_dir, _json_last(files))
                _discard_entry(entry)
                restored.append(route_id)
            except OSError as e:
                errors.append(f'{entry}: {e}')
    purged, purge_errors = purge_trash(routes_dir)
    return purged, restored, errors + purge_errors


def in_replay_session(mode, prev_mode):
    """教示再生がまだ終わっていないか。

    非常停止・手押しへ移っただけは終わりではない（prev_mode が REPLAY の間）。
    """
    return mode == 'REPLAY' or (mode in ('ESTOP', 'CARRY') and prev_mode == 'REPLAY')
