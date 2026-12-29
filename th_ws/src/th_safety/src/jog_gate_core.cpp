// ============================================================
// jog_gate_core.cpp — jog_gate_core.hpp の実装
// ============================================================
#include "th_safety/jog_gate_core.hpp"

#include <yaml-cpp/yaml.h>

#include <cmath>
#include <fstream>
#include <stdexcept>
#include <utility>

namespace th_safety {

JogLevel jog_level_from_string(const std::string& v) {
  if (v == "is_drive") return JogLevel::IS_DRIVE;
  if (v == "allowed") return JogLevel::ALLOWED;
  // "denied" を含め、不明・空・未定義の値は DENIED（安全側）。
  return JogLevel::DENIED;
}

JogLevel Attributes::jog_for(const std::string& mode) const {
  const auto it = jog.find(mode);
  if (it == jog.end()) {
    // 写像に無い未知のモードは DENIED（安全側。§4.3 の沈黙方針と一致）。
    return JogLevel::DENIED;
  }
  return it->second;
}

bool jog_passes(const JogGateStateView& st, const Attributes& attrs,
                const JogGateParams& p) {
  // 条件1: /system/state が新鮮か（未受信は不通過。§3.4.2）
  if (!st.received || st.state_age_sec > p.state_stale_sec) {
    return false;
  }
  // 条件2: attributes[mode].jog != "denied"（is_drive も通す）
  if (attrs.jog_for(st.mode) == JogLevel::DENIED) {
    return false;
  }
  // 条件3: 除外表（SUMMON / WAIT_CLEAR。F-28）
  if (st.mode == "SUMMON" && st.state == "WAIT_CLEAR") {
    return false;
  }
  // 除外: 教示（手動）の記録の用意中（D162・SM-3.1.2-012）。用意の前に機体が
  // 動くと経路に残らない区間ができる（obstacle_limiter の速度上限「停止」は
  // 旋回を止めないので、ここで指令そのものを通さない）。
  if (st.record_preparing) {
    return false;
  }
  // 除外表（TEACH_* の保存待ち・保存済み・終了確認待ち。#45）:
  // 状態機械は ui.jog.hold を拒否するが、速度指令は /cmd_vel_manual_raw から
  // 直接ここへ来るため、機体側でも塞ぐ。塞ぐときは従来どおり沈黙する（J-1）。
  // ほかのモードの同名の状態（REPLAY/SAVED・PREP/SAVED 等）は塞がない。
  if ((st.mode == "TEACH_FOLLOW" || st.mode == "TEACH_MANUAL") &&
      (st.state == "FINISH" || st.state == "SAVING" ||
       st.state == "SAVING_EXIT" || st.state == "SAVED")) {
    return false;
  }
  return true;
}

// attributes.yaml を読み、jog 列だけを写像にする（J-4: th_state と同じファイル）。
// 各モード・エントリの jog 値が無い・読めない場合は DENIED（安全側）。
Attributes load_attributes_jog(const std::string& yaml_path) {
  YAML::Node root = YAML::LoadFile(yaml_path);

  if (!root.IsMap()) {
    throw std::runtime_error("attributes.yaml はマップでなければならない: " + yaml_path);
  }

  Attributes out;
  for (const auto& kv : root) {
    const std::string mode = kv.first.as<std::string>();
    const YAML::Node entry = kv.second;
    if (!entry.IsMap() || !entry["jog"]) {
      // jog 列が無いモードは DENIED（安全側）。
      out.jog.emplace(mode, JogLevel::DENIED);
      continue;
    }
    out.jog.emplace(mode, jog_level_from_string(entry["jog"].as<std::string>()));
  }
  return out;
}

// load_attributes_jog() のうち「yaml ファイルが無い」場合に安全側（空）で
// 継続する緩和版。jog_gate ノードでは一切使わず（起動失敗させる）、テスト
// の入口としてだけ用意する。空 = 全モード DENIED = 常に沈黙（安全側）。
Attributes load_attributes_jog_lenient(const std::string& yaml_path) {
  try {
    return load_attributes_jog(yaml_path);
  } catch (const std::exception&) {
    return Attributes{};
  }
}

namespace {

// -1〜1 に丸める（範囲外の比率を受けても上限を超えさせない。W-07）。
// 非有限（NaN・±inf）は 0 に倒す（安全側）。±inf を ±1 に丸める手もあるが、
// inf は「壊れた入力」の兆候であり上限いっぱいで走らせるより止める側に倒す。
// NaN は > も < も偽になるため明示的に弾く（素通しにしない）。
double clamp_ratio(double r) {
  if (!std::isfinite(r)) return 0.0;
  if (r > 1.0) return 1.0;
  if (r < -1.0) return -1.0;
  return r;
}

}  // namespace

JogCmd jog_apply_limits(const JogRatio& r, const JogSpeedLimits& lim) {
  JogCmd out;
  out.vx = clamp_ratio(r.vx_ratio) * lim.v_jog_max;
  out.wz = clamp_ratio(r.wz_ratio) * lim.w_jog_max;
  return out;
}

}  // namespace th_safety
