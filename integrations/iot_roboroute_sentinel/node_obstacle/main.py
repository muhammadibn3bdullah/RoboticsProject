"""RoboRoute Sentinel Node A: people / obstacle / emergency beacon."""
import network
import os
import time
import ujson
import ubinascii
from machine import Pin, time_pulse_us, unique_id
from simple import MQTTClient

WIFI_SSID = "Wokwi-GUEST"
WIFI_PASSWORD = ""
MQTT_BROKER = "broker.emqx.io"
MQTT_PORT = 1883
TOPIC_PREFIX = "z1337"  # Change to your unique team prefix.
NODE_ID = "zone_a"
CLIENT_ID = "rrs-zone-a-7f31"

def _boot_session():
    """A session id that changes on every boot.

    ticks_ms alone repeats across restarts, because it starts near zero every boot, so
    a restarted node could present the same session id with its sequence back at 1 and
    be rejected as a replay until the Gateway restarted too. A random nonce makes each
    boot distinct; the Gateway also resyncs a node whose sequence jumps backwards, so a
    port without os.urandom still recovers.
    """
    try:
        nonce = ubinascii.hexlify(os.urandom(3)).decode()
    except Exception:
        nonce = "000000"
    return ubinascii.hexlify(unique_id()).decode() + "-" + str(time.ticks_ms()) + "-" + nonce


SESSION_ID = _boot_session()

TRIG = Pin(5, Pin.OUT)
ECHO = Pin(18, Pin.IN)
PIR = Pin(19, Pin.IN)
EMERGENCY = Pin(21, Pin.IN, Pin.PULL_UP)
STATUS_LED = Pin(25, Pin.OUT)
ALARM_LED = Pin(26, Pin.OUT)
BUZZER = Pin(27, Pin.OUT)

ACK_SUFFIX = "/nodes/zone_a/ack"
_ack_client = None
SIM_RANGE_SUFFIX = "/nodes/zone_a/simulated_range"
USE_SIMULATED_RANGE = True
SIM_RANGE_MAX_AGE_MS = 3000
SIM_RANGE_MIN_CM = 2
SIM_RANGE_MAX_CM = 400

seq = 0
last_command_state = "UNKNOWN"
simulated_range_cm = None
simulated_range_at = None
simulated_range_req_id = None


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


def on_simulated_range(message):
    """Accept a simulated distance from the robot application, opt-in only.

    A synthetic reading can only make the robot more cautious: the loop takes the
    smaller of the real and the simulated distance, and this never touches the
    PIR or the emergency switch. Readings older than SIM_RANGE_MAX_AGE_MS are
    dropped so a stopped application cannot pin the node at a fixed distance.
    """
    global simulated_range_cm, simulated_range_at, simulated_range_req_id
    if not USE_SIMULATED_RANGE:
        return
    req_id = None
    try:
        payload = ujson.loads(message)
        req_id = _valid_req_id(payload.get("req_id"))
        if payload.get("schema") != "roboroute.sim_range.v1":
            print("Rejected simulated range: schema")
            publish_ack(req_id, False)
            return
        value = payload.get("distance_cm")
        if not isinstance(value, (int, float)) or isinstance(value, bool):
            print("Rejected simulated range: type")
            publish_ack(req_id, False)
            return
        if value < SIM_RANGE_MIN_CM or value > SIM_RANGE_MAX_CM:
            print("Rejected simulated range: range")
            publish_ack(req_id, False)
            return
        simulated_range_cm = float(value)
        simulated_range_at = time.ticks_ms()
        simulated_range_req_id = req_id
        print("Simulated range accepted:", simulated_range_cm)
        publish_ack(req_id, True)
    except Exception as exc:
        print("Rejected simulated range:", exc)
        publish_ack(req_id, False)


def effective_distance_cm():
    """Real reading, tightened by a fresh simulated one; never loosened."""
    global simulated_range_cm, simulated_range_at, simulated_range_req_id
    real = read_distance_cm()
    if simulated_range_cm is None or simulated_range_at is None:
        return real
    if time.ticks_diff(time.ticks_ms(), simulated_range_at) > SIM_RANGE_MAX_AGE_MS:
        simulated_range_cm = None
        simulated_range_at = None
        simulated_range_req_id = None
        return real
    if real is None:
        return simulated_range_cm
    return min(real, simulated_range_cm)



def _valid_req_id(value):
    if not isinstance(value, str) or not value or len(value) > 32:
        return None
    for ch in value:
        if not (ch.islower() or ch.isdigit() or ch in "-_"):
            return None
    return value


def publish_ack(req_id, accepted):
    """Tell the application whether this specific request was accepted.

    The identifier comes from the request itself, so the application can match the
    answer to the edit that caused it instead of treating any fresh map as an answer.
    """
    if _ack_client is None or not req_id:
        return
    payload = {"schema": "roboroute.sim_ack.v1", "zone": "zone_a", "req_id": req_id, "accepted": bool(accepted)}
    try:
        _ack_client.publish((TOPIC_PREFIX + ACK_SUFFIX).encode(), ujson.dumps(payload).encode())
    except Exception as exc:
        print("Ack publish failed:", exc)


def on_command(topic, message):
    global last_command_state
    topic_text = topic.decode() if isinstance(topic, bytes) else str(topic)
    if topic_text.endswith(SIM_RANGE_SUFFIX):
        on_simulated_range(message)
        return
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
    global _ack_client
    client = None
    while client is None:
        try:
            client = MQTTClient(CLIENT_ID, MQTT_BROKER, port=MQTT_PORT, keepalive=45)
            client.set_callback(on_command)
            client.connect()
            client.subscribe((TOPIC_PREFIX + "/nodes/zone_a/command").encode())
            client.subscribe((TOPIC_PREFIX + SIM_RANGE_SUFFIX).encode())
        except Exception as exc:
            print("MQTT connect failed:", exc, "- retrying in 3s")
            client = None
            time.sleep(3)
    _ack_client = client
    telemetry_topic = (TOPIC_PREFIX + "/nodes/zone_a/telemetry").encode()
    print("Node A online; telemetry interval=1s")
    while True:
        try:
            client.check_msg()
            distance = effective_distance_cm()
            presence = bool(PIR.value())
            emergency = not bool(EMERGENCY.value())
            seq += 1
            payload = {
                "schema": "roboroute.telemetry.v1",
                # sim_req_id is added after the payload is built (MicroPython has no dict unpacking).
                "node_id": NODE_ID,
                "session_id": SESSION_ID,
                "seq": seq,
                "distance_cm": distance,
                "presence": presence,
                "emergency": emergency,
            }
            if simulated_range_req_id:
                payload["sim_req_id"] = simulated_range_req_id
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
                client.subscribe((TOPIC_PREFIX + SIM_RANGE_SUFFIX).encode())
            except Exception as reconnect_error:
                print("MQTT reconnect failed:", reconnect_error)
                time.sleep(3)


main()
