"""test_depth_map_layer_core.py — costmap の層の計算部分（ホストの g++ で動かす。ROS 不要）。

仕様: DetailedDesign-depthcamera.md §6.2
"""
import os
import subprocess

import pytest

_INC = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', 'th_costmap_layers', 'include'))

_PRE = r'''
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <vector>
#include "th_costmap_layers/depth_map_layer_core.hpp"
#undef NDEBUG
#include <cassert>
using namespace th_costmap_layers;
static bool near(double a, double b) { return std::fabs(a - b) < 1e-6; }
static std::vector<uint8_t> cloud(const std::vector<Point2> & p, size_t step, size_t ox, size_t oy) {
  std::vector<uint8_t> d(p.size() * step, 0xAB);
  for (size_t i = 0; i < p.size(); ++i) {
    float x = p[i].x, y = p[i].y;
    std::memcpy(&d[i * step + ox], &x, 4); std::memcpy(&d[i * step + oy], &y, 4);
  }
  return d;
}
static const std::vector<Point2> BODY{{.275, .275}, {-.275, .275}, {-.275, -.275}, {.275, -.275}};
int main() {
'''

CASES = {
    'read': r'''
      std::vector<Point2> out{{9, 9}};
      auto d = cloud({{1, 2}, {3, -4}}, 16, 0, 4);
      assert(read_xy(d.data(), d.size(), CloudLayout{2, 1, 16, 32, false, 0, 4}, out));
      assert(out.size() == 2 && near(out[1].x, 3) && near(out[1].y, -4));
      d = cloud({{1, 2}, {3, -4}}, 20, 8, 12);        // 並びが違う点群
      assert(read_xy(d.data(), d.size(), CloudLayout{2, 1, 20, 40, false, 8, 12}, out));
      assert(out.size() == 2 && near(out[0].x, 1) && near(out[1].y, -4));
      assert(read_xy(nullptr, 0, CloudLayout{0, 1, 16, 0, false, 0, 4}, out) && out.empty());  // 0 点は正しい''',
    'read_nonfinite': r'''
      std::vector<Point2> out;
      double nan = std::numeric_limits<double>::quiet_NaN(), inf = std::numeric_limits<double>::infinity();
      auto d = cloud({{nan, 0}, {1, 1}, {0, inf}}, 16, 0, 4);
      assert(read_xy(d.data(), d.size(), CloudLayout{3, 1, 16, 48, false, 0, 4}, out));
      assert(out.size() == 1 && near(out[0].x, 1));''',
    'read_broken_keeps_old': r'''
      std::vector<Point2> out{{9, 9}};
      auto d = cloud({{1, 2}, {3, 4}}, 16, 0, 4);
      assert(!read_xy(d.data(), d.size() - 1, CloudLayout{2, 1, 16, 32, false, 0, 4}, out));  // 足りない
      assert(!read_xy(d.data(), d.size(), CloudLayout{2, 1, 16, 32, true, 0, 4}, out));       // 逆の並び
      assert(!read_xy(d.data(), d.size(), CloudLayout{2, 1, 16, 32, false, -1, 4}, out));     // x が無い
      assert(!read_xy(d.data(), d.size(), CloudLayout{2, 1, 16, 32, false, 0, 14}, out));     // はみ出す
      assert(!read_xy(d.data(), d.size(), CloudLayout{2, 1, 16, 16, false, 0, 4}, out));      // 行が短い
      assert(out.size() == 1 && near(out[0].x, 9));''',
    'pose': r'''
      Point2 p = transform(Pose2{1, 2, M_PI / 2}, Point2{1, 0});
      assert(near(p.x, 1) && near(p.y, 3));
      DepthMapMarks m; m.set_points({{1, 0}});
      Bounds b = m.update({});
      assert(b.empty() && m.marks().empty());          // 位置が一度も分かっていなければ書かない
      m.set_pose(Pose2{1, 2, M_PI / 2}); b = m.update({});
      assert(!b.empty() && m.marks().size() == 1 && near(m.marks()[0].x, 1) && near(m.marks()[0].y, 3));
      m.set_pose(Pose2{0, 0, 0}); b = m.update({});     // 位置が直ったら前の所も書き直す
      assert(near(b.min_x, 1) && near(b.max_x, 1) && near(b.min_y, 0) && near(b.max_y, 3));''',
    'removed_points_are_redrawn': r'''
      DepthMapMarks m; m.set_pose(Pose2{0, 0, 0}); m.set_points({{1, 1}, {5, 6}}); m.update({});
      m.set_points({{1, 1}});
      Bounds b = m.update({});
      assert(m.marks().size() == 1 && near(b.max_x, 5) && near(b.max_y, 6));  // 消えた所まで範囲に入れる
      b = m.update({}); assert(near(b.max_x, 1));
      m.set_points({}); b = m.update({}); assert(!b.empty() && m.marks().empty());
      b = m.update({}); assert(b.empty());''',
    'footprint': r'''
      DepthMapMarks m; m.set_pose(Pose2{0, 0, 0}); m.set_points({{.2, .2}, {.3, 0}, {2, 0}});
      Bounds b = m.update(BODY);
      assert(m.marks().size() == 2 && near(m.marks()[0].x, .3));      // 機体の中だけ書かない
      assert(b.min_x <= .2 && b.max_x >= 2);                          // 中の点の所も書き直す
      std::vector<Point2> away; for (auto p : BODY) { away.push_back({p.x + 5, p.y}); }
      m.update(away); assert(m.marks().size() == 3);                  // 離れたら戻る
      assert(inside(BODY, {0, 0}) && !inside(BODY, {.28, 0}) && !inside({}, {0, 0}));
      std::vector<Point2> cw(BODY.rbegin(), BODY.rend()); assert(inside(cw, {.1, -.2}));''',
}


@pytest.fixture(scope='module')
def exe(tmp_path_factory):
    d = tmp_path_factory.mktemp('layer')
    body = ''.join(f'  if (std::strcmp(argv[1], "{k}") == 0) {{ {v}\n return 0; }}\n' for k, v in CASES.items())
    (d / 't.cpp').write_text(_PRE.replace('int main()', 'int main(int, char ** argv)') + body + '  return 2;\n}\n')
    r = subprocess.run(['g++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-I', _INC,
                        str(d / 't.cpp'), '-o', str(d / 't')], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return str(d / 't')


@pytest.mark.parametrize('case', CASES)
def test_core(exe, case):
    r = subprocess.run([exe, case], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
