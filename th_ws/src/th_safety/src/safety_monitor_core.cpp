// ============================================================
// safety_monitor_core.cpp — safety_monitor_core.hpp の実装
// ============================================================
#include "th_safety/safety_monitor_core.hpp"

#include <algorithm>
#include <cmath>

namespace th_safety {

Severity classify_severity(const std::string& fault_type) {
  static const std::set<std::string> kCritical = {
      "LIMITER_DEAD",
      "MUX_DEAD",
      "DRIVE_RUNAWAY",
      "STATE_INCONSISTENT",
      "LOCALIZATION_LOST",
      "ESTOP_BYPASS_ACTIVE",
      "CONTROLLER_CONFLICT",
  };
  return kCritical.count(fault_type) != 0 ? Severity::CRITICAL : Severity::RECOVERABLE;
}

bool compute_fault_lock(bool lidar_lost_active, bool esp32_disconnected_active,
                         bool any_critical_fault_active) {
  return lidar_lost_active || esp32_disconnected_active || any_critical_fault_active;
}

bool detect_mux_dead(bool muxed_stale, bool muxed_last_nonzero, bool cmd_stale,
                      bool cmd_last_nonzero) {
  const bool muxed_flowing_nonzero = !muxed_stale && muxed_last_nonzero;
  const bool cmd_flowing_nonzero = !cmd_stale && cmd_last_nonzero;

  // muxed が流れている（非ゼロ）のに cmd が途絶
  const bool case_a = muxed_flowing_nonzero && cmd_stale;
  // muxed が途絶しているのに cmd が非ゼロのまま出続けている
  const bool case_b = muxed_stale && cmd_flowing_nonzero;

  return case_a || case_b;
}

bool is_runaway_condition(double cmd_speed_abs, double feedback_speed_abs, double runaway_ratio,
                           double runaway_zero_threshold) {
  if (cmd_speed_abs <= runaway_zero_threshold) {
    // 停止指令中: 実測が閾値を超えて動いていたら乖離（最優先ケース）
    return feedback_speed_abs > runaway_zero_threshold;
  }
  // 走行中: 比の乖離判定（加減速中の一時的な乖離は HoldTimer が吸収する）
  const double lo = cmd_speed_abs / runaway_ratio;
  const double hi = cmd_speed_abs * runaway_ratio;
  return feedback_speed_abs < lo || feedback_speed_abs > hi;
}

bool is_runaway_feedback_fresh(bool ever_received, double age_sec, double stale_sec) {
  if (!ever_received) {
    return false;
  }
  // ちょうどは新鮮（Spec-safety.md §3.5.3「〜以内」）。
  return age_sec <= stale_sec;
}

std::optional<bool> update_runaway_with_freshness(bool fresh, bool condition_active,
                                                   HoldTimer& hold, double dt_sec) {
  if (!fresh) {
    // 凍結: 保持時間を進めも戻しもしない。呼び出し側はフォルト状態も変えない
    // （Spec-safety.md §3.5.3。戻すと断続的な途切れで暴走を見逃す）。
    return std::nullopt;
  }
  return hold.update(condition_active, dt_sec);
}

bool detect_state_inconsistent(bool state_stale, const std::string& mode, const std::string& state,
                                const std::map<std::string, std::set<std::string>>& mode_states) {
  if (state_stale) {
    return true;
  }
  auto it = mode_states.find(mode);
  if (it == mode_states.end()) {
    return true;  // 未知のモード
  }
  return it->second.find(state) == it->second.end();  // モードに存在しない状態
}

const std::map<std::string, std::set<std::string>>& default_mode_states() {
  // DetailedDesign-names.md §3 の写し。th_state/th_state/state_core.py の
  // MODE_STATES と同期させること（同期がずれても検出漏れになるだけで
  // 誤検知の方向にはならないよう、両者は独立に §3 の表から書き起こしてある）。
  static const std::map<std::string, std::set<std::string>> kModeStates = {
      {"INIT", {"CHECK"}},
      {"IDLE", {"NONE"}},
      {"ESTOP", {"NONE"}},
      {"CARRY", {"NONE"}},
      {"FOLLOW", {"SELECT", "CONFIRM", "RUN", "PAUSE"}},
      {"MANUAL", {"RUN", "PAUSE"}},
      {"TEACH_FOLLOW", {"ROUTE_SEL", "CONFIRM", "REC", "PAUSE", "CONFIRM_PAUSE", "FINISH", "SAVING", "SAVING_EXIT", "SAVED"}},
      {"TEACH_MANUAL", {"ROUTE_SEL", "REC", "PAUSE", "FINISH", "SAVING", "SAVING_EXIT", "SAVED"}},
      {"REPLAY", {"ROUTE_SEL", "LOCALIZE", "READY", "RUN", "PAUSE", "SAVED"}},
      {"PREP", {"MAPPING", "REGISTER", "RETURN", "EDIT", "SAVED", "PAUSE"}},  // PAUSE は RETURN 中だけ（Spec-modes.md §3.0-② 追記・1b-1 SG-A7）
      {"PANEL_NAV", {"NAV", "BLOCKED", "PAUSE", "ALIGN"}},
      {"AT_PANEL", {"IDLE_P", "WORKING", "ADJUST", "PAUSE"}},
      {"SUMMON", {"POINT", "WAIT_CLEAR", "NAV", "BLOCKED", "PAUSE", "ALIGN"}},
      {"HOME_NAV", {"NAV", "BLOCKED", "PAUSE"}},
      // Spec-modes.md §2.3（2026-09-08 追加）。待機場所での待機。これが抜けていると
      // AT_HOME に入った瞬間 STATE_INCONSISTENT(CRITICAL) → ESTOP になる（実機で発生）。
      // 2026-12-07（F-66）: 停止命令の WORKING・ADJUST を足した（抜けていると
      // 停止命令に入った瞬間 STATE_INCONSISTENT(CRITICAL) → ESTOP になる）。
      {"AT_HOME", {"IDLE_H", "WORKING", "ADJUST", "PAUSE"}},
      {"OPCHECK", {"LIST", "RUNNING_CHECK", "REPAIR"}},
      {"CALIB", {"LIST", "S1", "S2", "S3", "S4"}},
      // 8-g P5a/P5b（2026-11-23。状態は入口ができるパケットで足す。P5a は WAIT・PAUSE、
      // P5b で NAV・ALIGN・BLOCKED）。
      // これが抜けていると AUTO_MEASURE に入った瞬間 STATE_INCONSISTENT(CRITICAL) →
      // ESTOP になる（2026-09-08 の AT_HOME と同じ事故。test_mode_states_sync が縛る）。
      {"AUTO_MEASURE", {"WAIT", "PAUSE", "NAV", "ALIGN", "BLOCKED", "ADJUST"}},
      // 旧 FSM（th_mode_manager）は "NONE" を状態として使わないモード名の
      // 集合が異なる。旧 FSM 由来の SystemState が来ることは無い想定だが、
      // 空文字状態のモードも起動直後は存在しうるため INIT だけは明示している。
  };
  return kModeStates;
}

ClearEstopUiDecision decide_clear_estop_ui(bool estop_hw, bool has_critical_fault) {
  if (estop_hw) {
    return {false, "estop_hw が押されたままのため拒否した"};
  }
  if (has_critical_fault) {
    return {false, "重大フォルトが発生中のため拒否した"};
  }
  return {true, "UI 非常停止ラッチを解除した"};
}

bool is_target_enabled(const std::string& target, const std::vector<std::string>& enabled_targets) {
  return std::find(enabled_targets.begin(), enabled_targets.end(), target) != enabled_targets.end();
}

const std::vector<std::string>& controller_node_names() {
  // th_bringup/launch/single_controller_guard.py の CONTROL_NODE_NAMES と同期。
  static const std::vector<std::string> kNames = {
      "obstacle_limiter", "safety_monitor", "state_manager", "esp32_bridge"};
  return kNames;
}

bool detect_controller_conflict(int cmd_vel_publisher_count, int max_same_name_count) {
  return cmd_vel_publisher_count >= 2 || max_same_name_count >= 2;
}

}  // namespace th_safety
