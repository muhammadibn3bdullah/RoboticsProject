"""RoboRoute Sentinel Node B: surface traction / landing-zone beacon."""
import network
import os
import time
import ujson
import ubinascii
from machine import Pin, ADC, unique_id
from simple import MQTTClient

WIFI_SSID = "Wokwi-GUEST"
WIFI_PASSWORD = ""
MQTT_BROKER = "broker.emqx.io"
MQTT_PORT = 1883
TOPIC_PREFIX = "z1337"  # Change to your unique team prefix.
NODE_ID = "zone_b"
CLIENT_ID = "rrs-zone-b-7f31"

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

GRIP_POT = ADC(Pin(34))
GRIP_POT.atten(ADC.ATTN_11DB)
LANDING_UNSAFE = Pin(18, Pin.IN, Pin.PULL_UP)
STATUS_LED = Pin(25, Pin.OUT)
ALARM_LED = Pin(26, Pin.OUT)
BUZZER = Pin(27, Pin.OUT)

ACK_SUFFIX = "/nodes/zone_b/ack"
_ack_client = None
SIM_SURFACE_SUFFIX = "/nodes/zone_b/simulated_surface"
USE_SIMULATED_SURFACE = True
SIM_SURFACE_MAX_AGE_MS = 3000

seq = 0
simulated_grip_pct = None
simulated_grip_at = None
simulated_surface_req_id = None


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


def on_simulated_surface(message):
    """Accept a simulated traction reading, opt-in only.

    The surface can only get worse: the loop reports the smaller of the measured
    potentiometer value and the simulated one. The landing switch is read from
    its own pin and is never touched here, so a synthetic reading can never clear
    a real landing hazard.
    """
    global simulated_grip_pct, simulated_grip_at, simulated_surface_req_id
    if not USE_SIMULATED_SURFACE:
        return
    req_id = None
    try:
        payload = ujson.loads(message)
        req_id = _valid_req_id(payload.get("req_id"))
        if payload.get("schema") != "roboroute.sim_surface.v1":
            print("Rejected simulated surface: schema")
            publish_ack(req_id, False)
            return
        value = payload.get("grip_pct")
        if not isinstance(value, (int, float)) or isinstance(value, bool) or value < 0 or value > 100:
            print("Rejected simulated surface: range")
            publish_ack(req_id, False)
            return
        simulated_grip_pct = float(value)
        simulated_grip_at = time.ticks_ms()
        simulated_surface_req_id = req_id
        print("Simulated surface accepted:", simulated_grip_pct)
        publish_ack(req_id, True)
    except Exception as exc:
        print("Rejected simulated surface:", exc)
        publish_ack(req_id, False)


def effective_grip_pct(measured):
    global simulated_grip_pct, simulated_grip_at, simulated_surface_req_id
    if simulated_grip_pct is None or simulated_grip_at is None:
        return measured
    if time.ticks_diff(time.ticks_ms(), simulated_grip_at) > SIM_SURFACE_MAX_AGE_MS:
        simulated_grip_pct = None
        simulated_grip_at = None
        simulated_surface_req_id = None
        return measured
    return min(measured, int(round(simulated_grip_pct)))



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
    payload = {"schema": "roboroute.sim_ack.v1", "zone": "zone_b", "req_id": req_id, "accepted": bool(accepted)}
    try:
        _ack_client.publish((TOPIC_PREFIX + ACK_SUFFIX).encode(), ujson.dumps(payload).encode())
    except Exception as exc:
        print("Ack publish failed:", exc)


def on_command(topic, message):
    topic_text = topic.decode() if isinstance(topic, bytes) else str(topic)
    if topic_text.endswith(SIM_SURFACE_SUFFIX):
        on_simulated_surface(message)
        return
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
    global _ack_client
    client = None
    while client is None:
        try:
            client = MQTTClient(CLIENT_ID, MQTT_BROKER, port=MQTT_PORT, keepalive=45)
            client.set_callback(on_command)
            client.connect()
            client.subscribe((TOPIC_PREFIX + "/nodes/zone_b/command").encode())
            client.subscribe((TOPIC_PREFIX + SIM_SURFACE_SUFFIX).encode())
        except Exception as exc:
            print("MQTT connect failed:", exc, "- retrying in 3s")
            client = None
            time.sleep(3)
    _ack_client = client
    telemetry_topic = (TOPIC_PREFIX + "/nodes/zone_b/telemetry").encode()
    print("Node B online; turn potentiometer to vary simulated traction")
    while True:
        try:
            client.check_msg()
            raw = GRIP_POT.read()
            grip_pct = effective_grip_pct(int(max(0, min(100, raw * 100 / 4095))))
            landing_unsafe = not bool(LANDING_UNSAFE.value())
            seq += 1
            payload = {
                "schema": "roboroute.telemetry.v1",
                # sim_req_id is added after the payload is built (MicroPython has no dict unpacking).
                "node_id": NODE_ID,
                "session_id": SESSION_ID,
                "seq": seq,
                "grip_pct": grip_pct,
                "landing_unsafe": landing_unsafe,
            }
            if simulated_surface_req_id:
                payload["sim_req_id"] = simulated_surface_req_id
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
                client.subscribe((TOPIC_PREFIX + SIM_SURFACE_SUFFIX).encode())
            except Exception as reconnect_error:
                print("MQTT reconnect failed:", reconnect_error)
                time.sleep(3)


main()
