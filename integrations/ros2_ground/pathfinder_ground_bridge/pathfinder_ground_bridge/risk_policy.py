"""ROS-independent validation and fail-closed mission policy for Gateway risk maps."""
import math


def validate_gateway_risk_map(payload, last_session_id="", last_sequence=-1,
                              grid_width=28, grid_height=18):
    if not isinstance(payload, dict) or payload.get("schema") != "roboroute.riskmap.v1" or payload.get("type") != "risk_map":
        raise ValueError("unsupported Gateway risk-map schema")
    mode = payload.get("mode", "AUTO")
    if mode not in ("AUTO", "CAUTIOUS", "PAUSE"):
        raise ValueError("invalid Gateway mode")
    sequence = payload.get("seq")
    if not isinstance(sequence, int) or isinstance(sequence, bool) or sequence < 1:
        raise ValueError("invalid Gateway risk-map sequence")
    session_id = str(payload.get("session_id", "legacy"))[:64]
    if not session_id:
        raise ValueError("invalid Gateway session identifier")
    if session_id == last_session_id and sequence <= last_sequence:
        raise ValueError("stale or replayed Gateway risk map")
    zones = payload.get("zones")
    if not isinstance(zones, list) or len(zones) > 32:
        raise ValueError("invalid Gateway zone list")
    checked = []
    for zone in zones:
        if not isinstance(zone, dict):
            raise ValueError("risk zone must be an object")
        x, y = zone.get("x"), zone.get("y")
        radius = zone.get("radius_cells")
        severity = zone.get("severity", 100)
        policy = zone.get("ground_policy", "BLOCK")
        state = zone.get("state", "UNKNOWN")
        if not isinstance(x, int) or isinstance(x, bool) or not isinstance(y, int) or isinstance(y, bool):
            raise ValueError("risk zone coordinates must be integers")
        if x < 0 or y < 0 or x >= grid_width or y >= grid_height:
            raise ValueError("risk zone is outside the Pathfinder grid")
        if not isinstance(radius, (int, float)) or isinstance(radius, bool) or not math.isfinite(radius) or radius < 0 or radius > 8:
            raise ValueError("risk zone radius is invalid")
        if not isinstance(severity, int) or isinstance(severity, bool) or severity < 0 or severity > 100:
            raise ValueError("risk zone severity is invalid")
        if policy not in ("CLEAR", "PENALTY", "BLOCK") or state not in ("CLEAR", "CAUTION", "BLOCKED", "UNKNOWN"):
            raise ValueError("risk zone policy/state is invalid")
        checked.append(zone)
    return sequence, session_id, mode, checked


def ensure_ground_mission_allowed(mode, last_received, now, timeout_s=5.0):
    if last_received is None or now - last_received > timeout_s:
        raise ValueError("Gateway risk map missing or stale; mission dispatch is fail-closed")
    if mode == "PAUSE":
        raise ValueError("Gateway PAUSE is active; ground mission rejected")
    if mode != "AUTO" and mode != "CAUTIOUS":
        raise ValueError("Gateway state is UNKNOWN; ground mission rejected")
    return True
