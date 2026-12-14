"""RoboRoute Sentinel Node B: surface traction / landing-zone beacon."""
import network
import time
import ujson
import ubinascii
from machine import Pin, ADC, unique_id
from simple import MQTTClient

WIFI_SSID = "Wokwi-GUEST"
WIFI_PASSWORD = ""
MQTT_BROKER = "broker.emqx.io"
MQTT_PORT = 1883
TOPIC_PREFIX = "cs412/roboroute_sentinel/team_demo_7f31"  # Change to your unique team prefix.
NODE_ID = "zone_b"
CLIENT_ID = "rrs-zone-b-7f31"
SESSION_ID = ubinascii.hexlify(unique_id()).decode() + "-" + str(time.ticks_ms())

GRIP_POT = ADC(Pin(34))
GRIP_POT.atten(ADC.ATTN_11DB)
LANDING_UNSAFE = Pin(18, Pin.IN, Pin.PULL_UP)
STATUS_LED = Pin(25, Pin.OUT)
ALARM_LED = Pin(26, Pin.OUT)
BUZZER = Pin(27, Pin.OUT)

seq = 0


def connect_wifi():
    wlan = network.WLAN(network.STA_IF)
    wlan.active(True)
    if not wlan.isconnected():
        wlan.connect(WIFI_SSID, WIFI_PASSWORD)
        deadline = time.ticks_add(time.ticks_ms(), 15000)
        while not wlan.isconnected() and time.ticks_diff(deadline, time.ticks_ms()) > 0:
            time.sleep_ms(250)
    if not wlan.isconnected():
        raise RuntimeError("Wi-Fi connection timeout")
    print("Wi-Fi connected", wlan.ifconfig())


def on_command(topic, message):
    try:
        data = ujson.loads(message)
        if data.get("schema") != "roboroute.command.v1" or data.get("node_id") != NODE_ID:
            return
        state = data.get("state")
        if state not in ("CLEAR", "CAUTION", "BLOCKED", "UNKNOWN"):
            return
        STATUS_LED.value(1 if state == "CLEAR" else 0)
        ALARM_LED.value(1 if state in ("BLOCKED", "UNKNOWN") else 0)
        BUZZER.value(1 if state == "BLOCKED" else 0)
        print("Gateway command:", state)
    except Exception as exc:
        print("Ignored invalid command:", exc)


def main():
    global seq
    connect_wifi()
    client = MQTTClient(CLIENT_ID, MQTT_BROKER, port=MQTT_PORT, keepalive=45)
    client.set_callback(on_command)
    client.connect()
    client.subscribe((TOPIC_PREFIX + "/nodes/zone_b/command").encode())
    telemetry_topic = (TOPIC_PREFIX + "/nodes/zone_b/telemetry").encode()
    print("Node B online; turn potentiometer to vary simulated traction")
    while True:
        try:
            client.check_msg()
            raw = GRIP_POT.read()
            grip_pct = int(max(0, min(100, raw * 100 / 4095)))
            landing_unsafe = not bool(LANDING_UNSAFE.value())
            seq += 1
            payload = {
                "schema": "roboroute.telemetry.v1",
                "node_id": NODE_ID,
                "session_id": SESSION_ID,
                "seq": seq,
                "grip_pct": grip_pct,
                "landing_unsafe": landing_unsafe,
            }
            client.publish(telemetry_topic, ujson.dumps(payload).encode())
            print("TX", payload)
            time.sleep(1)
        except Exception as exc:
            print("Node B loop error:", exc)
            time.sleep(2)
            try:
                client.connect()
                client.set_callback(on_command)
                client.subscribe((TOPIC_PREFIX + "/nodes/zone_b/command").encode())
            except Exception as reconnect_error:
                print("MQTT reconnect failed:", reconnect_error)
                time.sleep(3)


main()
