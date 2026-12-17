// ============================================================
// obstacle_limiter — 最終段の速度リミッタノード (C++)
//
// DetailedDesign-wp2.md `WP-SAFE-03`。判定ロジックは
// th_safety/obstacle_limiter_core.hpp（ROS2 非依存）に置き、このファイルは
// ROS2 との配線（sub/pub/timer）と、ROS の世界からコアの入力型への変換
// だけを行う（CLAUDE.md「追従ロジックの二層構造」と同じ思想。
// safety_monitor.cpp と同じ書き方）。
//
// このパケットの範囲は本ノードのみ。launch 配線・twist_mux.yaml の改名・
// REGISTRY_NODES への登録は別パケット（obstacle_limiter が動く前に配線を
// 変えると /cmd_vel を誰も出さなくなり起動不能になるため）。したがって
// 現時点では registry.yaml 由来の生成 yaml（th_ws/data/generated/
// obstacle_limiter.yaml）が存在しない。ここで declare_parameter に与える
// 既定値は、それが配線されるまでの安全側フォールバック
// （速度上限系はすべて 0.0 = 動かない）であり、実運用値ではない。
//
// トピック・QoS（DetailedDesign-wp2.md WP-SAFE-03 §3.1）:
//   sub /cmd_vel_muxed   (Twist)        reliable, depth 1
//   sub /scan            (LaserScan)    SensorDataQoS（生。/scan_filtered ではない）
//   sub /system/state    (SystemState)  reliable + transient_local, depth 1
//   sub /cmd_vel_manual  (Twist)        reliable, depth 1（値は使わず鮮度だけ見る）
//   sub /safety/estop    (Bool)         reliable
//   sub /safety/fault_lock (Bool)       reliable
//   sub /system/dev_mode (String/JSON)  reliable + transient_local, depth 1
//                                       （開発モードの項目 scan_stop・auto_brake だけを見る。dev_mode_core.hpp）
//   pub /cmd_vel               (Twist)         reliable, depth 1 — 20Hz固定・沈黙禁止
//   pub /safety/limiter_status (LimiterStatus) best_effort, depth 1 — 20Hz（heartbeat兼用）
//
// TF（DetailedDesign-names.md §1.2・wp2.md §3.4）: base_link<-laser_link の
// 固定変換を起動時に 1 度だけ取得して保持する（20Hz では TF を引かない）。
// 取得に失敗したら起動を失敗させる（wp2.md §3.4 が明記。素通しで動かさない）。
// ============================================================
#include <algorithm>
#include <cstdint>
#include <cstddef>

#include <rclcpp/rclcpp.hpp>
#include <std_msgs/msg/bool.hpp>
#include <std_msgs/msg/string.hpp>
#include <sensor_msgs/msg/laser_scan.hpp>
#include <geometry_msgs/msg/twist.hpp>
#include <geometry_msgs/msg/transform_stamped.hpp>

#include <rcl_interfaces/msg/parameter_descriptor.hpp>
#include <rcl_interfaces/msg/parameter_type.hpp>

#include <th_system_msgs/msg/system_state.hpp>
#include <th_system_msgs/msg/limiter_status.hpp>

#include "th_safety/dev_mode_core.hpp"

#include <tf2/exceptions.h>
#include <tf2/time.h>
#include <tf2/utils.h>
#include <tf2_geometry_msgs/tf2_geometry_msgs.hpp>
#include <tf2_ros/buffer.h>
#include <tf2_ros/transform_listener.h>

#include "th_safety/obstacle_limiter_core.hpp"
#include "th_safety/obstacle_limiter_params.hpp"

#include <chrono>
#include <cmath>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

using namespace std::chrono_literals;

namespace {

// SystemState.zone ("IN"/"OUT"/"NA") → Zone。未知の値・空文字は NA に倒す
// （§3.3: NA は常に停止側の政策なので、値が読めない場合の安全側と一致する）。
th_safety::Zone zoneFromString(const std::string& z) {
  if (z == "IN") return th_safety::Zone::IN;
  if (z == "OUT") return th_safety::Zone::OUT;
  return th_safety::Zone::NA;
}

const char* sourceClassToString(th_safety::SourceClass c) {
  return c == th_safety::SourceClass::MANUAL ? "MANUAL" : "AUTO";
}

}  // namespace

class ObstacleLimiter : public rclcpp::Node {
public:
    ObstacleLimiter() : Node("obstacle_limiter") {
        // ── パラメータ（DetailedDesign-wp2.md WP-SAFE-03 §3.3） ───────────
        // 速度上限・距離系は registry.yaml では derived/measured（value: null
        // または実測値）。生成 yaml が未配線の間は安全側（0.0 = 動かない）を
        // 既定にする。given 値（registry.yaml に固定値がある行）はその値を
        // 既定にしておく（配線後に上書きされるので実害は無い）。
        declare_parameter("obstacle_floor_distance_m", 0.0);
        declare_parameter("hysteresis_band_m", 0.0);
        declare_parameter("brake_accel_mps2", 1.18);  // registry.yaml 実測値（WP-MEAS-01）
        declare_parameter("obstacle_cone_half_width_rad", 0.5);
        // WS-9P: 障害物とみなすのに必要な点数（ノイズ 1 点で止まらないように）。
        declare_parameter("obstacle_min_points", 3);
        declare_parameter("obstacle_cone_half_width_reverse_rad", 0.6);
        declare_parameter("w_max", 0.6);
        declare_parameter("w_align_max", 0.45);
        // 通常時ランプ（DetailedDesign-safety.md §7.1、2026-09-11 追加）。
        // 0.0 = 無制限（従来動作。生成 yaml が未配線の間の安全側フォールバック）。
        declare_parameter("normal_accel_mps2", 0.0);
        declare_parameter("normal_jerk_mps3", 0.0);
        declare_parameter("normal_angular_accel_rps2", 0.0);

        declare_parameter("manual_joy_timeout", 1.0);  // 単位: 秒（registry.yaml のパラメータ名のまま）
        declare_parameter("state_stale_ms", 1500);
        declare_parameter("muxed_stale_ms", 200);
        declare_parameter("scan_stale_ms", 300);
        declare_parameter("lock_stale_ms", 500);

        // 機体の外形（registry.yaml の body_length_m / body_width_m）。画面に出す
        // 「機体から何 m」の計算だけに使う（判定の距離は変えない。A-17・
        // Spec-safety.md §2.1）。生成 yaml が未配線なら 0.0 のままで、外形を
        // 引かない（従来の LiDAR 中心からの距離）。
        declare_parameter("body_length_m", 0.0);
        declare_parameter("body_width_m", 0.0);

        declare_parameter("blind_calibrated", true);
        // blind_angle_ranges: 空配列の**扱いは 2026-08-27 に訂正した**。
        //
        // 当初（b8d8e98）は「rclcpp が空の DOUBLE_ARRAY から型推論できない」
        // ことが原因と考え、ParameterDescriptor で型を明示すれば直ると判断した。
        // これは誤りだった。Docker 実起動で ParameterDescriptor を付けた後も
        // 同じ「parameter_value_from failed for parameter 'blind_angle_ranges':
        // No parameter value set」で起動失敗することを実測で確認した。
        // 本当の原因は **ROS2 Humble の rcl_yaml_param_parser が空配列の
        // parameter override をそもそも解決できない**ことで、
        // declare_parameter 側の型推論の問題ではない（素の
        // tf2_ros::static_transform_publisher に空配列 1 個だけの params
        // ファイルを渡しても同じ例外で落ちることを実測で確認済み。
        // ParameterDescriptor の有無は無関係）。
        //
        // **本当の対処は生成側**（th_bringup/launch/params_generation.py）
        // にある: sanitize_node_params() が空配列のキーを丸ごと落とし、
        // かつて存在した reshape_blind_angles()（空配列を明示的に書き戻す
        // 処理）は撤去した。したがって生成 yaml に blind_angle_ranges が
        // 載るのは実際に値がある（死角がある）ときだけで、ここの override
        // が空配列になることはもう無い。
        //
        // ここでの ParameterDescriptor は**主たる対処ではなく多層防御**として
        // 残す——将来、生成経路以外（手動の --params-file 上書き等）から
        // このパラメータへ空配列 override が渡る事態が万一起きても、型が
        // 明示されていれば少なくとも `declare_parameter` の意図は読み取れる
        // （それでも override が空配列である限り起動失敗は避けられないことに
        // 変わりはない。空配列を override として渡さないことが唯一の正しい
        // 対処）。既定値は空配列（＝死角マスクなし）。マスクしすぎて障害物が
        // 見えなくなるより、マスクせず広く見える方が安全側。
        rcl_interfaces::msg::ParameterDescriptor blind_angle_ranges_desc;
        blind_angle_ranges_desc.type = rclcpp::ParameterType::PARAMETER_DOUBLE_ARRAY;
        declare_parameter("blind_angle_ranges", std::vector<double>{}, blind_angle_ranges_desc);
        // 実行中更新（校正 BLIND）の上限。registry の blind_max_*（2026-10-01）。
        // 生成 yaml が無い環境でも既定値が同じなので上限なしにはならない。
        declare_parameter("blind_max_sector_deg", 30.0);
        declare_parameter("blind_max_total_deg", 90.0);
        declare_parameter("blind_max_sectors", 8);
        // 死角として除く距離の上限（LiDAR の中心から。Spec-safety.md §2.3.1・#30）。
        // 0 以下なら距離で限らず角度内を全部除く（従来どおり）。
        declare_parameter("blind_max_range_m", 0.7);

        // 速度上限の名前→数値表（§3.3.1・「確認済みの事実①」）。
        // v_reverse は ObstacleLimiterParams::v_reverse と表の両方に使う
        // （コアが後退時のキャップに使う値と、AT_PANEL 等が名前で指す値は
        // 同じ registry.yaml の v_reverse なので、パラメータの実体は 1 つ）。
        declare_parameter("v_max", 0.0);
        // WAIVER(demo): W-18 — registry の v_slow は venue_clearance_m（placeholder）から
        // 逆算する derived 値。null なので生成 yaml に出ず、既定 0.0 のままだと
        // 場内モード（PREP / PANEL_NAV / SUMMON / HOME_NAV）の前後移動が丸ごと
        // ゼロにクランプされる（角速度は w_max で別に効くので「超信地旋回だけできる」
        // という症状になる。2026-09-08 実機で発覚）。W-05 の v_reverse と同じ扱いで、
        // 場内低速相当の値を C++ 側の宣言既定値に置く。生成 yaml に出れば上書きされる。
        declare_parameter("v_slow", 0.30);
        // WAIVER(demo): W-05 — 本来 registry の v_reverse は venue_clearance_m
        // (試験場内の見通し。placeholder) から逆算する derived 値。derived だと null →
        // 生成 yaml に出ず → 既定 0.0 で「後退がゼロにクランプされ後退不可」
        // (実機で発覚)。デモの間だけ既定を 0.25 m/s (場内低速相当) にする。
        // 生成 yaml に v_reverse が入れば (venue_clearance_m 実測後) 上書きされる。
        // 注記(2026-09-09): 上部構造搭載で blind_angle_ranges は非空・4 セクタに
        // なった（四隅の支柱。laser 中心から約 0.33m）。ただし 4 セクタは前方
        // コーン(±28.6°)・後方コーン(±34.4°)の外なので L5 の v_reverse キャップは
        // 前後移動には発火しない。blind_clearance_m の実測値も約 0.33m だが、
        // registry へ入れるかは別途判断（v_reverse が derived 実値になる）。
        declare_parameter("v_reverse", 0.25);
        // WAIVER(demo): W-18 — 同上。v_jog_panel は panel_clearance_m（placeholder）から
        // 逆算する derived 値。AT_PANEL / AT_HOME のジョグはこの上限で走るので、
        // 0.0 のままだと「盤前・待機場所で前後に動かせない」になる。
        // A5 の順序（v_jog_panel <= v_reverse <= v_slow <= v_max）を満たす値にする。
        declare_parameter("v_jog_panel", 0.10);
        // v_check / v_calib: 2026-08-27 に registry.yaml の consumers へ
        // obstacle_limiter を追加した（SystemState.speed_limit が "v_check" /
        // "v_calib" を運びうる。attributes.yaml の OPCHECK / CALIB の
        // speed_limit がそれぞれこの名前を指すため、resolve_speed_limit_name()
        // が解決するには表に載っている必要がある）。これで生成 yaml
        // （th_ws/data/generated/obstacle_limiter.yaml）に値が載るようになった。
        // 数値の実体は registry.yaml の責務なので、ここでは他の v_* と同じく
        // 既定値を安全側（0.0 = 停止）にするだけにする（実運用値をコードに
        // 手で書き写さない。書き写すと registry を変えても追従しない——
        // auto_brake が names.md / zones.py / state_manager.py の3箇所で
        // 食い違った N-14 と同じ失敗パターンになる）。
        declare_parameter("v_check", 0.0);
        declare_parameter("v_calib", 0.0);

        params_.obstacle_floor_distance_m = get_parameter("obstacle_floor_distance_m").as_double();
        params_.hysteresis_band_m = get_parameter("hysteresis_band_m").as_double();
        params_.brake_accel_mps2 = get_parameter("brake_accel_mps2").as_double();
        params_.obstacle_cone_half_width_rad = get_parameter("obstacle_cone_half_width_rad").as_double();
        params_.obstacle_min_points = static_cast<std::size_t>(
            std::max<int64_t>(1, get_parameter("obstacle_min_points").as_int()));
        params_.obstacle_cone_half_width_reverse_rad =
            get_parameter("obstacle_cone_half_width_reverse_rad").as_double();
        params_.v_reverse = get_parameter("v_reverse").as_double();
        params_.w_max = get_parameter("w_max").as_double();
        params_.w_align_max = get_parameter("w_align_max").as_double();
        params_.normal_accel_mps2 = get_parameter("normal_accel_mps2").as_double();
        params_.normal_jerk_mps3 = get_parameter("normal_jerk_mps3").as_double();
        params_.normal_angular_accel_rps2 = get_parameter("normal_angular_accel_rps2").as_double();
        params_.manual_joy_timeout_sec = get_parameter("manual_joy_timeout").as_double();
        params_.state_stale_sec = get_parameter("state_stale_ms").as_int() / 1000.0;
        params_.muxed_stale_sec = get_parameter("muxed_stale_ms").as_int() / 1000.0;
        params_.scan_stale_sec  = get_parameter("scan_stale_ms").as_int() / 1000.0;
        params_.lock_stale_sec  = get_parameter("lock_stale_ms").as_int() / 1000.0;
        params_.body_length_m = get_parameter("body_length_m").as_double();
        params_.body_width_m = get_parameter("body_width_m").as_double();
        params_.blind_calibrated = get_parameter("blind_calibrated").as_bool();
        params_.blind_angle_ranges_deg = th_safety::flat_to_range_pairs(
            get_parameter("blind_angle_ranges").as_double_array());
        params_.blind_max_range_m = get_parameter("blind_max_range_m").as_double();
        blind_limits_.max_sector_deg = get_parameter("blind_max_sector_deg").as_double();
        blind_limits_.max_total_deg = get_parameter("blind_max_total_deg").as_double();
        blind_limits_.max_sectors = static_cast<std::size_t>(
            std::max<int64_t>(0, get_parameter("blind_max_sectors").as_int()));
        {
            // 起動時の値も同じ上限で検査する。超えていたらマスクを使わない
            // （マスクしすぎて障害物が見えなくなるより、広く見える側が安全）。
            const auto v = th_safety::validate_blind_ranges(
                get_parameter("blind_angle_ranges").as_double_array(), blind_limits_);
            if (!v.ok) {
                RCLCPP_ERROR(get_logger(),
                             "起動時の blind_angle_ranges が上限違反（%s）。死角マスクなしで起動する",
                             v.reason.c_str());
                params_.blind_angle_ranges_deg.clear();
            }
        }

        // 死角マスクの実行中更新（校正 BLIND）。lidar_filter・opcheck_runner と同時に
        // 効かせ、地図用スキャンと安全判定の食い違いを作らない（Spec-checks.md §3.5）。
        // 上限を超える値・形の崩れた値はここで拒否し、古い値のまま動く。
        // 単一スレッドの executor なので、判定側（timer/subscription）と競合しない。
        blind_param_cb_ = add_on_set_parameters_callback(
            [this](const std::vector<rclcpp::Parameter>& parameters) {
              rcl_interfaces::msg::SetParametersResult result;
              result.successful = true;
              std::vector<std::pair<double, double>> accepted;
              bool has_blind = false;
              double accepted_max_range = params_.blind_max_range_m;
              bool has_max_range = false;
              for (const auto& p : parameters) {
                if (p.get_name() == "blind_max_range_m") {
                  if (p.get_type() != rclcpp::ParameterType::PARAMETER_DOUBLE ||
                      !std::isfinite(p.as_double())) {
                    result.successful = false;
                    result.reason = "blind_max_range_m: finite double required";
                    continue;
                  }
                  accepted_max_range = p.as_double();
                  has_max_range = true;
                  continue;
                }
                if (p.get_name() != "blind_angle_ranges") {
                  continue;
                }
                if (p.get_type() != rclcpp::ParameterType::PARAMETER_DOUBLE_ARRAY) {
                  result.successful = false;
                  result.reason = "blind_angle_ranges: double array required";
                  continue;
                }
                const auto flat = p.as_double_array();
                const auto verdict = th_safety::validate_blind_ranges(flat, blind_limits_);
                if (!verdict.ok) {
                  result.successful = false;
                  result.reason = "blind_angle_ranges rejected: " + verdict.reason;
                  RCLCPP_WARN(get_logger(),
                              "blind_angle_ranges の更新を拒否（%s）。古い値のまま動く",
                              verdict.reason.c_str());
                  continue;
                }
                accepted = th_safety::flat_to_range_pairs(flat);
                has_blind = true;
              }
              if (result.successful && has_blind) {
                params_.blind_angle_ranges_deg = accepted;
                RCLCPP_INFO(get_logger(), "blind_angle_ranges を更新: %zu 区間", accepted.size());
              }
              if (result.successful && has_max_range) {
                params_.blind_max_range_m = accepted_max_range;
                RCLCPP_INFO(get_logger(), "blind_max_range_m を更新: %.3f m",
                            accepted_max_range);
              }
              return result;
            });

        speed_limit_table_ = {
            {"v_max", get_parameter("v_max").as_double()},
            {"v_slow", get_parameter("v_slow").as_double()},
            {"v_reverse", params_.v_reverse},
            {"v_jog_panel", get_parameter("v_jog_panel").as_double()},
            {"v_check", get_parameter("v_check").as_double()},
            {"v_calib", get_parameter("v_calib").as_double()},
        };

        // ── TF: 起動時に base_link<-laser_link を取得して保持する
        //    （names.md §1.2・wp2.md WP-SAFE-03 §3.4。20Hz では引かない）。
        //    取得に失敗したら起動を失敗させる（wp2.md §3.4 が明記。素通しにしない）。
        //
        // 有界のリトライ（launch 配線時に追加。実装管理者からの指示、2026-08-27）:
        // launch では robot_state_publisher と同時に起動されるため、xacro の
        // Command 実行（数百ms〜数秒かかりうる）が終わって最初の /tf_static が
        // 届く前に本ノードが TF を引きに行く起動レースがある。単発の
        // lookupTransform(timeout) だけに頼ると、Docker実測で「約8msでリトライ
        // 無しに例外を投げた」事例が確認されている（tf2_ros::Buffer の内部の
        // ブロッキング待ちが期待通りに機能しない環境があるということ）。
        // そのため呼び出し側で canTransform() を明示的にポーリングするループに
        // し、実際に一定間隔でリトライすることを保証する。
        // 待ち時間: 全体 tf_lookup_timeout_sec（既定 10.0 秒。xacro 起動 + DDS
        // discovery の遅延を吸収する余裕を持たせた値。5 秒では Docker の重い
        // 起動時に不足する可能性があるため従来の既定値から広げた）を
        // tf_lookup_poll_interval_sec（既定 0.2 秒）刻みでポーリングする。
        // 「待っても取れなければ起動失敗」なので wp2.md §3.4 の要求
        // （素通しで動かさない）は変わらず満たす。
        const double tf_timeout_sec = declare_parameter("tf_lookup_timeout_sec", 10.0);
        const double tf_poll_interval_sec = declare_parameter("tf_lookup_poll_interval_sec", 0.2);
        tf_buffer_ = std::make_unique<tf2_ros::Buffer>(get_clock());
        // spin_thread=true: このリスナ専用の実行スレッドを持たせる。main() の
        // executor がまだ spin していない起動シーケンス中でも /tf, /tf_static
        // のコールバックが処理される。
        tf_listener_ = std::make_shared<tf2_ros::TransformListener>(*tf_buffer_, this, true);

        bool tf_ready = false;
        std::string tf_error;
        int tf_attempts = 0;
        const auto tf_deadline = std::chrono::steady_clock::now() +
            std::chrono::duration_cast<std::chrono::steady_clock::duration>(
                std::chrono::duration<double>(tf_timeout_sec));
        do {
            ++tf_attempts;
            tf_error.clear();
            if (tf_buffer_->canTransform(
                    "base_link", "laser_link", tf2::TimePointZero, &tf_error)) {
                tf_ready = true;
                break;
            }
            if (std::chrono::steady_clock::now() >= tf_deadline) {
                break;
            }
            RCLCPP_WARN(get_logger(),
                "base_link<-laser_link TF 未取得（%d 回目、%.1fs 刻みでリトライ継続）: %s",
                tf_attempts, tf_poll_interval_sec, tf_error.c_str());
            rclcpp::sleep_for(std::chrono::duration_cast<std::chrono::nanoseconds>(
                std::chrono::duration<double>(tf_poll_interval_sec)));
        } while (std::chrono::steady_clock::now() < tf_deadline);

        if (!tf_ready) {
            RCLCPP_FATAL(get_logger(),
                "起動時の base_link<-laser_link TF 取得に %.1f 秒(%d 回試行)待っても"
                "失敗した。素通しでは動かさず起動を失敗させる（wp2.md WP-SAFE-03 §3.4）: %s",
                tf_timeout_sec, tf_attempts, tf_error.c_str());
            throw std::runtime_error(
                "obstacle_limiter: base_link<-laser_link TF unavailable at startup");
        }
        try {
            laser_to_base_ = tf_buffer_->lookupTransform(
                "base_link", "laser_link", tf2::TimePointZero);
        } catch (const tf2::TransformException& ex) {
            // canTransform 直後の lookupTransform が失敗するのは通常起きない
            // （TF バッファから消える猶予はあるが、直前に確認したばかりのため）。
            // 想定外の状態として同じくFATALで起動失敗にする（素通ししない）。
            RCLCPP_FATAL(get_logger(),
                "canTransform は成功したが直後の lookupTransform が失敗した（想定外）: %s",
                ex.what());
            throw std::runtime_error(
                "obstacle_limiter: base_link<-laser_link TF lookup failed "
                "immediately after a successful canTransform");
        }
        const double yaw = tf2::getYaw(laser_to_base_.transform.rotation);
        if (std::fabs(yaw) > 1e-6) {
            // 既知の制約: 前方/後退の判定コーン方向は laser_link 基準の 0 / pi に
            // 固定しており、判定に base_link<-laser_link の回転成分は使わない
            // （現在の URDF は th_description/urdf/th_robot.urdf.xacro の
            // laser_joint が rpy=0 ＝並進のみなので、今は影響が無い）。画面に出す
            // 外形からの距離（A-17）はこの回転も含めて base_link へ写してから
            // 求めるので、回転付きの搭載でもそちらは正しく出る。判定コーンの
            // 回転補正は別途コア側の拡張が要る。
            RCLCPP_WARN(get_logger(),
                "laser_link は base_link に対し yaw=%.4f rad 回転している構成を検知したが、"
                "現在の obstacle_limiter_core は回転補正を行わない（既知の制約）", yaw);
        } else {
            RCLCPP_INFO(get_logger(), "base_link<-laser_link TF 取得完了 (yaw=%.4f rad)", yaw);
        }

        // ── Publishers ─────────────────────────────────────
        pub_cmd_vel_ = create_publisher<geometry_msgs::msg::Twist>(
            "/cmd_vel", rclcpp::QoS(1).reliable());
        pub_limiter_status_ = create_publisher<th_system_msgs::msg::LimiterStatus>(
            "/safety/limiter_status", rclcpp::QoS(1).best_effort());

        // ── Subscribers（コールバックは最新値を保持するだけ。判定はしない） ──
        sub_muxed_ = create_subscription<geometry_msgs::msg::Twist>(
            "/cmd_vel_muxed", rclcpp::QoS(1).reliable(),
            [this](const geometry_msgs::msg::Twist::SharedPtr msg) {
                muxed_.received = true;
                muxed_.stamp_sec = now().seconds();
                muxed_.value.linear_x = msg->linear.x;
                muxed_.value.angular_z = msg->angular.z;
            });

        sub_manual_ = create_subscription<geometry_msgs::msg::Twist>(
            "/cmd_vel_manual", rclcpp::QoS(1).reliable(),
            [this](const geometry_msgs::msg::Twist::SharedPtr) {
                // §3.2: MANUAL/AUTO の分類には値を使わず鮮度だけを見る。
                manual_.received = true;
                manual_.stamp_sec = now().seconds();
            });

        sub_scan_ = create_subscription<sensor_msgs::msg::LaserScan>(
            "/scan", rclcpp::SensorDataQoS(),
            [this](const sensor_msgs::msg::LaserScan::SharedPtr msg) {
                scan_.received = true;
                scan_.stamp_sec = now().seconds();
                scan_.geometry.angle_min = msg->angle_min;
                scan_.geometry.angle_increment = msg->angle_increment;
                scan_.geometry.num_ranges = msg->ranges.size();
                scan_.ranges.assign(msg->ranges.begin(), msg->ranges.end());
            });

        sub_state_ = create_subscription<th_system_msgs::msg::SystemState>(
            "/system/state", rclcpp::QoS(1).reliable().transient_local(),
            [this](const th_system_msgs::msg::SystemState::SharedPtr msg) {
                state_.received = true;
                state_.stamp_sec = now().seconds();
                state_.mode = msg->mode;
                state_.jog_active = msg->jog_active;
                state_.zone = zoneFromString(msg->zone);
                state_.auto_brake = msg->auto_brake;
                // 8-g P5c（§6.6）: 測定機能の上限は最後に受けた値を保持する
                // （明細はコールバックが上書きするので、古い /system/state の
                // 間も下げた上限を勝手に外さない）。
                state_.measure_v_cap_mps = msg->measure_v_cap_mps;
                state_.measure_w_cap_radps = msg->measure_w_cap_radps;
                state_.measure_a_cap_mps2 = msg->measure_a_cap_mps2;
                state_.measure_alpha_cap_radps2 = msg->measure_alpha_cap_radps2;
                latest_speed_limit_name_ = msg->speed_limit;
            });

        sub_estop_ = create_subscription<std_msgs::msg::Bool>(
            "/safety/estop", rclcpp::QoS(1).reliable(),
            [this](const std_msgs::msg::Bool::SharedPtr msg) {
                estop_.received = true;
                estop_.stamp_sec = now().seconds();
                estop_.value = msg->data;
            });

        sub_fault_lock_ = create_subscription<std_msgs::msg::Bool>(
            "/safety/fault_lock", rclcpp::QoS(1).reliable(),
            [this](const std_msgs::msg::Bool::SharedPtr msg) {
                fault_lock_.received = true;
                fault_lock_.stamp_sec = now().seconds();
                fault_lock_.value = msg->data;
            });

        // 開発モード（Spec-safety.md §10）。正本は connectivity_checker で、ここは
        // effective に明示された項目だけを読む。未受信・鮮度切れ・壊れた JSON は
        // 何も無視しない（dev_mode_core.hpp）。
        sub_dev_mode_ = create_subscription<std_msgs::msg::String>(
            "/system/dev_mode", rclcpp::QoS(1).reliable().transient_local(),
            [this](const std_msgs::msg::String::SharedPtr msg) {
                dev_mode_.received = true;
                dev_mode_.stamp_sec = now().seconds();
                dev_mode_.effective = th_safety::parse_dev_effective(msg->data);
            });

        // ── 20Hz 固定タイマ（§3.1・§3.4.2。入力が全部 stale でも沈黙しない） ──
        timer_ = create_wall_timer(50ms, std::bind(&ObstacleLimiter::tick, this));

        RCLCPP_INFO(get_logger(), "obstacle_limiter 起動");
    }

private:
    void tick() {
        th_safety::ObstacleLimiterInputs in;
        in.now_sec = now().seconds();
        in.muxed = muxed_;
        in.manual = manual_;
        in.scan = scan_;
        in.state = state_;
        in.estop = estop_;
        in.fault_lock = fault_lock_;
        // 起動時に保持した base_link<-laser_link（A-17）。画面に出す外形からの
        // 距離の計算だけに使う。判定コーンの向きは laser_link 基準のまま。
        in.laser_pose.x_m = laser_to_base_.transform.translation.x;
        in.laser_pose.y_m = laser_to_base_.transform.translation.y;
        in.laser_pose.yaw_rad = tf2::getYaw(laser_to_base_.transform.rotation);
        in.dev_ignore_scan_stop = th_safety::dev_item_effective(
            dev_mode_, th_safety::kDevItemScanStop, in.now_sec);
        in.dev_auto_brake_off = th_safety::dev_item_effective(
            dev_mode_, th_safety::kDevItemAutoBrake, in.now_sec);
        if (in.dev_auto_brake_off != prev_dev_auto_brake_off_) {
            if (in.dev_auto_brake_off) {
                RCLCPP_WARN(get_logger(), "開発モード: auto_brake 有効（自律系でも自動ブレーキ OFF の切替に従う。"
                            "OFF の間は減速しない・接近警告のみ。点検・校正は従来どおり止める）");
            } else {
                RCLCPP_INFO(get_logger(), "開発モード: auto_brake 無効（自律系は常に自動ブレーキ ON）");
            }
            prev_dev_auto_brake_off_ = in.dev_auto_brake_off;
        }
        if (in.dev_ignore_scan_stop != prev_dev_ignore_scan_stop_) {
            if (in.dev_ignore_scan_stop) {
                RCLCPP_WARN(get_logger(), "開発モード: scan_stop 有効（/scan 途絶でも MANUAL と始業点検のモーター確認は止めない。"
                            "障害物は見えない。速度上限は通常と同じ）");
            } else {
                RCLCPP_INFO(get_logger(), "開発モード: scan_stop 無効（通常どおり /scan 途絶で停止）");
            }
            prev_dev_ignore_scan_stop_ = in.dev_ignore_scan_stop;
        }

        const auto resolved = th_safety::resolve_speed_limit_name(
            latest_speed_limit_name_, speed_limit_table_);
        if (resolved.unknown) {
            RCLCPP_WARN_THROTTLE(get_logger(), *get_clock(), 5000,
                "SystemState.speed_limit の名前 '%s' がパラメータ表に無い。"
                "安全側(0.0=停止)に倒す", latest_speed_limit_name_.c_str());
        }
        // N-15: /system/state.speed_limit は state_manager の
        // combine_speed_limits()（th_state/th_state/zones.py）が「画面由来」と
        // 「モード由来」のうち厳しい方をすでに合成した 1 本の名前として届く
        // （SystemState.msg のフィールドコメントは N-13 時点のままで
        // 「画面由来」としか書いていないが、実装は N-15 で合成済みに変わって
        // いる — .msg 側のコメント更新漏れ。実装報告に記載）。
        // obstacle_limiter_core は screen_limit_mps / mode_limit_mps の 2 系統を
        // min() で合成する設計だが、このノードが持つ信号は合成済みの 1 本しか
        // 無いため、同じ解決値を両方に渡す（min(x,x)=x で結果は変わらない）。
        // 片方だけを +infinity にする案も検討したが、「実際には 1 系統しか
        // 届いていない」という事実を隠すより、同じ値を渡して意味的に
        // 「両方とも合成済みの上限」と明示する方が読み手に誤解が少ないと判断した。
        in.screen_limit_mps = resolved.value_mps;
        in.mode_limit_mps = resolved.value_mps;

        const auto out = core_.update(in, params_);

        geometry_msgs::msg::Twist cmd;
        cmd.linear.x = out.out.linear_x;
        cmd.angular.z = out.out.angular_z;
        pub_cmd_vel_->publish(cmd);

        th_system_msgs::msg::LimiterStatus status;
        status.header.stamp = now();
        status.alive = true;
        status.action = th_safety::limiter_action_to_string(out.action);
        status.in_linear = static_cast<float>(in.muxed.value.linear_x);
        status.out_linear = static_cast<float>(out.out.linear_x);
        status.nearest_obstacle_m = static_cast<float>(out.nearest_obstacle_m);
        status.source_class = sourceClassToString(out.source_class);
        status.applied_limit_mps = static_cast<float>(out.applied_limit_mps);
        status.approach_warning = out.approach_warning;
        status.approach_distance_m = static_cast<float>(out.approach_distance_m);
        status.approach_clearance_m = static_cast<float>(out.approach_clearance_m);
        status.approach_warning_moving = out.approach_warning && out.moving;
        status.slowing = out.slowing;
        pub_limiter_status_->publish(status);
    }

    // ── パラメータ ────────────────────────────────────────
    th_safety::ObstacleLimiterParams params_;
    th_safety::BlindLimits blind_limits_;
    rclcpp::node_interfaces::OnSetParametersCallbackHandle::SharedPtr blind_param_cb_;
    std::map<std::string, double> speed_limit_table_;
    std::string latest_speed_limit_name_ = "stop";  // 未受信の既定は安全側(停止)

    // ── TF（起動時に 1 度だけ取得。20Hz では引かない） ───────────
    std::unique_ptr<tf2_ros::Buffer> tf_buffer_;
    std::shared_ptr<tf2_ros::TransformListener> tf_listener_;
    geometry_msgs::msg::TransformStamped laser_to_base_;

    // ── 判定コア（ROS2 非依存） ───────────────────────────────
    th_safety::ObstacleLimiterCore core_;

    // ── 最新入力（コールバックが保持するだけ。判定は tick() が呼ぶ core_.update() ──
    th_safety::Stamped<th_safety::Twist2D> muxed_;
    th_safety::Stamped<th_safety::Twist2D> manual_;
    th_safety::ScanSnapshot scan_;
    th_safety::SystemStateSnapshot state_;
    th_safety::Stamped<bool> estop_;
    th_safety::Stamped<bool> fault_lock_;
    th_safety::DevModeSnapshot dev_mode_;
    bool prev_dev_ignore_scan_stop_ = false;
    bool prev_dev_auto_brake_off_ = false;

    // ── Publishers ────────────────────────────────────────
    rclcpp::Publisher<geometry_msgs::msg::Twist>::SharedPtr pub_cmd_vel_;
    rclcpp::Publisher<th_system_msgs::msg::LimiterStatus>::SharedPtr pub_limiter_status_;

    // ── Subscribers ──────────────────────────────────────
    rclcpp::Subscription<geometry_msgs::msg::Twist>::SharedPtr sub_muxed_;
    rclcpp::Subscription<geometry_msgs::msg::Twist>::SharedPtr sub_manual_;
    rclcpp::Subscription<sensor_msgs::msg::LaserScan>::SharedPtr sub_scan_;
    rclcpp::Subscription<th_system_msgs::msg::SystemState>::SharedPtr sub_state_;
    rclcpp::Subscription<std_msgs::msg::Bool>::SharedPtr sub_estop_;
    rclcpp::Subscription<std_msgs::msg::Bool>::SharedPtr sub_fault_lock_;
    rclcpp::Subscription<std_msgs::msg::String>::SharedPtr sub_dev_mode_;

    rclcpp::TimerBase::SharedPtr timer_;
};

int main(int argc, char* argv[]) {
    rclcpp::init(argc, argv);
    try {
        rclcpp::spin(std::make_shared<ObstacleLimiter>());
    } catch (const std::exception& e) {
        RCLCPP_FATAL(rclcpp::get_logger("obstacle_limiter"), "起動失敗: %s", e.what());
        rclcpp::shutdown();
        return 1;
    }
    rclcpp::shutdown();
    return 0;
}
