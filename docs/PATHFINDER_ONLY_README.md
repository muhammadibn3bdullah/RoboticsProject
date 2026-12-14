<div align="center">

# PATHFINDER
### Ground Robot & Aerial Drone Navigation Lab — browser edition

**A browser-based robotics workbench for 2D ground navigation, 3D multirotor route planning, synthetic perception, and simulated trajectory following.**

</div>

---

This is the **Pathfinder only** edition. It contains the browser workbench: the 3D
viewport, the 2D grid editor, the four global planners, the drone voxel planner,
synthetic sensors, the path post-processors and the three trajectory controllers.

The IoT layer, the ESP32 firmware, the MQTT gateway and the ROS 2 / Gazebo / PX4
adapters are not part of this edition. Nothing in this folder needs them: the app runs
from static files in a browser tab.

## Requirements

- Python 3 (or any static file server) to serve the folder.
- Node.js 20 or later, only if you want to run the test suite.
- A browser with WebGL and internet access. Three.js `0.187.0`, OrbitControls and
  RoomEnvironment load from jsDelivr as ES modules through the import map in
  `index.html`. Without internet access, or if WebGL fails, the app falls back to the
  2D grid and shows the reason above the canvas; planning still works.

No package installation is needed.

## Run it

```bash
python3 -m http.server 4173
```

Open [http://localhost:4173](http://localhost:4173).

## Run the tests

```bash
npm test
```

This runs the planner, controller, perception and world-mapping tests with Node's
built-in test runner. The installed `package.json` exposes only `start` and `test`.

## How to use it

1. Pick `GROUND ROBOT` or `QUADROTOR DRONE` in the vehicle panel.
2. Drag on the 3D view to orbit and scroll to zoom; switch to `2D GRID` to paint walls,
   rough terrain and mud, or to move the start and goal cells.
3. Press `PLAN NAVIGATION` to run the selected planner. `COMPARE ALL PLANNERS` runs A*,
   Dijkstra, Weighted A* and Greedy on the same world model and fills the benchmark
   table.
4. Inspect the cost breakdown, the expanded-state overlay, the altitude profile in drone
   mode, and the synthetic sensor scan.
5. Press `EXECUTE TRAJECTORY` to follow the route with the selected controller
   (open-loop, PID, or the receding-horizon controller). `SIMULATE RANGE ALERT` injects
   a local obstacle while the robot is moving and re-plans from its current cell.
6. Use the map buttons for the default map, the warehouse layout, or a random cost map.

## What is in this folder

| Path | Contents |
|---|---|
| `index.html` | The workbench UI and the import map for Three.js |
| `src/app.js` | Application state, UI wiring, execution and re-planning |
| `src/pathfinding.js` | A*, Dijkstra, Weighted A*, Greedy, the drone voxel planner and the path post-processors |
| `src/scene3d.js` | The Three.js scene, procedural vehicle meshes, route tubes and risk volumes |
| `src/perception.js` | Synthetic LiDAR / RGB-D / point-return scanning |
| `src/control.js` | PID and receding-horizon control steps |
| `src/world3d-math.js` | Grid-to-world coordinate mapping |
| `src/styles.css` | Interface styling |
| `tests/` | Planner and world-mapping tests |

## Limitations

This is an educational simulator, not a robot driver. The grid planner approximates
motion; it does not model curvature limits, wheel slip, acceleration or real vehicle
dynamics. Speeds are grid cells per second, not metres per second. The drone cost terms
are planning proxies, not measured energy or a physical wind model. The 3D scene is a
visual digital twin, not a physics engine.

## License

See `LICENSE` in this folder.
