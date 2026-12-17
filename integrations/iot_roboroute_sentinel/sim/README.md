# Run the RoboRoute Sentinel chain without Wokwi

This folder runs the **three ESP32 firmware files exactly as they are** on a
normal computer, through a real MQTT broker, so the whole path can be checked
before a Wokwi demo:

```
Node A firmware ─┐
Node B firmware ─┼─► broker.emqx.io ─► Gateway firmware ─► broker.emqx.io ─► browser modules
                 │                                                          (src/integration/*.js)
                 └─ Gateway commands back to both nodes ◄──────────────────┘
```

```bash
npm run sim:iot
# or, with your own topic namespace:
python3 integrations/iot_roboroute_sentinel/sim/run_stack.py --prefix cs412/roboroute_sentinel/myteam --seconds 30
```

The run lasts about 30 seconds. It ends with `RESULT: PASS` when the browser-side
modules received a CLEAR risk map, a BLOCKED risk map, the CAUTIOUS and PAUSE modes
the browser published as operator commands, and the execution gate granted a hop,
held while the Gateway reported BLOCKED or PAUSE, and granted again once CLEAR
came back. The probe prints the gate timeline, one line per transition.

## What is real and what is emulated

| Real | Emulated |
|---|---|
| The firmware in `node_obstacle/main.py`, `node_surface/main.py`, `gateway/main.py`, `risk_engine.py` and the vendored `simple.py` | The ESP32 pins: ultrasonic distance, PIR, emergency switch, grip potentiometer, landing switch, LEDs and buzzer |
| The MQTT client, topic names, payload schemas, validation, sequence and replay checks | Wi-Fi association (`Wokwi-GUEST` connects instantly) |
| The public broker, and every message between the processes | - |
| `src/integration/mqtt_ws.js` and `src/integration/contracts.js`, unmodified, over WebSocket | The browser DOM: the probe prints what the app would derive instead of drawing it |

The only source change the runner makes is the one a student makes by hand in
Wokwi: it rewrites `TOPIC_PREFIX` and `CLIENT_ID` in a temporary copy of each
project, then deletes the copy. The firmware files in the repository are never
modified.

## Files

| File | Purpose |
|---|---|
| `mp_shim.py` | The MicroPython surface the firmware uses: `machine`, `network`, `time.ticks_*`, `ujson`, `ubinascii`, and the MicroPython socket API that `umqtt.simple` expects |
| `mp_run.py` | Runs one project folder with the shim installed |
| `run_stack.py` | Starts both nodes and the Gateway, drives the sensor timeline, and starts the browser probe |
| `browser_probe.mjs` | Connects with the real browser modules, applies each risk map, drives the real execution gate against live clearances, and publishes allow-listed operator commands |

## Sensor timeline

| Time | Control values | Expected Gateway result |
|---|---|---|
| 0 s | distance 180 cm, no person, grip 80 % | both zones CLEAR |
| 5 s | distance 30 cm | zone A BLOCKED, ground cells blocked |
| 9 s | person present | zone A BLOCKED (person) |
| 11 s | browser publishes `set_mode CAUTIOUS` | mode CAUTIOUS in the next risk map |
| 13 s | back to safe values | both zones CAUTION/PENALTY under CAUTIOUS |
| 17 s | grip 25 % | zone B CAUTION (low traction) |
| 19 s | browser publishes `set_mode PAUSE` | every clearance answered HOLD / `OPERATOR_PAUSE` |
| 22 s | browser publishes `set_mode AUTO` | clearances answered CLEAR again |

The probe asks for a clearance every time its gate needs a hop, so the timeline above
also shows the gate granting, holding and re-granting on the live stack.

The first map of every run is UNKNOWN/BLOCK, because the Gateway starts before
the nodes have reported; that is the fail-closed behaviour, not a fault.

## Requirements and caveats

- Python 3.10+ and Node.js 20+ (the probe uses the built-in `WebSocket`).
- Internet access to `broker.emqx.io`. The demo broker is public and
  unauthenticated, so the runner generates a random topic prefix per run; pass
  `--prefix` to reuse your own.
- This proves the firmware and browser logic and the broker path. It does not
  replace running the three projects in Wokwi: Wokwi's own ESP32, its sensors and
  its serial monitors are what the course evidence has to show.
- `--no-probe` runs the devices only, and `--verbose` prints every telemetry line.

## Manual two-node regression (browser + both beacons)

The unit tests in `tests/iot-sim.test.js` pin the logic (acknowledgment matching, hold
release, UNKNOWN handling, the material mapping). The full loop needs a browser, so it is
run by hand against the local stack:

1. Start the stack on an isolated prefix: `python3 integrations/iot_roboroute_sentinel/sim/run_stack.py --prefix cs412/roboroute_sentinel/manual_<you> --seconds 120`.
2. Copy the app to a scratch directory and append a test seam to the copy only, never to
   the repository file:

   ```bash
   cp -r index.html src /tmp/harness-app/
   cat >> /tmp/harness-app/src/app.js <<'JS'
   window.__rrs = {
     robotCell: () => (state.robotPosition ? { x: state.robotPosition.x, y: state.robotPosition.y } : null),
     running: () => state.running,
     pending: () => state.pendingHazard,
     zones: () => (state.iotRiskZones || []).map(z => ({ id: z.id, state: z.state, reason: z.reason })),
     paintCell: (x, y, mode) => { state.mode = mode; applyCell(x, y) }
   }
   JS
   ```

3. Serve `/tmp/harness-app`, connect the app to the same prefix, turn on the simulation
   toggle, plan and execute, then paint the robot's own cell:
   `window.__rrs.paintCell(<x>, <y>, 'wall')` or `'mud'`.
4. Expect, in order: the hold status, `READING ACCEPTED BY THE NODE`, then
   `ROUTE RE-CALCULATED · NODE ACKNOWLEDGED THIS REQUEST · PRESS PLAN NAVIGATION TO CONTINUE`
   with the robot stopped and EXECUTE disabled. The node log shows
   `Simulated range accepted:` or `Simulated surface accepted:`, and the Gateway shows the
   zone move to BLOCKED with reason `OBSTACLE_NEAR` or `CRITICALLY_SLIPPERY_SURFACE`.

A wall on the robot's own cell should end in `RE-PLAN FAILED · NO SAFE ROUTE`; mud on the
robot's own cell should end in a recalculated route. If no ack arrives, the robot stays
stopped: that is the intended behavior, not a failure.
