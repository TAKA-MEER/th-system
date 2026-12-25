// ============================================================
// depth_map_layer.hpp — /depth_map/obstacles を costmap に書く層
//
// DetailedDesign-depthcamera.md §6.2。
// 障害物の記録消去（clear_entirely_*_costmap）では消さず、
// 点群から無くなった点・機体の形の中の点だけを書かない。
// ============================================================
#ifndef TH_COSTMAP_LAYERS__DEPTH_MAP_LAYER_HPP_
#define TH_COSTMAP_LAYERS__DEPTH_MAP_LAYER_HPP_

#include <mutex>
#include <string>
#include <vector>

#include "nav2_costmap_2d/costmap_2d.hpp"
#include "nav2_costmap_2d/layer.hpp"
#include "nav2_costmap_2d/layered_costmap.hpp"
#include "rcl_interfaces/msg/set_parameters_result.hpp"
#include "rclcpp/rclcpp.hpp"
#include "sensor_msgs/msg/point_cloud2.hpp"
#include "th_costmap_layers/depth_map_layer_core.hpp"

namespace th_costmap_layers
{

class DepthMapLayer : public nav2_costmap_2d::Layer
{
public:
  DepthMapLayer() = default;
  ~DepthMapLayer() override = default;

  void onInitialize() override;
  void activate() override;
  void deactivate() override;
  void reset() override;
  bool isClearable() override {return false;}

  void updateBounds(
    double robot_x, double robot_y, double robot_yaw,
    double * min_x, double * min_y, double * max_x, double * max_y) override;

  void updateCosts(
    nav2_costmap_2d::Costmap2D & master_grid,
    int min_i, int min_j, int max_i, int max_j) override;

private:
  void cloudCallback(const sensor_msgs::msg::PointCloud2::SharedPtr msg);
  rcl_interfaces::msg::SetParametersResult dynamicParametersCallback(
    const std::vector<rclcpp::Parameter> & parameters);

  std::mutex mutex_;
  std::string topic_{"/depth_map/obstacles"};
  std::string cloud_frame_;
  bool has_cloud_{false};
  bool marks_cleared_{false};
  std::vector<Point2> latest_points_;
  DepthMapMarks marks_;

  rclcpp::Subscription<sensor_msgs::msg::PointCloud2>::SharedPtr sub_;
  rclcpp::node_interfaces::OnSetParametersCallbackHandle::SharedPtr dyn_params_handler_;
};

}  // namespace th_costmap_layers

#endif  // TH_COSTMAP_LAYERS__DEPTH_MAP_LAYER_HPP_
