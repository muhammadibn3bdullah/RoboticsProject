# Node A - Smart Obstacle & Occupancy Beacon

ESP32 MicroPython node with HC-SR04 range sensor (GPIO 5/18), PIR (GPIO 19), emergency pushbutton (GPIO 21), CLEAR/ALERT LEDs and buzzer. Includes a per-boot session ID and publishes once per second to `<prefix>/nodes/zone_a/telemetry`. Import `main.py`, `diagram.json`, and `libraries.txt` into a separate Wokwi ESP32 MicroPython project.
