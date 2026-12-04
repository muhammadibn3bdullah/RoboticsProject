# ESP32 Gateway - Risk Decision Engine

A separate ESP32 MicroPython project. It subscribes to both node telemetry topics and browser commands, validates node identity/schema/ranges/sequences and per-boot `session_id`, expires stale readings after five seconds, fuses two zones, applies AUTO/CAUTIOUS/PAUSE rules, drives local LEDs/buzzer, sends per-node actuator commands, and publishes a structured risk map and decision. A valid new boot session resets that node's sequence tracking; duplicate or older messages inside the same session are rejected. `PAUSE` is a global stop policy. Copy `main.py`, `risk_engine.py`, and `diagram.json` into an independent Wokwi project. `test_risk_engine.py` is for host-side tests and should not be copied to the ESP32.


Wokwi import: start from the official ESP32 MicroPython project template and copy this folder’s `main.py` and `diagram.json`. Install `umqtt.simple` once in the board REPL with `import mip; mip.install("umqtt.simple")`, then press Ctrl+D. The Gateway also imports `risk_engine.py`, so copy that module into the same project. Change `TOPIC_PREFIX` and this board’s `CLIENT_ID` before a team demo.
