"""ROS-independent ENU-to-PX4-NED conversion and mission validation."""
import math


def validate_drone_mission(mission, min_altitude_m=1.5, max_altitude_m=30.0):
    if not isinstance(mission, dict) or mission.get("schema") != "pathfinder.mission.v1":
        raise ValueError("unsupported mission schema")
    if mission.get("vehicle") != "drone":
        raise ValueError("PX4 bridge only accepts vehicle='drone'")
    if mission.get("coordinate_frame") != "ENU" or mission.get("units") != "metres":
        raise ValueError("mission must use metric ENU coordinates")
    points = mission.get("waypoints")
    if not isinstance(points, list) or len(points) < 2 or len(points) > 512:
        raise ValueError("mission must contain 2..512 waypoints")
    result = []
    for index, point in enumerate(points):
        if not isinstance(point, dict) or point.get("sequence") != index:
            raise ValueError("waypoint sequence must be contiguous")
        east, north, altitude = point.get("east_m"), point.get("north_m"), point.get("altitude_m")
        if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                   for v in (east, north, altitude)):
            raise ValueError("waypoint coordinates must be finite numbers")
        if abs(east) > 1000 or abs(north) > 1000:
            raise ValueError("waypoint lies outside supported local ENU bounds")
        if altitude < min_altitude_m or altitude > max_altitude_m:
            raise ValueError("drone altitude must be within configured SITL limits")
        x_cell, y_cell, z_level = point.get("x_cell"), point.get("y_cell"), point.get("z_level")
        if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                   for v in (x_cell, y_cell, z_level)):
            raise ValueError("drone waypoints must include finite x_cell, y_cell and z_level")
        if x_cell < 0 or x_cell > 27 or y_cell < 0 or y_cell > 17 or z_level < 1 or z_level > 64:
            raise ValueError("drone voxel coordinates are outside the Pathfinder grid")
        result.append({"east_m": float(east), "north_m": float(north), "altitude_m": float(altitude),
                       "x_cell": float(x_cell), "y_cell": float(y_cell), "z_level": float(z_level)})
    return result


def enu_to_ned(point, origin_east_m=0.0, origin_north_m=0.0, origin_altitude_m=0.0):
    """Convert local ENU target to PX4 local NED (north, east, down)."""
    east = point["east_m"] - origin_east_m
    north = point["north_m"] - origin_north_m
    altitude = point["altitude_m"]
    north_m = north
    east_m = east
    down_m = origin_altitude_m - altitude
    return {"north_m": north_m, "east_m": east_m, "down_m": down_m}


def enu_yaw_to_ned(yaw_enu):
    """Convert yaw measured CCW from East to PX4 yaw clockwise from North."""
    return math.atan2(math.sin(math.pi / 2.0 - yaw_enu), math.cos(math.pi / 2.0 - yaw_enu))


def build_ned_setpoints(points, origin_east_m=0.0, origin_north_m=0.0, origin_altitude_m=0.0):
    if len(points) < 2:
        raise ValueError("at least two waypoints are required")
    converted = [enu_to_ned(p, origin_east_m, origin_north_m, origin_altitude_m) for p in points]
    output = []
    for index, point in enumerate(converted):
        following = converted[min(index + 1, len(converted) - 1)]
        previous = converted[max(index - 1, 0)]
        dx = following["north_m"] - point["north_m"] if index < len(converted)-1 else point["north_m"] - previous["north_m"]
        dy = following["east_m"] - point["east_m"] if index < len(converted)-1 else point["east_m"] - previous["east_m"]
        yaw_ned = math.atan2(dy, dx) if dx or dy else 0.0
        output.append({"north_m": point["north_m"], "east_m": point["east_m"],
                       "down_m": point["down_m"], "yaw_rad": yaw_ned})
    return output


def validate_risk_map(payload, grid_width=28, grid_height=18):
    if not isinstance(payload, dict) or payload.get("schema") != "roboroute.riskmap.v1" or payload.get("type") != "risk_map":
        raise ValueError("unsupported risk-map schema")
    sequence = payload.get("seq")
    if not isinstance(sequence, int) or isinstance(sequence, bool) or sequence < 1:
        raise ValueError("risk-map sequence is invalid")
    session_id = str(payload.get("session_id", "legacy"))[:64]
    if not session_id:
        raise ValueError("risk-map session identifier is invalid")
    mode = payload.get("mode", "AUTO")
    if mode not in ("AUTO", "CAUTIOUS", "PAUSE"):
        raise ValueError("risk-map mode is invalid")
    zones = payload.get("zones")
    if not isinstance(zones, list) or len(zones) > 32:
        raise ValueError("risk-map zone list is invalid")
    checked = []
    for zone in zones:
        if not isinstance(zone, dict):
            raise ValueError("risk-map zone must be an object")
        x, y = zone.get("x"), zone.get("y")
        radius = zone.get("radius_cells")
        maximum = zone.get("max_altitude_level", 1)
        policy = zone.get("drone_policy", "BLOCK")
        state = zone.get("state", "UNKNOWN")
        if not isinstance(x, int) or isinstance(x, bool) or not isinstance(y, int) or isinstance(y, bool) or x < 0 or y < 0 or x >= grid_width or y >= grid_height:
            raise ValueError("risk-map zone outside configured Pathfinder grid")
        if not isinstance(radius, (int, float)) or isinstance(radius, bool) or not math.isfinite(radius) or radius < 0 or radius > 8:
            raise ValueError("risk-map radius is invalid")
        if not isinstance(maximum, int) or isinstance(maximum, bool) or maximum < 1 or maximum > 64:
            raise ValueError("risk-map altitude band is invalid")
        if policy not in ("CLEAR", "PENALTY", "BLOCK") or state not in ("CLEAR", "CAUTION", "BLOCKED", "UNKNOWN"):
            raise ValueError("risk-map policy/state is invalid")
        checked.append({"x": x, "y": y, "radius": float(radius), "max_altitude": maximum,
                        "policy": policy, "state": state})
    return sequence, session_id, mode, checked


def route_intersects_blocked_risk(points, zones, mode="AUTO"):
    if mode == "PAUSE":
        return True
    """Check waypoint points and the continuous horizontal segments between them.

    A route is unsafe when any part of a segment enters a blocked circle while its
    interpolated voxel altitude is at or below the zone's blocked altitude band.
    """
    if not points or not zones:
        return False

    segments = list(zip(points, points[1:])) or [(points[0], points[0])]
    for zone in zones:
        blocked = zone["policy"] == "BLOCK" or zone["state"] in ("BLOCKED", "UNKNOWN")
        if not blocked:
            continue

        cx, cy, radius = zone["x"], zone["y"], zone["radius"]
        radius_sq = radius * radius
        max_altitude = zone["max_altitude"]

        for start, end in segments:
            x0, y0, z0 = start["x_cell"], start["y_cell"], start["z_level"]
            dx = end["x_cell"] - x0
            dy = end["y_cell"] - y0
            dz = end["z_level"] - z0
            fx, fy = x0 - cx, y0 - cy

            # Solve |(x0,y0) + t*(dx,dy) - center|^2 <= radius^2.
            a = dx * dx + dy * dy
            c = fx * fx + fy * fy - radius_sq
            if a <= 1e-12:
                if c <= 0 and min(z0, z0 + dz) <= max_altitude:
                    return True
                continue

            b = 2.0 * (fx * dx + fy * dy)
            discriminant = b * b - 4.0 * a * c
            if discriminant < 0:
                continue

            root = math.sqrt(max(0.0, discriminant))
            enter = max(0.0, (-b - root) / (2.0 * a))
            leave = min(1.0, (-b + root) / (2.0 * a))
            if enter > leave:
                continue

            # Altitude is linear along a segment, so its minimum in the
            # intersection interval is at one of the two interval endpoints.
            lowest_altitude = min(z0 + dz * enter, z0 + dz * leave)
            if lowest_altitude <= max_altitude:
                return True

    return False
