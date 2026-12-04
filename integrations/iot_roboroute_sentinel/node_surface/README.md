# Node B - Surface & Landing Safety Beacon

ESP32 MicroPython node with a potentiometer on ADC GPIO 34 to simulate surface grip and a pushbutton on GPIO 18 to mark a landing zone unsafe. Includes CLEAR/ALERT LEDs and buzzer. Includes a per-boot session ID and publishes once per second to `<prefix>/nodes/zone_b/telemetry`. Import `main.py`, `diagram.json`, and `libraries.txt` into its own Wokwi ESP32 MicroPython project.
