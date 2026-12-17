# RoboRoute Sentinel - IoT Environment Safety for Pathfinder

A custom CS412 IoT project designed to support a ground robot and a quadrotor drone.
It is not one of the stock ideas: it adds a distributed safety layer to the Pathfinder
robotics path planner. ESP32 sensor beacons report hazards; a separate ESP32 Gateway
validates, fuses and classifies them; Pathfinder converts the Gateway risk map into
platform-aware navigation constraints.

## Wokwi project layout

Create **three separate public Wokwi ESP32 MicroPython projects** from the official
[ESP32 MicroPython template](https://wokwi.com/projects/new/micropython-esp32). Copy
`main.py`, `diagram.json` and `simple.py` into each project. The Gateway also needs
`risk_engine.py`. Wokwi automatically starts `main.py`; additional `.py` modules in the
project can be imported normally. `simple.py` is a vendored copy of `umqtt.simple`
(micropython-lib, MIT) kept in every folder so each project carries its MQTT client as a
project file; nothing is installed in the MicroPython REPL.

1. `node_obstacle/` - Node A, ultrasonic range + PIR + emergency switch.
2. `node_surface/` - Node B, potentiometer (simulated surface grip) + unsafe-landing switch.
3. `gateway/` - independent ESP32 decision gateway with its own CLEAR/ALERT LEDs and buzzer.

These are source projects ready to import. The repository does not claim to contain
pre-created Wokwi cloud projects: each project must be saved and made public from the
student's Wokwi account, then its real share URL must be added to `WOKWI_LINKS_TO_FILL.txt`.

## Run the chain on one machine, without Wokwi

`npm run sim:iot` executes these same three firmware files on your computer
against the public broker, drives the sensors through CLEAR, BLOCKED and
CAUTIOUS, and checks the browser MQTT modules with a Node probe. It prints
`RESULT: PASS` when the browser side received a CLEAR map, a BLOCKED map and the
CAUTIOUS mode the browser requested. See [`sim/README.md`](sim/README.md) for
what is real (firmware, broker, browser modules) and what is emulated (the ESP32
pins). Use it to check the MQTT path before a Wokwi demo; it does not replace
recording the nine Wokwi scenarios below.

## Network and topic design

Demo broker: `broker.emqx.io:1883` (public, unencrypted MQTT for simulation only).
Browser MQTT: `wss://broker.emqx.io:8084/mqtt`.
Example prefix: `cs412/roboroute_sentinel/team_demo_7f31`. Replace it with a unique
team prefix in Node A, Node B, Gateway, and the Pathfinder UI. Also change all three
`CLIENT_ID` values to unique values for your team (one each for zone A, zone B, and the
Gateway); otherwise two teams using the same MQTT client ID can disconnect each other.

| Topic | Publisher | Subscriber | Payload |
|---|---|---|---|
| `<prefix>/nodes/zone_a/telemetry` | Node A | Gateway | `roboroute.telemetry.v1`: range, presence, emergency, sequence, session_id |
| `<prefix>/nodes/zone_b/telemetry` | Node B | Gateway | `roboroute.telemetry.v1`: grip %, landing unsafe, sequence, session_id |
| `<prefix>/nodes/zone_a/command` | Gateway | Node A | `roboroute.command.v1`: CLEAR / CAUTION / BLOCKED / UNKNOWN |
| `<prefix>/nodes/zone_b/command` | Gateway | Node B | `roboroute.command.v1`: CLEAR / CAUTION / BLOCKED / UNKNOWN |
| `<prefix>/gateway/risk_map` | Gateway | Pathfinder browser, ROS 2 ground bridge, PX4 bridge | `roboroute.riskmap.v1`: zones and platform policies |
| `<prefix>/gateway/decision` | Gateway | Pathfinder browser | global decision, speed scale, counts |
| `<prefix>/gateway/status` | Gateway | Pathfinder browser | online state and mode |
| `<prefix>/browser/command` | Browser MQTT client | Gateway | allow-listed mode / threshold changes |
| `<prefix>/pathfinder/clearance_request` | Pathfinder browser | Gateway | `roboroute.clearance_request.v1`: request id, mission id, hop, pose |
| `<prefix>/gateway/clearance` | Gateway | Pathfinder browser | `roboroute.clearance.v1`: CLEAR/HOLD, reason, speed scale, risk sequence |
| `<prefix>/pathfinder/mission` | Pathfinder browser | ground bridge or PX4 bridge | `pathfinder.mission.v1`: ENU metre waypoints |

## Gateway decision logic

- A missing or stale node (5 seconds) becomes UNKNOWN and is treated as BLOCK.
- Person presence, emergency switch, or an obstacle within 45 cm blocks the ground route
  and the drone's configured low-altitude band.
- An obstacle in the near field creates CAUTION and a cost penalty.
- Grip below the configured threshold raises a ground cost penalty; very low grip or
  an unsafe landing switch blocks the ground cell and the drone landing-height band.
- Browser modes: AUTO, CAUTIOUS, PAUSE. Distance and grip thresholds are range-checked.
- Gateway publishes a risk map, a global decision, node actuator commands and status.
- Gateway answers a clearance request for one hop of an executing route: CLEAR only for a
  decision that is CLEAR or CAUTION (CAUTION carries the reduced speed scale), HOLD with a
  reason otherwise. The answer is computed at reply time from the readings that are fresh
  then, so it can revoke as well as grant.

Each ESP32 sends a `session_id` derived from its hardware identifier, its boot time and a
random per-boot nonce. The Gateway resets the per-node sequence counter when a new session
appears, and it also resyncs a node whose sequence jumps backwards after a silence, so a
node that restarts while the Gateway keeps running is accepted instead of being locked out
as a replay. A repeated sequence inside one session is still rejected.

The risk zones are demonstration coordinates on the Pathfinder 28 x 18 grid: zone A at
(12, 5), zone B at (19, 11). Adjust them in `gateway/risk_engine.py` to match a changed map.

## How it integrates with robotics

- Ground Robot: BLOCK becomes occupied cells; CAUTION becomes additional non-negative
  traversal cost. The optional Nav2 costmap plugin mirrors these zones into Gazebo/Nav2.
- Drone: BLOCK becomes a voxel obstacle up to the configured maximum altitude level;
  CAUTION becomes an altitude-banded risk cost. The PX4 bridge rejects missions that
  intersect blocked/unknown zones and requests a hold if a newer map blocks the remaining
  route or the Gateway becomes stale.
- Pathfinder also uses the risk map directly in the browser, before it exports the mission.

## Wokwi import/run notes

1. In Wokwi, create a new ESP32 MicroPython project for each folder.
2. Copy `main.py`, `diagram.json` and `simple.py` into each node project; copy `main.py`, `diagram.json`, `risk_engine.py` and `simple.py` into the Gateway project. Do not add `libraries.txt` to MicroPython projects.
3. Nothing to install: `simple.py` is a project file, so pressing Start runs `main.py` directly. Wokwi rebuilds the board filesystem from the project files on every start, which is why the library is vendored instead of installed with `mip` in the REPL.
4. Keep `Wokwi-GUEST` Wi-Fi; update the team topic prefix and unique Client ID in each `main.py`. Open the three projects in three separate browser windows, side by side: Wokwi pauses a simulation while its tab is inactive, so tabbed projects freeze the Gateway. Check serial monitors for telemetry, accepted readings,
   decisions, and actuator commands.
5. Use the Wokwi HC-SR04 distance slider, PIR motion control and emergency button on Node A.
6. Turn Node B's potentiometer and press LANDING UNSAFE.
7. Connect Pathfinder to the WebSocket broker with the same topic prefix. View the zones,
   press APPLY RISK MAP & RE-PLAN, then EXECUTE TRAJECTORY: the robot asks the Gateway for a
   clearance before each hop and holds where it is while the Gateway answers HOLD. Send JSON commands such as:
   `{"command":"set_mode","value":"CAUTIOUS"}` or
   `{"command":"set_mode","value":"PAUSE"}`.

## Required course evidence / test cases

Record actual behavior in Wokwi and replace the `Actual result` column before submission.

| # | Input / scenario | Expected result | Actual result |
|---|---|---|---|
| 1 | Both nodes report safe values | Gateway reports CLEAR; green LED on | To be recorded in Wokwi |
| 2 | Trigger Node A PIR or emergency button | Zone A BLOCKED; alarm output and Pathfinder ground cell blocked | To be recorded in Wokwi |
| 3 | Set Node A distance to 35 cm | Zone A BLOCKED for robot and low-altitude drone | To be recorded in Wokwi |
| 4 | Lower Node B grip to 25% | CAUTION; ground path receives penalty; drone risk is altitude-banded | To be recorded in Wokwi |
| 5 | Press unsafe landing switch | Zone B BLOCKED at landing altitude; drone may route above the band | To be recorded in Wokwi |
| 6 | Stop either node for more than 5 seconds | Node state becomes UNKNOWN; safe BLOCK policy applied | To be recorded in Wokwi |
| 7 | Browser sends PAUSE then AUTO | Gateway changes modes and publishes updated risk map | To be recorded in Wokwi |
| 8 | Send malformed/out-of-range command | Gateway rejects command; state remains unchanged | To be recorded in Wokwi |
| 9 | Start a route, then block Node A while the robot is moving | Robot stops where it is, reason `ZONE_BLOCKED`; it moves again only after a CLEAR clearance | To be recorded in Wokwi |
| 10 | Send PAUSE mid-route, then AUTO | Robot holds on `OPERATOR_PAUSE`, then continues after the next CLEAR clearance | To be recorded in Wokwi |
| 11 | Stop the Gateway mid-route | No clearance arrives, so the robot holds (`NO_GATEWAY_ANSWER`, then stale map) | To be recorded in Wokwi |
| 12 | Restart Node A while the Gateway keeps running | Node A reports a new boot session; the Gateway resyncs and keeps accepting it | To be recorded in Wokwi |

## Security and remaining risk

Measures: distinct project topic namespace, exact node-ID/topic matching, schema and type
validation, per-boot session ID + sequence/replay checks, command allowlist and range validation, payload cap,
and one-command-per-second rate limit. A remaining risk is that the public demo broker
is unauthenticated and does not provide confidentiality/integrity for this classroom
simulation; another client could publish under a guessed topic. Use a private MQTT broker
with TLS, credentials and ACLs for any real deployment.

## Network choice for real deployment

Primary: Wi-Fi 6 on a private LAN with a local MQTT broker (Mosquitto/EMQX) over TLS,
unique device credentials and per-topic ACLs. Alternative: wired Ethernet for fixed
sensor beacons/gateway; Thread or Zigbee can be considered for low-power sensor nodes
with a dedicated border router, while the gateway remains the MQTT bridge.

## 5-10 minute demo outline

1. (1 min) Explain the two sensing nodes and separate Gateway.
2. (1 min) Show both node serial monitors publishing telemetry.
3. (2 min) Trigger human/obstacle and slippery-floor scenarios; show Gateway decisions.
4. (1 min) Send CAUTIOUS / PAUSE from browser MQTT client.
5. (2 min) Connect Pathfinder and show dynamic zones, ground re-plan, and drone altitude-aware re-plan.
6. (1 min) Stop a node; show UNKNOWN/fail-closed behavior.
7. (1 min) Explain topic isolation, validation, rate limit, and remaining public-broker risk.

## Contribution table template

| Team member | Responsibility | Evidence / files |
|---|---|---|
| Member 1 | Node A wiring, MicroPython, and tests | Fill in name and actual contribution |
| Member 2 | Node B wiring, MicroPython, and tests | Fill in name and actual contribution |
| Member 3 | Gateway rules, MQTT topics, and validation | Fill in name and actual contribution |
| Member 4 | Pathfinder integration, demo, and report | Fill in name and actual contribution |

Do not claim tests as passed until the corresponding Wokwi projects have been run and
actual results recorded. This repository includes offline unit tests for the gateway
logic, but it does not create public Wokwi projects or their share URLs.

## Simulation input, and what this broker is not

The two beacons accept an optional simulated reading so the application can drive them
during a demo:

- Node A: `<prefix>/nodes/zone_a/simulated_range`, schema `roboroute.sim_range.v1`,
  `distance_cm` 2-400, held for 3 s, then `min(real, simulated)` is reported.
- Node B: `<prefix>/nodes/zone_b/simulated_surface`, schema `roboroute.sim_surface.v1`,
  `grip_pct` 0-100, held for 3 s, then `min(measured, simulated)` is reported.

A simulated reading can only make a zone more restrictive. The PIR input, the emergency
switch and the landing switch are read from their own pins and are never affected by a
simulated message. The app sends these only when the operator turns on the simulation toggle, and only while
connected. That same toggle is what enables automatic re-planning when a risk map changes
mid-drive; with it off, the published behavior is kept: the robot stops, the plan is cleared
and the operator presses APPLY RISK MAP & RE-PLAN.

Two limits to state plainly in any report or demo:

1. `broker.emqx.io` is a public, unauthenticated broker. Anyone who guesses a topic can
   publish to it. A unique topic prefix, schema and range validation, and rate limits
   reduce the damage, but this broker is not a trusted control channel. A real
   deployment needs a private broker with TLS, per-device credentials and ACLs.
2. The simulated surface mapping (ROUGH -> 30 %, MUD -> 10 %) is a mapping of the grid's
   cost multipliers, not measured traction, and it is not a hardware safety claim. The
   simulation rule is: rough ground raises a warning, mud blocks the route. The landing
   switch is not driven by the application at all.

### Acknowledgment is unconfirmed

The beacons do not echo a request identifier through the Gateway, so the application
cannot prove that a specific simulated reading was accepted. After an edit it waits for a
fresh risk map that names the edited zone, and then only recalculates the route, with the
status reading "ACKNOWLEDGMENT UNCONFIRMED (FRESH MAP ONLY)". Motion is never resumed
automatically: the operator presses PLAN NAVIGATION and then EXECUTE. A beacon that
rejected a malformed payload and a beacon that reported no hazard are indistinguishable
to the application, which is why the confirmation is stated as unconfirmed rather than
assumed.

### How a simulated reading is confirmed

1. The application sends a request id with the simulated reading
   (`req_id` in the payload, characters `a-z 0-9 - _`, at most 32).
2. The node that accepted it publishes `roboroute.sim_ack.v1` on
   `<prefix>/nodes/<zone>/ack` with the same id and `accepted: true`, or `false` when it
   rejected the reading. A rejection is still an answer.
3. The node stamps the id into its ordinary telemetry as `sim_req_id` while that reading is
   in effect, and drops it when the 3 s window ends.
4. The Gateway copies the id of the reading it actually used into the zone it builds:
   `source_req_id`. This is the correlation that matters, because it proves the reading
   reached the decision rather than only the node.
5. The application releases a hold only for a map that carries its own id for that zone,
   arrived after the request, with the Gateway not in PAUSE. It then recalculates the route
   and stops there: the operator still presses PLAN NAVIGATION and EXECUTE.

All of it is additive. A node that never receives a simulated reading sends no `sim_req_id`,
an older Gateway sends no `source_req_id`, and the application simply stays held with the
robot stopped.
