// ============================================================
// depth_map_layer.cpp — DepthMapLayer 実装（DetailedDesign-depthcamera.md §6.2）
// ============================================================
#include "th_costmap_layers/depth_map_layer.hpp"

#include <algorithm>
#include <cstdint>
#include <functional>
#include <limits>
#include <stdexcept>
#include <utility>
#include <vector>

#include "geometry_msgs/msg/point.hpp"
#include "geometry_msgs/msg/transform_stamped.hpp"
#include "nav2_costmap_2d/cost_values.hpp"
#include "pluginlib/class_list_macros.hpp"
#include "sensor_msgs/msg/point_field.hpp"
#include "tf2/LinearMath/Matrix3x3.h"
#include "tf2/LinearMath/Quaternion.h"
#include "tf2/exceptions.h"
#include "tf2/time.h"

namespace th_costmap_layers
{

namespace
{
// 警告ログの間引き間隔（ミリ秒）
constexpr int kWarnThrottleMs = 5000;
}  // namespace

void DepthMapLayer::onInitialize()
{
  auto node = node_.lock();
  if (!node) {
    throw std::runtime_error("DepthMapLayer: ノードのロックに失敗しました");
  }

  declareParameter("enabled", rclcpp::ParameterValue(false));
  declareParameter("topic", rclcpp::ParameterValue(std::string("/depth_map/obstacles")));

  bool enabled = false;
  std::string topic;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    node->get_parameter(getFullName("enabled"), enabled_);
    node->get_parameter(getFullName("topic"), topic_);
    enabled = enabled_;
    topic = topic_;
  }

  // planner が待ち続けないよう、常に最新扱いとする
  current_ = true;

  rclcpp::SubscriptionOptions sub_options;
  sub_options.callback_group = callback_group_;
  const auto qos = rclcpp::QoS(rclcpp::KeepLast(1)).reliable().transient_local();
  sub_ = node->create_subscription<sensor_msgs::msg::PointCloud2>(
    topic, qos,
    std::bind(&DepthMapLayer::cloudCallback, this, std::placeholders::_1),
    sub_options);

  RCLCPP_INFO(
    logger_, "DepthMapLayer を初期化しました (topic=%s, enabled=%s)",
    topic.c_str(), enabled ? "true" : "false");
}

void DepthMapLayer::activate()
{
  auto node = node_.lock();
  if (!node) {
    throw std::runtime_error("DepthMapLayer: activate 時にノードのロックに失敗しました");
  }
  if (!dyn_params_handler_) {
    dyn_params_handler_ = node->add_on_set_parameters_callback(
      std::bind(&DepthMapLayer::dynamicParametersCallback, this, std::placeholders::_1));
  }
}

void DepthMapLayer::deactivate()
{
  auto node = node_.lock();
  if (dyn_params_handler_ && node) {
    node->remove_on_set_parameters_callback(dyn_params_handler_.get());
  }
  dyn_params_handler_.reset();
}

void DepthMapLayer::reset()
{
  // 障害物の点は消さず、最新扱いだけ保つ
  current_ = true;
}

void DepthMapLayer::cloudCallback(const sensor_msgs::msg::PointCloud2::SharedPtr msg)
{
  if (!msg) {
    return;
  }

  int x_offset = -1;
  int y_offset = -1;
  bool invalid = false;
  for (const auto & field : msg->fields) {
    if (field.name == "x") {
      if (x_offset != -1 ||
        field.datatype != sensor_msgs::msg::PointField::FLOAT32 ||
        field.count != 1 ||
        field.offset > static_cast<std::uint32_t>(std::numeric_limits<int>::max()))
      {
        invalid = true;
        break;
      }
      x_offset = static_cast<int>(field.offset);
    } else if (field.name == "y") {
      if (y_offset != -1 ||
        field.datatype != sensor_msgs::msg::PointField::FLOAT32 ||
        field.count != 1 ||
        field.offset > static_cast<std::uint32_t>(std::numeric_limits<int>::max()))
      {
        invalid = true;
        break;
      }
      y_offset = static_cast<int>(field.offset);
    }
  }

  if (invalid || x_offset < 0 || y_offset < 0) {
    RCLCPP_WARN_THROTTLE(
      logger_, *clock_, kWarnThrottleMs,
      "DepthMapLayer: PointCloud2 に有効な FLOAT32 の x/y フィールドがありません。前の点群を維持します");
    return;
  }

  const CloudLayout layout{
    msg->width,
    msg->height,
    msg->point_step,
    msg->row_step,
    msg->is_bigendian,
    x_offset,
    y_offset,
  };
  std::vector<Point2> points;
  if (!read_xy(msg->data.data(), msg->data.size(), layout, points)) {
    RCLCPP_WARN_THROTTLE(
      logger_, *clock_, kWarnThrottleMs,
      "DepthMapLayer: PointCloud2 の形式が不正です。前の点群を維持します");
    return;
  }

  std::lock_guard<std::mutex> lock(mutex_);
  latest_points_ = std::move(points);
  cloud_frame_ = msg->header.frame_id;
  has_cloud_ = true;
  if (enabled_) {
    marks_.set_points(latest_points_);
    marks_cleared_ = false;
  }
}

void DepthMapLayer::updateBounds(
  double robot_x, double robot_y, double robot_yaw,
  double * min_x, double * min_y, double * max_x, double * max_y)
{
  bool enabled = false;
  bool has_cloud = false;
  std::string cloud_frame;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    enabled = enabled_;
    has_cloud = has_cloud_;
    cloud_frame = cloud_frame_;
  }

  if (!enabled) {
    Bounds dirty;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (!marks_cleared_) {
        marks_.set_points({});
        marks_cleared_ = true;
      }
      dirty = marks_.update({});
    }
    if (!dirty.empty()) {
      *min_x = std::min(*min_x, dirty.min_x);
      *min_y = std::min(*min_y, dirty.min_y);
      *max_x = std::max(*max_x, dirty.max_x);
      *max_y = std::max(*max_y, dirty.max_y);
    }
    return;
  }

  if (!has_cloud) {
    return;
  }

  // 点群の frame から costmap の frame への最新変換を取得（ロック外で TF 参照）
  bool got_pose = false;
  Pose2 new_pose{0.0, 0.0, 0.0};
  const std::string global_frame = layered_costmap_->getGlobalFrameID();
  if (cloud_frame == global_frame) {
    got_pose = true;
  } else if (tf_ != nullptr) {
    try {
      const geometry_msgs::msg::TransformStamped tf_stamped =
        tf_->lookupTransform(global_frame, cloud_frame, tf2::TimePointZero);
      const auto & r = tf_stamped.transform.rotation;
      tf2::Quaternion q(r.x, r.y, r.z, r.w);
      double roll = 0.0;
      double pitch = 0.0;
      double yaw = 0.0;
      tf2::Matrix3x3(q).getRPY(roll, pitch, yaw);
      new_pose = Pose2{
        tf_stamped.transform.translation.x,
        tf_stamped.transform.translation.y,
        yaw,
      };
      got_pose = true;
    } catch (const tf2::TransformException & ex) {
      RCLCPP_WARN_THROTTLE(
        logger_, *clock_, kWarnThrottleMs,
        "DepthMapLayer: TF 取得に失敗しました (%s -> %s): %s。最後に取れた位置を使います",
        cloud_frame.c_str(), global_frame.c_str(), ex.what());
    }
  } else {
    RCLCPP_WARN_THROTTLE(
      logger_, *clock_, kWarnThrottleMs,
      "DepthMapLayer: tf_ が未設定です (%s -> %s)。最後に取れた位置を使います",
      cloud_frame.c_str(), global_frame.c_str());
  }

  // 機体の形を現在の機体位置・向きで配置
  const Pose2 robot_pose{robot_x, robot_y, robot_yaw};
  const std::vector<geometry_msgs::msg::Point> & fp_local = getFootprint();
  std::vector<Point2> world_footprint;
  world_footprint.reserve(fp_local.size());
  for (const auto & pt : fp_local) {
    world_footprint.push_back(transform(robot_pose, Point2{pt.x, pt.y}));
  }

  Bounds dirty;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (!enabled_) {
      if (!marks_cleared_) {
        marks_.set_points({});
        marks_cleared_ = true;
      }
      dirty = marks_.update({});
    } else {
      if (marks_cleared_) {
        marks_.set_points(latest_points_);
        marks_cleared_ = false;
      }
      if (got_pose && cloud_frame_ == cloud_frame) {
        marks_.set_pose(new_pose);
      }
      dirty = marks_.update(world_footprint);
    }
  }

  if (!dirty.empty()) {
    *min_x = std::min(*min_x, dirty.min_x);
    *min_y = std::min(*min_y, dirty.min_y);
    *max_x = std::max(*max_x, dirty.max_x);
    *max_y = std::max(*max_y, dirty.max_y);
  }
}

void DepthMapLayer::updateCosts(
  nav2_costmap_2d::Costmap2D & master_grid,
  int min_i, int min_j, int max_i, int max_j)
{
  std::lock_guard<std::mutex> lock(mutex_);
  if (!enabled_ || min_i >= max_i || min_j >= max_j || max_i <= 0 || max_j <= 0) {
    return;
  }

  const unsigned int u_min_i = static_cast<unsigned int>(std::max(0, min_i));
  const unsigned int u_min_j = static_cast<unsigned int>(std::max(0, min_j));
  const unsigned int u_max_i = static_cast<unsigned int>(max_i);
  const unsigned int u_max_j = static_cast<unsigned int>(max_j);

  for (const Point2 & p : marks_.marks()) {
    unsigned int mx = 0;
    unsigned int my = 0;
    if (!master_grid.worldToMap(p.x, p.y, mx, my)) {
      continue;
    }
    if (mx < u_min_i || mx >= u_max_i || my < u_min_j || my >= u_max_j) {
      continue;
    }
    master_grid.setCost(mx, my, nav2_costmap_2d::LETHAL_OBSTACLE);
  }
}

rcl_interfaces::msg::SetParametersResult DepthMapLayer::dynamicParametersCallback(
  const std::vector<rclcpp::Parameter> & parameters)
{
  std::lock_guard<std::mutex> lock(mutex_);
  rcl_interfaces::msg::SetParametersResult result;
  result.successful = true;

  const std::string enabled_name = getFullName("enabled");
  for (const auto & parameter : parameters) {
    if (parameter.get_name() == enabled_name) {
      if (parameter.get_type() == rclcpp::ParameterType::PARAMETER_BOOL) {
        enabled_ = parameter.as_bool();
        RCLCPP_INFO(
          logger_, "DepthMapLayer: enabled を %s に変更しました",
          enabled_ ? "true" : "false");
      } else {
        result.successful = false;
        result.reason = "enabled は bool 型である必要があります";
        return result;
      }
    }
  }
  return result;
}

}  // namespace th_costmap_layers

PLUGINLIB_EXPORT_CLASS(th_costmap_layers::DepthMapLayer, nav2_costmap_2d::Layer)
