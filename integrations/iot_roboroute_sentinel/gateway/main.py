"""RoboRoute Sentinel Gateway: validates, fuses, decides, and publishes nav risk."""
import network
import time
import ujson
import ubinascii
from simple import MQTTClient
from machine import Pin, unique_id
from risk_engine import validate_telemetry, evaluate_zone_a, evaluate_zone_b, build_outputs, attach_source_request

WIFI_SSID = "Wokwi-GUEST"
WIFI_PASSWORD = ""
MQTT_BROKER = "broker.emqx.io"
MQTT_PORT = 1883
TOPIC_PREFIX = "z1337"  # Match both nodes and Pathfinder.
CLIENT_ID = "rrs-gateway-7f31"
STALE_AFTER_MS = 5000
PUBLISH_INTERVAL_MS = 1000
MAX_COMMAND_BYTES = 256
SESSION_ID = ubinascii.hexlify(unique_id()).decode() + "-" + str(time.ticks_ms())

CLEAR_LED = Pin(25, Pin.OUT)
ALERT_LED = Pin(26, Pin.OUT)
BUZZER = Pin(27, Pin.OUT)

mode = "AUTO"
distance_threshold_cm = 80
grip_threshold_pct = 35
seq = 0
last_publish = time.ticks_add(time.ticks_ms(), -PUBLISH_INTERVAL_MS)
last_browser_command = time.ticks_add(time.ticks_ms(), -1000)
latest = {"zone_a": None, "zone_b": None}
last_seen = {"zone_a": None, "zone_b": None}
last_node_seq = {"zone_a": 0, "zone_b": 0}
last_node_session = {"zone_a": "", "zone_b": ""}
last_command_state = {"zone_a": None, "zone_b": None}


def connect_wifi():
    """Join Wokwi-GUEST and keep trying until the simulated access point is up.

    Wokwi's virtual Wi-Fi can take 20-40s to associate on a cold start. Raising
    here used to halt the board before MQTT ever ran, so the node went silent.
    """
    wlan = network.WLAN(network.STA_IF)
    wlan.active(True)
    attempt = 0
    while not wlan.isconnected():
        attempt += 1
        print("Wi-Fi connect attempt", attempt)
        try:
            wlan.connect(WIFI_SSID, WIFI_PASSWORD)
        except Exception as exc:
            print("Wi-Fi connect error:", exc)
        deadline = time.ticks_add(time.ticks_ms(), 15000)
        while not wlan.isconnected() and time.ticks_diff(deadline, time.ticks_ms()) > 0:
            time.sleep_ms(250)
        if not wlan.isconnected():
            print("Wi-Fi not up yet; retrying")
            time.sleep_ms(500)
    print("Gateway Wi-Fi connected", wlan.ifconfig())


def on_message(topic, message):
    global mode, distance_threshold_cm, grip_threshold_pct, last_browser_command
    topic_text = topic.decode() if isinstance(topic, bytes) else str(topic)
    if len(message) > MAX_COMMAND_BYTES:
        print("Rejected oversized MQTT payload")
        return
    if topic_text.endswith("/browser/command"):
        now = time.ticks_ms()
        if time.ticks_diff(now, last_browser_command) < 1000:
            print("Rejected browser command: rate limit")
            return
        try:
            command = ujson.loads(message)
            if not isinstance(command, dict):
                return
            name = command.get("command")
            value = command.get("value")
            if name == "set_mode" and value in ("AUTO", "CAUTIOUS", "PAUSE"):
                mode = value
            elif name == "set_distance_threshold" and isinstance(value, (int, float)) and 20 <= value <= 250:
                distance_threshold_cm = int(value)
            elif name == "set_grip_threshold" and isinstance(value, (int, float)) and 10 <= value <= 80:
                grip_threshold_pct = int(value)
            else:
                print("Rejected browser command: not allow-listed or invalid")
                return
            last_browser_command = now
            print("Accepted browser command", name, value)
        except Exception as exc:
            print("Rejected malformed browser command", exc)
        return

    for node_id in ("zone_a", "zone_b"):
        expected_topic = TOPIC_PREFIX + "/nodes/" + node_id + "/telemetry"
        if topic_text != expected_topic:
            continue
        try:
            payload = ujson.loads(message)
            validate_telemetry(node_id, payload)
            if payload["session_id"] != last_node_session[node_id]:
                # A node reboot creates a new boot session; restart its sequence window.
                last_node_session[node_id] = payload["session_id"]
                last_node_seq[node_id] = 0
            if payload["seq"] <= last_node_seq[node_id]:
                print("Rejected replay/out-of-order sequence", node_id)
                return
            last_node_seq[node_id] = payload["seq"]
            latest[node_id] = payload
            last_seen[node_id] = time.ticks_ms()
            print("Accepted telemetry", node_id, payload)
        except Exception as exc:
            print("Rejected telemetry", node_id, exc)
        return


def fresh_reading(node_id, now):
    stamp = last_seen[node_id]
    if stamp is None or time.ticks_diff(now, stamp) > STALE_AFTER_MS:
        return None
    return latest[node_id]


def publish_node_command(client, node_id, state):
    if last_command_state[node_id] == state:
        return
    payload = {"schema": "roboroute.command.v1", "node_id": node_id, "state": state}
    topic = (TOPIC_PREFIX + "/nodes/" + node_id + "/command").encode()
    client.publish(topic, ujson.dumps(payload).encode())
    last_command_state[node_id] = state


def main():
    global seq, last_publish
    connect_wifi()
    client = None
    while client is None:
        try:
            client = MQTTClient(CLIENT_ID, MQTT_BROKER, port=MQTT_PORT, keepalive=45)
            client.set_callback(on_message)
            client.connect()
            client.subscribe((TOPIC_PREFIX + "/nodes/+/telemetry").encode())
            client.subscribe((TOPIC_PREFIX + "/browser/command").encode())
        except Exception as exc:
            print("MQTT connect failed:", exc, "- retrying in 3s")
            client = None
            time.sleep(3)
    print("RoboRoute Gateway online. Prefix:", TOPIC_PREFIX)
    while True:
        try:
            client.check_msg()
            now = time.ticks_ms()
            if time.ticks_diff(now, last_publish) >= PUBLISH_INTERVAL_MS:
                read_a = fresh_reading("zone_a", now)
                read_b = fresh_reading("zone_b", now)
                zones = [
                    attach_source_request(evaluate_zone_a(read_a, mode, distance_threshold_cm), read_a),
                    attach_source_request(evaluate_zone_b(read_b, mode, grip_threshold_pct), read_b),
                ]
                seq += 1
                risk_map, decision = build_outputs(seq, mode, zones)
                risk_map["session_id"] = SESSION_ID
                CLEAR_LED.value(1 if decision["state"] == "CLEAR" else 0)
                ALERT_LED.value(1 if decision["state"] in ("CAUTION", "BLOCKED") else 0)
                BUZZER.value(1 if decision["state"] == "BLOCKED" else 0)
                client.publish((TOPIC_PREFIX + "/gateway/risk_map").encode(), ujson.dumps(risk_map).encode())
                client.publish((TOPIC_PREFIX + "/gateway/decision").encode(), ujson.dumps(decision).encode())
                for zone in zones:
                    publish_node_command(client, zone["id"], zone["state"])
                status = {
                    "schema": "roboroute.gateway_status.v1",
                    "online": True,
                    "system": "RoboRoute Sentinel",
                    "mode": mode,
                    "message": decision["summary"],
                    "seq": seq,
                    "session_id": SESSION_ID,
                }
                client.publish((TOPIC_PREFIX + "/gateway/status").encode(), ujson.dumps(status).encode())
                print("DECISION", decision)
                last_publish = now
            time.sleep_ms(40)
        except Exception as exc:
            print("Gateway loop error:", exc)
            time.sleep(2)
            try:
                client.connect()
                client.set_callback(on_message)
                client.subscribe((TOPIC_PREFIX + "/nodes/+/telemetry").encode())
                client.subscribe((TOPIC_PREFIX + "/browser/command").encode())
            except Exception as reconnect_error:
                print("Gateway MQTT reconnect failed:", reconnect_error)
                time.sleep(3)


main()
