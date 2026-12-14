<div align="center">

# PATHFINDER
### Ground Robot & Aerial Drone Navigation Lab

<a href="assets/pathfinder-roboroute-demo.mp4">
  <img src="assets/pathfinder-roboroute-hero.gif" alt="Watch the Pathfinder and RoboRoute Sentinel demo: A* route planning, IoT hazard detection, dynamic re-planning, and ground robot / drone navigation" width="100%">
</a>

**▶ Click the animated preview to watch the full 13-second project demo (MP4).**

**A browser-based robotics workbench for 2D ground navigation, 3D multirotor route planning, synthetic perception, and simulated trajectory following.**

[Start here (Arabic)](docs/START_HERE_AR.md) · [Wokwi demo runbook (Arabic)](docs/WOKWI_DEMO_RUNBOOK_AR.md) · [Custom IoT proposal (PDF)](docs/RoboRoute_Sentinel_Custom_IoT_Proposal_AR.pdf) · [Run locally](#run-locally) · [Vehicle models](#vehicle-models)

</div>

---

## Overview

Pathfinder demonstrates the stages between representing a world and following a route. Select a ground robot or multirotor drone, inspect the environment in an interactive 3D digital-twin viewport, switch to a 2D occupancy / 3D voxel editor when precise cell editing is needed, run a global planner, inspect synthetic sensor returns, optimize the path, and simulate trajectory following with open-loop, PID, or a lightweight receding-horizon controller.

### Interactive 3D world view

The default browser view is a Three.js scene with a perspective camera, orbit / zoom controls, a warehouse-like environment, physically based materials, soft shadow mapping, reflective material response, detailed procedural rover and quadrotor meshes, obstacle geometry, route tubes, expanded search states, sensor returns, and IoT risk volumes. The 2D grid remains available as a separate editing view; both views use the same planner state and map coordinates.

The 3D scene is a **visual digital twin**, not a photorealistic physics engine. Vehicle motion is still driven by Pathfinder's browser simulation. The procedural vehicle meshes are educational models, not manufacturer-accurate CAD assets. For higher-fidelity robot geometry and real rigid-body dynamics, use the separate Gazebo / PX4 simulation adapters described below.

Three.js `0.187.0`, OrbitControls, and RoomEnvironment are bundled in [`vendor/three/`](vendor/three/README.md) and loaded through the import map in `index.html`, so the 3D viewport needs no internet connection. A browser with WebGL is still required. If WebGL initialization fails, Pathfinder falls back to the 2D grid planner and shows the reason above the canvas; the A* and local planning features remain available. The only remaining network request is the page font, which falls back to system fonts offline.

The browser remains an **educational simulator with an interactive 3D visualization layer**, but the repository now includes separate source adapters for ROS 2/Nav2/Gazebo and PX4 SITL. The browser itself does not command a physical vehicle. It publishes a metric local ENU mission over MQTT; a separately running bridge may then hand it to Nav2 or PX4 SITL. The adapters and their ROS-independent policy/math tests are included, but their ROS 2/Gazebo/PX4 runtime has not yet been built or launched in this environment.

## Demo video

The single animated preview above links to the full MP4 video. It shows the ground-robot baseline route, an IoT hazard event, Pathfinder replanning, and the drone's altitude-aware path. The route geometry is generated from this repository's planners. This is a scripted simulation showcase, not a live recording of Gazebo, PX4 SITL, Wokwi, or physical hardware..

## Vehicle models

### Ground robot — 2D navigation

The ground mode includes:

- Four- or eight-connected grid movement.
- Robot-footprint clearance through obstacle inflation.
- A configurable turn penalty and optional rough / mud terrain costs.
- Differential-drive wheel-speed telemetry derived from the simulated heading command.
- A feedback path follower with a collision-boundary safety stop.

This is still a grid approximation. It does not enforce a full curvature-bounded differential-drive model, wheel slip, acceleration limits, or physical wheel dynamics. The displayed speed is in grid cells per second, not metres per second.

### Multirotor drone — 3D voxel navigation

The drone planner searches states `(x, y, z)` in a 3D voxel volume. Obstacles are vertical columns with editable heights. The planner can climb above low barriers, route around tall barriers, reject an unavailable flight corridor, and maintain configurable altitude clearance. It also penalizes vertical motion and direction changes, prevents diagonal voxel-corner cutting, and shows a side profile of altitude versus obstacle height.

The cost model exposes configurable wind direction / strength, estimated energy, obstacle proximity risk, vertical movement, and direction-change costs. These are non-negative planning proxies, not measured energy consumption or a physical wind simulation. The model is multirotor-like: it permits hover-style position changes and vertical movement. It is not a fixed-wing aircraft model.

## Planning and trajectory optimization

Four global search strategies can be compared on the same world:

| Strategy | Evaluation | Optimality |
|---|---|---|
| A* | Accumulated cost plus an admissible distance heuristic | Optimal for the implemented non-negative cost model with heuristic weight 1 |
| Dijkstra | Accumulated cost only | Optimal for the implemented non-negative cost model |
| Weighted A* | Accumulated cost plus a weighted heuristic | Not guaranteed optimal |
| Greedy Best-First | Heuristic estimate only | Not guaranteed optimal |

A* uses `f(n) = g(n) + h(n)`. Ground mode uses Manhattan or octile distance depending on movement connectivity; drone mode uses Euclidean 3D distance.

Choose a path post-processor from the **Trajectory Optimizer** selector:

- **Quadratic Bézier:** rounds drone path corners with sampled quadratic segments. Ground mode retains its line-of-sight shortcut smoother for this option.
- **Cubic B-Spline:** samples a clamped cubic B-spline through the waypoint control polygon.
- **Elastic Band:** iteratively balances path smoothness and obstacle repulsion.

All generated samples are checked against grid / voxel obstacles and map bounds. If a candidate is unsafe, the optimizer falls back to the original collision-free grid path. These are educational geometric post-processors, not dynamically feasible trajectory optimizers or time-parameterized spline solvers.

## Synthetic perception: LiDAR, RGB-D, and point returns

The perception panel offers two ray-cast modes:

- **2D LiDAR:** emits a simulated 270-degree azimuth scan and records the first obstacle return per ray.
- **RGB-D depth samples:** projects a simplified vertical set of depth samples from the height of the first obstacle return.

The scan can be triggered manually and is refreshed periodically during trajectory execution. The returned points and rays are drawn over the map. Range is adjustable in grid cells.

Important: the measurements are generated from the simulator's existing obstacle map. This demonstrates ray casting, range returns, and point-cloud visualization, but it does **not** read a camera or LiDAR, reconstruct an unknown world, produce calibrated RGB images, simulate sensor noise / calibration, or run a SLAM pipeline. The RGB-D mode is a depth-sampling approximation, not a physically rendered camera.

## Trajectory following: open-loop, PID, and MPC-lite

Select the controller before executing a route:

- **Open-loop:** animates the planned route directly.
- **PID path follower:** applies heading-error feedback with bounded angular velocity and an anti-windup integral term. Drone altitude is followed by a separate proportional altitude correction.
- **MPC-lite:** evaluates a small set of planar speed / turn-rate candidates over a short prediction horizon and chooses the lowest-cost candidate. Drone altitude remains handled by the simple altitude correction.

A collision-boundary guard stops controlled motion if the simulated vehicle enters a blocked cell or flight column. The MPC-lite implementation is intentionally small and pedagogical: it is not a full nonlinear 3D MPC with calibrated vehicle dynamics, constraints, disturbance estimation, or a stability proof.

## Local safety response

A simulated local range alert can inject an unexpected obstacle near the vehicle, update the world model, interrupt the current route, and request a new global plan from the current approximate pose. This remains an event-driven demonstration; it is not a continuously running independent local planner such as velocity obstacles, potential fields, or a production collision-avoidance stack.

## Integration adapters: MQTT, ROS 2, Gazebo, and PX4 SITL

Use the **IoT & simulation bridge** panel to connect Pathfinder to the RoboRoute Sentinel MQTT Gateway. The Gateway's `roboroute.riskmap.v1` message becomes hard-blocked / penalized cells for the ground planner and altitude-banded restrictions for the drone planner. Mission publishing is enabled only after a fresh Gateway risk map arrives; the browser also rate-limits mission publishes to at most one per 1.1 seconds.

- **Ground Robot:** `integrations/ros2_ground/pathfinder_ground_bridge` receives ground missions and submits them to Nav2's `NavigateThroughPoses` action. The Gazebo Harmonic starter world contains a differential-drive rover and LiDAR. `pathfinder_iot_costmap_layer` maps Gateway risk zones into the Nav2 global costmap.
- **Drone:** `integrations/px4_drone/pathfinder_px4_bridge` validates drone missions and converts ENU metres into PX4 local NED setpoints. It subscribes to the Gateway risk map, rejects blocked routes, and requests a hold if a later map blocks the remaining route or becomes stale. It is **dry-run by default**, and it never sends an ARM command. Offboard mode is opt-in for PX4 SITL only. Global Gateway `PAUSE` blocks the full mission; a stale map triggers Hold.
- **IoT:** `integrations/iot_roboroute_sentinel` contains two ESP32 MicroPython sensor nodes and a separate ESP32 MicroPython decision Gateway, each with its own Wokwi project source files.
- **AirSim:** `integrations/airsim/README.md` records a future optional backend contract. It is not yet implemented; the initial shared physics target is Gazebo.

The mission contract uses a local ENU frame and metres. The ROS Nav2 map origin and PX4 local NED origin must be calibrated to the same physical/simulated reference; the default zero offsets are demonstration settings, not georeferencing. The ROS 2 costmap plugin has not been compiled here and the PX4 bridge has not been run against SITL. A browser-only route plan is not sufficient to command a real robot or aircraft.

## Cross-platform installers

Choose the edition in the installer: **Pathfinder only** for the local browser workbench, or **Complete project + IoT** for the ESP32/Wokwi firmware and robotics adapter sources.

| OS | Installer | Example |
|---|---|---|
| Linux | [`install-linux.sh`](install-linux.sh) | `bash install-linux.sh --mode full-iot` |
| Windows | [`install-windows.ps1`](install-windows.ps1) | `./install-windows.ps1 -Mode full-iot` |
| macOS | [`install-macos.sh`](install-macos.sh) | `bash install-macos.sh --mode full-iot` |

See [Cross-platform installation](docs/INSTALLATION.md) for prerequisites, one-command downloads, edition differences, and troubleshooting. The installer needs Python 3.10+ and opens the app on localhost. Node.js 20+ is optional for tests. Wokwi cloud projects and large ROS 2 / Gazebo / PX4 runtimes are not provisioned automatically.

Run an installer without cloning the repository first:

- Linux: `curl -fsSL https://raw.githubusercontent.com/muhammadibn3bdullah/RoboticsProject/main/install-linux.sh -o install-linux.sh && bash install-linux.sh`
- macOS: `curl -fsSL https://raw.githubusercontent.com/muhammadibn3bdullah/RoboticsProject/main/install-macos.sh -o install-macos.sh && bash install-macos.sh`
- Windows PowerShell: `Invoke-WebRequest https://raw.githubusercontent.com/muhammadibn3bdullah/RoboticsProject/main/install-windows.ps1 -OutFile install-windows.ps1; Set-ExecutionPolicy -Scope Process Bypass; .\install-windows.ps1`

Each command asks whether to install **Pathfinder only** or **Complete project + IoT**. You can also pass `--mode path` / `--mode full-iot` on Linux and macOS, or `-Mode path` / `-Mode full-iot` on Windows.

## Integration setup

For the custom CS412 IoT alternative, read the [Arabic Wokwi demo runbook](docs/WOKWI_DEMO_RUNBOOK_AR.md) before creating the three separate ESP32 projects. The submission-ready [two-page project proposal (PDF)](docs/RoboRoute_Sentinel_Custom_IoT_Proposal_AR.pdf) and editable [DOCX source](docs/RoboRoute_Sentinel_Custom_IoT_Proposal_AR.docx) are included in `docs/`.

See:

- [`integrations/iot_roboroute_sentinel/README.md`](integrations/iot_roboroute_sentinel/README.md) - Wokwi projects, MQTT topics, Gateway rules, test cases, security and demo.
- [`integrations/ros2_ground/README.md`](integrations/ros2_ground/README.md) - ROS 2 Jazzy / Nav2 / Gazebo Harmonic setup and costmap plugin.
- [`integrations/px4_drone/README.md`](integrations/px4_drone/README.md) - PX4 SITL, uXRCE-DDS and safe dry-run/offboard setup.
- [`integrations/airsim/README.md`](integrations/airsim/README.md) - optional future backend design.

## Run locally

Requirements: Python 3 for the local static server and Node.js 20 or later for the test suite.

```bash
git clone https://github.com/muhammadibn3bdullah/RoboticsProject.git
cd RoboticsProject
python3 -m http.server 4173
```

Open [http://localhost:4173](http://localhost:4173).

Run the local planner and integration-policy tests in another terminal:

```bash
npm run test:all
```

This runs the browser algorithm tests, the MQTT contract and codec tests, plus the offline Gateway, Ground bridge and PX4 bridge suites. It does not launch Wokwi, Gazebo or PX4 SITL.

To exercise the IoT chain itself, run the three ESP32 firmwares on this machine through the public broker:

```bash
npm run sim:iot
```

It starts Node A, Node B and the Gateway from their Wokwi source files, drives the sensors through CLEAR, BLOCKED and CAUTIOUS, and checks that the browser MQTT modules receive the risk maps and that the Gateway follows an operator command. See [`integrations/iot_roboroute_sentinel/sim/README.md`](integrations/iot_roboroute_sentinel/sim/README.md).

No package installation is needed to run the browser simulator.

## How to use

1. Select **GROUND ROBOT** or **QUADROTOR DRONE**.
2. Draw or erase obstacles. In drone mode, set obstacle heights and the flight ceiling.
3. Move the start and goal markers.
4. Choose A*, Dijkstra, Weighted A*, or Greedy Best-First.
5. Set clearance, turn cost, and (for the drone) wind, energy, and risk weights.
6. Select Bézier, B-Spline, or Elastic Band and enable / disable smoothing.
7. Select **SCAN ENVIRONMENT** to view synthetic LiDAR or RGB-D point returns.
8. Select **PLAN NAVIGATION** to inspect the search and optimized route.
9. Choose Open-loop, PID, or MPC-lite, then select **EXECUTE TRAJECTORY**.
10. Use **SIMULATE RANGE ALERT** during execution to inject an unexpected obstacle and trigger global replanning.
11. Connect MQTT to RoboRoute Sentinel, receive the Gateway risk map, and select **APPLY RISK MAP & RE-PLAN**.
12. Use **PUBLISH PLANNED MISSION TO SIMULATOR** to send a metric ENU mission to the appropriate ROS 2 or PX4 SITL bridge.
13. Run **COMPARE ALL PLANNERS** to compare cost, expanded states, planning time, and optimality guarantees.
14. Only after the ROS 2/Gazebo or PX4 SITL stack is separately installed and running, publish the mission to its bridge; start with the documented dry-run mode.

## Reading the results

| Metric | Meaning |
|---|---|
| Planned cost | Sum of enabled movement, terrain, vertical, turn, energy, wind, and obstacle-risk costs |
| Geometric / flight distance | Ground-plane or 3D grid distance, without extra planning penalties |
| Heading / direction changes | Direction transitions in the grid path |
| States expanded | Search states expanded by the global planner |
| Planning time | Time spent in the local browser search routine |
| Trajectory samples | Waypoints retained or generated after optional smoothing |
| Re-plans | Global route updates after simulated dynamic-obstacle alerts |
| Returned points | Synthetic ray-cast hits from the current map model |

The browser planner uses grid cells and altitude levels. The mission bridge converts them to metres only from the user-supplied calibration fields; the default origins are examples, not georeferencing.

## Project structure

```text
RoboticsProject/
├── index.html
├── src/
│   ├── app.js
│   ├── scene3d.js
│   ├── world3d-math.js
│   ├── control.js
│   ├── perception.js
│   ├── pathfinding.js
│   ├── integration/
│   │   ├── contracts.js
│   │   └── mqtt_ws.js
│   └── styles.css
├── assets/
│   └── pathfinder-3d-hero.svg
├── vendor/
│   └── three/ (bundled Three.js 0.187.0 and addons)
├── tests/
│   ├── pathfinding.test.js
│   ├── world3d-math.test.js
│   └── integration.test.js
├── docs/
│   ├── PROJECT_BRIEF_AR.md
│   ├── SENSOR_AND_CONTROL_MODEL.md
│   ├── ROBOROUTE_SENTINEL_BRIEF.md
│   └── DEMO_CHECKLIST.md
├── integrations/
│   ├── iot_roboroute_sentinel/ (two nodes + ESP32 Gateway Wokwi projects, plus sim/ runner)
│   ├── ros2_ground/ (Nav2 bridge, Gazebo model/world, IoT costmap plugin)
│   ├── px4_drone/ (PX4 SITL bridge and ENU/NED conversion)
│   └── airsim/ (optional future backend specification)
├── .github/workflows/
│   └── pages.yml
├── package.json
├── install-linux.sh
├── install-macos.sh
├── install-windows.ps1
├── scripts/
│   ├── install-unix.sh
│   ├── render_roboroute_demo.py
│   └── demo_routes.json
└── README.md
```

## Limitations and next extensions

- Connect real or physically simulated LiDAR / RGB-D sources and maintain an unknown / probabilistic occupancy map.
- Add sensor noise, calibration, depth-camera projection, point-cloud filtering, and SLAM / map registration.
- Replace the simplified ground model with Hybrid A* or a state lattice that enforces curvature and steering limits.
- Add time parameterization and dynamically feasible spline optimization with acceleration, velocity, jerk, climb, and yaw-rate constraints.
- Develop a full 3D MPC / local collision-avoidance layer using a calibrated multirotor model.
- Build and run the ROS 2/Nav2/Gazebo packages on the target Ubuntu setup, including the custom C++ costmap layer, localization, TF and controller tuning.
- Build and validate the PX4 SITL bridge against one matching PX4 / `px4_msgs` release and Gazebo model; keep hardware operation out of scope.
- Create and publicly share the three Wokwi cloud projects, then run the live MQTT scenarios and replace placeholders with real links/results.
- Implement and test the optional AirSim adapter after the shared Gazebo mission contract is stable.
- Model wind fields, turbulence, no-fly zones, GPS drift, and uncertain occupancy updates.

See [`docs/PROJECT_BRIEF_AR.md`](docs/PROJECT_BRIEF_AR.md) for the Arabic comparison with the supplied video transcript and the demonstration outline.

---

<div align="center">

**PATHFINDER · Plan safely. Navigate intelligently.**

</div>