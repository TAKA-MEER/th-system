cmake_minimum_required(VERSION 3.8)
project(th_perception)
find_package(ament_cmake REQUIRED)
find_package(ament_cmake_python REQUIRED)
find_package(rclpy REQUIRED)

# Python パッケージ (th_perception/) をインストール（WP-CALIB-01a。
# scan_geometry.py は th_planning と同じ流儀で <pkg>/<pkg>/ に置く）
ament_python_install_package(th_perception)

install(PROGRAMS
  scripts/lidar_filter.py
  scripts/person_predictor.py
  scripts/person_tracker_stub.py
  scripts/person_tracker_bridge.py
  scripts/gazebo_person_relay.py
  scripts/person_mover.py
  scripts/obstacle_mover.py
  scripts/dr_spaam_lifecycle_controller.py
  scripts/sim_link_delay.py
  scripts/depth_obstacles.py
  scripts/depth_map.py
  scripts/depth_brake.py
  DESTINATION lib/${PROJECT_NAME})
install(FILES
  scripts/gazebo_person_relay_core.py
  scripts/person_tracker_bridge_core.py
  scripts/target_tracker_core.py
  scripts/dr_spaam_lifecycle_controller_core.py
  scripts/sim_link_delay_core.py
  DESTINATION lib/${PROJECT_NAME})
install(DIRECTORY config DESTINATION share/${PROJECT_NAME})
ament_package()
