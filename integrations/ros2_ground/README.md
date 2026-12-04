# Pathfinder Ground Robot · ROS 2 + Nav2 + Gazebo Harmonic

This adapter is a simulation integration scaffold for the Ground Robot profile.
It does not emulate a real robot controller inside the browser: a ROS 2/Nav2 stack
must be running and connected to the Gazebo model.

## Recommended compatible baseline

- Ubuntu 24.04 (Noble)
- ROS 2 Jazzy Jalisco
- Gazebo Harmonic
- Nav2 packages for Jazzy

## Workspace build

```bash
mkdir -p ~/pathfinder_ros2_ws/src
cp -r integrations/ros2_ground/pathfinder_ground_bridge ~/pathfinder_ros2_ws/src/
cp -r integrations/ros2_ground/pathfinder_iot_costmap_layer ~/pathfinder_ros2_ws/src/
cd ~/pathfinder_ros2_ws
rosdep install --from-paths src --ignore-src -r -y
colcon build --symlink-install
source install/setup.bash
```

The costmap plugin also needs the system `nlohmann-json3-dev` development package.

## Start sequence

1. Set `GZ_SIM_RESOURCE_PATH` to include `integrations/ros2_ground/gazebo/models`.
2. Start the `warehouse.sdf` world with Gazebo Harmonic.
3. Start `ros_gz_bridge` using `gazebo/ros_gz_bridge.launch.py`.
4. Start a Nav2 stack configured with the robot TF tree (`map -> odom -> base_link -> lidar_link`), odometry, `/scan`, and a map/localization source. The `bridge.launch.py` file also starts `odom_tf`, which publishes `odom -> base_link` from Gazebo odometry and a static `base_link -> lidar_link` transform. Use SLAM Toolbox or a supplied map/localization source to provide `map -> odom`.
5. Load `pathfinder_iot_costmap_layer/PathfinderRiskLayer` in the Nav2 global costmap using `config/nav2_risk_layer.yaml`.
6. Start the MQTT bridge:

```bash
ros2 launch pathfinder_ground_bridge bridge.launch.py
```

7. In Pathfinder, select Ground Robot, connect MQTT, plan, then publish the mission.

## Interfaces

- MQTT mission: `<topic_prefix>/pathfinder/mission` (`pathfinder.mission.v1`, ENU metres)
- MQTT risk map: `<topic_prefix>/gateway/risk_map` (`roboroute.riskmap.v1`)
- ROS 2 mission action: `navigate_through_poses` (`nav2_msgs/action/NavigateThroughPoses`)
- ROS 2 risk topic: `/pathfinder/iot/risk_map` (`std_msgs/msg/String`)
- Nav2 plugin: `pathfinder_iot_costmap_layer/PathfinderRiskLayer`

The risk-layer grid calibration (28 x 18 cells by default, resolution and origin) must match the
Pathfinder map calibration. The bridge refuses missions when Nav2's action server is
not ready. The browser MQTT risk-map consumer still provides local Pathfinder planning
independently of ROS 2.

## Important limitations

The included SDF is a starter differential-drive model, not a calibrated physical robot.
A production Nav2 configuration still needs a map, localization/SLAM, robot-specific TF,
controller/planner parameters, and footprint tuning. The costmap plugin is source code
for the ROS 2/Jazzy environment and has not been compiled in this container because ROS 2
and Gazebo are not installed here.
