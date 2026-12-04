# RoboRoute Sentinel - Project Description

## Problem and users
Autonomous mobile robots and drones may navigate using a map that becomes outdated when
people, temporary obstacles, slippery surfaces or unsafe landing areas appear. Static
path planners can therefore keep following a route that is no longer appropriate.
The intended users are robotics students and developers who need an inexpensive way to
observe hazards and feed them into a navigation planner.

## Proposed solution
RoboRoute Sentinel is a custom IoT safety layer for Pathfinder. Two ESP32 MicroPython
sensor nodes publish simulated environment readings to a separate ESP32 MicroPython
Gateway through MQTT. The Gateway validates each reading, rejects replayed or invalid
messages, detects stale nodes, fuses sensor data and classifies map zones as CLEAR,
CAUTION, BLOCKED or UNKNOWN. It sends actuator commands back to the nodes and publishes
an application-level risk map. Pathfinder interprets the same risk map differently for
a ground robot and a multirotor drone.

## Architecture

```text
Node A: HC-SR04 + PIR + Emergency switch --MQTT--+
                                                  |
Node B: Grip potentiometer + Landing switch --MQTT+--> ESP32 Gateway
                                                        | rules / validation
Browser MQTT client --commands-------------------------+ decision engine
                                                        | risk_map / decision
                                                        v
                                      Pathfinder browser planner
                                        |                   |
                               Ground Robot              Drone
                                  |                        |
                             ROS 2 / Nav2              ROS 2 / PX4 SITL
                                  |                        |
                              Gazebo Harmonic physics simulation
```

Each node and the Gateway is a separate Wokwi ESP32 MicroPython project. There is no
hardware, no paid service and no direct node-to-node communication. All node/Gateway
communication uses the MQTT broker. The Gateway owns the decisions; nodes only sense,
publish and execute actuator commands.

## Gateway decisions
- A missing or stale sensor node becomes UNKNOWN and fails closed as BLOCKED. Per-boot session IDs let the Gateway reset sequence tracking safely after an ESP32 reboot.
- Human presence, emergency input or a near obstacle blocks the affected route segment.
- A near-field obstacle or low traction can create CAUTION and an additional ground cost.
- An unsafe landing switch blocks the drone's landing altitude band while allowing a
  higher route where the map and flight ceiling permit it.
- The browser client can set AUTO, CAUTIOUS or PAUSE, or adjust bounded thresholds.

## New features beyond the standard lab examples

1. **Platform-aware hazard projection:** a single Gateway risk map becomes blocked/cost cells for a 2D ground robot, but altitude-banded voxel restrictions or penalties for a 3D drone.
2. **Fail-closed freshness and restart handling:** stale/missing nodes become UNKNOWN/BLOCKED, global PAUSE blocks the entire planner, and per-boot session IDs allow safe sequence reset after ESP32 restart.
3. **Robotics handoff:** the same MQTT map informs Pathfinder, with separate mission adapters prepared for Nav2 ground navigation and PX4 SITL drone simulation.

## MQTT topics
| Topic | Publisher | Subscriber | Payload |
|---|---|---|---|
| `<prefix>/nodes/zone_a/telemetry` | Node A | Gateway | distance, PIR, emergency, sequence, boot session ID |
| `<prefix>/nodes/zone_b/telemetry` | Node B | Gateway | grip, landing switch, sequence, boot session ID |
| `<prefix>/nodes/+/command` | Gateway | matching node | actuator state |
| `<prefix>/gateway/risk_map` | Gateway | Pathfinder / ROS 2 / PX4 | risk zones and navigation policy |
| `<prefix>/gateway/decision` | Gateway | Pathfinder | global risk decision |
| `<prefix>/browser/command` | Browser MQTT client | Gateway | allow-listed control command |
| `<prefix>/pathfinder/mission` | Pathfinder | simulator bridge | metric ENU waypoints |

## Test plan
The current local verification run passes 85 of 85 tests: 50 Pathfinder JavaScript tests,
10 Gateway logic tests, 10 ground bridge policy/conversion tests, and 15 PX4 bridge
mission/conversion tests. These are offline unit tests. The ROS 2/Gazebo/PX4 runtimes have
not been built or launched in this environment. The separate Wokwi cloud projects still
need to be created and run by the student team. Record actual Wokwi outcomes
for safe readings, human/emergency detection, close obstacle, low traction, unsafe landing,
stale node, browser PAUSE/AUTO, and rejected malformed commands before final submission.

## Security and network
The prototype uses a distinct team topic prefix, exact node identity and topic matching,
schema/range validation, per-boot session IDs with sequence/replay checks, bounded browser
commands, payload size limits, and rate limiting. PAUSE blocks all navigation, and stale
Gateway data fails closed. The public demo broker is unauthenticated and unencrypted, so it remains
vulnerable to topic guessing and message injection. A real deployment should use a private
Wi-Fi 6 network and local MQTT broker with TLS, per-device credentials and topic ACLs; a
wired Ethernet sensor/gateway network is an alternative for fixed infrastructure.

## Submission items still to complete
1. Create three separate public Wokwi projects from the `node_obstacle`, `node_surface` and
   `gateway` folders; paste the real share links into `WOKWI_LINKS_TO_FILL.txt`.
2. Run every test scenario and fill the actual-result column in the IoT README.
3. Record a 5-10 minute demo, export the project files, report PDF and video to a shared
   Google Drive folder, set Anyone with the link - Viewer, and submit one folder URL.
4. Replace the contribution table placeholders with each member's real work. Do not assign
   fictional names or claim unperformed work.
