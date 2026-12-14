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

The run lasts about 25 seconds. It ends with `RESULT: PASS` when the browser-side
modules received a CLEAR risk map, a BLOCKED risk map, and the CAUTIOUS mode that
the browser published as an operator command.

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
| `browser_probe.mjs` | Connects with the real browser modules, applies each risk map, and publishes one allow-listed operator command |

## Sensor timeline

| Time | Control values | Expected Gateway result |
|---|---|---|
| 0 s | distance 180 cm, no person, grip 80 % | both zones CLEAR |
| 5 s | distance 30 cm | zone A BLOCKED, ground cells blocked |
| 9 s | person present | zone A BLOCKED (person) |
| 11 s | browser publishes `set_mode CAUTIOUS` | mode CAUTIOUS in the next risk map |
| 13 s | back to safe values | both zones CAUTION/PENALTY under CAUTIOUS |
| 17 s | grip 25 % | zone B CAUTION (low traction) |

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
