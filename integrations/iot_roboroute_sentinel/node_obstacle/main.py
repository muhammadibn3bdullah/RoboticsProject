"""RoboRoute Sentinel Node A: people / obstacle / emergency beacon."""
import network
import time
import ujson
import ubinascii
from machine import Pin, time_pulse_us, unique_id
from simple import MQTTClient

WIFI_SSID = "Wokwi-GUEST"
WIFI_PASSWORD = ""
MQTT_BROKER = "broker.emqx.io"
MQTT_PORT = 1883
TOPIC_PREFIX = "cs412/roboroute_sentinel/team_demo_7f31"  # Change to your unique team prefix.
NODE_ID = "zone_a"
CLIENT_ID = "rrs-zone-a-7f31"
SESSION_ID = ubinascii.hexlify(unique_id()).decode() + "-" + str(time.ticks_ms())

TRIG = Pin(5, Pin.OUT)
ECHO = Pin(18, Pin.IN)
PIR = Pin(19, Pin.IN)
EMERGENCY = Pin(21, Pin.IN, Pin.PULL_UP)
STATUS_LED = Pin(25, Pin.OUT)
ALARM_LED = Pin(26, Pin.OUT)
BUZZER = Pin(27, Pin.OUT)

seq = 0
last_command_state = "UNKNOWN"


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


def read_distance_cm():
    TRIG.value(0)
    time.sleep_us(3)
    TRIG.value(1)
    time.sleep_us(10)
    TRIG.value(0)
    try:
        pulse = time_pulse_us(ECHO, 1, 30000)
    except Exception:
        return None
    if pulse <= 0:
        return None
    distance = pulse / 58.0
    if distance < 2 or distance > 400:
        return None
    return round(distance, 1)


def on_command(topic, message):
    global last_command_state
    try:
        data = ujson.loads(message)
        if data.get("schema") != "roboroute.command.v1" or data.get("node_id") != NODE_ID:
            return
        state = data.get("state")
        if state not in ("CLEAR", "CAUTION", "BLOCKED", "UNKNOWN"):
            return
        last_command_state = state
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
    client.subscribe((TOPIC_PREFIX + "/nodes/zone_a/command").encode())
    telemetry_topic = (TOPIC_PREFIX + "/nodes/zone_a/telemetry").encode()
    print("Node A online; telemetry interval=1s")
    while True:
        try:
            client.check_msg()
            distance = read_distance_cm()
            presence = bool(PIR.value())
            emergency = not bool(EMERGENCY.value())
            seq += 1
            payload = {
                "schema": "roboroute.telemetry.v1",
                "node_id": NODE_ID,
                "session_id": SESSION_ID,
                "seq": seq,
                "distance_cm": distance,
                "presence": presence,
                "emergency": emergency,
            }
            client.publish(telemetry_topic, ujson.dumps(payload).encode())
            print("TX", payload)
            time.sleep(1)
        except Exception as exc:
            print("Node A loop error:", exc)
            time.sleep(2)
            try:
                client.connect()
                client.set_callback(on_command)
                client.subscribe((TOPIC_PREFIX + "/nodes/zone_a/command").encode())
            except Exception as reconnect_error:
                print("MQTT reconnect failed:", reconnect_error)
                time.sleep(3)


main()
