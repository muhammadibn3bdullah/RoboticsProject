cmake_minimum_required(VERSION 3.8)
project(pathfinder_iot_costmap_layer)

if(CMAKE_COMPILER_IS_GNUCXX OR CMAKE_CXX_COMPILER_ID MATCHES "Clang")
  add_compile_options(-Wall -Wextra -Wpedantic)
endif()

find_package(ament_cmake REQUIRED)
find_package(rclcpp REQUIRED)
find_package(std_msgs REQUIRED)
find_package(nav2_costmap_2d REQUIRED)
find_package(pluginlib REQUIRED)
find_package(nlohmann_json REQUIRED)

add_library(pathfinder_iot_costmap_layer SHARED src/pathfinder_risk_layer.cpp)
target_include_directories(pathfinder_iot_costmap_layer PUBLIC
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
  $<INSTALL_INTERFACE:include>)
ament_target_dependencies(pathfinder_iot_costmap_layer rclcpp std_msgs nav2_costmap_2d pluginlib)
target_link_libraries(pathfinder_iot_costmap_layer nlohmann_json::nlohmann_json)
pluginlib_export_plugin_description_file(nav2_costmap_2d pathfinder_iot_costmap_layer_plugin.xml)

install(TARGETS pathfinder_iot_costmap_layer ARCHIVE DESTINATION lib LIBRARY DESTINATION lib RUNTIME DESTINATION bin)
install(DIRECTORY include/ DESTINATION include)
install(FILES pathfinder_iot_costmap_layer_plugin.xml DESTINATION share/${PROJECT_NAME})

ament_export_include_directories(include)
ament_export_libraries(pathfinder_iot_costmap_layer)
ament_export_dependencies(rclcpp std_msgs nav2_costmap_2d pluginlib nlohmann_json)
ament_package()
