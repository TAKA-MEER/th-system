"""
venue_map_info_core.py
======================
保存してある会場地図の情報（/map_session/venue_map。D159）の判定。ROS 非依存。
"""

import os


def saved_at_path(base):
    """保存した日時の保存先（会場地図と同じ置き方。`.instance_id` と並ぶ）。"""
    return base + '.saved_at'


def write_saved_at(base, now_ns):
    """保存に成功した日時（エポックからの ns）を書く。失敗は OSError。"""
    path = saved_at_path(base)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(str(int(now_ns)))
    os.replace(tmp, path)


def read_saved_at(base):
    """保存した日時（ns）。無い古い地図・読めないときは 0。"""
    try:
        with open(saved_at_path(base), encoding='utf-8') as f:
            value = int(f.read().strip())
    except (OSError, ValueError):
        return 0
    return value if value > 0 else 0


def venue_map_exists(base):
    """開き直せる会場地図が保存してあるか（「続きから再開」と同じ 2 ファイル）。"""
    return os.path.exists(base + '.posegraph') and os.path.exists(base + '.data')


def pin_count_for(map_instance_id, pins_instance_id, pins):
    """保存した地図の上で位置を決めたピンの件数。世代が違う・分からなければ 0。"""
    if not map_instance_id or map_instance_id != pins_instance_id:
        return 0
    return int(pins)


def picture_stamp(base):
    """絵の元のファイルが変わったかを見る印。無ければ None。"""
    try:
        return tuple((st.st_mtime_ns, st.st_size, st.st_ino)
                     for st in (os.stat(base + '.pgm'), os.stat(base + '.yaml')))
    except OSError:
        return None
