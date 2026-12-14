# Pathfinder + RoboRoute Sentinel Demo Checklist

## Before the demo
- [ ] Run `npm run sim:iot` once on the demo machine and confirm it reports PASS (it exercises the same firmware and broker without Wokwi).
- [ ] Replace `team_demo_7f31` with a unique team prefix in Node A, Node B, Gateway, Pathfinder UI and ROS 2 launch arguments.
- [ ] Create three individual public Wokwi MicroPython ESP32 projects.
- [ ] Verify that each project can connect to `broker.emqx.io` through Wokwi networking.
- [ ] Start Node A, Node B and the independent Gateway.
- [ ] Check that each topic publishes at no more than one message per second.
- [ ] Open Pathfinder and connect using `wss://broker.emqx.io:8084/mqtt` and the same prefix.
- [ ] Keep the ROS 2 / PX4 demonstration in dry-run unless a prepared SITL environment is available.

## Demonstration order (5-10 minutes)
- [ ] Explain why a static route becomes unsafe when the environment changes.
- [ ] Show Node A's distance, presence and emergency input.
- [ ] Show Node B's simulated grip and unsafe landing input.
- [ ] Show Gateway validation, current readings, risk classification and actuator commands.
- [ ] Trigger CAUTION and BLOCKED conditions and show dynamic zones in Pathfinder.
- [ ] Compare a ground-robot replan with a drone plan that can route above a low-altitude risk zone.
- [ ] Send PAUSE and CAUTIOUS commands from the browser MQTT client.
- [ ] Stop one node and wait for the UNKNOWN/fail-closed response.
- [ ] Explain the security measure and remaining risk from the public broker.

## Final submission
- [ ] Replace all Wokwi link placeholders with real public project URLs.
- [ ] Fill the actual-result field in the test table using observed Wokwi outcomes.
- [ ] Add real team-member contributions.
- [ ] Include the 1-2 page PDF and source project folders.
- [ ] Include the demo video.
- [ ] Check Google Drive access: Anyone with the link - Viewer.
