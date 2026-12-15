"""Pure decision logic for RoboRoute Sentinel (MicroPython + CPython compatible)."""

SCHEMA = "roboroute.telemetry.v1"
RISK_SCHEMA = "roboroute.riskmap.v1"


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _is_token_char(char):
    """True for an ASCII letter, digit, dash or underscore.

    MicroPython strings have no alnum predicate, so the test is written out
    explicitly instead of calling one. CPython's equivalent is Unicode-aware and
    would also accept letters and digits from other scripts; this version
    accepts ASCII only. Session ids are built from a hex device id plus a boot
    counter, so the stricter set is the intended one.
    """
    return ("a" <= char <= "z") or ("A" <= char <= "Z") \
        or ("0" <= char <= "9") or char == "-" or char == "_"


def validate_telemetry(expected_node, payload):
    if not isinstance(payload, dict):
        raise ValueError("payload must be an object")
    if payload.get("schema") != SCHEMA:
        raise ValueError("unsupported telemetry schema")
    if payload.get("node_id") != expected_node:
        raise ValueError("node identity does not match topic")
    sequence = payload.get("seq")
    if not isinstance(sequence, int) or isinstance(sequence, bool) or sequence < 1:
        raise ValueError("invalid sequence")
    session_id = payload.get("session_id")
    if not isinstance(session_id, str) or not session_id or len(session_id) > 64:
        raise ValueError("invalid node session identifier")
    for char in session_id:
        if not _is_token_char(char):
            raise ValueError("invalid node session identifier")

    if expected_node == "zone_a":
        distance = payload.get("distance_cm")
        if distance is not None and (not _is_number(distance) or distance < 2 or distance > 400):
            raise ValueError("distance_cm outside 2..400")
        if type(payload.get("presence")) is not bool or type(payload.get("emergency")) is not bool:
            raise ValueError("presence and emergency must be booleans")
    elif expected_node == "zone_b":
        grip = payload.get("grip_pct")
        if not _is_number(grip) or grip < 0 or grip > 100:
            raise ValueError("grip_pct outside 0..100")
        if type(payload.get("landing_unsafe")) is not bool:
            raise ValueError("landing_unsafe must be boolean")
    else:
        raise ValueError("unknown node")
    return True


def attach_source_request(zone, reading):
    """Carry the request id of the reading this zone was built from.

    Additive and optional: a node that never received a simulated reading sends no id,
    and the field stays an empty string, which an older browser ignores.
    """
    zone = dict(zone)
    zone["source_req_id"] = (reading or {}).get("sim_req_id") or ""
    return zone


def _zone(zone_id, label, x, y, radius, state, severity, ground_policy,
          drone_policy, ground_cost, min_altitude, max_altitude, reason):
    return {
        "id": zone_id,
        "label": label,
        "x": x,
        "y": y,
        "radius_cells": radius,
        "state": state,
        "severity": int(max(0, min(100, severity))),
        "ground_policy": ground_policy,
        "drone_policy": drone_policy,
        "ground_cost": float(ground_cost),
        "min_altitude_level": int(min_altitude),
        "max_altitude_level": int(max_altitude),
        "reason": reason,
    }


def evaluate_zone_a(reading, mode="AUTO", distance_threshold_cm=80):
    x, y, radius = 12, 5, 2
    if reading is None:
        return _zone("zone_a", "People and obstacle watch", x, y, radius,
                     "UNKNOWN", 100, "BLOCK", "BLOCK", 0, 1, 2,
                     "NODE_STALE_OR_MISSING")

    distance = reading.get("distance_cm")
    presence = reading["presence"]
    emergency = reading["emergency"]
    if emergency or presence or (distance is not None and distance <= 45):
        reason = "EMERGENCY_SWITCH" if emergency else "PERSON_PRESENT" if presence else "OBSTACLE_NEAR"
        max_altitude = 6 if emergency else 3 if presence else 4
        zone = _zone("zone_a", "People and obstacle watch", x, y, radius,
                     "BLOCKED", 100, "BLOCK", "BLOCK", 0, 1, max_altitude, reason)
    elif distance is None:
        zone = _zone("zone_a", "People and obstacle watch", x, y, radius,
                     "UNKNOWN", 100, "BLOCK", "BLOCK", 0, 1, 2, "RANGE_SENSOR_UNKNOWN")
    elif distance <= distance_threshold_cm + 70:
        severity = int(45 + max(0, distance_threshold_cm + 70 - distance) * 0.3)
        zone = _zone("zone_a", "People and obstacle watch", x, y, radius,
                     "CAUTION", severity, "PENALTY", "PENALTY", 5, 1, 3, "OBJECT_IN_NEAR_FIELD")
    else:
        zone = _zone("zone_a", "People and obstacle watch", x, y, radius,
                     "CLEAR", 0, "CLEAR", "CLEAR", 0, 1, 1, "NO_HAZARD_DETECTED")

    if mode == "CAUTIOUS" and zone["state"] == "CLEAR":
        zone.update({"state": "CAUTION", "severity": 20, "ground_policy": "PENALTY",
                     "drone_policy": "PENALTY", "ground_cost": 2, "max_altitude_level": 2,
                     "reason": "CAUTIOUS_MODE_MARGIN"})
    elif mode == "PAUSE":
        zone.update({"state": "BLOCKED", "severity": 100, "ground_policy": "BLOCK",
                     "drone_policy": "BLOCK", "max_altitude_level": 6, "reason": "OPERATOR_PAUSE"})
    return zone


def evaluate_zone_b(reading, mode="AUTO", grip_threshold_pct=35):
    x, y, radius = 19, 11, 2
    if reading is None:
        return _zone("zone_b", "Surface and landing watch", x, y, radius,
                     "UNKNOWN", 100, "BLOCK", "BLOCK", 0, 1, 1,
                     "NODE_STALE_OR_MISSING")

    grip = float(reading["grip_pct"])
    unsafe = reading["landing_unsafe"]
    if unsafe:
        zone = _zone("zone_b", "Surface and landing watch", x, y, radius,
                     "BLOCKED", 100, "BLOCK", "BLOCK", 0, 1, 1, "LANDING_ZONE_SWITCH")
    elif grip <= 12:
        zone = _zone("zone_b", "Surface and landing watch", x, y, radius,
                     "BLOCKED", 95, "BLOCK", "BLOCK", 0, 1, 1, "CRITICALLY_SLIPPERY_SURFACE")
    elif grip < grip_threshold_pct:
        severity = int(45 + (grip_threshold_pct - grip) * 1.2)
        zone = _zone("zone_b", "Surface and landing watch", x, y, radius,
                     "CAUTION", severity, "PENALTY", "PENALTY", 8, 1, 2, "LOW_SURFACE_TRACTION")
    else:
        zone = _zone("zone_b", "Surface and landing watch", x, y, radius,
                     "CLEAR", 0, "CLEAR", "CLEAR", 0, 1, 1, "SURFACE_TRACTION_OK")

    if mode == "CAUTIOUS" and zone["state"] == "CLEAR":
        zone.update({"state": "CAUTION", "severity": 15, "ground_policy": "PENALTY",
                     "drone_policy": "PENALTY", "ground_cost": 1.5,
                     "min_altitude_level": 1, "max_altitude_level": 2,
                     "reason": "CAUTIOUS_MODE_MARGIN"})
    elif mode == "PAUSE":
        zone.update({"state": "BLOCKED", "severity": 100, "ground_policy": "BLOCK",
                     "drone_policy": "BLOCK", "max_altitude_level": 6, "reason": "OPERATOR_PAUSE"})
    return zone


def build_outputs(seq, mode, zones):
    blocked = sum(1 for zone in zones if zone["state"] in ("BLOCKED", "UNKNOWN"))
    caution = sum(1 for zone in zones if zone["state"] == "CAUTION")
    state = "BLOCKED" if blocked else "CAUTION" if caution else "CLEAR"
    speed = 0.0 if blocked else 0.45 if caution or mode == "CAUTIOUS" else 1.0
    if mode == "PAUSE":
        state, speed = "BLOCKED", 0.0
    risk_map = {
        "schema": RISK_SCHEMA,
        "type": "risk_map",
        "seq": int(seq),
        "mode": mode,
        "zones": zones,
    }
    decision = {
        "schema": "roboroute.decision.v1",
        "seq": int(seq),
        "mode": mode,
        "state": state,
        "recommended_speed_scale": speed,
        "blocked_zones": blocked,
        "caution_zones": caution,
        "summary": "Hold or re-plan around restricted zones" if blocked else "Use a cautious route and reduced speed" if caution else "Route is clear",
    }
    return risk_map, decision
