# Node A - Smart Obstacle & Occupancy Beacon

ESP32 MicroPython node with HC-SR04 range sensor (GPIO 5/18), PIR (GPIO 19), emergency pushbutton (GPIO 21), CLEAR/ALERT LEDs and buzzer. Includes a per-boot session ID and publishes once per second to `<prefix>/nodes/zone_a/telemetry`. Copy `main.py` and `diagram.json` into a separate Wokwi ESP32 MicroPython project.


Wokwi import: start from the official ESP32 MicroPython project template and copy this folder’s `main.py` and `diagram.json`. Install `umqtt.simple` once in the board REPL with `import mip; mip.install("umqtt.simple")`, then press Ctrl+D. Change `TOPIC_PREFIX` and this board’s `CLIENT_ID` before a team demo.
