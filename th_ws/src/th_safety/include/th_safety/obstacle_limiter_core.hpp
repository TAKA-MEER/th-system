// ============================================================
// obstacle_limiter_core.hpp — obstacle_limiter の判定ロジックの純粋コア
//
// ROS2 非依存（rclcpp / geometry_msgs / sensor_msgs を include しない）。
// follow_planner_core.py / safety_monitor_core.hpp と同じ二層構造の思想
// （CLAUDE.md「追従ロジックの二層構造」）。ROS ノード側（未実装。別作業
// パケットで配線する）が本ヘッダを呼び出し、購読／配信だけを担当する。
//
// 対応する仕様（docs/plan/detailed/DetailedDesign-safety.md）:
//   §3.2      自律／手動の判定             → compute_source_class()
//   §3.3      政策表                       → policy_stops()
//   §3.3.1    速度上限の合成               → ObstacleLimiterCore::update() 内
//   §3.4.2    入力の同期・stale 扱い       → ObstacleLimiterCore::update() 内
//   §3.4.3    距離→許容速度・ヒステリシス → v_allow() / stop_latched_
//   §3.5      不変条件 L1〜L7              → test/test_obstacle_limiter_core.cpp
//
// 角度→LaserScan 添字の変換は th_safety/scan_geometry.hpp に委譲する
// （Python/C++ 等価性が確認済みの唯一の正本。自前で floor() を書き直さない）。
//
// 角速度の一般上限は w_max（常時）。d_floor を割っている間だけ w_align_max で
// さらに絞る（min(w_max, w_align_max)。docs/plan/detailed/DetailedDesign-open.md
// N-11 も参照）。scan がコーンを観測できていない方向（観測範囲外）は
// 「空き」ではなく L5 と同じ v_reverse キャップの対象にする（N-11）。
//
// このコアは「画面由来の上限」「モード由来の上限」を数値として受け取る
// 設計にしている（screen_limit_mps / mode_limit_mps）。names.md §4 の
// SCREEN_ZONE 表や attributes.yaml の speed_limit をどの画面／モードに
// 対応させるかという「テーブル参照」はロジック層の責務ではなく、呼び出し側
// （ROS ノード。別パケット）が解決してから渡す設計にした。理由と、これが
// 設計書に明記されていない自己判断であることは実装報告に記載する。
// ============================================================
#ifndef TH_SAFETY_OBSTACLE_LIMITER_CORE_HPP_
#define TH_SAFETY_OBSTACLE_LIMITER_CORE_HPP_

#include <cstddef>
#include <limits>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "th_safety/scan_geometry.hpp"

namespace th_safety {

// ── 出力の 5 状態（LimiterStatus.msg の action 文字列と 1:1） ──────────
enum class LimiterAction { PASS, CLAMP, STOP, ZERO_STALE, BLOCKED_UNCALIBRATED };

inline const char* limiter_action_to_string(LimiterAction a) {
  switch (a) {
    case LimiterAction::PASS: return "PASS";
    case LimiterAction::CLAMP: return "CLAMP";
    case LimiterAction::STOP: return "STOP";
    case LimiterAction::ZERO_STALE: return "ZERO_STALE";
    case LimiterAction::BLOCKED_UNCALIBRATED: return "BLOCKED_UNCALIBRATED";
  }
  return "STOP";  // 到達しない想定（防御的デフォルト）
}

// ── §3.2 の 2 値 ────────────────────────────────────────────
enum class SourceClass { AUTO, MANUAL };

// ── §3.3 の 3 値（SystemState.msg の zone フィールドと 1:1） ───────────
enum class Zone { IN, OUT, NA };

// ── 速度指令の素の構造体（geometry_msgs::Twist を持ち込まない） ────────
struct Twist2D {
  double linear_x = 0.0;
  double angular_z = 0.0;
};

// ── 「鮮度」を持つトピック値の共通表現 ──────────────────────────
// received == false は「一度も受信していない」（§3.4.2: stale と同じ扱いにする）。
template <typename T>
struct Stamped {
  bool received = false;
  double stamp_sec = 0.0;
  T value{};
};

// /scan のうち判定に要る最小限の情報。
struct ScanSnapshot {
  bool received = false;
  double stamp_sec = 0.0;
  ScanGeometryInfo geometry;   // angle_min / angle_increment / num_ranges
  std::vector<double> ranges;  // geometry.num_ranges と同じ長さを期待
};

// /system/state のうち判定に要るフィールドの写し（SystemState.msg の部分集合）。
struct SystemStateSnapshot {
  bool received = false;
  double stamp_sec = 0.0;
  std::string mode;
  bool jog_active = false;
  Zone zone = Zone::NA;
  bool auto_brake = false;
  // 測定機能の速度・加速度の上限（8-g P5c・DetailedDesign-measure.md §6.6）。
  // 0 は指定なし。ノードは最後に受けた値を保持する（古い /system/state でも
  // 下げた上限を勝手に外さない）。下げる方向にだけ効く（本システムの上限との min）。
  double measure_v_cap_mps = 0.0;
  double measure_w_cap_radps = 0.0;
  double measure_a_cap_mps2 = 0.0;
  double measure_alpha_cap_radps2 = 0.0;
};

// laser_link の姿勢（base_link 基準）。ノードが起動時に取った
// base_link<-laser_link の TF をそのまま渡す。画面に出す外形からの距離
// （A-17）を求めるためだけに使う。判定（v_allow・警告の条件）は laser_link
// 基準の距離のまま変えない（Spec-safety.md §2.1）。
struct LaserPose2D {
  double x_m = 0.0;
  double y_m = 0.0;
  double yaw_rad = 0.0;
};

// ── obstacle_limiter_core.hpp が呼び出し側に要求する入力 ──────────────
struct ObstacleLimiterInputs {
  double now_sec = 0.0;

  Stamped<Twist2D> muxed;     // /cmd_vel_muxed
  Stamped<Twist2D> manual;    // /cmd_vel_manual（値は使わず鮮度だけ見る。§3.2）
  ScanSnapshot scan;          // /scan
  SystemStateSnapshot state;  // /system/state
  Stamped<bool> estop;        // /safety/estop
  Stamped<bool> fault_lock;   // /safety/fault_lock
  LaserPose2D laser_pose;     // base_link<-laser_link（外形からの距離の計算にだけ使う）

  double screen_limit_mps = 0.0;  // 画面由来の上限（呼び出し側で解決済み。ヘッダ冒頭コメント参照）
  double mode_limit_mps = 0.0;    // モード由来の上限（同上）

  // 開発モードの項目 scan_stop が実効か（呼び出し側で /system/dev_mode の鮮度込みで
  // 解決済み。dev_mode_core.hpp）。真でも効くのは source_class == MANUAL のときと、
  // mode が OPCHECK（始業点検のモーター確認。/system/state が新鮮なとき）だけ。
  bool dev_ignore_scan_stop = false;

  // 開発モードの項目 auto_brake が実効か（同上。呼び出し側で鮮度込みで解決済み）。
  // 真のときだけ、AUTO でも /system/state.auto_brake=false に従う（減速しない。
  // 接近警告は出す）。NA ゾーン（点検・校正）と /system/state 途絶では効かない。
  bool dev_auto_brake_off = false;
};

// ── 静的パラメータ（registry.yaml 由来。起動時に一度だけ決まる） ───────
struct ObstacleLimiterParams {
  double obstacle_floor_distance_m = 0.0;  // d_floor
  double hysteresis_band_m = 0.0;
  double brake_accel_mps2 = 0.0;
  double obstacle_cone_half_width_rad = 0.0;
  // WS-9P (2026-09-04): 障害物とみなすのに必要な点数。円錐内の min_points 番目に
  // 小さい距離を「最近傍」とする。1 だと従来どおり最小値そのもの＝ノイズ 1 点で
  // 止まる（VISION.md §2 の 2026-09-04 の項）。
  std::size_t obstacle_min_points = 1;
  double obstacle_cone_half_width_reverse_rad = 0.0;
  double v_reverse = 0.0;
  double w_max = 0.0;        // 角速度の一般上限（常に効く）
  double w_align_max = 0.0;  // d_floor 割れの間だけ追加で効く（min(w_max, w_align_max)）

  double manual_joy_timeout_sec = 0.0;
  double state_stale_sec = 0.0;
  double muxed_stale_sec = 0.0;
  double scan_stale_sec = 0.0;
  double lock_stale_sec = 0.0;

  // 通常時ランプ（DetailedDesign-safety.md §7.1、2026-09-11 追加）。
  // /cmd_vel_muxed の生値にだけ効く。0 以下は無制限（従来動作。既存テストとの
  // 後方互換のための既定値）。障害物ブレーキ・estop・fault_lock・stale は
  // このランプを経由しない（tier 0〜2 の早期 return はランプ計算より前）。
  double normal_accel_mps2 = 0.0;
  double normal_jerk_mps3 = 0.0;
  double normal_angular_accel_rps2 = 0.0;

  // 機体の外形（registry.yaml の body_length_m / body_width_m。base_link を
  // 中心とする長方形とみなす）。画面に出す「機体から何 m」の計算だけに使う
  // （判定の距離は laser_link 基準のまま。Spec-safety.md §2.1・A-17）。
  // 0.0 のまま（生成 yaml 未配線）なら外形を引かない＝従来の LiDAR 中心からの距離。
  double body_length_m = 0.0;
  double body_width_m = 0.0;

  bool blind_calibrated = true;
  // [(a0_deg, a1_deg), ...]。lidar_filter / scan_geometry と同じ規約
  // （laser_link 基準・反時計回り正。度で持ち、使う直前にラジアンへ変換する）。
  std::vector<std::pair<double, double>> blind_angle_ranges_deg;
  // 死角として除く距離の上限（LiDAR の中心から。Spec-safety.md §2.3.1・#30）。
  // 死角の向きでも、これより遠い点は本物の検出として使う（lidar_filter と同じ
  // 境界。r <= blind_max_range_m を除く）。0 以下なら距離で限らず角度内を
  // 全部除く（従来どおり。既存試験の既定値）。ノードは registry の
  // blind_max_range_m（0.7）を入れる。
  double blind_max_range_m = 0.0;
};

// ── 出力 ────────────────────────────────────────────────────
struct ObstacleLimiterOutput {
  LimiterAction action = LimiterAction::PASS;
  Twist2D out;
  double nearest_obstacle_m = 0.0;  // 不明（scan stale 等）なら -1.0、空き確認済みなら +infinity
  SourceClass source_class = SourceClass::AUTO;
  double applied_limit_mps = 0.0;   // 障害物クランプ「前」の速度上限（screen/mode/reverse/blind の合成）
  // 1b-15 SG-B10 / 2026-11-12: 自動ブレーキが OFF の手動系で、ON なら障害物で
  // 減速が始まる距離に入っている（速度は落とさない。画面の接近警告の元信号）。
  // 機体が止まっているとき（指令がほぼ 0）は、進む向きではなく死角を除く
  // 周囲すべてで最も近い障害物を見る（Spec-safety.md §2.1）。ON のとき・AUTO・
  // /system/state 途絶・scan 途絶・未観測では常に false。
  bool approach_warning = false;
  // 接近警告の元になった障害物までの距離。動いているときは進む向き、
  // 止まっているときは死角を除く周囲の最近傍（画面は nearest_obstacle_m では
  // なくこちらを出す。止まっているときの nearest_obstacle_m は進む向きのまま）。
  double approach_distance_m = std::numeric_limits<double>::infinity();
  // 画面に出す障害物までの距離（m）。機体の外形（base_link を中心とする
  // body_length_m × body_width_m の長方形の一番近い面）から測る（A-17）。
  // approach_distance_m と同じ点の集まりのうち、外形からの距離が最小のもの。
  // 障害物が無い／scan を観測できていないときは +infinity。
  double approach_clearance_m = std::numeric_limits<double>::infinity();
  // 機体の指令がほぼ 0 でない（＝動いている）。スピーカーの接近警告音は
  // この間だけ鳴らす（LimiterStatus.approach_warning_moving）（止まっているときの警告は画面だけ。Spec-safety.md §11）。
  bool moving = true;
  // 障害物が理由で速度が落ちている（出力が障害物の上限に張り付いている）。
  // 出力・action には影響しない読み取り専用の欄（#50）。早期 return の経路では常に false。
  bool slowing = false;
};

// ── 純粋関数群（テストから直接呼べるように公開する） ────────────────

// §3.2。AUTO/MANUAL の分類。鮮度だけで決めない（L7: 迷ったら AUTO）。
SourceClass compute_source_class(const ObstacleLimiterInputs& in, const ObstacleLimiterParams& p);

// §3.3 の 4 行そのもの。AUTO は常に true（無効化不可・L7）。
// MANUAL の IN/OUT は auto_brake で決まる（既定値が違うだけで式は同じ。§3.3 注記）。
// dev_auto_brake_off（開発モードの項目 auto_brake。Spec-safety.md §10）が真のときだけ、
// AUTO も auto_brake に従う（NA は除く）。既定は偽＝無効化不可のまま。
bool policy_stops(SourceClass source_class, Zone zone, bool auto_brake,
                  bool dev_auto_brake_off = false);

// §3.4.3。braking_distance の逆関数（mapless_target_speed() と同型）。
// ヒステリシスは含まない（ObstacleLimiterCore::update() が別途適用する）。
double v_allow(double nearest_m, double obstacle_floor_distance_m, double brake_accel_mps2);

// |val| を [0, max_abs] にクランプする。符号は保存する（L1・L4 の実装基盤）。
double clamp_toward_zero(double val, double max_abs);

// 点 (px_m, py_m)（base_link 基準）から、base_link の原点を中心とする
// body_length_m × body_width_m の長方形までの最短距離（m）。長方形の中なら 0。
// 画面に出す「機体から何 m」専用の純関数（A-17）。
double point_to_body_clearance(double px_m, double py_m,
                               double body_length_m, double body_width_m);

// value を target に向かって最大 max_abs_rate*dt だけ動かす（符号は問わない、
// 減速方向にも同じ式でよい。main.cpp の rampToward() と同型）。
// max_abs_rate <= 0.0 は「無制限」（target へ即座に到達。既存動作との後方互換）。
// dt が有限でない（無限大・NaN）場合も無制限として扱う（起動直後などランプの
// 起点が定まっていない1回目の呼び出し用）。
double ramp_toward(double value, double target, double max_abs_rate, double dt);

// Jerk- and acceleration-limited velocity step. accel is signed in world-forward
// coordinates and is updated in place. A zero jerk selects the legacy linear ramp.
double scurve_toward(double value, double target, double* accel,
                     double max_abs_accel, double max_abs_jerk, double dt);

// L5。direction_rad ± half_width_rad の扇が blind_angle_ranges_deg のいずれかと
// 重なっているか（角度だけの幾何判定。実スキャンは見ない）。
bool blind_direction_overlap(double direction_rad, double half_width_rad,
                              const std::vector<std::pair<double, double>>& blind_angle_ranges_deg);

// §3.4.3 判定コーン。observe_cone() の戻り値。
//
// covered == false は「scan の角度範囲がコーンの一部または全部をカバーして
// いない」（scan_geometry 規約⑤で境界が std::nullopt になる場合）。これは
// 「空きを確認した」のとは意味が違う。§3.4.2 が /scan の stale について
// 明記する「古いスキャンで空きと判定しない」と同じ理屈をコーン単位に適用し、
// 未観測を空き（+infinity）として扱わない（N-11）。covered == false のとき
// nearest_m は意味を持たない（呼び出し側は使わないこと）。
//
// covered == true で有限レンジが 1 つも無ければ nearest_m は +infinity
// （実際に観測して「空き」と確認できた場合）。
struct ConeObservation {
  bool covered = false;
  double nearest_m = std::numeric_limits<double>::infinity();
  // 同じ点の集まりのうち、機体の外形から最も近いものまでの距離（m）。
  // 外形が 0（未配線）なら laser_link 中心からの距離と同じ。A-17。
  double clearance_m = std::numeric_limits<double>::infinity();
};

// direction_rad ± half_width_rad 内にある有限レンジの最小値を求める。
// min_points: 障害物とみなすのに必要な点数（WS-9P）。円錐内の min_points 番目に
// 小さい距離を返す。有効点がそれに満たないときは最小値へ退避する（LiDAR 異常時に
// 「空き」へ倒さないため）。既定 1 は従来どおりの「最小値そのもの」。
ConeObservation observe_cone(const ScanSnapshot& scan, double direction_rad,
                             double half_width_rad, std::size_t min_points = 1,
                             const LaserPose2D& laser_pose = LaserPose2D{},
                             double body_length_m = 0.0, double body_width_m = 0.0);

// ── ヒステリシス・角度判定を含む本体（状態を持つのでクラス） ───────────
class ObstacleLimiterCore {
 public:
  ObstacleLimiterOutput update(const ObstacleLimiterInputs& in, const ObstacleLimiterParams& p);

  // テスト・再起動用。通常時ランプの起点（prev_ramped_*）も含めて全状態を
  // 初期値へ戻す（DetailedDesign-safety.md §7.1）。
  void reset() {
    stop_latched_ = false;
    prev_ramped_linear_ = 0.0;
    prev_linear_accel_ = 0.0;
    prev_ramped_angular_ = 0.0;
    prev_now_sec_ = 0.0;
    prev_now_valid_ = false;
  }
  bool stop_latched() const { return stop_latched_; }

 private:
  bool stop_latched_ = false;

  // 通常時ランプの状態（DetailedDesign-safety.md §7.1）。ランプの起点は
  // 「クランプ前の値」ではなく「実際に出力した値」で更新する——クランプ前の
  // 値で更新すると、障害物接近でいったん絞られた直後に障害物が去った瞬間、
  // 出力が急にジャンプしてしまうため（update() 内のコメント参照）。
  double prev_ramped_linear_ = 0.0;
  double prev_linear_accel_ = 0.0;
  double prev_ramped_angular_ = 0.0;
  double prev_now_sec_ = 0.0;
  bool prev_now_valid_ = false;  // false の間は dt 無制限（ランプなし。初回呼び出し用）
};

}  // namespace th_safety

#endif  // TH_SAFETY_OBSTACLE_LIMITER_CORE_HPP_
