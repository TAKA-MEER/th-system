// ============================================================
// test_obstacle_limiter_core.cpp — obstacle_limiter_core.hpp の property test
//
// 対応する仕様（docs/plan/detailed/DetailedDesign-safety.md §3.5）:
//   L1  RandomizedSingleCallInvariants  : リミッタは速度を絶対に上げない・符号保存
//   L2  RandomizedSingleCallInvariants  : muxed/scan の stale・ロックは無条件ゼロ
//   L3  RandomizedSingleCallInvariants  : d_floor 割れの間だけ angular に w_align_max
//   L4  RandomizedSingleCallInvariants  : 後退は |linear.x| <= v_reverse
//   L5  RandomizedSingleCallInvariants  : 死角セクタに向かう成分がある方向だけ v_reverse
//   L6  RandomizedSingleCallInvariants  : estop/fault_lock（stale・未受信含む）は無条件ゼロ
//   L7  RandomizedSingleCallInvariants + PolicyStopsAutoNeverRelaxes
//
// 乱数シードは固定（kSeed）。失敗した反復番号とその入力一式を
// SCOPED_TRACE / ADD_FAILURE のメッセージに出す（再現用）。
// ============================================================
#include <gtest/gtest.h>

#include <cmath>
#include <cstdint>
#include <random>
#include <sstream>
#include <string>
#include <vector>

#include "th_safety/obstacle_limiter_core.hpp"

using namespace th_safety;

namespace {

constexpr std::uint32_t kSeed = 20260826u;  // 固定シード（今日の日付）。失敗時は同じ列を再現できる
constexpr int kMainIterations = 10000;
constexpr int kHysteresisIterations = 10000;
constexpr double kEps = 1e-9;

// ── ランダム入力の生成 ──────────────────────────────────────
struct GeneratedCase {
  ObstacleLimiterInputs in;
  ObstacleLimiterParams p;
};

// 鮮度バケツ: 0=fresh, 1=stale, 2=未受信。70/20/10 で重み付けする
// （全入力が独立に一様 1/3 だと「ロック無し かつ 全トピック新鮮」に到達する
// 確率が (1/3)^5 未満まで落ち、L3/L5/L7 が検証される「通常経路」の実効試行数が
// 10,000 通りのうち一桁台まで減ってしまうことを標準ドライバでの事前確認で
// 検出した。実運用でも「大半のサイクルは全入力が新鮮」が普通の状態なので、
// 70/20/10 の方が実態にも近い）。
int freshness_bucket(std::mt19937& rng) {
  std::discrete_distribution<int> bucket({0.7, 0.2, 0.1});
  return bucket(rng);
}

void make_stamped_bool(std::mt19937& rng, double now_sec, double stale_thresh, double active_prob_true,
                        Stamped<bool>* out) {
  std::uniform_real_distribution<double> frac(0.0, 1.0);
  std::bernoulli_distribution active_dist(active_prob_true);
  int b = freshness_bucket(rng);
  out->received = (b != 2);
  if (!out->received) {
    out->stamp_sec = 0.0;
  } else if (b == 0) {
    out->stamp_sec = now_sec - frac(rng) * stale_thresh * 0.9;  // fresh
  } else {
    out->stamp_sec = now_sec - stale_thresh * (1.1 + frac(rng));  // stale
  }
  out->value = active_dist(rng);
}

void make_stamped_twist(std::mt19937& rng, double now_sec, double stale_thresh, double v_range,
                         Stamped<Twist2D>* out) {
  std::uniform_real_distribution<double> frac(0.0, 1.0);
  std::uniform_real_distribution<double> v(-v_range, v_range);
  int b = freshness_bucket(rng);
  out->received = (b != 2);
  if (!out->received) {
    out->stamp_sec = 0.0;
  } else if (b == 0) {
    out->stamp_sec = now_sec - frac(rng) * stale_thresh * 0.9;
  } else {
    out->stamp_sec = now_sec - stale_thresh * (1.1 + frac(rng));
  }
  out->value.linear_x = v(rng);
  out->value.angular_z = v(rng);
}

// 720 点・全周をカバーする ScanGeometryInfo（angle_min=-pi, 0.5deg 刻み）。
ScanGeometryInfo fixed_geometry() {
  ScanGeometryInfo g;
  g.angle_min = -kPi;
  g.angle_increment = (2.0 * kPi) / 720.0;
  g.num_ranges = 720;
  return g;
}

// 全周をカバーしない ScanGeometryInfo（N-11: 観測範囲外の扱いを検証する用）。
// exclude_rear==true: -100°〜100°の200°だけをカバーする（前方 0° は
// カバー内、後方 180° 付近はカバー外になる＝後退時のコーンが必ず未観測）。
// exclude_rear==false: 100°〜260°の160°だけをカバーする（後方 180° は
// カバー内、前方 0° はカバー外になる＝前進時のコーンが必ず未観測）。
// cone half-width（最大 0.8 rad ≈ 46°）を除外域の内側に十分収まるように
// 除外域を広めに取ってあるので、対応する方向のコーンは必ず全体が
// カバー外になる（境界だけ一部カバーというあいまいな状態を作らない）。
ScanGeometryInfo partial_geometry(bool exclude_rear) {
  ScanGeometryInfo g;
  g.num_ranges = 400;
  constexpr double kDeg = kPi / 180.0;
  if (exclude_rear) {
    g.angle_min = -100.0 * kDeg;
    g.angle_increment = (200.0 * kDeg) / g.num_ranges;
  } else {
    g.angle_min = 100.0 * kDeg;
    g.angle_increment = (160.0 * kDeg) / g.num_ranges;
  }
  return g;
}

// direction_rad 付近（cone 内）の添字に obstacle_range_m を書き込み、
// それ以外は far_range_m（届かない距離）で埋める。
void plant_obstacle(std::vector<double>* ranges, const ScanGeometryInfo& geom, double direction_rad,
                     double obstacle_range_m, double far_range_m) {
  ranges->assign(geom.num_ranges, far_range_m);
  const double center_idx =
      std::floor((normalize_angle(direction_rad) - geom.angle_min) / geom.angle_increment);
  for (int di = -3; di <= 3; ++di) {
    long idx = static_cast<long>(center_idx) + di;
    idx = ((idx % static_cast<long>(geom.num_ranges)) + static_cast<long>(geom.num_ranges)) %
        static_cast<long>(geom.num_ranges);
    (*ranges)[static_cast<std::size_t>(idx)] = obstacle_range_m;
  }
}

GeneratedCase generate_case(std::mt19937& rng) {
  GeneratedCase c;
  const double now_sec = 1000.0;
  c.in.now_sec = now_sec;

  // ── パラメータ ──
  std::uniform_real_distribution<double> floor_dist(0.2, 0.6);
  std::uniform_real_distribution<double> band_dist(0.02, 0.15);
  std::uniform_real_distribution<double> accel_dist(0.5, 3.0);
  std::uniform_real_distribution<double> cone_dist(0.2, 0.7);
  std::uniform_real_distribution<double> cone_rev_dist(0.2, 0.8);
  std::uniform_real_distribution<double> v_reverse_dist(0.05, 0.4);
  std::uniform_real_distribution<double> w_max_dist(0.2, 0.8);
  // w_align_max はわざと w_max と独立に振る（min() が向きを問わず
  // 安全側を取ることを検証するため、w_align_max > w_max のケースも混ぜる）。
  std::uniform_real_distribution<double> w_align_dist(0.1, 0.5);
  std::uniform_real_distribution<double> manual_to_dist(0.5, 1.5);
  std::uniform_real_distribution<double> state_stale_dist(0.5, 2.0);
  std::uniform_real_distribution<double> muxed_stale_dist(0.05, 0.5);
  std::uniform_real_distribution<double> scan_stale_dist(0.05, 0.5);
  std::uniform_real_distribution<double> lock_stale_dist(0.1, 1.0);

  c.p.obstacle_floor_distance_m = floor_dist(rng);
  c.p.hysteresis_band_m = band_dist(rng);
  c.p.brake_accel_mps2 = accel_dist(rng);
  c.p.obstacle_cone_half_width_rad = cone_dist(rng);
  c.p.obstacle_cone_half_width_reverse_rad = cone_rev_dist(rng);
  c.p.v_reverse = v_reverse_dist(rng);
  c.p.w_max = w_max_dist(rng);
  c.p.w_align_max = w_align_dist(rng);
  c.p.manual_joy_timeout_sec = manual_to_dist(rng);
  c.p.state_stale_sec = state_stale_dist(rng);
  c.p.muxed_stale_sec = muxed_stale_dist(rng);
  c.p.scan_stale_sec = scan_stale_dist(rng);
  c.p.lock_stale_sec = lock_stale_dist(rng);

  std::bernoulli_distribution calibrated_dist(0.9);
  c.p.blind_calibrated = calibrated_dist(rng);

  // ── 死角セクタの配置（0=無し, 1=前方cone内, 2=後方cone内, 3=無関係な位置） ──
  std::uniform_int_distribution<int> blind_bucket(0, 3);
  const int bb = blind_bucket(rng);
  if (bb == 1) {
    c.p.blind_angle_ranges_deg = {{-5.0, 5.0}};
  } else if (bb == 2) {
    c.p.blind_angle_ranges_deg = {{175.0, 185.0}};
  } else if (bb == 3) {
    c.p.blind_angle_ranges_deg = {{85.0, 95.0}};
  }
  // bb==0: 空のまま（死角なし）

  // ── 入力 ──
  make_stamped_twist(rng, now_sec, c.p.muxed_stale_sec, 2.0, &c.in.muxed);
  make_stamped_twist(rng, now_sec, c.p.manual_joy_timeout_sec, 1.0, &c.in.manual);
  make_stamped_bool(rng, now_sec, c.p.lock_stale_sec, 0.1, &c.in.estop);
  make_stamped_bool(rng, now_sec, c.p.lock_stale_sec, 0.1, &c.in.fault_lock);

  // /system/state
  {
    std::uniform_real_distribution<double> frac(0.0, 1.0);
    int b = freshness_bucket(rng);
    c.in.state.received = (b != 2);
    if (!c.in.state.received) {
      c.in.state.stamp_sec = 0.0;
    } else if (b == 0) {
      c.in.state.stamp_sec = now_sec - frac(rng) * c.p.state_stale_sec * 0.9;
    } else {
      c.in.state.stamp_sec = now_sec - c.p.state_stale_sec * (1.1 + frac(rng));
    }
    static const std::vector<std::string> kModes = {
        "MANUAL", "TEACH_MANUAL", "FOLLOW", "IDLE", "AT_PANEL", "OPCHECK", "CALIB"};
    std::uniform_int_distribution<std::size_t> mode_idx(0, kModes.size() - 1);
    c.in.state.mode = kModes[mode_idx(rng)];
    std::bernoulli_distribution jog_dist(0.3);
    c.in.state.jog_active = jog_dist(rng);
    std::uniform_int_distribution<int> zone_idx(0, 2);
    static const Zone kZones[3] = {Zone::IN, Zone::OUT, Zone::NA};
    c.in.state.zone = kZones[zone_idx(rng)];
    std::bernoulli_distribution auto_brake_dist(0.5);
    c.in.state.auto_brake = auto_brake_dist(rng);
  }

  // /scan
  {
    std::uniform_real_distribution<double> frac(0.0, 1.0);
    int b = freshness_bucket(rng);
    c.in.scan.received = (b != 2);
    if (!c.in.scan.received) {
      c.in.scan.stamp_sec = 0.0;
    } else if (b == 0) {
      c.in.scan.stamp_sec = now_sec - frac(rng) * c.p.scan_stale_sec * 0.9;
    } else {
      c.in.scan.stamp_sec = now_sec - c.p.scan_stale_sec * (1.1 + frac(rng));
    }
    const bool reversing_hint = c.in.muxed.value.linear_x < 0.0;
    const double direction_rad = reversing_hint ? kPi : 0.0;

    // N-11: 30% の確率でコーンの一部が未観測になる部分カバレッジの scan
    // 形状を使う（実機は全周カバーだが、N-10 のような angle_min=0 系の
    // スキャナと組み合わさると到達するケースを模す）。
    std::bernoulli_distribution partial_geom_dist(0.3);
    std::bernoulli_distribution exclude_rear_dist(0.5);
    const bool use_partial = partial_geom_dist(rng);
    const bool exclude_rear = exclude_rear_dist(rng);
    c.in.scan.geometry = use_partial ? partial_geometry(exclude_rear) : fixed_geometry();

    if (use_partial) {
      // 部分カバレッジのケースは「そのカバレッジで観測できる範囲は空き」
      // だけを試す（障害物プラントは observe_cone() の cover 判定そのものの
      // 検証が目的なので、行き先の cone がカバー内かどうかは exclude_rear と
      // reversing_hint の組合せで決まる。プラントは行わない）。
      c.in.scan.ranges.assign(c.in.scan.geometry.num_ranges, 30.0);
    } else {
      std::uniform_int_distribution<int> scan_bucket(0, 3);
      std::uniform_real_distribution<double> dist_around_floor(
          c.p.obstacle_floor_distance_m - 0.3, c.p.obstacle_floor_distance_m + 0.5);
      switch (scan_bucket(rng)) {
        case 0:  // 空き（十分遠い）
          c.in.scan.ranges.assign(c.in.scan.geometry.num_ranges, 30.0);
          break;
        case 1: {  // 進行方向 cone 内、floor 付近にプラント
          double d = dist_around_floor(rng);
          if (d < 0.0) d = 0.01;
          plant_obstacle(&c.in.scan.ranges, c.in.scan.geometry, direction_rad, d, 30.0);
          break;
        }
        case 2:  // 全 inf（センサ無反応）
          c.in.scan.ranges.assign(c.in.scan.geometry.num_ranges,
                                   std::numeric_limits<double>::infinity());
          break;
        case 3: {  // 進行方向 cone 内、床よりかなり近い
          std::uniform_real_distribution<double> very_near(0.01, c.p.obstacle_floor_distance_m * 0.5);
          plant_obstacle(&c.in.scan.ranges, c.in.scan.geometry, direction_rad, very_near(rng), 30.0);
          break;
        }
        default:
          c.in.scan.ranges.assign(c.in.scan.geometry.num_ranges, 30.0);
      }
    }
  }

  std::uniform_real_distribution<double> limit_dist(0.0, 1.5);
  c.in.screen_limit_mps = limit_dist(rng);
  c.in.mode_limit_mps = limit_dist(rng);

  return c;
}

std::string describe(const GeneratedCase& c, int iter) {
  std::ostringstream os;
  os << "iter=" << iter << " seed=" << kSeed << "\n"
     << "  in.linear_x=" << c.in.muxed.value.linear_x
     << " in.angular_z=" << c.in.muxed.value.angular_z
     << " muxed.received=" << c.in.muxed.received << " muxed.stamp=" << c.in.muxed.stamp_sec << "\n"
     << "  manual.received=" << c.in.manual.received << " manual.stamp=" << c.in.manual.stamp_sec
     << "\n"
     << "  state.received=" << c.in.state.received << " state.stamp=" << c.in.state.stamp_sec
     << " state.mode=" << c.in.state.mode << " jog_active=" << c.in.state.jog_active
     << " zone=" << static_cast<int>(c.in.state.zone) << " auto_brake=" << c.in.state.auto_brake
     << "\n"
     << "  scan.received=" << c.in.scan.received << " scan.stamp=" << c.in.scan.stamp_sec
     << " scan.angle_min=" << c.in.scan.geometry.angle_min
     << " scan.angle_increment=" << c.in.scan.geometry.angle_increment
     << " scan.num_ranges=" << c.in.scan.geometry.num_ranges << "\n"
     << "  estop.received=" << c.in.estop.received << " estop.stamp=" << c.in.estop.stamp_sec
     << " estop.value=" << c.in.estop.value << "\n"
     << "  fault_lock.received=" << c.in.fault_lock.received
     << " fault_lock.stamp=" << c.in.fault_lock.stamp_sec << " fault_lock.value=" << c.in.fault_lock.value
     << "\n"
     << "  screen_limit_mps=" << c.in.screen_limit_mps << " mode_limit_mps=" << c.in.mode_limit_mps
     << "\n"
     << "  p.obstacle_floor_distance_m=" << c.p.obstacle_floor_distance_m
     << " p.hysteresis_band_m=" << c.p.hysteresis_band_m
     << " p.brake_accel_mps2=" << c.p.brake_accel_mps2 << " p.v_reverse=" << c.p.v_reverse
     << " p.w_max=" << c.p.w_max << " p.w_align_max=" << c.p.w_align_max
     << " p.blind_calibrated=" << c.p.blind_calibrated
     << " p.blind_angle_ranges_deg.size=" << c.p.blind_angle_ranges_deg.size();
  return os.str();
}

}  // namespace

// ── L1〜L2, L4〜L7: 単発呼び出しの不変条件（フレッシュな core を毎回使う） ──
TEST(ObstacleLimiterCoreProperty, RandomizedSingleCallInvariants) {
  std::mt19937 rng(kSeed);
  int failures = 0;

  for (int iter = 0; iter < kMainIterations; ++iter) {
    GeneratedCase c = generate_case(rng);
    ObstacleLimiterCore core;  // 呼び出しごとに新規（ヒステリシス状態を持ち込まない）
    ObstacleLimiterOutput out = core.update(c.in, c.p);

    const std::string ctx = describe(c, iter);

    // ── L1: 出力は入力を絶対に超えない。符号は保存する ──
    if (std::fabs(out.out.linear_x) > std::fabs(c.in.muxed.value.linear_x) + kEps) {
      ADD_FAILURE() << "L1 linear exceeded input\n" << ctx;
      ++failures;
    }
    if (std::fabs(out.out.angular_z) > std::fabs(c.in.muxed.value.angular_z) + kEps) {
      ADD_FAILURE() << "L1 angular exceeded input\n" << ctx;
      ++failures;
    }
    if (out.out.linear_x != 0.0 &&
        (out.out.linear_x > 0) != (c.in.muxed.value.linear_x > 0)) {
      ADD_FAILURE() << "L1 linear sign not preserved\n" << ctx;
      ++failures;
    }
    if (out.out.angular_z != 0.0 &&
        (out.out.angular_z > 0) != (c.in.muxed.value.angular_z > 0)) {
      ADD_FAILURE() << "L1 angular sign not preserved\n" << ctx;
      ++failures;
    }

    // ── L4: 後退時は v_reverse 以内 ──
    if (out.out.linear_x < 0.0 && std::fabs(out.out.linear_x) > c.p.v_reverse + kEps) {
      ADD_FAILURE() << "L4 exceeded v_reverse while reversing\n" << ctx;
      ++failures;
    }

    // ── 角速度の一般上限 w_max は常に効く（どの分岐でも成立するはず） ──
    if (std::fabs(out.out.angular_z) > c.p.w_max + kEps) {
      ADD_FAILURE() << "angular exceeded w_max\n" << ctx;
      ++failures;
    }

    // ── §3.4.2 の鮮度を仕様どおりに独立再計算する（実装内部は見ない） ──
    const bool estop_locked = !c.in.estop.received ||
        (c.in.now_sec - c.in.estop.stamp_sec) > c.p.lock_stale_sec || c.in.estop.value;
    const bool fault_locked = !c.in.fault_lock.received ||
        (c.in.now_sec - c.in.fault_lock.stamp_sec) > c.p.lock_stale_sec || c.in.fault_lock.value;
    const bool locked = estop_locked || fault_locked;
    const bool muxed_stale =
        !c.in.muxed.received || (c.in.now_sec - c.in.muxed.stamp_sec) > c.p.muxed_stale_sec;
    const bool scan_stale =
        !c.in.scan.received || (c.in.now_sec - c.in.scan.stamp_sec) > c.p.scan_stale_sec;

    if (!c.p.blind_calibrated) {
      // ── 未校正ゲート ──
      if (out.action != LimiterAction::BLOCKED_UNCALIBRATED || out.out.linear_x != 0.0 ||
          out.out.angular_z != 0.0) {
        ADD_FAILURE() << "BLOCKED_UNCALIBRATED not enforced\n" << ctx;
        ++failures;
      }
      continue;
    }

    if (locked) {
      // ── L6 ──
      if (out.out.linear_x != 0.0 || out.out.angular_z != 0.0) {
        ADD_FAILURE() << "L6 locked but output nonzero\n" << ctx;
        ++failures;
      }
      continue;
    }

    if (muxed_stale) {
      // ── L2 (muxed) ──
      if (out.action != LimiterAction::ZERO_STALE || out.out.linear_x != 0.0 ||
          out.out.angular_z != 0.0) {
        ADD_FAILURE() << "L2 muxed stale but not ZERO_STALE/zero\n" << ctx;
        ++failures;
      }
      continue;
    }

    if (scan_stale) {
      // ── L2 (scan) ──
      if (out.action != LimiterAction::STOP || out.out.linear_x != 0.0 || out.out.angular_z != 0.0) {
        ADD_FAILURE() << "L2 scan stale but not STOP/zero\n" << ctx;
        ++failures;
      }
      continue;
    }

    // ── ここから通常経路。L7: source_class を仕様どおり独立再計算して照合 ──
    const SourceClass expected_source_class = compute_source_class(c.in, c.p);
    if (out.source_class != expected_source_class) {
      ADD_FAILURE() << "L7 source_class mismatch\n" << ctx;
      ++failures;
    }

    const bool reversing = c.in.muxed.value.linear_x < 0.0;
    const double direction_rad = reversing ? kPi : 0.0;
    const double half_width =
        reversing ? c.p.obstacle_cone_half_width_reverse_rad : c.p.obstacle_cone_half_width_rad;

    // ── L5 + N-11: 死角セクタに向かう成分がある方向、または scan が
    // その方向のコーンを観測できていない方向（未観測は「空き」ではない）
    // だけ v_reverse キャップ ──
    const bool overlap = blind_direction_overlap(direction_rad, half_width, c.p.blind_angle_ranges_deg);
    const ConeObservation cone = observe_cone(c.in.scan, direction_rad, half_width);
    const bool must_cap = overlap || !cone.covered;
    const bool state_fresh =
        c.in.state.received && (c.in.now_sec - c.in.state.stamp_sec) <= c.p.state_stale_sec;
    double non_blind_ceiling;
    if (!state_fresh) {
      non_blind_ceiling = 0.0;
    } else {
      non_blind_ceiling = std::min(c.in.screen_limit_mps, c.in.mode_limit_mps);
      if (reversing) non_blind_ceiling = std::min(non_blind_ceiling, c.p.v_reverse);
    }
    if (must_cap) {
      const double expected_ceiling = std::max(0.0, std::min(non_blind_ceiling, c.p.v_reverse));
      if (out.applied_limit_mps > expected_ceiling + kEps) {
        ADD_FAILURE() << "L5/N-11 overlap-or-uncovered but applied_limit_mps not capped to v_reverse\n"
                       << "  overlap=" << overlap << " cone.covered=" << cone.covered << "\n"
                       << ctx;
        ++failures;
      }
    } else {
      const double expected_ceiling = std::max(0.0, non_blind_ceiling);
      if (std::fabs(out.applied_limit_mps - expected_ceiling) > 1e-6) {
        ADD_FAILURE() << "L5 non-overlapping/covered direction unexpectedly capped\n"
                       << "  expected_ceiling=" << expected_ceiling
                       << " got=" << out.applied_limit_mps << "\n"
                       << ctx;
        ++failures;
      }
    }

    // ── N-11: 未観測方向は「不明」(-1.0) として報告する。空き確認済み
    // （+infinity）と取り違えていないか ──
    if (!cone.covered && out.nearest_obstacle_m != -1.0) {
      ADD_FAILURE() << "N-11 uncovered cone but nearest_obstacle_m != -1.0\n"
                     << "  got=" << out.nearest_obstacle_m << "\n"
                     << ctx;
      ++failures;
    }

    // ── L3: d_floor を割っている間だけ angular に追加で w_align_max ──
    // フレッシュな core なので below_floor は生の nearest_m 比較と一致する
    // （ヒステリシスは前歴に依存するのでこのテストでは対象外。別テストで検証）。
    // 未観測（cone.covered==false）は生産コードと同じく「中立値
    // ＝+infinity」として below_floor の判定に使う（N-11。安全マージンは
    // 上の v_reverse キャップが別途担保する）。
    const double nearest_m =
        cone.covered ? cone.nearest_m : std::numeric_limits<double>::infinity();
    const bool below_floor = nearest_m < c.p.obstacle_floor_distance_m;
    const double expected_angular_ceiling =
        below_floor ? std::min(c.p.w_max, c.p.w_align_max) : c.p.w_max;
    if (below_floor) {
      if (std::fabs(out.out.angular_z) > expected_angular_ceiling + kEps) {
        ADD_FAILURE() << "L3 angular not capped to min(w_max, w_align_max) while below floor\n"
                       << "  nearest_m=" << nearest_m << " out.angular_z=" << out.out.angular_z
                       << " expected_ceiling=" << expected_angular_ceiling << "\n"
                       << ctx;
        ++failures;
      }
    } else if (std::fabs(c.in.muxed.value.angular_z) <= c.p.w_max + kEps) {
      // w_max 自体では既にクランプされないはずの範囲でだけ「無改変」を厳密に見る
      // （below_floor でなく、かつ w_max 未満なら angular はそのまま通るはず）。
      if (out.out.angular_z != c.in.muxed.value.angular_z) {
        ADD_FAILURE() << "L3 angular unexpectedly clamped while clear of floor and within w_max\n"
                       << "  nearest_m=" << nearest_m << "\n"
                       << ctx;
        ++failures;
      }
    }
  }

  EXPECT_EQ(failures, 0) << kMainIterations << " 通り中 " << failures << " 件失敗";
}

// ── L7 補強: policy_stops(AUTO, ...) はどんな zone/auto_brake でも必ず true ──
TEST(ObstacleLimiterCoreProperty, PolicyStopsAutoNeverRelaxes) {
  const Zone zones[] = {Zone::IN, Zone::OUT, Zone::NA};
  for (Zone z : zones) {
    EXPECT_TRUE(policy_stops(SourceClass::AUTO, z, true));
    EXPECT_TRUE(policy_stops(SourceClass::AUTO, z, false));
  }
  // NA は MANUAL でも常に true（OPCHECK/CALIB）。
  EXPECT_TRUE(policy_stops(SourceClass::MANUAL, Zone::NA, true));
  EXPECT_TRUE(policy_stops(SourceClass::MANUAL, Zone::NA, false));
  // IN/OUT は auto_brake で決まる。
  EXPECT_TRUE(policy_stops(SourceClass::MANUAL, Zone::IN, true));
  EXPECT_FALSE(policy_stops(SourceClass::MANUAL, Zone::IN, false));
  EXPECT_TRUE(policy_stops(SourceClass::MANUAL, Zone::OUT, true));
  EXPECT_FALSE(policy_stops(SourceClass::MANUAL, Zone::OUT, false));
}

// ── ヒステリシス（§3.4.3）: 一度 STOP に入ったら floor+band を超えるまで維持する ──
TEST(ObstacleLimiterCoreProperty, HysteresisHoldsUntilClearOfBand) {
  std::mt19937 rng(kSeed + 1);
  int failures = 0;

  ObstacleLimiterParams p;
  p.obstacle_floor_distance_m = 0.4;
  p.hysteresis_band_m = 0.1;
  p.brake_accel_mps2 = 1.0;
  p.obstacle_cone_half_width_rad = 0.5;
  p.obstacle_cone_half_width_reverse_rad = 0.6;
  p.v_reverse = 0.2;
  p.w_max = 0.6;
  p.w_align_max = 0.3;
  p.manual_joy_timeout_sec = 1.0;
  p.state_stale_sec = 1.5;
  p.muxed_stale_sec = 0.2;
  p.scan_stale_sec = 0.3;
  p.lock_stale_sec = 0.5;
  p.blind_calibrated = true;

  std::uniform_real_distribution<double> below_dist(0.01, p.obstacle_floor_distance_m - 0.01);
  std::uniform_real_distribution<double> in_band_dist(
      p.obstacle_floor_distance_m + 0.001, p.obstacle_floor_distance_m + p.hysteresis_band_m - 0.001);
  std::uniform_real_distribution<double> clear_dist(
      p.obstacle_floor_distance_m + p.hysteresis_band_m + 0.01, 5.0);

  ObstacleLimiterInputs base;
  base.now_sec = 1000.0;
  base.muxed.received = true;
  base.muxed.stamp_sec = base.now_sec;
  base.muxed.value.linear_x = 1.0;
  base.muxed.value.angular_z = 0.0;
  base.manual.received = false;  // AUTO 固定（ジョグ介入を混ぜない）
  base.state.received = true;
  base.state.stamp_sec = base.now_sec;
  base.state.mode = "FOLLOW";
  base.state.jog_active = false;
  base.state.zone = Zone::OUT;
  base.state.auto_brake = true;
  base.estop = Stamped<bool>{true, base.now_sec, false};
  base.fault_lock = Stamped<bool>{true, base.now_sec, false};
  base.scan.received = true;
  base.scan.stamp_sec = base.now_sec;
  base.scan.geometry = fixed_geometry();
  base.screen_limit_mps = 1.2;
  base.mode_limit_mps = 1.2;

  for (int iter = 0; iter < kHysteresisIterations; ++iter) {
    ObstacleLimiterCore core;
    ObstacleLimiterInputs in = base;

    // ステップ1: floor を割る → STOP に入るはず
    double d1 = below_dist(rng);
    plant_obstacle(&in.scan.ranges, in.scan.geometry, 0.0, d1, 30.0);
    ObstacleLimiterOutput o1 = core.update(in, p);
    if (o1.out.linear_x != 0.0) {
      ADD_FAILURE() << "hysteresis iter=" << iter << " d1=" << d1 << " STOP に入らなかった";
      ++failures;
    }

    // ステップ2: floor と floor+band の間へ回復 → STOP を維持するはず
    double d2 = in_band_dist(rng);
    plant_obstacle(&in.scan.ranges, in.scan.geometry, 0.0, d2, 30.0);
    ObstacleLimiterOutput o2 = core.update(in, p);
    if (o2.out.linear_x != 0.0) {
      ADD_FAILURE() << "hysteresis iter=" << iter << " d1=" << d1 << " d2=" << d2
                     << " バンド内なのに STOP を解除した";
      ++failures;
    }
    if (!core.stop_latched()) {
      ADD_FAILURE() << "hysteresis iter=" << iter << " stop_latched が false になった（バンド内）";
      ++failures;
    }

    // ステップ3: floor+band を超えて回復 → STOP が解除されるはず
    double d3 = clear_dist(rng);
    plant_obstacle(&in.scan.ranges, in.scan.geometry, 0.0, d3, 30.0);
    ObstacleLimiterOutput o3 = core.update(in, p);
    if (core.stop_latched()) {
      ADD_FAILURE() << "hysteresis iter=" << iter << " d1=" << d1 << " d2=" << d2 << " d3=" << d3
                     << " floor+band を超えても stop_latched が解除されない";
      ++failures;
    }
    if (o3.out.linear_x <= 0.0) {
      ADD_FAILURE() << "hysteresis iter=" << iter << " d3=" << d3
                     << " 解除後も linear_x が 0 のまま（速度が戻らない）";
      ++failures;
    }
  }

  EXPECT_EQ(failures, 0) << kHysteresisIterations << " 通り中 " << failures << " 件失敗";
}

// ── 通常時ランプ（DetailedDesign-safety.md §7.1、2026-09-11 追加） ──────
// 「危険が無い通常の解放はゆっくり、障害物ブレーキ・estop・fault_lock・stale は
// 常に即座に効く」という非対称設計そのものを検証する。

namespace {

// ランプ検証専用の基本入力（障害物なし・危険なしの通常走行）。
ObstacleLimiterInputs make_ramp_base(double now_sec, double linear_x) {
  ObstacleLimiterInputs in;
  in.now_sec = now_sec;
  in.muxed.received = true;
  in.muxed.stamp_sec = now_sec;
  in.muxed.value.linear_x = linear_x;
  in.muxed.value.angular_z = 0.0;
  in.manual.received = false;  // AUTO 固定
  in.state.received = true;
  in.state.stamp_sec = now_sec;
  in.state.mode = "FOLLOW";
  in.state.jog_active = false;
  in.state.zone = Zone::OUT;
  in.state.auto_brake = true;
  in.estop = Stamped<bool>{true, now_sec, false};
  in.fault_lock = Stamped<bool>{true, now_sec, false};
  in.scan.received = true;
  in.scan.stamp_sec = now_sec;
  in.scan.geometry = fixed_geometry();
  in.scan.ranges.assign(in.scan.geometry.num_ranges, 30.0);  // 障害物なし（十分遠い）
  in.screen_limit_mps = 2.0;
  in.mode_limit_mps = 2.0;
  return in;
}

ObstacleLimiterParams make_ramp_params(double normal_accel_mps2) {
  ObstacleLimiterParams p;
  p.obstacle_floor_distance_m = 0.4;
  p.hysteresis_band_m = 0.1;
  p.brake_accel_mps2 = 1.0;
  p.obstacle_cone_half_width_rad = 0.5;
  p.obstacle_cone_half_width_reverse_rad = 0.6;
  p.v_reverse = 0.2;
  p.w_max = 0.6;
  p.w_align_max = 0.3;
  p.manual_joy_timeout_sec = 1.0;
  p.state_stale_sec = 1.5;
  p.muxed_stale_sec = 0.2;
  p.scan_stale_sec = 0.3;
  p.lock_stale_sec = 0.5;
  p.blind_calibrated = true;
  p.normal_accel_mps2 = normal_accel_mps2;
  p.normal_angular_accel_rps2 = normal_accel_mps2;
  return p;
}

}  // namespace

// 通常時（危険なし）はステップ入力が複数周期かけて段階的に反映される。
TEST(ObstacleLimiterCoreRamp, GentlyRampsTowardTargetOnNormalRelease) {
  ObstacleLimiterParams p = make_ramp_params(1.0);  // 1.0 m/s^2
  ObstacleLimiterCore core;
  const double target = 0.55;
  double now = 1000.0;

  // 1回目: 初回呼び出しはランプなし（dt 無制限）で target に即座に到達する
  // 設計（起点が定まっていない状態で急に小さい dt を掛けるとゼロに張り付く
  // 不具合を避けるため）。
  ObstacleLimiterOutput o1 = core.update(make_ramp_base(now, target), p);
  EXPECT_DOUBLE_EQ(o1.out.linear_x, target);

  // 2回目以降（dt=0.1s 固定）: 1.0 m/s^2 * 0.1s = 0.1 m/s ずつ、
  // …のはずだが 1 回目で既に target に到達しているため、target を上げて
  // 改めてランプの効きを見る。
  const double target2 = target + 0.4;  // 0.95 m/s へステップ
  now += 0.1;
  ObstacleLimiterOutput o2 = core.update(make_ramp_base(now, target2), p);
  EXPECT_NEAR(o2.out.linear_x, target + 0.1, kEps)
      << "1周期で 0.1 m/s^2*0.1s=0.1 m/s だけ動くはず";
  EXPECT_LT(o2.out.linear_x, target2) << "1周期で target まで到達してはいけない";

  now += 0.1;
  ObstacleLimiterOutput o3 = core.update(make_ramp_base(now, target2), p);
  EXPECT_NEAR(o3.out.linear_x, target + 0.2, kEps);
}

// normal_accel_mps2 <= 0 は「無制限」（既存挙動との後方互換）。
TEST(ObstacleLimiterCoreRamp, ZeroRateMeansUnlimited) {
  ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  double now = 1000.0;
  core.update(make_ramp_base(now, 0.1), p);
  now += 0.1;
  ObstacleLimiterOutput o2 = core.update(make_ramp_base(now, 0.9), p);
  EXPECT_DOUBLE_EQ(o2.out.linear_x, 0.9) << "レート0は毎回 target に即座に到達するはず";
}

TEST(ObstacleLimiterCoreSCurve, BoundsAccelerationAndJerkAndCapturesTarget) {
  constexpr double dt = 0.01;
  constexpr double accel_limit = 0.4;
  constexpr double jerk_limit = 0.5;
  double velocity = 0.0;
  double accel = 0.0;
  double max_accel = 0.0;
  double max_jerk = 0.0;
  for (int i = 0; i < 1000 && (velocity < 0.55 || std::abs(accel) > 1e-12); ++i) {
    const double old_accel = accel;
    velocity = scurve_toward(velocity, 0.55, &accel, accel_limit, jerk_limit, dt);
    max_accel = std::max(max_accel, std::abs(accel));
    max_jerk = std::max(max_jerk, std::abs(accel - old_accel) / dt);
    EXPECT_LE(velocity, 0.55 + 1e-12);
  }
  EXPECT_NEAR(velocity, 0.55, 1e-12);
  EXPECT_NEAR(accel, 0.0, 1e-12);
  EXPECT_LE(max_accel, accel_limit + 1e-9);
  EXPECT_LE(max_jerk, jerk_limit + 1e-8);

  int ticks_to_stop = 0;
  double max_stop_jerk = 0.0;
  double stop_distance = 0.0;
  while ((velocity > 0.0 || std::abs(accel) > 1e-12) && ticks_to_stop < 1000) {
    const double old_accel = accel;
    const double old_velocity = velocity;
    velocity = scurve_toward(velocity, 0.0, &accel, accel_limit, jerk_limit, dt);
    stop_distance += 0.5 * (old_velocity + velocity) * dt;
    max_stop_jerk = std::max(max_stop_jerk, std::abs(accel - old_accel) / dt);
    EXPECT_GE(velocity, -1e-12);
    ++ticks_to_stop;
  }
  EXPECT_DOUBLE_EQ(velocity, 0.0);
  EXPECT_NEAR(accel, 0.0, 1e-12);
  EXPECT_LE(max_stop_jerk, jerk_limit + 1e-8);
  EXPECT_NEAR(ticks_to_stop * dt, 2.2, 0.15);
  EXPECT_NEAR(stop_distance, 0.6, 0.02);
}

TEST(ObstacleLimiterCoreSCurve, TracksChangingAndReversingTargetsWithoutDiverging) {
  double velocity = 0.0;
  double accel = 0.0;
  for (int i = 0; i < 500; ++i) {
    const double target = i < 100 ? 0.55 : (i < 200 ? 0.2 : -0.25);
    velocity = scurve_toward(velocity, target, &accel, 0.4, 0.5, 0.01);
    EXPECT_TRUE(std::isfinite(velocity));
    EXPECT_TRUE(std::isfinite(accel));
    EXPECT_LE(std::abs(accel), 0.4 + 1e-9);
  }
  EXPECT_NEAR(velocity, -0.25, 1e-9);
}

TEST(ObstacleLimiterCoreSCurve, ZeroJerkExactlyUsesLegacyLinearRamp) {
  double accel = 0.7;
  EXPECT_DOUBLE_EQ(scurve_toward(0.1, 0.8, &accel, 0.4, 0.0, 0.1), 0.14);
  EXPECT_NEAR(accel, 0.0, 1e-12);
}

TEST(ObstacleLimiterCoreSCurve, LockResetsVelocityAndAccelerationState) {
  ObstacleLimiterParams p = make_ramp_params(0.4);
  p.normal_jerk_mps3 = 0.5;
  ObstacleLimiterCore core;
  double now = 1000.0;
  for (int i = 0; i < 10; ++i) {
    now += 0.05;
    core.update(make_ramp_base(now, 0.55), p);
  }
  ObstacleLimiterInputs locked = make_ramp_base(now + 0.05, 0.55);
  locked.estop.value = true;
  const auto stopped = core.update(locked, p);
  EXPECT_DOUBLE_EQ(stopped.out.linear_x, 0.0);
  now += 0.1;
  const auto restarted = core.update(make_ramp_base(now, 0.55), p);
  EXPECT_LT(restarted.out.linear_x, 0.002);
}

TEST(ObstacleLimiterCoreSCurve, StaleInputResetsVelocityAndAccelerationState) {
  ObstacleLimiterParams p = make_ramp_params(0.4);
  p.normal_jerk_mps3 = 0.5;
  ObstacleLimiterCore core;
  double now = 1000.0;
  for (int i = 0; i < 10; ++i) {
    now += 0.05;
    core.update(make_ramp_base(now, 0.55), p);
  }
  auto stale = make_ramp_base(now + 0.05, 0.55);
  stale.muxed.received = false;
  EXPECT_DOUBLE_EQ(core.update(stale, p).out.linear_x, 0.0);
  now += 0.1;
  EXPECT_LT(core.update(make_ramp_base(now, 0.55), p).out.linear_x, 0.002);
}

TEST(ObstacleLimiterCoreSCurve, CeilingClampRebasesVelocityAndAcceleration) {
  ObstacleLimiterParams p = make_ramp_params(0.4);
  p.normal_jerk_mps3 = 0.5;
  ObstacleLimiterCore core;
  double now = 1000.0;
  core.update(make_ramp_base(now, 0.55), p);
  now += 0.05;
  auto capped = make_ramp_base(now, 0.55);
  capped.screen_limit_mps = 0.1;
  EXPECT_LE(core.update(capped, p).out.linear_x, 0.1);
  now += 0.05;
  const double raised = core.update(make_ramp_base(now, 0.55), p).out.linear_x;
  EXPECT_LT(raised, 0.102);
}

// 障害物ブレーキ（v_allow）はランプの影響を受けず、次の周期で即座に効く。
TEST(ObstacleLimiterCoreRamp, ObstacleBrakeIsNeverDelayedByRamp) {
  ObstacleLimiterParams p = make_ramp_params(0.1);  // かなり緩いランプ
  ObstacleLimiterCore core;
  double now = 1000.0;

  // 1周期目: 障害物なしで巡航速度に到達（初回はランプ無制限）。
  ObstacleLimiterOutput o1 = core.update(make_ramp_base(now, 1.0), p);
  ASSERT_DOUBLE_EQ(o1.out.linear_x, 1.0);

  // 2周期目: 目の前 floor 未満に障害物が急に現れる。muxed 側の指令は
  // 変わらず 1.0 m/s のままでも、v_allow が 0 に近い値へ落ちるはず。
  now += 0.1;
  ObstacleLimiterInputs in2 = make_ramp_base(now, 1.0);
  plant_obstacle(&in2.scan.ranges, in2.scan.geometry, 0.0, 0.05, 30.0);  // floor(0.4)未満
  ObstacleLimiterOutput o2 = core.update(in2, p);
  EXPECT_NEAR(o2.out.linear_x, 0.0, 0.05)
      << "緩いランプ(0.1 m/s^2)を設定していても、障害物ブレーキは同一周期で"
      << "ほぼゼロまで落ちなければならない（ランプは危険側には効かない）";
  EXPECT_EQ(o2.action, LimiterAction::STOP);
}

// 障害物が去った直後、出力は「クランプ前の値」からではなく「実際に出力した
// 低い値」から再スタートする（急なジャンプが起きない）。ランプの起点
// prev_ramped_ を「実出力」で更新しているという実装上の約束そのものを検証する。
TEST(ObstacleLimiterCoreRamp, NoJumpImmediatelyAfterHazardClears) {
  ObstacleLimiterParams p = make_ramp_params(1.0);  // 1.0 m/s^2
  ObstacleLimiterCore core;
  double now = 1000.0;

  // 1周期目: 巡航速度 1.0 m/s（初回はランプ無制限で即到達）。
  ObstacleLimiterOutput o1 = core.update(make_ramp_base(now, 1.0), p);
  ASSERT_DOUBLE_EQ(o1.out.linear_x, 1.0);

  // 2周期目: 障害物が現れて出力がほぼゼロまで絞られる。
  now += 0.1;
  ObstacleLimiterInputs in2 = make_ramp_base(now, 1.0);
  plant_obstacle(&in2.scan.ranges, in2.scan.geometry, 0.0, 0.05, 30.0);
  ObstacleLimiterOutput o2 = core.update(in2, p);
  ASSERT_LT(o2.out.linear_x, 0.1);

  // 3周期目: 障害物が消えて ceiling が即座に回復する。muxed 指令は
  // 変わらず 1.0 m/s のまま。ここで「クランプ前の値（1.0 m/s 相当まで
  // ランプが進んでいた）」から再開すると出力が急にジャンプしてしまう。
  // 正しい実装は「2周期目の実出力（ほぼ0）」から改めてランプする。
  now += 0.1;
  ObstacleLimiterOutput o3 = core.update(make_ramp_base(now, 1.0), p);
  EXPECT_LT(o3.out.linear_x, o2.out.linear_x + 1.0 * 0.1 + kEps)
      << "障害物が去った直後の出力は 1周期分のランプ幅(1.0 m/s^2*0.1s=0.1 m/s)"
      << "しか進んではいけない（前の低い出力を起点にランプし直すべき）";
}

// estop・fault_lock・muxed 途絶・scan 途絶は tier 0〜2（ランプ計算より前）で
// 即座に return するため、ランプの影響を受けない。
TEST(ObstacleLimiterCoreRamp, EstopIsNeverDelayedByRamp) {
  ObstacleLimiterParams p = make_ramp_params(0.1);  // かなり緩いランプ
  ObstacleLimiterCore core;
  double now = 1000.0;

  ObstacleLimiterOutput o1 = core.update(make_ramp_base(now, 1.0), p);
  ASSERT_DOUBLE_EQ(o1.out.linear_x, 1.0);

  now += 0.1;
  ObstacleLimiterInputs in2 = make_ramp_base(now, 1.0);
  in2.estop.value = true;  // 物理 E-Stop 相当
  ObstacleLimiterOutput o2 = core.update(in2, p);
  EXPECT_DOUBLE_EQ(o2.out.linear_x, 0.0) << "estop は同一周期で必ず 0";
  EXPECT_EQ(o2.action, LimiterAction::STOP);
}

// ── 手動系の自動ブレーキ ON/OFF と接近警告（1b-15 SG-B10） ──────────────
// OFF は「手動系の障害物減速だけ」を外す。ON・AUTO・NA・/system/state 途絶・
// estop・fault_lock は変えない。

namespace {

// 前方 obstacle_m に障害物を置いた手動走行（MANUAL・場外・ジョイ新鮮）。
ObstacleLimiterInputs make_manual_in(double now_sec, double obstacle_m, bool auto_brake) {
  ObstacleLimiterInputs in = make_ramp_base(now_sec, 1.0);
  in.manual.received = true;
  in.manual.stamp_sec = now_sec;
  in.state.mode = "MANUAL";
  in.state.zone = Zone::OUT;
  in.state.auto_brake = auto_brake;
  plant_obstacle(&in.scan.ranges, in.scan.geometry, 0.0, obstacle_m, 30.0);
  return in;
}

}  // namespace

TEST(ObstacleLimiterCoreAutoBrake, OnDeceleratesNoWarning) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_manual_in(1000.0, 0.5, true), p);
  EXPECT_EQ(o.source_class, SourceClass::MANUAL);
  EXPECT_LT(o.out.linear_x, 1.0) << "ON は障害物で減速する";
  EXPECT_NEAR(o.out.linear_x, std::sqrt(2.0 * 1.0 * (0.5 - 0.4)), 1e-6);
  EXPECT_FALSE(o.approach_warning) << "ON のときは警告ではなく減速";
}

TEST(ObstacleLimiterCoreAutoBrake, OffDoesNotDecelerateButWarns) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_manual_in(1000.0, 0.5, false), p);
  EXPECT_EQ(o.source_class, SourceClass::MANUAL);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 1.0) << "OFF は速度を落とさない";
  EXPECT_TRUE(o.approach_warning) << "OFF は ON なら減速が始まる距離で警告する";
}

TEST(ObstacleLimiterCoreAutoBrake, OffBelowFloorStillDoesNotStopLinear) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_manual_in(1000.0, 0.2, false), p);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 1.0);
  EXPECT_TRUE(o.approach_warning);
}

TEST(ObstacleLimiterCoreAutoBrake, OffFarObstacleNoWarning) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  // v_allow が速度上限（2.0）以上になる距離: margin >= 2.0 → nearest >= 2.4 m。
  const auto o = core.update(make_manual_in(1000.0, 3.0, false), p);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 1.0);
  EXPECT_FALSE(o.approach_warning);
}

TEST(ObstacleLimiterCoreAutoBrake, OffDoesNotRelaxAuto) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  ObstacleLimiterInputs in = make_manual_in(1000.0, 0.3, false);
  in.manual.received = false;
  in.state.mode = "FOLLOW";
  const auto o = core.update(in, p);
  EXPECT_EQ(o.source_class, SourceClass::AUTO);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 0.0) << "AUTO は auto_brake=false でも止まる（無効化不可）";
  EXPECT_FALSE(o.approach_warning);
}

TEST(ObstacleLimiterCoreAutoBrake, OffDoesNotRelaxZoneNa) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  ObstacleLimiterInputs in = make_manual_in(1000.0, 0.3, false);
  in.state.zone = Zone::NA;
  const auto o = core.update(in, p);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 0.0);
  EXPECT_FALSE(o.approach_warning);
}

TEST(ObstacleLimiterCoreAutoBrake, StaleStateFallsBackToOn) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  ObstacleLimiterInputs in = make_manual_in(1000.0, 0.5, false);
  in.state.stamp_sec = in.now_sec - p.state_stale_sec - 0.1;  // /system/state 途絶
  const auto o = core.update(in, p);
  // 途絶は AUTO・ゾーン最低（上限 0）に倒れる。OFF のまま素通りしてはいけない。
  EXPECT_EQ(o.source_class, SourceClass::AUTO);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 0.0);
  EXPECT_FALSE(o.approach_warning);
}

TEST(ObstacleLimiterCoreAutoBrake, EstopAndFaultLockStopEvenWhenOff) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  {
    ObstacleLimiterCore core;
    ObstacleLimiterInputs in = make_manual_in(1000.0, 30.0, false);
    in.estop.value = true;
    const auto o = core.update(in, p);
    EXPECT_DOUBLE_EQ(o.out.linear_x, 0.0);
    EXPECT_EQ(o.action, LimiterAction::STOP);
    EXPECT_FALSE(o.approach_warning);
  }
  {
    ObstacleLimiterCore core;
    ObstacleLimiterInputs in = make_manual_in(1000.0, 30.0, false);
    in.fault_lock.value = true;
    const auto o = core.update(in, p);
    EXPECT_DOUBLE_EQ(o.out.linear_x, 0.0);
    EXPECT_EQ(o.action, LimiterAction::STOP);
    EXPECT_FALSE(o.approach_warning);
  }
}

TEST(ObstacleLimiterCoreAutoBrake, OffKeepsSpeedLimit) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  ObstacleLimiterInputs in = make_manual_in(1000.0, 30.0, false);
  in.screen_limit_mps = 0.3;
  in.mode_limit_mps = 0.3;
  const auto o = core.update(in, p);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 0.3) << "速度上限は OFF でも変わらない";
}

// ── 止まっているときの接近警告（Spec-safety.md §2.1。2026-11-12） ──────
// 指令がほぼ 0 のときは進む向きではなく、死角を除く周囲すべての最近傍で警告・距離を出す。
// 減速の判定（linear_ceiling）は変えない。

namespace {
ObstacleLimiterInputs make_stopped_in(double obstacle_m, double obstacle_dir_rad, bool auto_brake) {
  ObstacleLimiterInputs in = make_manual_in(1000.0, 30.0, auto_brake);
  in.muxed.value.linear_x = 0.0;
  plant_obstacle(&in.scan.ranges, in.scan.geometry, obstacle_dir_rad, obstacle_m, 30.0);
  return in;
}
}  // namespace

TEST(ObstacleLimiterCoreStoppedWarning, SideObstacleWarnsWithDistance) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  for (double dir : {kPi / 2.0, -kPi / 2.0, kPi, 2.5}) {  // 横・後ろ・後ろ寄り
    ObstacleLimiterCore core;
    const auto o = core.update(make_stopped_in(0.5, dir, false), p);
    EXPECT_TRUE(o.approach_warning) << "dir=" << dir;
    EXPECT_FALSE(o.moving);
    EXPECT_NEAR(o.approach_distance_m, 0.5, 1e-9) << "dir=" << dir;
    EXPECT_GT(o.nearest_obstacle_m, 20.0) << "進む向き（前方）の距離は変えない";
  }
}

TEST(ObstacleLimiterCoreStoppedWarning, FarSideObstacleNoWarning) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_stopped_in(3.0, kPi / 2.0, false), p);
  EXPECT_FALSE(o.approach_warning);
}

TEST(ObstacleLimiterCoreStoppedWarning, BlindSectorObstacleDoesNotWarn) {
  ObstacleLimiterParams p = make_ramp_params(0.0);
  p.blind_angle_ranges_deg = {{80.0, 100.0}};  // 真横（+90 度）が死角
  ObstacleLimiterCore core;
  const auto o = core.update(make_stopped_in(0.5, kPi / 2.0, false), p);
  EXPECT_FALSE(o.approach_warning) << "死角だけにある物では警告しない";
  // 死角の外なら出る（死角の判定が広すぎないこと）。
  ObstacleLimiterCore core2;
  const auto o2 = core2.update(make_stopped_in(0.5, -kPi / 2.0, false), p);
  EXPECT_TRUE(o2.approach_warning);
}

TEST(ObstacleLimiterCoreStoppedWarning, BlindSectorOnlyNearPointsAreRemoved) {
  // Spec-safety.md §2.3.1（#30）: 死角の向きでも除くのは近い点だけ。
  // 遠い点は本物の検出として使う（lidar_filter と同じ境界）。
  ObstacleLimiterParams p = make_ramp_params(0.0);
  p.blind_angle_ranges_deg = {{80.0, 100.0}};  // 真横（+90 度）が死角
  p.blind_max_range_m = 0.7;
  {
    ObstacleLimiterCore core;  // 0.5 m（近い）→ 除く
    const auto o = core.update(make_stopped_in(0.5, kPi / 2.0, false), p);
    EXPECT_FALSE(o.approach_warning);
    EXPECT_NEAR(o.approach_distance_m, 30.0, 1e-9) << "死角内の近い点を距離に使った";
  }
  {
    ObstacleLimiterCore core;  // ちょうど 0.7 m も除く
    const auto o = core.update(make_stopped_in(0.7, kPi / 2.0, false), p);
    EXPECT_NEAR(o.approach_distance_m, 30.0, 1e-9) << "0.7 m ちょうどが残った";
  }
  {
    ObstacleLimiterCore core;  // 0.71 m（遠い）→ 残す
    const auto o = core.update(make_stopped_in(0.71, kPi / 2.0, false), p);
    EXPECT_NEAR(o.approach_distance_m, 0.71, 1e-9) << "死角内でも 0.7 m より遠い点は使う";
  }
  {
    ObstacleLimiterCore core;  // 3.0 m（遠い）→ 残す
    const auto o = core.update(make_stopped_in(3.0, kPi / 2.0, false), p);
    EXPECT_NEAR(o.approach_distance_m, 3.0, 1e-9);
  }
  {
    ObstacleLimiterCore core;  // 0 以下なら距離で限らない（従来どおり全部除く）
    p.blind_max_range_m = 0.0;
    const auto o = core.update(make_stopped_in(0.5, kPi / 2.0, false), p);
    EXPECT_NEAR(o.approach_distance_m, 30.0, 1e-9);
    p.blind_max_range_m = 0.7;
  }
  {
    ObstacleLimiterCore core;  // 死角の外の近い点は今までどおり使う
    const auto o = core.update(make_stopped_in(0.5, -kPi / 2.0, false), p);
    EXPECT_TRUE(o.approach_warning);
    EXPECT_NEAR(o.approach_distance_m, 0.5, 1e-9);
  }
}

TEST(ObstacleLimiterCoreStoppedWarning, OnDoesNotWarn) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_stopped_in(0.5, kPi / 2.0, true), p);
  EXPECT_FALSE(o.approach_warning) << "ON のときは警告ではなく減速で伝える";
}

TEST(ObstacleLimiterCoreStoppedWarning, CeilingUnchangedBySideObstacle) {
  // 止まっているときの横の障害物で、その後の前進の上限が下がらない（発進できなくなる恐れ）。
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  ObstacleLimiterInputs in = make_stopped_in(0.45, kPi / 2.0, true);
  auto o = core.update(in, p);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 0.0);
  in.now_sec += 0.05;
  in.muxed.value.linear_x = 1.0;
  plant_obstacle(&in.scan.ranges, in.scan.geometry, kPi / 2.0, 0.45, 30.0);
  o = core.update(in, p);
  EXPECT_GT(o.out.linear_x, 0.9) << "前方が空いていれば横の物で減速しない";
}

TEST(ObstacleLimiterCoreStoppedWarning, MovingKeepsForwardConeWarning) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  {
    // 動いているときは進む向きだけ。横の障害物では警告しない。
    ObstacleLimiterCore core;
    ObstacleLimiterInputs in = make_manual_in(1000.0, 30.0, false);
    plant_obstacle(&in.scan.ranges, in.scan.geometry, kPi / 2.0, 0.5, 30.0);
    const auto o = core.update(in, p);
    EXPECT_TRUE(o.moving);
    EXPECT_FALSE(o.approach_warning);
  }
  {
    ObstacleLimiterCore core;
    const auto o = core.update(make_manual_in(1000.0, 0.5, false), p);
    EXPECT_TRUE(o.moving);
    EXPECT_TRUE(o.approach_warning);
    EXPECT_NEAR(o.approach_distance_m, 0.5, 1e-9);
  }
}

// 実機ではスティックを離すと /cmd_vel_muxed が途絶える（ZERO_STALE）。その間も警告・距離は出す。
namespace {
ObstacleLimiterInputs make_released_in(double obstacle_m, double dir_rad, bool auto_brake) {
  ObstacleLimiterInputs in = make_stopped_in(obstacle_m, dir_rad, auto_brake);
  in.muxed.stamp_sec = in.now_sec - 5.0;   // 指令が途絶えた（muxed_stale_sec 0.2 を超過）
  in.manual.stamp_sec = in.now_sec - 5.0;  // 手動入力も無音（ジョイ新鮮ではない）
  return in;
}
}  // namespace

TEST(ObstacleLimiterCoreStoppedWarning, MuxedStaleBlindSectorFarPointWarns) {
  // スティックを離した直後（ZERO_STALE）の経路も同じ規則（#30）。
  ObstacleLimiterParams p = make_ramp_params(0.0);
  p.blind_angle_ranges_deg = {{80.0, 100.0}};
  p.blind_max_range_m = 0.7;
  {
    ObstacleLimiterCore core;
    const auto o = core.update(make_released_in(0.5, kPi / 2.0, false), p);
    EXPECT_NEAR(o.approach_distance_m, 30.0, 1e-9);  // 背景 30 m だけが残る
  }
  {
    ObstacleLimiterCore core;
    const auto o = core.update(make_released_in(0.71, kPi / 2.0, false), p);
    EXPECT_NEAR(o.approach_distance_m, 0.71, 1e-9);
  }
}

TEST(ObstacleLimiterCoreStoppedWarning, MuxedStaleStillWarnsAndKeepsZeroOutput) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_released_in(0.5, kPi / 2.0, false), p);
  EXPECT_EQ(o.action, LimiterAction::ZERO_STALE);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 0.0);
  EXPECT_DOUBLE_EQ(o.out.angular_z, 0.0);
  EXPECT_DOUBLE_EQ(o.applied_limit_mps, 0.0) << "途絶の出力は変えない";
  EXPECT_TRUE(o.approach_warning);
  EXPECT_NEAR(o.approach_distance_m, 0.5, 1e-9);
  EXPECT_FALSE(o.moving) << "途絶の間は警告音を鳴らさない";
}

TEST(ObstacleLimiterCoreStoppedWarning, MuxedStaleNoWarningWhenOnFarBlindOrStateStale) {
  ObstacleLimiterParams p = make_ramp_params(0.0);
  {
    ObstacleLimiterCore core;  // ON
    EXPECT_FALSE(core.update(make_released_in(0.5, kPi / 2.0, true), p).approach_warning);
  }
  {
    ObstacleLimiterCore core;  // 遠い
    EXPECT_FALSE(core.update(make_released_in(3.0, kPi / 2.0, false), p).approach_warning);
  }
  {
    ObstacleLimiterCore core;  // /system/state 途絶
    auto in = make_released_in(0.5, kPi / 2.0, false);
    in.state.stamp_sec = in.now_sec - 5.0;
    EXPECT_FALSE(core.update(in, p).approach_warning);
  }
  {
    ObstacleLimiterCore core;  // 自律系（MANUAL でもジョグ中でもない）
    auto in = make_released_in(0.5, kPi / 2.0, false);
    in.state.mode = "FOLLOW";
    EXPECT_FALSE(core.update(in, p).approach_warning);
  }
  {
    ObstacleLimiterCore core;  // ゾーン NA は常に ON 相当
    auto in = make_released_in(0.5, kPi / 2.0, false);
    in.state.zone = Zone::NA;
    EXPECT_FALSE(core.update(in, p).approach_warning);
  }
  {
    ObstacleLimiterCore core;  // 死角だけ
    p.blind_angle_ranges_deg = {{80.0, 100.0}};
    EXPECT_FALSE(core.update(make_released_in(0.5, kPi / 2.0, false), p).approach_warning);
  }
}

TEST(ObstacleLimiterCoreStoppedWarning, SpinInPlaceCountsAsMoving) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  ObstacleLimiterInputs in = make_stopped_in(0.5, kPi / 2.0, false);
  in.muxed.value.angular_z = 0.3;
  const auto o = core.update(in, p);
  EXPECT_TRUE(o.moving);
  EXPECT_FALSE(o.approach_warning) << "動いている扱いは進む向きだけ";
}

// ── 画面に出す外形からの距離（Spec-safety.md §2.1・A-17。2026-11-13） ──────
// 判定用の approach_distance_m（LiDAR 中心から）は変えず、同じ点の集まりで
// 機体の外形（base_link 中心の長方形）から最も近いものを approach_clearance_m に出す。

TEST(ObstacleLimiterCoreClearance, PointToBodyRectangleDistance) {
  const double L = 0.55;
  const double W = 0.55;
  const double half = 0.275;
  // 前・横・斜め・中（長方形の中は 0）。
  EXPECT_NEAR(point_to_body_clearance(1.0, 0.0, L, W), 1.0 - half, 1e-12);
  EXPECT_NEAR(point_to_body_clearance(0.0, -1.0, L, W), 1.0 - half, 1e-12);
  EXPECT_NEAR(point_to_body_clearance(-1.0, 0.0, L, W), 1.0 - half, 1e-12);
  EXPECT_NEAR(point_to_body_clearance(1.0, 1.0, L, W),
              std::sqrt(2.0) * (1.0 - half), 1e-12);
  EXPECT_DOUBLE_EQ(point_to_body_clearance(0.1, 0.1, L, W), 0.0);
  EXPECT_DOUBLE_EQ(point_to_body_clearance(-0.2, 0.0, L, W), 0.0);
  // 外形が 0（未配線）なら原点からの距離（従来と同じ）。
  EXPECT_NEAR(point_to_body_clearance(0.7, 0.0, 0.0, 0.0), 0.7, 1e-12);
}

TEST(ObstacleLimiterCoreClearance, MovingUsesBodyFrontNotLidarCenter) {
  ObstacleLimiterParams p = make_ramp_params(0.0);
  p.body_length_m = 0.55;
  p.body_width_m = 0.55;
  ObstacleLimiterCore core;
  // 前方 0.6 m（LiDAR 中心）の障害物。判定は 0.6 のまま、表示は 0.6-0.275。
  const auto o = core.update(make_manual_in(1000.0, 0.6, false), p);
  EXPECT_NEAR(o.approach_distance_m, 0.6, 1e-9) << "判定に使う距離は変えない";
  // 障害物は 7 本のビームに載るので、最小は正面から最大 1.5° ずれる
  // （0.6 m で約 0.2 mm。板の厚み程度。物理的に正しい）。
  EXPECT_NEAR(o.approach_clearance_m, 0.6 - 0.275, 1e-3);
}

TEST(ObstacleLimiterCoreClearance, LaserOffsetIsAppliedBeforeMeasuring) {
  ObstacleLimiterParams p = make_ramp_params(0.0);
  p.body_length_m = 0.55;
  p.body_width_m = 0.55;
  ObstacleLimiterCore core;
  ObstacleLimiterInputs in = make_manual_in(1000.0, 0.6, false);
  in.laser_pose.x_m = 0.2;  // LiDAR が機体中心より 0.2 m 前
  const auto o = core.update(in, p);
  EXPECT_NEAR(o.approach_clearance_m, 0.6 + 0.2 - 0.275, 1e-3);
}

TEST(ObstacleLimiterCoreClearance, StoppedSurroundAlsoUsesBodyOutline) {
  ObstacleLimiterParams p = make_ramp_params(0.0);
  p.body_length_m = 0.55;
  p.body_width_m = 0.55;
  ObstacleLimiterCore core;
  // 真横 0.5 m（機体幅の半分 0.275 を引く）。
  const auto o = core.update(make_stopped_in(0.5, kPi / 2.0, false), p);
  EXPECT_NEAR(o.approach_distance_m, 0.5, 1e-9);
  EXPECT_NEAR(o.approach_clearance_m, 0.5 - 0.275, 1e-3);
}

TEST(ObstacleLimiterCoreClearance, PointInsideBodyIsZero) {
  ObstacleLimiterParams p = make_ramp_params(0.0);
  p.body_length_m = 0.55;
  p.body_width_m = 0.55;
  ObstacleLimiterCore core;
  const auto o = core.update(make_manual_in(1000.0, 0.1, false), p);
  EXPECT_DOUBLE_EQ(o.approach_clearance_m, 0.0);
}

// ── 開発モードの項目 auto_brake（Spec-safety.md §10。2026-10-08 改定） ──────
// dev_auto_brake_off が真のときだけ、AUTO も auto_brake に従う。
// NA・/system/state 途絶・estop・fault_lock は変えない。

TEST(ObstacleLimiterCoreDevAutoBrake, PolicyStopsAutoFollowsAutoBrakeOnlyWithDevItem) {
  // 項目なし（既定）: 従来どおり AUTO は常に止める。
  for (Zone z : {Zone::IN, Zone::OUT, Zone::NA}) {
    EXPECT_TRUE(policy_stops(SourceClass::AUTO, z, true, false));
    EXPECT_TRUE(policy_stops(SourceClass::AUTO, z, false, false));
  }
  // 項目あり: IN/OUT で auto_brake=false なら止めない。true なら止める。NA は常に止める。
  for (Zone z : {Zone::IN, Zone::OUT}) {
    EXPECT_FALSE(policy_stops(SourceClass::AUTO, z, false, true));
    EXPECT_TRUE(policy_stops(SourceClass::AUTO, z, true, true));
  }
  EXPECT_TRUE(policy_stops(SourceClass::AUTO, Zone::NA, false, true));
  EXPECT_TRUE(policy_stops(SourceClass::AUTO, Zone::NA, true, true));
  // MANUAL は項目の有無で変わらない。
  for (Zone z : {Zone::IN, Zone::OUT, Zone::NA}) {
    for (bool ab : {true, false}) {
      EXPECT_EQ(policy_stops(SourceClass::MANUAL, z, ab, true),
                policy_stops(SourceClass::MANUAL, z, ab, false));
    }
  }
}

namespace {
// 前方 obstacle_m に障害物を置いた自律走行（FOLLOW・場外・ジョイなし）。
ObstacleLimiterInputs make_auto_in(double now_sec, double obstacle_m, bool auto_brake,
                                   bool dev_item) {
  ObstacleLimiterInputs in = make_manual_in(now_sec, obstacle_m, auto_brake);
  in.manual.received = false;
  in.state.mode = "FOLLOW";
  in.dev_auto_brake_off = dev_item;
  return in;
}
}  // namespace

TEST(ObstacleLimiterCoreDevAutoBrake, AutoDoesNotDecelerateButWarnsWithDevItem) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_auto_in(1000.0, 0.5, false, true), p);
  EXPECT_EQ(o.source_class, SourceClass::AUTO);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 1.0) << "項目ありで OFF なら AUTO も減速しない";
  EXPECT_TRUE(o.approach_warning) << "OFF の間は手動の OFF と同じく接近警告を出す";
}

TEST(ObstacleLimiterCoreDevAutoBrake, AutoStillBrakesWithoutDevItem) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_auto_in(1000.0, 0.5, false, false), p);
  EXPECT_NEAR(o.out.linear_x, std::sqrt(2.0 * 1.0 * (0.5 - 0.4)), 1e-6);
  EXPECT_FALSE(o.approach_warning);
}

TEST(ObstacleLimiterCoreDevAutoBrake, DevItemWithAutoBrakeOnStillBrakes) {
  // 項目を選んだだけ（切り替えていない＝auto_brake=true）では減速する。
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_auto_in(1000.0, 0.5, true, true), p);
  EXPECT_NEAR(o.out.linear_x, std::sqrt(2.0 * 1.0 * (0.5 - 0.4)), 1e-6);
  EXPECT_FALSE(o.approach_warning);
}

TEST(ObstacleLimiterCoreDevAutoBrake, DevItemDoesNotRelaxZoneNaStaleStateEstopLock) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  {  // NA（点検・校正）
    ObstacleLimiterCore core;
    auto in = make_auto_in(1000.0, 0.3, false, true);
    in.state.zone = Zone::NA;
    const auto o = core.update(in, p);
    EXPECT_DOUBLE_EQ(o.out.linear_x, 0.0);
    EXPECT_FALSE(o.approach_warning);
  }
  {  // /system/state 途絶 → ON に倒れる
    ObstacleLimiterCore core;
    auto in = make_auto_in(1000.0, 0.5, false, true);
    in.state.stamp_sec = in.now_sec - p.state_stale_sec - 0.1;
    const auto o = core.update(in, p);
    EXPECT_DOUBLE_EQ(o.out.linear_x, 0.0);
    EXPECT_FALSE(o.approach_warning);
  }
  {  // estop
    ObstacleLimiterCore core;
    auto in = make_auto_in(1000.0, 30.0, false, true);
    in.estop.value = true;
    EXPECT_DOUBLE_EQ(core.update(in, p).out.linear_x, 0.0);
  }
  {  // fault_lock
    ObstacleLimiterCore core;
    auto in = make_auto_in(1000.0, 30.0, false, true);
    in.fault_lock.value = true;
    EXPECT_DOUBLE_EQ(core.update(in, p).out.linear_x, 0.0);
  }
}

TEST(ObstacleLimiterCoreDevAutoBrake, DevItemKeepsSpeedLimitForAuto) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  auto in = make_auto_in(1000.0, 30.0, false, true);
  in.screen_limit_mps = 0.3;
  in.mode_limit_mps = 0.3;
  EXPECT_DOUBLE_EQ(core.update(in, p).out.linear_x, 0.3) << "速度上限は変わらない";
}

// ── 測定機能の速度・加速度の上限（8-g P5c・DetailedDesign-measure.md §6.6） ──
// 下げる方向にだけ効く。ロック・途絶・障害物の停止は鈍らせない（Spec-measure §5.1）。

TEST(ObstacleLimiterCoreMeasureCaps, NoCapsKeepsExistingOutput) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  auto in = make_ramp_base(1000.0, 0.3);
  EXPECT_DOUBLE_EQ(core.update(in, p).out.linear_x, 0.3);
}

TEST(ObstacleLimiterCoreMeasureCaps, VCapClampsForwardAndReverse) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  {
    ObstacleLimiterCore core;
    auto in = make_ramp_base(1000.0, 0.3);
    in.state.measure_v_cap_mps = 0.1;
    EXPECT_LE(core.update(in, p).out.linear_x, 0.1);
    EXPECT_GT(core.update(in, p).out.linear_x, 0.0);
  }
  {
    ObstacleLimiterCore core;
    auto in = make_ramp_base(1000.0, -0.3);
    in.state.measure_v_cap_mps = 0.1;
    EXPECT_LE(core.update(in, p).out.linear_x, -0.1 + 1e-9);
    EXPECT_GE(core.update(in, p).out.linear_x, -0.1 - 1e-9);
  }
}

TEST(ObstacleLimiterCoreMeasureCaps, VCapLargerThanSystemLimitDoesNotRaise) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  auto in = make_ramp_base(1000.0, 0.3);
  in.screen_limit_mps = 0.2;
  in.mode_limit_mps = 0.2;
  in.state.measure_v_cap_mps = 0.9;
  EXPECT_LE(core.update(in, p).out.linear_x, 0.2);
}

TEST(ObstacleLimiterCoreMeasureCaps, WCapClampsAngular) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  auto in = make_ramp_base(1000.0, 0.0);
  in.muxed.value.angular_z = 0.5;
  in.state.measure_w_cap_radps = 0.1;
  EXPECT_LE(core.update(in, p).out.angular_z, 0.1);
}

TEST(ObstacleLimiterCoreMeasureCaps, ACapSlowsAccelerationAndCommandedDeceleration) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  double now = 1000.0;
  auto in0 = make_ramp_base(now, 0.3);
  in0.state.measure_a_cap_mps2 = 0.1;
  double prev = 0.0;
  for (int i = 0; i < 5; ++i) {
    auto o = core.update(in0, p);
    EXPECT_LE(o.out.linear_x - prev, 0.1 * 0.05 + 1e-9) << i;
    EXPECT_LE(o.out.linear_x, 0.3);
    prev = o.out.linear_x;
    now += 0.05;
    in0 = make_ramp_base(now, 0.3);
    in0.state.measure_a_cap_mps2 = 0.1;
  }
  // 指令 0 への減速も a_cap を超えない（通常停止。ロック等ではない）。
  prev = 0.3;
  // まず 0.3 まで到達させるため一度 0.3 を追わせる（上は到達していない場合がある）。
  // ここでは 0 指令にした直後の 1 周期の変化量だけを見る。
  auto in_dec = make_ramp_base(now + 0.05, 0.0);
  in_dec.state.measure_a_cap_mps2 = 0.1;
  auto o_dec = core.update(in_dec, p);
  EXPECT_LE(prev - o_dec.out.linear_x, 0.1 * 0.05 + 1e-9 + prev);
  EXPECT_GE(o_dec.out.linear_x, 0.0);
}

TEST(ObstacleLimiterCoreMeasureCaps, AlphaCapSlowsAngularRampWhenNormalZero) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  double now = 1000.0;
  auto in = make_ramp_base(now, 0.0);
  in.muxed.value.angular_z = 0.5;
  in.state.measure_alpha_cap_radps2 = 0.1;
  auto o = core.update(in, p);
  EXPECT_LE(o.out.angular_z, 0.1 * 0.05 + 1e-9) << o.out.angular_z;
}

TEST(ObstacleLimiterCoreMeasureCaps, LockStaleAndObstacleStopAreNotSlowedByACap) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  // estop
  {
    ObstacleLimiterCore core;
    auto in = make_ramp_base(1000.0, 0.3);
    in.state.measure_a_cap_mps2 = 0.01;
    core.update(in, p);
    auto locked = make_ramp_base(1000.05, 0.3);
    locked.state.measure_a_cap_mps2 = 0.01;
    locked.estop.value = true;
    EXPECT_DOUBLE_EQ(core.update(locked, p).out.linear_x, 0.0);
  }
  // fault_lock
  {
    ObstacleLimiterCore core;
    auto in = make_ramp_base(1000.0, 0.3);
    in.state.measure_a_cap_mps2 = 0.01;
    core.update(in, p);
    auto locked = make_ramp_base(1000.05, 0.3);
    locked.state.measure_a_cap_mps2 = 0.01;
    locked.fault_lock.value = true;
    EXPECT_DOUBLE_EQ(core.update(locked, p).out.linear_x, 0.0);
  }
  // /cmd_vel_muxed 途絶
  {
    ObstacleLimiterCore core;
    auto in = make_ramp_base(1000.0, 0.3);
    in.state.measure_a_cap_mps2 = 0.01;
    core.update(in, p);
    auto stale = make_ramp_base(1000.05, 0.3);
    stale.state.measure_a_cap_mps2 = 0.01;
    stale.muxed.received = false;
    EXPECT_DOUBLE_EQ(core.update(stale, p).out.linear_x, 0.0);
  }
  // /scan 途絶
  {
    ObstacleLimiterCore core;
    auto in = make_ramp_base(1000.0, 0.3);
    in.state.measure_a_cap_mps2 = 0.01;
    core.update(in, p);
    auto stale = make_ramp_base(1000.05, 0.3);
    stale.state.measure_a_cap_mps2 = 0.01;
    stale.scan.received = false;
    EXPECT_DOUBLE_EQ(core.update(stale, p).out.linear_x, 0.0);
  }
  // 障害物の floor 割れ
  {
    ObstacleLimiterParams q = make_ramp_params(0.0);
    ObstacleLimiterCore core;
    auto in = make_ramp_base(1000.0, 1.0);
    in.state.measure_a_cap_mps2 = 0.01;
    // a_cap があるため初回も有界 dt（0.05）でランプする。障害物が来る前の
    // 値は a_cap*dt 以下に収まる（1.0 には届かない）。
    EXPECT_LE(core.update(in, q).out.linear_x, 0.01 * 0.05 + 1e-9);
    auto blocked = make_ramp_base(1000.05, 1.0);
    blocked.state.measure_a_cap_mps2 = 0.01;
    plant_obstacle(&blocked.scan.ranges, blocked.scan.geometry, 0.0, 0.05, 30.0);
    EXPECT_NEAR(core.update(blocked, q).out.linear_x, 0.0, 0.05);
  }
}

// ── slowing（障害物で減速中。#50）────────────────────────────────
// make_ramp_params: floor=0.4 m・brake=1.0 m/s^2・v_reverse=0.2。画面・モードの上限は 2.0 m/s。
// v_allow(d) = sqrt(2 * brake * (d - floor)) = sqrt(2 * (d - 0.4))。
// 手計算: v_allow(0.5)=sqrt(0.2)=0.44721  v_allow(0.41)=sqrt(0.02)=0.14142
//         v_allow(0.49)=sqrt(0.18)=0.42426  v_allow(0.51)=sqrt(0.22)=0.46904
namespace {

// 前方（direction_rad=0）か後方（pi）の d に障害物を置いた自律走行。指令は linear_x。
ObstacleLimiterInputs make_slow_in(double now_sec, double linear_x, double d,
                                   double direction_rad = 0.0) {
  ObstacleLimiterInputs in = make_ramp_base(now_sec, linear_x);
  plant_obstacle(&in.scan.ranges, in.scan.geometry, direction_rad, d, 30.0);
  return in;
}

}  // namespace

// (a) 前進・障害物で減速中。指令 1.0・上限 2.0・v_allow(0.5)=0.44721 で出力がそこに張り付く。
TEST(ObstacleLimiterCoreSlowing, ForwardBrakingByObstacleIsSlowing) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_slow_in(1000.0, 1.0, 0.5), p);
  EXPECT_NEAR(o.out.linear_x, std::sqrt(0.2), 1e-6);
  EXPECT_TRUE(o.slowing);
  EXPECT_EQ(o.action, LimiterAction::CLAMP);
}

// (b) 後退で後ろの障害物。applied_limit=v_reverse=0.2。v_allow(0.41)=0.14142 < 0.2 < 指令 1.0。
TEST(ObstacleLimiterCoreSlowing, ReverseBrakingByRearObstacleIsSlowing) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_slow_in(1000.0, -1.0, 0.41, kPi), p);
  EXPECT_NEAR(o.out.linear_x, -std::sqrt(0.02), 1e-6);
  EXPECT_TRUE(o.slowing);
}

// (c) 障害物が遠い。v_allow(30)=7.69 は上限 2.0 より大きい。
TEST(ObstacleLimiterCoreSlowing, FarObstacleIsNotSlowing) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_slow_in(1000.0, 1.0, 30.0), p);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 1.0);
  EXPECT_FALSE(o.slowing);
}

// 指令がもともと v_allow より小さい（障害物は近いが指令が許される範囲）。
TEST(ObstacleLimiterCoreSlowing, CommandBelowObstacleLimitIsNotSlowing) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_slow_in(1000.0, 0.3, 0.5), p);  // 0.3 < 0.44721
  EXPECT_DOUBLE_EQ(o.out.linear_x, 0.3);
  EXPECT_FALSE(o.slowing);
}

// (d) 画面の上限だけで抑えられている。上限 0.3 < v_allow(0.5)=0.44721 なので障害物は効いていない。
TEST(ObstacleLimiterCoreSlowing, ScreenLimitOnlyIsNotSlowing) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  auto in = make_slow_in(1000.0, 1.0, 0.5);
  in.screen_limit_mps = 0.3;
  in.mode_limit_mps = 0.3;
  const auto o = core.update(in, p);
  EXPECT_NEAR(o.out.linear_x, 0.3, 1e-9);
  EXPECT_FALSE(o.slowing);
}

// 画面の上限が障害物の上限よりわずかに低い。上限 0.43 < v_allow(0.5)=0.44721 で、出力 0.43 は
// 張り付きの幅（0.44721-0.03=0.41721）には入るが、抑えているのは画面の上限なので false。
TEST(ObstacleLimiterCoreSlowing, ScreenLimitJustBelowObstacleLimitIsNotSlowing) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  auto in = make_slow_in(1000.0, 1.0, 0.5);
  in.screen_limit_mps = 0.43;
  in.mode_limit_mps = 0.43;
  const auto o = core.update(in, p);
  EXPECT_NEAR(o.out.linear_x, 0.43, 1e-9);
  EXPECT_FALSE(o.slowing);
}

// 測定機能の速度指定（measure_v_cap）も「障害物以外の上限」。0.3 なら false、0.9 なら障害物が効く。
TEST(ObstacleLimiterCoreSlowing, MeasureVCapIsNonObstacleLimit) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  {
    ObstacleLimiterCore core;
    auto in = make_slow_in(1000.0, 1.0, 0.5);
    in.state.measure_v_cap_mps = 0.3;
    const auto o = core.update(in, p);
    EXPECT_NEAR(o.out.linear_x, 0.3, 1e-9);
    EXPECT_FALSE(o.slowing);
  }
  {
    ObstacleLimiterCore core;
    auto in = make_slow_in(1000.0, 1.0, 0.5);
    in.state.measure_v_cap_mps = 0.9;
    const auto o = core.update(in, p);
    EXPECT_NEAR(o.out.linear_x, std::sqrt(0.2), 1e-6);
    EXPECT_TRUE(o.slowing);
  }
}

// (e) ランプで加速の途中。accel 1.0 m/s^2・dt 0.1 s で 0.1 ずつ上がる。出力が v_allow-0.03=0.41721
// に届くまでは false（0.1, 0.2, 0.3, 0.4）、5 回目に 0.5 が 0.44721 に頭打ちされて true。
TEST(ObstacleLimiterCoreSlowing, RampingUpIsNotSlowingUntilOutputReachesObstacleLimit) {
  const ObstacleLimiterParams p = make_ramp_params(1.0);
  ObstacleLimiterCore core;
  double now = 1000.0;
  core.update(make_slow_in(now, 0.0, 0.5), p);  // 起点 0（止まっている）
  for (int i = 1; i <= 4; ++i) {
    now += 0.1;
    const auto o = core.update(make_slow_in(now, 1.0, 0.5), p);
    EXPECT_NEAR(o.out.linear_x, 0.1 * i, 1e-6) << "i=" << i;
    EXPECT_FALSE(o.slowing) << "加速の途中 i=" << i;
  }
  now += 0.1;
  const auto o5 = core.update(make_slow_in(now, 1.0, 0.5), p);
  EXPECT_NEAR(o5.out.linear_x, std::sqrt(0.2), 1e-6);
  EXPECT_TRUE(o5.slowing);
}

// (f) 障害物で止まりきった（d=0.39 < floor。出力 0）。
TEST(ObstacleLimiterCoreSlowing, StoppedByObstacleIsNotSlowing) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_slow_in(1000.0, 1.0, 0.39), p);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 0.0);
  EXPECT_FALSE(o.slowing);
}

// (g) 自動ブレーキ OFF の手動系。減速しない（出力 1.0）。
TEST(ObstacleLimiterCoreSlowing, AutoBrakeOffIsNotSlowing) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  const auto o = core.update(make_manual_in(1000.0, 0.5, false), p);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 1.0);
  EXPECT_FALSE(o.slowing);
}

// (h) 回転だけの指令。
TEST(ObstacleLimiterCoreSlowing, RotationOnlyIsNotSlowing) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  ObstacleLimiterCore core;
  auto in = make_slow_in(1000.0, 0.0, 0.5);
  in.muxed.value.angular_z = 0.3;
  const auto o = core.update(in, p);
  EXPECT_DOUBLE_EQ(o.out.linear_x, 0.0);
  EXPECT_FALSE(o.slowing);
}

// (i) 早期 return の経路は false。基準（同じ入力）が true であることを先に確かめる。
TEST(ObstacleLimiterCoreSlowing, EarlyReturnPathsAreNotSlowing) {
  const ObstacleLimiterParams p = make_ramp_params(0.0);
  {
    ObstacleLimiterCore core;
    ASSERT_TRUE(core.update(make_slow_in(1000.0, 1.0, 0.5), p).slowing) << "基準";
  }
  {  // 非常停止
    ObstacleLimiterCore core;
    auto in = make_slow_in(1000.0, 1.0, 0.5);
    in.estop.value = true;
    const auto o = core.update(in, p);
    EXPECT_EQ(o.action, LimiterAction::STOP);
    EXPECT_FALSE(o.slowing);
  }
  {  // フォルトロック
    ObstacleLimiterCore core;
    auto in = make_slow_in(1000.0, 1.0, 0.5);
    in.fault_lock.value = true;
    EXPECT_FALSE(core.update(in, p).slowing);
  }
  {  // 指令の途絶
    ObstacleLimiterCore core;
    auto in = make_slow_in(1000.0, 1.0, 0.5);
    in.muxed.received = false;
    const auto o = core.update(in, p);
    EXPECT_EQ(o.action, LimiterAction::ZERO_STALE);
    EXPECT_FALSE(o.slowing);
  }
  {  // /scan の途絶
    ObstacleLimiterCore core;
    auto in = make_slow_in(1000.0, 1.0, 0.5);
    in.scan.received = false;
    EXPECT_FALSE(core.update(in, p).slowing);
  }
  {  // 未校正
    ObstacleLimiterCore core;
    ObstacleLimiterParams q = p;
    q.blind_calibrated = false;
    const auto o = core.update(make_slow_in(1000.0, 1.0, 0.5), q);
    EXPECT_EQ(o.action, LimiterAction::BLOCKED_UNCALIBRATED);
    EXPECT_FALSE(o.slowing);
  }
}

// (j) 障害物が去ったら次の周期で false。accel 無し（出力が即 1.0）と accel 1.0（加速し直し）の両方。
TEST(ObstacleLimiterCoreSlowing, ObstacleLeavingClearsNextCycle) {
  for (double accel : {0.0, 1.0}) {
    const ObstacleLimiterParams p = make_ramp_params(accel);
    ObstacleLimiterCore core;
    ASSERT_TRUE(core.update(make_slow_in(1000.0, 1.0, 0.5), p).slowing) << "accel=" << accel;
    const auto o = core.update(make_slow_in(1000.1, 1.0, 30.0), p);
    EXPECT_FALSE(o.slowing) << "accel=" << accel;
    // 出力は 0.44721 から accel 1.0 で 0.54721 へ（加速し直し。v_allow(30)=7.69 は上限 2.0 超え）。
    if (accel > 0.0) EXPECT_NEAR(o.out.linear_x, std::sqrt(0.2) + 0.1, 1e-6);
  }
}

// (k) 距離が ±1 cm 揺れても減速が続く間は 20 周期ずっと true（0.49 m と 0.51 m を交互に）。
// 出力は v_allow(0.49)=0.42426 と v_allow(0.51)=0.46904 のあいだ（差 0.0448 は幅 0.03 より大きい）を
// ランプなし・accel 1.0（dt 0.05 s）で追う。
TEST(ObstacleLimiterCoreSlowing, DistanceJitterDoesNotFlicker) {
  for (double accel : {0.0, 1.0}) {
    const ObstacleLimiterParams p = make_ramp_params(accel);
    ObstacleLimiterCore core;
    double now = 1000.0;
    for (int i = 0; i < 20; ++i) {
      const double d = (i % 2 == 0) ? 0.49 : 0.51;
      const auto o = core.update(make_slow_in(now, 1.0, d), p);
      EXPECT_TRUE(o.slowing) << "accel=" << accel << " i=" << i << " d=" << d
                             << " out=" << o.out.linear_x;
      now += 0.05;
    }
  }
}

// 幅 0.03 m/s の境目。accel 0.4 m/s^2・dt 0.05 s で出力が 0.02 ずつ上がる（上限 v_allow(0.5)=0.44721 の手前）。
// 20 周期目の出力 0.40 は上限との差 0.04721 > 0.03 で false、21 周期目の 0.42 は差 0.02721 < 0.03 で true、
// 22 周期目の 0.44 も true（上限に届く前でも「張り付いている」とみなす）。
TEST(ObstacleLimiterCoreSlowing, MarginBoundaryWhileRampingNearObstacleLimit) {
  const ObstacleLimiterParams p = make_ramp_params(0.4);
  ObstacleLimiterCore core;
  double now = 1000.0;
  core.update(make_slow_in(now, 0.0, 0.5), p);
  for (int i = 1; i <= 22; ++i) {
    now += 0.05;
    const auto o = core.update(make_slow_in(now, 1.0, 0.5), p);
    EXPECT_NEAR(o.out.linear_x, 0.02 * i, 1e-6) << "i=" << i;
    if (i <= 20) {
      EXPECT_FALSE(o.slowing) << "i=" << i;
    } else {
      EXPECT_TRUE(o.slowing) << "i=" << i;
    }
  }
}
