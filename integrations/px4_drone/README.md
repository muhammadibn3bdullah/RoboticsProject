# Pathfinder Drone · PX4 SITL + Gazebo + ROS 2

This is a drone-only bridge from Pathfinder's metric local ENU mission contract to PX4's
local NED position setpoints. It is intended for PX4 **Software-In-The-Loop (SITL)**,
not for a physical aircraft.

## Recommended baseline

Use Ubuntu 24.04, ROS 2 Jazzy, Gazebo Harmonic, a PX4-Autopilot checkout, a matching
`px4_msgs` checkout, and Micro XRCE-DDS Agent. The PX4 firmware and `px4_msgs` definitions
must come from compatible releases; do not mix unrelated message definitions.

## Build the PX4 ROS 2 workspace

```bash
mkdir -p ~/pathfinder_px4_ws/src
cp -r integrations/px4_drone/pathfinder_px4_bridge ~/pathfinder_px4_ws/src/
# Clone/build px4_msgs from the same PX4 release/branch used by PX4-Autopilot.
cd ~/pathfinder_px4_ws
rosdep install --from-paths src --ignore-src -r -y
colcon build --symlink-install
source install/setup.bash
```

## Start SITL

Terminal 1, from PX4-Autopilot:

```bash
make px4_sitl gz_x500
```

Terminal 2, start the XRCE-DDS agent using the same UDP port configured in PX4:

```bash
MicroXRCEAgent udp4 -p 8888
```

Terminal 3, start Pathfinder's adapter in dry-run mode:

```bash
ros2 launch pathfinder_px4_bridge bridge.launch.py
```

Dry-run is the default: it validates a mission, converts ENU to NED, publishes a preview
status, and does not publish PX4 control setpoints or vehicle commands.

## Explicit SITL Offboard opt-in

Only after confirming the PX4 instance is a disposable SITL process, enable the bridge:

```bash
ros2 launch pathfinder_px4_bridge bridge.launch.py \
  sitl_acknowledged:=true enable_sitl_offboard:=true
```

This streams position setpoints and requests PX4 Offboard mode after a pre-stream period. The bridge requires `OffboardControlMode` to be streamed before setpoints, and publishes control setpoints only while Offboard is explicitly enabled.
It deliberately does **not** send an ARM command; arming remains a manual action inside
QGroundControl for the SITL instance. Do not use this bridge with a real vehicle. It has
not been flight-tested and does not implement geofencing, battery/RC failsafes, a full
state estimator, or independent flight termination logic.

## IoT integration and safety behavior

The bridge subscribes to:

- `<prefix>/pathfinder/mission`
- `<prefix>/gateway/risk_map`

A fresh risk map is required by default before a mission is accepted. Blocked/unknown zones intersecting a waypoint or any continuous segment of the remaining route reject the mission; if a newer map blocks an
active route, the bridge stops advancing and requests a hold setpoint at the latest
PX4 local position. If the Gateway map becomes stale, the mission enters a hold state.
A global Gateway `PAUSE` blocks every mission. The route intersection check samples/interpolates segment altitude against the configured hazard band. This remains an integration-level safety policy that must be verified in SITL.

Coordinate mapping:

- Pathfinder publishes ENU: east, north, altitude in metres.
- PX4 local position uses NED: north, east, down.
- `origin_east_m`, `origin_north_m`, `origin_altitude_m` parameters map Pathfinder's
  local frame into the PX4 local origin; default values are zero and must be calibrated.
- Drone waypoint altitude defaults to at least 1.5 m in the PX4 mission validator.

The PX4 bridge test suite covers ENU/NED conversion, yaw, schema/vehicle validation,
altitude envelope, waypoint/grid bounds, boot-session sequence handling, PAUSE/staleness,
and continuous route-segment intersection against altitude-banded IoT hazards. SITL runtime behavior still requires testing
on the target Ubuntu / ROS 2 / PX4 installation.
