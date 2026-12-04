# Optional AirSim Backend (deferred)

AirSim is intentionally deferred and is not part of the current implemented or tested integration.
Pathfinder first targets one shared Gazebo Harmonic environment: Nav2 controls the
Ground Robot and PX4 SITL controls the Multirotor. This avoids duplicate simulator
adapters before the shared mission contract is stable.

Possible future adapter contract (design notes only):

- Input: `pathfinder.mission.v1`, ENU metres, vehicle = `ground` or `drone`.
- Read: AirSim vehicle pose and sensor state through the simulator API.
- Convert coordinates explicitly between Pathfinder ENU, AirSim NED and vehicle body frames.
- Convert path to AirSim car controls or multirotor position/velocity commands.
- Publish execution state and failures back to the Pathfinder dashboard.
- Reuse the same IoT risk-map contract (`roboroute.riskmap.v1`) so the browser and Gateway
  do not depend on which physics backend is active.

No AirSim runtime adapter, AirSim binary, or AirSim integration test is included yet. Treat
this folder as an integration specification, not an implemented backend.
