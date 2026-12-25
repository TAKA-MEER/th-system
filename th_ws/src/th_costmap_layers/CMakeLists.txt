cmake_minimum_required(VERSION 3.8)
project(th_costmap_layers)

if(CMAKE_COMPILER_IS_GNUCXX OR CMAKE_CXX_COMPILER_ID MATCHES "Clang")
  add_compile_options(-Wall -Wextra -Wpedantic)
endif()

find_package(ament_cmake REQUIRED)
find_package(nav2_costmap_2d REQUIRED)
find_package(rclcpp REQUIRED)
find_package(rclcpp_lifecycle REQUIRED)
find_package(sensor_msgs REQUIRED)
find_package(tf2 REQUIRED)
find_package(tf2_ros REQUIRED)
find_package(geometry_msgs REQUIRED)
find_package(pluginlib REQUIRED)

set(dependencies
  nav2_costmap_2d
  rclcpp
  rclcpp_lifecycle
  sensor_msgs
  tf2
  tf2_ros
  geometry_msgs
  pluginlib
)

add_library(depth_map_layer SHARED
  src/depth_map_layer.cpp
)
target_include_directories(depth_map_layer PUBLIC
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
  $<INSTALL_INTERFACE:include>
)
target_compile_features(depth_map_layer PUBLIC cxx_std_17)
ament_target_dependencies(depth_map_layer ${dependencies})

pluginlib_export_plugin_description_file(nav2_costmap_2d costmap_plugins.xml)

install(TARGETS depth_map_layer
  ARCHIVE DESTINATION lib
  LIBRARY DESTINATION lib
  RUNTIME DESTINATION bin
)

install(DIRECTORY include/
  DESTINATION include
)

ament_export_include_directories(include)
ament_export_libraries(depth_map_layer)
ament_export_dependencies(${dependencies})

ament_package()
