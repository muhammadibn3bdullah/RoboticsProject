#include "pathfinder_iot_costmap_layer/pathfinder_risk_layer.hpp"

#include <algorithm>
#include <cmath>
#include <functional>
#include <stdexcept>
#include <string>
#include <nlohmann/json.hpp>
#include <pluginlib/class_list_macros.hpp>

namespace pathfinder_iot_costmap_layer
{
using json = nlohmann::json;

void PathfinderRiskLayer::onInitialize()
{
  auto node = node_.lock();
  if (!node) {
    throw std::runtime_error("Costmap node expired while initializing PathfinderRiskLayer");
  }
  declareParameter("enabled", rclcpp::ParameterValue(true));
  declareParameter("risk_topic", rclcpp::ParameterValue(risk_topic_));
  declareParameter("grid_width", rclcpp::ParameterValue(grid_width_));
  declareParameter("grid_height", rclcpp::ParameterValue(grid_height_));
  declareParameter("grid_resolution_m", rclcpp::ParameterValue(grid_resolution_m_));
  declareParameter("origin_east_m", rclcpp::ParameterValue(origin_east_m_));
  declareParameter("origin_north_m", rclcpp::ParameterValue(origin_north_m_));
  declareParameter("stale_timeout_s", rclcpp::ParameterValue(stale_timeout_s_));
  node->get_parameter(name_ + ".enabled", enabled_);
  node->get_parameter(name_ + ".risk_topic", risk_topic_);
  node->get_parameter(name_ + ".grid_width", grid_width_);
  node->get_parameter(name_ + ".grid_height", grid_height_);
  node->get_parameter(name_ + ".grid_resolution_m", grid_resolution_m_);
  node->get_parameter(name_ + ".origin_east_m", origin_east_m_);
  node->get_parameter(name_ + ".origin_north_m", origin_north_m_);
  node->get_parameter(name_ + ".stale_timeout_s", stale_timeout_s_);

  if (grid_width_ < 2 || grid_height_ < 2 || grid_resolution_m_ <= 0.0 || stale_timeout_s_ <= 0.0) {
    throw std::runtime_error("Invalid Pathfinder risk-layer grid calibration or timeout");
  }
  matchSize();
  risk_sub_ = node->create_subscription<std_msgs::msg::String>(
    risk_topic_, rclcpp::QoS(10),
    std::bind(&PathfinderRiskLayer::riskMapCallback, this, std::placeholders::_1));
  current_ = false;
  RCLCPP_INFO(node->get_logger(), "Pathfinder IoT risk layer subscribed to %s", risk_topic_.c_str());
}

void PathfinderRiskLayer::riskMapCallback(const std_msgs::msg::String::SharedPtr msg)
{
  try {
    const auto payload = json::parse(msg->data);
    if (payload.value("schema", std::string()) != "roboroute.riskmap.v1" ||
        payload.value("type", std::string()) != "risk_map" || !payload.contains("zones") ||
        !payload["zones"].is_array() || payload["zones"].size() > 32) {
      throw std::runtime_error("Unsupported or oversized risk-map message");
    }
    const std::string mode = payload.value("mode", std::string("AUTO"));
    if (mode != "AUTO" && mode != "CAUTIOUS" && mode != "PAUSE") {
      throw std::runtime_error("Invalid Gateway risk-map mode");
    }
    std::vector<RiskZone> parsed;
    for (const auto & item : payload["zones"]) {
      RiskZone zone;
      zone.x = item.at("x").get<int>();
      zone.y = item.at("y").get<int>();
      zone.radius = item.at("radius_cells").get<double>();
      zone.severity = item.value("severity", 100);
      const std::string state = item.value("state", std::string("UNKNOWN"));
      zone.policy = (state == "BLOCKED" || state == "UNKNOWN") ? "BLOCK" :
        item.value("ground_policy", std::string("BLOCK"));
      if (zone.x < 0 || zone.x >= grid_width_ || zone.y < 0 || zone.y >= grid_height_ ||
          zone.radius < 0.0 || zone.radius > 8.0 || zone.severity < 0 || zone.severity > 100 ||
          (zone.policy != "BLOCK" && zone.policy != "PENALTY" && zone.policy != "CLEAR")) {
        throw std::runtime_error("Risk zone values outside configured bounds");
      }
      parsed.push_back(zone);
    }
    {
      std::lock_guard<std::mutex> lock(zones_mutex_);
      zones_ = std::move(parsed);
      paused_ = mode == "PAUSE";
      received_map_ = true;
      auto node = node_.lock();
      if (node) { last_update_ = node->get_clock()->now(); }
    }
    current_ = true;
  } catch (const std::exception & error) {
    auto node = node_.lock();
    if (node) {
      RCLCPP_WARN(node->get_logger(), "Rejected Pathfinder risk map: %s", error.what());
    }
  }
}

void PathfinderRiskLayer::matchSize()
{
  auto * master = layered_costmap_->getCostmap();
  resizeMap(master->getSizeInCellsX(), master->getSizeInCellsY(), master->getResolution(),
            master->getOriginX(), master->getOriginY());
}

void PathfinderRiskLayer::updateBounds(double, double, double,
  double * min_x, double * min_y, double * max_x, double * max_y)
{
  if (!enabled_) { return; }
  auto node = node_.lock();
  if (!node) { current_ = false; return; }
  std::vector<RiskZone> zones;
  bool got_map = false;
  bool paused = false;
  rclcpp::Time updated(0, 0, RCL_ROS_TIME);
  {
    std::lock_guard<std::mutex> lock(zones_mutex_);
    zones = zones_;
    got_map = received_map_;
    paused = paused_;
    updated = last_update_;
  }
  const auto now = node->get_clock()->now();
  current_ = got_map && (now - updated).seconds() <= stale_timeout_s_;

  // A stale Gateway or explicit PAUSE blocks the entire map until a fresh AUTO/CAUTIOUS
  // risk map arrives. This is intentionally fail-closed for physical navigation.
  resetMap(0, 0, getSizeInCellsX(), getSizeInCellsY());
  if (!current_ || paused) {
    *min_x = std::min(*min_x, getOriginX());
    *min_y = std::min(*min_y, getOriginY());
    *max_x = std::max(*max_x, getOriginX() + getSizeInMetersX());
    *max_y = std::max(*max_y, getOriginY() + getSizeInMetersY());
    for (unsigned int y = 0; y < getSizeInCellsY(); ++y) {
      for (unsigned int x = 0; x < getSizeInCellsX(); ++x) {
        setCost(x, y, nav2_costmap_2d::LETHAL_OBSTACLE);
      }
    }
    previous_zones_ = zones;
    return;
  }

  // Include last and current zone bounds so clearing a zone also refreshes its old cells.
  const auto include_bounds = [&](const RiskZone & zone) {
    const double center_x = origin_east_m_ + zone.x * grid_resolution_m_;
    const double center_y = origin_north_m_ + (grid_height_ - 1 - zone.y) * grid_resolution_m_;
    const double radius_m = std::max(0.5, zone.radius) * grid_resolution_m_;
    *min_x = std::min(*min_x, center_x - radius_m);
    *min_y = std::min(*min_y, center_y - radius_m);
    *max_x = std::max(*max_x, center_x + radius_m);
    *max_y = std::max(*max_y, center_y + radius_m);
  };
  for (const auto & zone : previous_zones_) { include_bounds(zone); }
  for (const auto & zone : zones) { include_bounds(zone); }

  // Rebuild this small layer from scratch so cleared zones are removed too.
  const double map_resolution = getResolution();
  for (const auto & zone : zones) {
    const double center_x = origin_east_m_ + zone.x * grid_resolution_m_;
    const double center_y = origin_north_m_ + (grid_height_ - 1 - zone.y) * grid_resolution_m_;
    const double radius_m = zone.radius * grid_resolution_m_;
    unsigned int mx, my;
    if (!worldToMap(center_x, center_y, mx, my)) { continue; }
    const int radius_cells = static_cast<int>(std::ceil(radius_m / map_resolution));
    for (int dy = -radius_cells; dy <= radius_cells; ++dy) {
      for (int dx = -radius_cells; dx <= radius_cells; ++dx) {
        if (std::hypot(dx * map_resolution, dy * map_resolution) > radius_m + 1e-9) { continue; }
        const int cx = static_cast<int>(mx) + dx;
        const int cy = static_cast<int>(my) - dy;
        if (cx < 0 || cy < 0 || cx >= static_cast<int>(getSizeInCellsX()) || cy >= static_cast<int>(getSizeInCellsY())) { continue; }
        if (zone.policy == "BLOCK") {
          setCost(static_cast<unsigned int>(cx), static_cast<unsigned int>(cy), nav2_costmap_2d::LETHAL_OBSTACLE);
        } else if (zone.policy == "PENALTY") {
          const unsigned char cost = static_cast<unsigned char>(140 + std::lround(zone.severity * 0.8));
          setCost(static_cast<unsigned int>(cx), static_cast<unsigned int>(cy), cost);
        }
      }
    }
  }
  previous_zones_ = zones;
}

void PathfinderRiskLayer::updateCosts(nav2_costmap_2d::Costmap2D & master_grid,
  int min_i, int min_j, int max_i, int max_j)
{
  if (!enabled_) { return; }
  updateWithMax(master_grid, min_i, min_j, max_i, max_j);
}

void PathfinderRiskLayer::reset()
{
  resetMap(0, 0, getSizeInCellsX(), getSizeInCellsY());
  current_ = false;
}

}  // namespace pathfinder_iot_costmap_layer

PLUGINLIB_EXPORT_CLASS(pathfinder_iot_costmap_layer::PathfinderRiskLayer, nav2_costmap_2d::Layer)
