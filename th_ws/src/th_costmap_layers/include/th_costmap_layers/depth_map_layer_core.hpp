// ============================================================
// depth_map_layer_core.hpp — DepthMapLayer の計算部分（ROS 非依存・ヘッダオンリー）
//
// DetailedDesign-depthcamera.md §6.2 に基づき、PointCloud2 の x/y 読み取り・
// 2D 座標変換・多角形内判定・範囲追跡（消えた点や動いた点の跡を書き直すための
// 前回範囲の保持）を行う。
// ============================================================
#ifndef TH_COSTMAP_LAYERS__DEPTH_MAP_LAYER_CORE_HPP_
#define TH_COSTMAP_LAYERS__DEPTH_MAP_LAYER_CORE_HPP_

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <limits>
#include <vector>

namespace th_costmap_layers
{

struct Point2
{
  double x;
  double y;
};

struct Pose2
{
  double x;
  double y;
  double yaw;
};

inline Point2 transform(const Pose2 & pose, const Point2 & p)
{
  const double c = std::cos(pose.yaw);
  const double s = std::sin(pose.yaw);
  return Point2{
    pose.x + c * p.x - s * p.y,
    pose.y + s * p.x + c * p.y,
  };
}

struct Bounds
{
  double min_x{std::numeric_limits<double>::infinity()};
  double min_y{std::numeric_limits<double>::infinity()};
  double max_x{-std::numeric_limits<double>::infinity()};
  double max_y{-std::numeric_limits<double>::infinity()};

  bool empty() const
  {
    return min_x > max_x || min_y > max_y;
  }

  void add(const Point2 & p)
  {
    if (!std::isfinite(p.x) || !std::isfinite(p.y)) {
      return;
    }
    min_x = std::min(min_x, p.x);
    min_y = std::min(min_y, p.y);
    max_x = std::max(max_x, p.x);
    max_y = std::max(max_y, p.y);
  }
};

// 回る向き（時計回り・反時計回り）によらない内外判定。3 点未満は false。
inline bool inside(const std::vector<Point2> & polygon, const Point2 & p)
{
  if (polygon.size() < 3) {
    return false;
  }
  bool in = false;
  const std::size_t n = polygon.size();
  for (std::size_t i = 0, j = n - 1; i < n; j = i++) {
    const Point2 & a = polygon[i];
    const Point2 & b = polygon[j];
    const bool crosses = ((a.y > p.y) != (b.y > p.y)) &&
      (p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x);
    if (crosses) {
      in = !in;
    }
  }
  return in;
}

struct CloudLayout
{
  std::size_t width;
  std::size_t height;
  std::size_t point_step;
  std::size_t row_step;
  bool big_endian;
  int x_offset;  // 無い場合は -1
  int y_offset;  // 無い場合は -1
};

// FLOAT32（リトルエンディアン）の x・y を memcpy で読む。
// 形式が壊れていれば false を返し out を変更しない。有限でない点は飛ばす。
inline bool read_xy(
  const std::uint8_t * data,
  std::size_t size,
  const CloudLayout & layout,
  std::vector<Point2> & out)
{
  if (layout.big_endian) {
    return false;
  }
  if (layout.x_offset < 0 || layout.y_offset < 0) {
    return false;
  }
  if (layout.point_step < sizeof(float)) {
    return false;
  }
  const std::size_t ox = static_cast<std::size_t>(layout.x_offset);
  const std::size_t oy = static_cast<std::size_t>(layout.y_offset);
  if (ox > layout.point_step - sizeof(float) || oy > layout.point_step - sizeof(float)) {
    return false;
  }

  // 0 点は正常
  if (layout.width == 0 || layout.height == 0) {
    out.clear();
    return true;
  }
  if (data == nullptr) {
    return false;
  }

  const std::size_t max_size = std::numeric_limits<std::size_t>::max();
  if (layout.width > max_size / layout.point_step) {
    return false;
  }
  const std::size_t row_bytes = layout.width * layout.point_step;
  if (layout.row_step < row_bytes) {
    return false;
  }
  if (layout.height > max_size / layout.row_step) {
    return false;
  }
  if (layout.height * layout.row_step > size) {
    return false;
  }

  std::vector<Point2> parsed;
  parsed.reserve(layout.width * layout.height);
  for (std::size_t r = 0; r < layout.height; ++r) {
    const std::uint8_t * row = data + r * layout.row_step;
    for (std::size_t c = 0; c < layout.width; ++c) {
      const std::uint8_t * pt = row + c * layout.point_step;
      float x = 0.0f;
      float y = 0.0f;
      std::memcpy(&x, pt + ox, sizeof(float));
      std::memcpy(&y, pt + oy, sizeof(float));
      if (std::isfinite(x) && std::isfinite(y)) {
        parsed.push_back(Point2{static_cast<double>(x), static_cast<double>(y)});
      }
    }
  }
  out.swap(parsed);
  return true;
}

class DepthMapMarks
{
public:
  void set_points(std::vector<Point2> points)
  {
    raw_points_ = std::move(points);
  }

  // 点群の frame から costmap の frame への座標変換
  void set_pose(const Pose2 & pose)
  {
    pose_ = pose;
    has_pose_ = true;
  }

  // 点を costmap の frame に直し、機体の形（footprint）の中の点を marks から除く。
  // 返す範囲は「今の全部の点（機体の中も含む）」と「前の update で範囲に入れた点」の両方を覆う。
  // 位置が一度も無ければ marks は空で返す範囲も空。
  Bounds update(const std::vector<Point2> & footprint)
  {
    if (!has_pose_) {
      marks_.clear();
      return Bounds{};
    }

    Bounds current;
    std::vector<Point2> next_marks;
    next_marks.reserve(raw_points_.size());
    for (const Point2 & rp : raw_points_) {
      const Point2 wp = transform(pose_, rp);
      current.add(wp);
      if (!inside(footprint, wp)) {
        next_marks.push_back(wp);
      }
    }

    Bounds dirty = prev_bounds_;
    if (!current.empty()) {
      dirty.add(Point2{current.min_x, current.min_y});
      dirty.add(Point2{current.max_x, current.max_y});
    }
    prev_bounds_ = current;
    marks_.swap(next_marks);
    return dirty;
  }

  const std::vector<Point2> & marks() const
  {
    return marks_;
  }

private:
  std::vector<Point2> raw_points_;
  bool has_pose_{false};
  Pose2 pose_{0.0, 0.0, 0.0};
  std::vector<Point2> marks_;
  Bounds prev_bounds_;
};

}  // namespace th_costmap_layers

#endif  // TH_COSTMAP_LAYERS__DEPTH_MAP_LAYER_CORE_HPP_
