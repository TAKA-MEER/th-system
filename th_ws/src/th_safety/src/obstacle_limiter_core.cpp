// ============================================================
// obstacle_limiter_core.cpp — obstacle_limiter_core.hpp の実装
// ============================================================
#include "th_safety/obstacle_limiter_core.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

namespace th_safety {

namespace {

constexpr double kTwoPi = 2.0 * kPi;
constexpr double kDegToRad = kPi / 180.0;
constexpr double kRadToDeg = 180.0 / kPi;

// 「機体が止まっている」とみなす指令の大きさ（Spec-safety.md §2.1、2026-11-12）。
// 手動のスティックは離すと 0 になる。線速度・角速度のどちらかが残っていれば
// 動いている扱いにする（その場旋回中は止まっていない）。
constexpr double kCommandStoppedEps = 1e-3;
// slowing（障害物で減速中）の判定で、出力が障害物の上限に張り付いているとみなす幅（m/s）。
// 距離の揺れで slowing が点滅しないための幅（#50）。
constexpr double kSlowingMarginMps = 0.03;

// [0, 2*pi) に正規化する（arcs_overlap の相対角比較専用。normalize_angle
// （scan_geometry.hpp・[-pi,pi) 版）とは値域が違うだけで意味は同じ）。
double norm_0_2pi(double x) {
  double r = std::fmod(x, kTwoPi);
  if (r < 0.0) {
    r += kTwoPi;
  }
  return r;
}

// 円周上の 2 つの弧 A=[a_start, a_start+a_len), B=[b_start, b_start+b_len)
// が重なっているか（弧の長さの向きは反時計回り正で統一する）。
bool arcs_overlap(double a_start, double a_len, double b_start, double b_len) {
  if (a_len <= 0.0 || b_len <= 0.0) {
    return false;  // 幅ゼロの区間は「死角なし」と同義（現構成の blind_angle_ranges と同じ扱い）
  }
  if (a_len >= kTwoPi || b_len >= kTwoPi) {
    return true;
  }
  const double d_ab = norm_0_2pi(b_start - a_start);
  const double d_ba = norm_0_2pi(a_start - b_start);
  return d_ab <= a_len || d_ba <= b_len;
}

// 全周（死角を除く）で min_points 番目に近い距離。止まっているときの接近警告専用
// （Spec-safety.md §2.1）。観測できない（未受信・形が合わない）なら covered=false。
ConeObservation observe_surround(const ScanSnapshot& scan,
                                 const std::vector<std::pair<double, double>>& blind_deg,
                                 double blind_max_range_m,
                                 std::size_t min_points,
                                 const LaserPose2D& laser_pose,
                                 double body_length_m, double body_width_m) {
  if (!scan.received || scan.geometry.num_ranges == 0 ||
      scan.ranges.size() != scan.geometry.num_ranges) {
    return ConeObservation{};
  }
  std::vector<std::pair<double, double>> blind;  // (start_rad[0,2pi), len_rad)
  for (const auto& r : blind_deg) {
    const double start = normalize_angle(r.first * kDegToRad);
    const double len = norm_0_2pi(normalize_angle(r.second * kDegToRad) - start);
    if (len > 0.0) {
      blind.emplace_back(start, len);
    }
  }
  const double cos_yaw = std::cos(laser_pose.yaw_rad);
  const double sin_yaw = std::sin(laser_pose.yaw_rad);
  std::vector<double> valid;
  double clearance = std::numeric_limits<double>::infinity();
  for (std::size_t i = 0; i < scan.ranges.size(); ++i) {
    const double r = scan.ranges[i];
    if (!std::isfinite(r) || r < 0.0) {
      continue;
    }
    const double ang = scan.geometry.angle_min + static_cast<double>(i) * scan.geometry.angle_increment;
    bool in_blind = false;
    for (const auto& b : blind) {
      if (norm_0_2pi(ang - b.first) <= b.second) {
        in_blind = true;
        break;
      }
    }
    // 死角の向きでも除くのは近い点だけ（Spec-safety.md §2.3.1・#30。
    // lidar_filter と同じ境界: r <= blind_max_range_m を除く）。遠い点は
    // 本物の検出として使う。0 以下なら従来どおり角度内を全部除く。
    if (in_blind && (blind_max_range_m <= 0.0 || r <= blind_max_range_m)) {
      continue;
    }
    valid.push_back(r);
    const double px = r * std::cos(ang);
    const double py = r * std::sin(ang);
    clearance = std::min(clearance,
        point_to_body_clearance(laser_pose.x_m + cos_yaw * px - sin_yaw * py,
                                laser_pose.y_m + sin_yaw * px + cos_yaw * py,
                                body_length_m, body_width_m));
  }
  if (valid.empty()) {
    ConeObservation o;
    o.covered = true;
    return o;
  }
  const std::size_t k = std::min(std::max<std::size_t>(min_points, 1), valid.size());
  std::nth_element(valid.begin(), valid.begin() + static_cast<std::ptrdiff_t>(k - 1), valid.end());
  ConeObservation o;
  o.covered = true;
  o.nearest_m = valid[k - 1];
  o.clearance_m = clearance;
  return o;
}

}  // namespace

SourceClass compute_source_class(const ObstacleLimiterInputs& in, const ObstacleLimiterParams& p) {
  const bool manual_fresh =
      in.manual.received && (in.now_sec - in.manual.stamp_sec) <= p.manual_joy_timeout_sec;
  const bool state_fresh =
      in.state.received && (in.now_sec - in.state.stamp_sec) <= p.state_stale_sec;
  const bool manual_like =
      in.state.jog_active || in.state.mode == "MANUAL" || in.state.mode == "TEACH_MANUAL";
  // L7: manual_fresh / state_fresh のどちらか欠けても、あるいは manual_like で
  // なければ AUTO（厳しい側）に倒す。緩める方向には絶対に倒さない。
  return (manual_fresh && state_fresh && manual_like) ? SourceClass::MANUAL : SourceClass::AUTO;
}

bool policy_stops(SourceClass source_class, Zone zone, bool auto_brake,
                  bool dev_auto_brake_off) {
  if (source_class == SourceClass::AUTO) {
    // 無効化不可（L7・Spec-safety.md §2.1）。例外は開発モードの項目 auto_brake
    // （§10。2026-10-08 改定）が実効のときだけ。点検・校正の NA ゾーンは対象外。
    if (dev_auto_brake_off && zone != Zone::NA) {
      return auto_brake;
    }
    return true;
  }
  if (zone == Zone::NA) {
    return true;  // OPCHECK/CALIB は極低速で人が張り付いている
  }
  // IN/OUT は式としては同じ（auto_brake で決まる）。既定値が違うだけ（§3.3 注記）。
  return auto_brake;
}

double v_allow(double nearest_m, double obstacle_floor_distance_m, double brake_accel_mps2) {
  const double margin = nearest_m - obstacle_floor_distance_m;
  if (margin <= 0.0) {
    return 0.0;
  }
  return std::sqrt(2.0 * brake_accel_mps2 * margin);
}

double clamp_toward_zero(double val, double max_abs) {
  const double capped = std::min(std::fabs(val), std::max(0.0, max_abs));
  return std::copysign(capped, val);
}

double ramp_toward(double value, double target, double max_abs_rate, double dt) {
  if (max_abs_rate <= 0.0 || !std::isfinite(dt)) {
    return target;  // 無制限（従来動作 / 初回呼び出し）
  }
  const double max_step = max_abs_rate * dt;
  if (value < target) {
    return std::min(value + max_step, target);
  }
  if (value > target) {
    return std::max(value - max_step, target);
  }
  return value;
}

double scurve_toward(double value, double target, double* accel,
                     double max_abs_accel, double max_abs_jerk, double dt) {
  if (max_abs_accel <= 0.0 || max_abs_jerk <= 0.0) {
    *accel = 0.0;
    return ramp_toward(value, target, max_abs_accel, dt);
  }
  if (!std::isfinite(dt) || dt <= 0.0) {
    return value;
  }
  const double error = target - value;
  if (std::abs(error) <= 1e-12) {
    *accel -= std::clamp(*accel, -max_abs_jerk * dt, max_abs_jerk * dt);
    return target;
  }

  // If acceleration points toward the target, start ramping it to zero when
  // the remaining velocity change equals the area under that jerk ramp:
  // a²/(2J). This sheds acceleration before reaching the target. Otherwise
  // request full acceleration toward the target. Acceleration itself moves
  // only by J*dt each cycle.
  // Substep to reduce the discrete switching error while preserving the same
  // externally supplied dt and the strict jerk bound.
  const int steps = std::max(1, static_cast<int>(std::ceil(dt / 0.0025)));
  const double h = dt / steps;
  double v = value;
  for (int i = 0; i < steps; ++i) {
    const double e = target - v;
    if (std::abs(e) <= 1e-10 && std::abs(*accel) <= max_abs_jerk * h) {
      *accel = 0.0;
      return target;
    }
    const double d = std::copysign(1.0, e == 0.0 ? error : e);
    const double a_along = d * *accel;
    const double stop_dv = a_along > 0.0
        ? (a_along * a_along) / (2.0 * max_abs_jerk) : 0.0;
    const double a_desired = std::abs(e) <= stop_dv ? 0.0 : d * max_abs_accel;
    const double a0 = *accel;
    *accel += std::clamp(a_desired - *accel, -max_abs_jerk * h, max_abs_jerk * h);
    *accel = std::clamp(*accel, -max_abs_accel, max_abs_accel);
    const double next = v + 0.5 * (a0 + *accel) * h;
    if ((target - v) * (target - next) <= 0.0) {
      return target;
    }
    v = next;
  }
  return v;
}

bool blind_direction_overlap(double direction_rad, double half_width_rad,
                              const std::vector<std::pair<double, double>>& blind_angle_ranges_deg) {
  const double a_start = normalize_angle(direction_rad - half_width_rad);
  const double a_len = 2.0 * half_width_rad;
  for (const auto& range : blind_angle_ranges_deg) {
    const double b_start = normalize_angle(range.first * kDegToRad);
    const double b_end = normalize_angle(range.second * kDegToRad);
    const double b_len = norm_0_2pi(b_end - b_start);
    if (arcs_overlap(a_start, a_len, b_start, b_len)) {
      return true;
    }
  }
  return false;
}

ConeObservation observe_cone(const ScanSnapshot& scan, double direction_rad,
                             double half_width_rad, std::size_t min_points,
                             const LaserPose2D& laser_pose,
                             double body_length_m, double body_width_m) {
  if (!scan.received || scan.geometry.num_ranges == 0 ||
      scan.ranges.size() != scan.geometry.num_ranges) {
    return ConeObservation{};  // covered=false（未観測。デフォルト値のまま）
  }

  const double direction_deg = direction_rad * kRadToDeg;
  const double half_width_deg = half_width_rad * kRadToDeg;
  const auto bounds =
      sector_indices(direction_deg - half_width_deg, direction_deg + half_width_deg, scan.geometry);
  const auto& i0 = bounds.first;
  const auto& i1 = bounds.second;
  if (!i0.has_value() || !i1.has_value()) {
    // scan_geometry 規約⑤: 範囲外は「そのセクタは存在しない」。
    // これは lidar_filter の「マスクしない＝安全側」とは向きが逆
    // （lidar_filter は障害物を多く見る方向＝安全側だが、ここで「空き扱い」
    // にすると障害物を少なく見る方向＝危険側になる）。§3.4.2 の
    // 「古いスキャンで空きと判定しない」と同じ理屈で、未観測を空きとして
    // 返さない（covered=false のまま返す。呼び出し側は L5 と同じ v_reverse
    // キャップの対象にする。N-11）。
    return ConeObservation{};
  }

  // WS-9P (2026-09-04): 円錐内の**最小値をそのまま**採用していたため、スキャン
  // 1 枚のノイズ 1 点で停止距離を割り、次のスキャンで消えるので独りでに再開して
  // いた（実機「何も無いところで止まってしばらくしてまた走り出した」）。
  //
  // 代わりに min_points 番目に小さい距離を採る。実測 (2026-09-04): /scan_filtered
  // は 720 点・分解能 0.499°、前方円錐 (±28.6°) に 105 点。停止距離 0.425 m では
  // 1 ビームの弧長が 3.7 mm なので、**幅 2 cm の実体は 5 点以上に映る**。
  // したがって既定 3 点は実体を取りこぼさず、孤立した 1〜2 点のノイズだけを落とす。
  //
  // 有効点が min_points に満たないときは最小値へ退避する。円錐 105 点のうち有効が
  // 2 点以下という状況は LiDAR 側の異常であり、そこで「空き」に倒すのは危険側。
  // 変えたのは「何点あれば障害物とみなすか」だけで、円錐の角度・停止距離・
  // スキャン途絶判定・死角マスクはいずれも変えていない。
  const std::size_t n = scan.geometry.num_ranges;
  const double cos_yaw = std::cos(laser_pose.yaw_rad);
  const double sin_yaw = std::sin(laser_pose.yaw_rad);
  std::vector<double> valid;
  double clearance = std::numeric_limits<double>::infinity();
  auto consider = [&](std::size_t idx) {
    const double r = scan.ranges[idx];
    if (!std::isfinite(r) || r < 0.0) {
      return;
    }
    valid.push_back(r);
    const double ang = scan.geometry.angle_min +
        static_cast<double>(idx) * scan.geometry.angle_increment;
    const double px = r * std::cos(ang);
    const double py = r * std::sin(ang);
    clearance = std::min(clearance,
        point_to_body_clearance(laser_pose.x_m + cos_yaw * px - sin_yaw * py,
                                laser_pose.y_m + sin_yaw * px + cos_yaw * py,
                                body_length_m, body_width_m));
  };

  if (*i0 <= *i1) {
    for (std::size_t i = *i0; i <= *i1; ++i) {
      consider(i);
    }
  } else {
    // 配列境界（angle_min/angle_max）をまたぐ区間（lidar_filter と同じ扱い）。
    for (std::size_t i = *i0; i < n; ++i) {
      consider(i);
    }
    for (std::size_t i = 0; i <= *i1; ++i) {
      consider(i);
    }
  }
  if (valid.empty()) {
    ConeObservation o;
    o.covered = true;
    return o;
  }
  const std::size_t k = std::min(std::max<std::size_t>(min_points, 1), valid.size());
  std::nth_element(valid.begin(), valid.begin() + static_cast<std::ptrdiff_t>(k - 1),
                    valid.end());
  ConeObservation o;
  o.covered = true;
  o.nearest_m = valid[k - 1];
  o.clearance_m = clearance;
  return o;
}

double point_to_body_clearance(double px_m, double py_m,
                               double body_length_m, double body_width_m) {
  // base_link の原点＝長方形の中心（URDF の base_link visual が原点中心の box）。
  const double dx = std::max(0.0, std::fabs(px_m) - 0.5 * body_length_m);
  const double dy = std::max(0.0, std::fabs(py_m) - 0.5 * body_width_m);
  return std::sqrt(dx * dx + dy * dy);
}

ObstacleLimiterOutput ObstacleLimiterCore::update(const ObstacleLimiterInputs& in,
                                                   const ObstacleLimiterParams& p) {
  ObstacleLimiterOutput out;

  // 通常時ランプ（DetailedDesign-safety.md §7.1）の dt。now_sec の連続差分から
  // 取る（欠測ティックがあっても実経過時間で計算する）。初回はノードの固定周期
  // 20 Hz の 1 周期を使い、速度・加速度ともゼロから始める。
  // 測定機能の加速度指定（§6.6）があれば初回も有界 dt でランプする
  // （無制限 dt だと初回に a_cap を超える）。
  const double eff_normal_accel_for_dt =
      in.state.measure_a_cap_mps2 > 0.0
          ? (p.normal_accel_mps2 > 0.0
                 ? std::min(p.normal_accel_mps2, in.state.measure_a_cap_mps2)
                 : in.state.measure_a_cap_mps2)
          : p.normal_accel_mps2;
  // 既存の通常時ランプは初回無制限（既存試験の契約）。測定機能の指定が
  // ある場合だけ初回も有界 dt でランプする（a_cap を初回に超えない）。
  const double dt = prev_now_valid_
      ? (in.now_sec - prev_now_sec_)
      : ((p.normal_jerk_mps3 > 0.0 || in.state.measure_a_cap_mps2 > 0.0 ||
          in.state.measure_alpha_cap_radps2 > 0.0)
             ? 0.05
             : std::numeric_limits<double>::infinity());
  prev_now_sec_ = in.now_sec;
  prev_now_valid_ = true;

  // ── tier 0: 未校正ゲート（確認済みの事実③） ─────────────────
  // 死角セクタが 0 個かどうかではなく、明示フラグ blind_calibrated で判定する。
  if (!p.blind_calibrated) {
    out.action = LimiterAction::BLOCKED_UNCALIBRATED;
    out.nearest_obstacle_m = std::numeric_limits<double>::infinity();
    out.source_class = SourceClass::AUTO;
    out.applied_limit_mps = 0.0;
    prev_ramped_linear_ = 0.0;
    prev_linear_accel_ = 0.0;
    prev_ramped_angular_ = 0.0;
    return out;
  }

  // ── tier 1: ロック（L6・§1.2・§3.4.2）。stale／未受信もロック扱い ──
  const bool estop_locked = !in.estop.received ||
      (in.now_sec - in.estop.stamp_sec) > p.lock_stale_sec || in.estop.value;
  const bool fault_locked = !in.fault_lock.received ||
      (in.now_sec - in.fault_lock.stamp_sec) > p.lock_stale_sec || in.fault_lock.value;
  if (estop_locked || fault_locked) {
    out.action = LimiterAction::STOP;
    out.nearest_obstacle_m = std::numeric_limits<double>::infinity();
    out.source_class = SourceClass::AUTO;
    out.applied_limit_mps = 0.0;
    prev_ramped_linear_ = 0.0;
    prev_linear_accel_ = 0.0;
    prev_ramped_angular_ = 0.0;
    return out;
  }

  // ── tier 2: /cmd_vel_muxed の途絶（L2・ZERO_STALE） ─────────────
  const bool muxed_stale =
      !in.muxed.received || (in.now_sec - in.muxed.stamp_sec) > p.muxed_stale_sec;
  if (muxed_stale) {
    out.action = LimiterAction::ZERO_STALE;
    out.nearest_obstacle_m = std::numeric_limits<double>::infinity();
    out.source_class = SourceClass::AUTO;
    out.applied_limit_mps = 0.0;
    // 2026-11-12: スティックを離すと指令（/cmd_vel_muxed）は途絶える。これが実機の
    // 「止まっている」ふつうの姿なので、途絶の間も画面の接近警告・距離は出す
    // （出力 0・ZERO_STALE・ランプのリセットは変えない。moving は偽＝警告音は鳴らさない）。
    // 手動系かどうかは /system/state のモード・ゾーン・auto_brake から決める
    // （途絶を AUTO 扱いにすると警告がいつまでも出ない）。state 途絶・scan 途絶は出さない。
    out.moving = false;
    {
      const bool st_fresh =
          in.state.received && (in.now_sec - in.state.stamp_sec) <= p.state_stale_sec;
      const bool sc_fresh =
          in.scan.received && (in.now_sec - in.scan.stamp_sec) <= p.scan_stale_sec;
      const bool manual_like =
          in.state.jog_active || in.state.mode == "MANUAL" || in.state.mode == "TEACH_MANUAL";
      if (st_fresh && sc_fresh && manual_like && p.blind_calibrated) {
        const bool policy = policy_stops(SourceClass::MANUAL, in.state.zone, in.state.auto_brake,
                                         in.dev_auto_brake_off);
        const double limit = std::max(0.0, std::min(in.screen_limit_mps, in.mode_limit_mps));
        const ConeObservation around =
            observe_surround(in.scan, p.blind_angle_ranges_deg, p.blind_max_range_m,
                             p.obstacle_min_points,
                             in.laser_pose, p.body_length_m, p.body_width_m);
        const double d = around.covered ? around.nearest_m
                                        : std::numeric_limits<double>::infinity();
        out.approach_distance_m = d;
        out.approach_clearance_m = around.covered
            ? around.clearance_m : std::numeric_limits<double>::infinity();
        out.approach_warning =
            !policy && v_allow(d, p.obstacle_floor_distance_m, p.brake_accel_mps2) < limit;
      }
    }
    prev_ramped_linear_ = 0.0;
    prev_linear_accel_ = 0.0;
    prev_ramped_angular_ = 0.0;
    return out;
  }

  // ── tier 3: /scan の途絶（L2。§3.4.2「古いスキャンで空きと判定しない」） ─
  const bool scan_stale = !in.scan.received || (in.now_sec - in.scan.stamp_sec) > p.scan_stale_sec;
  // 開発モード（項目 scan_stop。Spec-safety.md §10）: LiDAR 無しで手動走行するため、
  // MANUAL に限って途絶でも止めない。始業点検（OPCHECK）のモーター確認も同じ扱い
  // （押している間だけ v_check で動く人の操作。LiDAR 無しで配線を確かめる。
  // 2026-10-04 ユーザー決定）。/system/state が古いときは OPCHECK と信じない。
  // それ以外の AUTO は従来どおり STOP。
  const bool opcheck_fresh = in.state.received &&
      (in.now_sec - in.state.stamp_sec) <= p.state_stale_sec && in.state.mode == "OPCHECK";
  const bool dev_scan_bypass = scan_stale && in.dev_ignore_scan_stop &&
      (compute_source_class(in, p) == SourceClass::MANUAL || opcheck_fresh);
  if (scan_stale && !dev_scan_bypass) {
    out.action = LimiterAction::STOP;
    out.nearest_obstacle_m = -1.0;  // 「不明」の明示値（+infinity＝空き確認済み、とは区別する）
    out.source_class = compute_source_class(in, p);
    out.applied_limit_mps = 0.0;
    prev_ramped_linear_ = 0.0;
    prev_linear_accel_ = 0.0;
    prev_ramped_angular_ = 0.0;
    return out;
  }

  // ── ここから通常処理 ────────────────────────────────────────
  const SourceClass source_class = compute_source_class(in, p);
  const bool state_fresh =
      in.state.received && (in.now_sec - in.state.stamp_sec) <= p.state_stale_sec;
  // §3.4.2: /system/state が途絶したら auto_brake = ON に倒す。
  const bool eff_auto_brake = state_fresh ? in.state.auto_brake : true;

  const bool reversing = in.muxed.value.linear_x < 0.0;
  const double direction_rad = reversing ? kPi : 0.0;
  const double half_width =
      reversing ? p.obstacle_cone_half_width_reverse_rad : p.obstacle_cone_half_width_rad;

  // §3.3.1: applied_limit_mps = min(画面由来, モード由来, v_reverse（後退時）)。
  // §3.4.2: /system/state 途絶時はゾーン＝最も低い上限（＝停止）に倒す。
  double applied_limit;
  if (!state_fresh) {
    applied_limit = 0.0;
  } else {
    applied_limit = std::min(in.screen_limit_mps, in.mode_limit_mps);
    if (reversing) {
      applied_limit = std::min(applied_limit, p.v_reverse);
    }
  }
  // L5: 死角セクタに向かう成分がある間、または scan がその方向のコーンを
  // 観測できていない間（未観測は「空き」ではない。N-11）は、その方向の
  // 上限を v_reverse にする（全方向ではない。state の新鮮さに関わらず
  // 幾何的に成立する制約なので state_fresh の分岐の外で常に適用する）。
  // 途絶を素通しさせるときは古い点群を観測として使わない（§3.4.2「古いスキャンで
  // 空きと判定しない」）。未受信と同じ扱い（covered=false・距離は「不明」）。
  // ただし速度の上限は通常運用と同じにする（2026-09-23 ユーザー決定。開発モード
  // だけ仕様が違うのは問題）。未観測による v_reverse 上限は掛けず、前進は画面・
  // モード由来の上限、後退は上の v_reverse（通常と同じ）、死角も通常どおり。
  const ConeObservation cone = dev_scan_bypass
      ? ConeObservation{}
      : observe_cone(in.scan, direction_rad, half_width, p.obstacle_min_points,
                     in.laser_pose, p.body_length_m, p.body_width_m);
  if (blind_direction_overlap(direction_rad, half_width, p.blind_angle_ranges_deg) ||
      (!cone.covered && !dev_scan_bypass)) {
    applied_limit = std::min(applied_limit, p.v_reverse);
  }
  applied_limit = std::max(0.0, applied_limit);

  // v_allow / ヒステリシスへの入力。未観測（cone.covered == false）のときは
  // 「新たに障害物を検知した情報が無い」という中立値として +infinity を使う
  // ――安全側のマージンは上で既に適用した v_reverse キャップが別途担保するため、
  // ここでさらに悲観側（0 に近い値）へ倒す必要はない（N-11）。
  const double nearest_m = cone.covered ? cone.nearest_m : std::numeric_limits<double>::infinity();

  // ヒステリシス（§3.4.3）。stop_latched_ はインスタンスの状態として持ち、
  // nearest_m >= floor + band になるまで STOP を維持する。
  const bool below_floor = nearest_m < p.obstacle_floor_distance_m;
  const bool clear_of_band = nearest_m >= p.obstacle_floor_distance_m + p.hysteresis_band_m;
  if (below_floor) {
    stop_latched_ = true;
  } else if (clear_of_band) {
    stop_latched_ = false;
  }
  // else: floor と floor+band の間 → 直前の stop_latched_ を維持する。
  const double nearest_for_v_allow = stop_latched_ ? p.obstacle_floor_distance_m : nearest_m;

  const bool policy_active = policy_stops(source_class, in.state.zone, eff_auto_brake,
                                         in.dev_auto_brake_off);
  double linear_ceiling = applied_limit;
  // 8-g P5c（§6.6）: 速度の指定はランプを通さず即座に絞る側で min する
  // （上げる方向には効かない。前進・後退とも clamp_toward_zero の fabs で効く）。
  if (in.state.measure_v_cap_mps > 0.0) {
    linear_ceiling = std::min(linear_ceiling, in.state.measure_v_cap_mps);
  }
  const double v_allow_now =
      v_allow(nearest_for_v_allow, p.obstacle_floor_distance_m, p.brake_accel_mps2);
  if (policy_active) {
    linear_ceiling = std::min(linear_ceiling, v_allow_now);
  }
  // 1b-15 SG-B10: 自動ブレーキ OFF の手動系は減速しない代わりに、ON なら減速が始まる距離
  // （v_allow が速度上限を下回る距離）に入ったことを知らせる。policy_active のとき（ON・AUTO・
  // NA・state 途絶）は常に false。減速はしない（上の if に入らない）ので速度は変わらない。
  // 2026-11-12: 止まっているとき（指令がほぼ 0）は進む向きではなく、死角を除く周囲すべての
  // 最近傍で警告・距離を出す（減速の判定 linear_ceiling は変えない）。
  const bool moving = std::fabs(in.muxed.value.linear_x) >= kCommandStoppedEps ||
                      std::fabs(in.muxed.value.angular_z) >= kCommandStoppedEps;
  double approach_dist = nearest_m;
  double approach_clear = cone.covered
      ? cone.clearance_m : std::numeric_limits<double>::infinity();
  double v_allow_warn = v_allow_now;
  if (!moving && !dev_scan_bypass) {
    const ConeObservation around =
        observe_surround(in.scan, p.blind_angle_ranges_deg, p.blind_max_range_m,
                         p.obstacle_min_points,
                         in.laser_pose, p.body_length_m, p.body_width_m);
    approach_dist = around.covered ? around.nearest_m : std::numeric_limits<double>::infinity();
    approach_clear = around.covered
        ? around.clearance_m : std::numeric_limits<double>::infinity();
    v_allow_warn = v_allow(approach_dist, p.obstacle_floor_distance_m, p.brake_accel_mps2);
  }
  out.approach_warning = !policy_active && v_allow_warn < applied_limit;
  out.approach_distance_m = approach_dist;
  out.approach_clearance_m = approach_clear;
  out.moving = moving;
  linear_ceiling = std::max(0.0, linear_ceiling);

  // 角速度の一般上限は w_max（常に効く）。L3: 前方障害物では linear.x だけを
  // クランプし、angular.z は殺さない。ただし d_floor を割っている間
  // （below_floor）は angular.z にも w_align_max を追加で掛ける
  // （min(w_max, w_align_max)。w_align_max > w_max の設定でも min により
  // 安全側＝より小さい方に倒れる）。
  double angular_ceiling = p.w_max;
  // 8-g P5c（§6.6）: 角速度の指定も即座に絞る側で min する。
  if (in.state.measure_w_cap_radps > 0.0) {
    angular_ceiling = std::min(angular_ceiling, in.state.measure_w_cap_radps);
  }
  if (below_floor) {
    angular_ceiling = std::min(angular_ceiling, p.w_align_max);
  }

  // 通常時ランプ（DetailedDesign-safety.md §7.1）: /cmd_vel_muxed の**生値**を
  // 先にランプしてから、安全上限（linear_ceiling / angular_ceiling。障害物
  // ブレーキ・画面/モード上限・死角キャップを含む）はランプ後の値に対して
  // 従来どおり即座にクランプする。安全上限自体はランプしない——ここが
  // 「危険な指令まで鈍らせない」ことを保証する境界線。
  // 8-g P5c（§6.6）: 加速度の指定は通常時ランプの上限に min で混ぜる
  // （normal_* が 0＝ランプなしのときは指定の値だけ）。ランプは指令の
  // 変化にだけかかるので加速と指令による減速の両方に効く。ロック・
  // 途絶・障害物の上限による停止は tier 0〜3 の早期 return と
  // linear_ceiling への即座クランプでランプを通らず鈍らせない（§5.1）。
  const double eff_normal_accel = eff_normal_accel_for_dt;
  const double eff_normal_angular_accel =
      in.state.measure_alpha_cap_radps2 > 0.0
          ? (p.normal_angular_accel_rps2 > 0.0
                 ? std::min(p.normal_angular_accel_rps2,
                            in.state.measure_alpha_cap_radps2)
                 : in.state.measure_alpha_cap_radps2)
          : p.normal_angular_accel_rps2;
  const double ramped_linear = scurve_toward(prev_ramped_linear_, in.muxed.value.linear_x,
      &prev_linear_accel_, eff_normal_accel, p.normal_jerk_mps3, dt);
  const double ramped_angular =
      ramp_toward(prev_ramped_angular_, in.muxed.value.angular_z, eff_normal_angular_accel, dt);

  out.out.linear_x = clamp_toward_zero(ramped_linear, linear_ceiling);
  out.out.angular_z = clamp_toward_zero(ramped_angular, angular_ceiling);
  // 次回ランプの起点は「クランプ前」ではなく「実際の出力」で更新する。
  // クランプ前の値で更新すると、障害物接近でいったん絞られた直後に障害物が
  // 去った瞬間、出力が急にジャンプしてしまう（DetailedDesign-safety.md §7.1）。
  // A safety ceiling can instantly lower the command. Rebase velocity there
  // and clear acceleration so a later ceiling increase cannot inherit stale
  // acceleration inconsistent with the actual output.
  if (out.out.linear_x != ramped_linear) {
    prev_linear_accel_ = 0.0;
  }
  prev_ramped_linear_ = out.out.linear_x;
  prev_ramped_angular_ = out.out.angular_z;
  // 診断用の距離: 未観測（cone.covered == false）は「不明」の明示値 -1.0
  // （+infinity＝空き確認済み、とは区別する。§3.4.2「古いスキャンで空きと
  // 判定しない」と同じ理屈。N-11）。
  out.nearest_obstacle_m = cone.covered ? nearest_m : -1.0;
  out.source_class = source_class;
  out.applied_limit_mps = applied_limit;

  const bool unchanged = (out.out.linear_x == in.muxed.value.linear_x) &&
      (out.out.angular_z == in.muxed.value.angular_z);
  const bool linear_forced_stop =
      policy_active && in.muxed.value.linear_x != 0.0 && out.out.linear_x == 0.0;
  if (unchanged) {
    out.action = LimiterAction::PASS;
  } else if (linear_forced_stop) {
    out.action = LimiterAction::STOP;
  } else {
    out.action = LimiterAction::CLAMP;
  }

  // #50: 障害物が理由で速度が落ちているか。いま決めた出力から作る読み取り専用の欄で、
  // 上で決めた出力・action には一切影響しない。
  //  - policy_active（自動ブレーキの方針が効いている）
  //  - 障害物の上限 v_allow_now が、障害物以外の上限（applied_limit と measure_v_cap の小さいほう）
  //    と指令の大きさのどちらよりも小さい
  //  - 出力の大きさが v_allow_now - kSlowingMarginMps 以上（上限に張り付いている）
  //  - 出力の並進が 0 でない
  double non_obstacle_limit = applied_limit;
  if (in.state.measure_v_cap_mps > 0.0) {
    non_obstacle_limit = std::min(non_obstacle_limit, in.state.measure_v_cap_mps);
  }
  const double cmd_mag = std::fabs(in.muxed.value.linear_x);
  const double out_mag = std::fabs(out.out.linear_x);
  out.slowing = policy_active && v_allow_now < non_obstacle_limit && v_allow_now < cmd_mag &&
                out_mag >= v_allow_now - kSlowingMarginMps && out.out.linear_x != 0.0;
  return out;
}

}  // namespace th_safety
