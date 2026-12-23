"""slam_scan_core — 地図作り専用スキャン（/scan_slam）と死角マスクの純コア。

DetailedDesign-measure.md §6.9「跳ね返りの無い向き」（fk 申し送り 32・F-65）:
自律測定（AUTO_MEASURE）の間だけ、生の /scan で跳ね返りが無い光線
（inf・NaN・range_max 超え）のうち死角に入らないものを、slam_toolbox が
「空き」として扱う値（registry の no_return_free_range_m）に置き換える。
死角は inf のまま。range_min 未満・0 は置き換えない。

死角マスク（/scan_filtered 用）もここで判定する（Spec-safety.md §2.3.1・#30）。
死角の向きで除くのは、LiDAR の中心から blind_max_range_m より近い点だけ。

ROS2 非依存の純粋 Python（scan_geometry.py と同じ流儀）で、pytest から
直接テストできる。ノード本体（lidar_filter.py）は購読・発行だけを行い、
判定はここに委譲する。
"""
import math

from th_perception.scan_geometry import sector_indices

AUTO_MEASURE_MODE = "AUTO_MEASURE"
STATE_FRESH_S = 3.0


def is_no_return(r: float, range_max: float) -> bool:
    """跳ね返りが無い光線か（inf・NaN・range_max 超え）。

    -inf は含まない（range_min 未満の側で落とす。呼び出し側の順序で担保）。

    """
    return math.isnan(r) or r > range_max


def auto_measure_active(mode, now_s: float, last_state_s, fresh_s: float = STATE_FRESH_S) -> bool:
    """AUTO_MEASURE かつ /system/state が鮮度内（3 秒以内）か。

    未受信（last_state_s is None）・鮮度切れ・別モードはすべて False
    （今までどおり＝置き換えない）。
    """
    if mode != AUTO_MEASURE_MODE:
        return False
    if last_state_s is None:
        return False
    return (now_s - last_state_s) <= fresh_s


class _ScanView:
    """sector_indices() へ渡すダックタイプ（angle_min / angle_increment / ranges）。"""

    def __init__(self, angle_min, angle_increment, ranges):
        self.angle_min = angle_min
        self.angle_increment = angle_increment
        self.ranges = ranges


def slam_range_max(original_range_max: float, free_range_m: float) -> float:
    """/scan_slam の range_max。slam_toolbox（Karto）は range >= scan.range_max
    の光線を落とすため（本物の slam_toolbox を起動する調査で確認。range_max
    と同じ値では空きを書かない）、置き換え値より大きくする。元の range_max
    がそれより大きければそちらを保つ。
    """
    return max(original_range_max, free_range_m + 1.0)


def blind_index_set(angle_min, angle_increment, n, blind_ranges) -> set:
    """死角区間（度ペアの列）が占める添字の集合。範囲外の区間は段落（マスクしない）。"""
    blind = set()
    if not blind_ranges:
        return blind
    scan = _ScanView(angle_min, angle_increment, [0.0] * n)
    for (a0_deg, a1_deg) in blind_ranges:
        i0, i1 = sector_indices(a0_deg, a1_deg, scan)
        if i0 is None or i1 is None:
            continue
        if i0 <= i1:
            blind.update(range(i0, i1 + 1))
        else:  # 配列境界をまたぐ区間
            blind.update(range(i0, n))
            blind.update(range(0, i1 + 1))
    return blind


def apply_blind_mask(ranges, *, angle_min, angle_increment, blind_ranges, max_range_m):
    """死角マスクを掛けた ranges のコピーと、範囲外で飛ばした区間の列を返す。

    Spec-safety.md §2.3.1（#30）: 死角の向きでも、除くのは LiDAR の中心から
    max_range_m より近い点だけ（同じ値も含む）。それより遠い有限の点・
    inf はそのまま残す（柱より遠くに見えた点は本物の検出として使う）。
    0 以下なら今までどおり角度内を全部 inf にする（距離で限らない）。
    NaN は「点」ではないので inf にする。範囲外の区間はマスクしない。
    角度→添字の変換は scan_geometry.sector_indices() に委譲する。

    """
    out = list(ranges)
    n = len(out)
    skipped = []
    if not blind_ranges:
        return out, skipped
    scan = _ScanView(angle_min, angle_increment, out)
    limited = max_range_m > 0.0
    for (a0_deg, a1_deg) in blind_ranges:
        i0, i1 = sector_indices(a0_deg, a1_deg, scan)
        if i0 is None or i1 is None:
            skipped.append((a0_deg, a1_deg))
            continue
        if i0 <= i1:
            indices = list(range(i0, i1 + 1))
        else:  # 配列境界（angle_min/angle_max）をまたぐ区間
            indices = list(range(i0, n)) + list(range(0, i1 + 1))
        if not limited:
            for i in indices:
                out[i] = float('inf')
            continue
        for i in indices:
            r = out[i]
            if not (r > max_range_m):
                out[i] = float('inf')
    return out, skipped


def clamp_over_range_max(ranges, range_max):
    """有限で range_max を超える値を inf にする（他はそのまま）。

    置き換えが効いていない間、/scan_slam の range_max は上げっぱなしにする
    （slam_toolbox は最初のスキャンの range_max で最大距離を覚えるため）。
    そのままでは slam が今まで落としていた光線が最大距離まで届いてしまうので、
    元の range_max を超える有限値は inf に戻し、今までどおり落とさせる。

    """
    return [float('inf') if (math.isfinite(r) and r > range_max) else r for r in ranges]


def apply_no_return_free(ranges, *, angle_min, angle_increment, range_min, range_max,
                         blind_ranges, active, free_range_m):
    """生スキャンの ranges をコピーし、跳ね返りの無い光線だけ置き換えた列を返す。

    - active が False なら range_max 超えの有限値だけ inf にする（他はそのまま）。
    - 死角の添字は置き換えない（inf のまま。/scan_filtered と同じ扱い）。
    - range_min 未満・0 は置き換えない（-inf を含む）。
    - 有限で range_max 以内の光線は変えない。

    """
    out = list(ranges)
    if not active:
        return clamp_over_range_max(out, range_max)
    blind = blind_index_set(angle_min, angle_increment, len(out), blind_ranges)
    for i, r in enumerate(out):
        if r == 0.0:
            continue
        if math.isfinite(r) and r < range_min:
            continue
        if i in blind:
            continue
        if is_no_return(r, range_max):
            out[i] = free_range_m
    return out
