#pragma once

#include <mutex>
#include <string>
#include <vector>
#include <rclcpp/rclcpp.hpp>
#include <std_msgs/msg/string.hpp>
#include <nav2_costmap_2d/costmap_layer.hpp>

namespace pathfinder_iot_costmap_layer
{
struct RiskZone
{
  int x{0};
  int y{0};
  double radius{0.0};
  int severity{100};
  std::string policy{"BLOCK"};
};

class PathfinderRiskLayer : public nav2_costmap_2d::CostmapLayer
{
public:
  void onInitialize() override;
  void updateBounds(double robot_x, double robot_y, double robot_yaw,
                    double * min_x, double * min_y, double * max_x, double * max_y) override;
  void updateCosts(nav2_costmap_2d::Costmap2D & master_grid,
                   int min_i, int min_j, int max_i, int max_j) override;
  void matchSize() override;
  void reset() override;
  bool isClearable() override { return false; }

private:
  void riskMapCallback(const std_msgs::msg::String::SharedPtr msg);
  std::vector<RiskZone> zones_;
  std::vector<RiskZone> previous_zones_;
  std::mutex zones_mutex_;
  rclcpp::Subscription<std_msgs::msg::String>::SharedPtr risk_sub_;
  std::string risk_topic_{"/pathfinder/iot/risk_map"};
  int grid_width_{32};
  int grid_height_{24};
  double grid_resolution_m_{0.5};
  double origin_east_m_{0.0};
  double origin_north_m_{0.0};
  double stale_timeout_s_{5.0};
  rclcpp::Time last_update_{0, 0, RCL_ROS_TIME};
  bool received_map_{false};
  bool paused_{false};
};
}  // namespace pathfinder_iot_costmap_layer
