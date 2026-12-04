# Node B - Surface & Landing Safety Beacon

ESP32 MicroPython node with a potentiometer on ADC GPIO 34 to simulate surface grip and a pushbutton on GPIO 18 to mark a landing zone unsafe. Includes CLEAR/ALERT LEDs and buzzer. Includes a per-boot session ID and publishes once per second to `<prefix>/nodes/zone_b/telemetry`. Copy `main.py` and `diagram.json` into its own Wokwi ESP32 MicroPython project.


Wokwi import: start from the official ESP32 MicroPython project template and copy this folder’s `main.py` and `diagram.json`. Install `umqtt.simple` once in the board REPL with `import mip; mip.install("umqtt.simple")`, then press Ctrl+D. Change `TOPIC_PREFIX` and this board’s `CLIENT_ID` before a team demo.
