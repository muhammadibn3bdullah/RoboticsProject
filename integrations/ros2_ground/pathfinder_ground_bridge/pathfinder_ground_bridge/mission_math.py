"""ROS-independent ground mission validation and ENU conversion helpers."""
import math


def validate_ground_mission(mission):
    if not isinstance(mission, dict) or mission.get("schema") != "pathfinder.mission.v1":
        raise ValueError("unsupported mission schema")
    if mission.get("vehicle") != "ground":
        raise ValueError("ground bridge only accepts vehicle='ground'")
    if mission.get("coordinate_frame") != "ENU" or mission.get("units") != "metres":
        raise ValueError("mission must use metric ENU coordinates")
    points = mission.get("waypoints")
    if not isinstance(points, list) or len(points) < 2 or len(points) > 512:
        raise ValueError("mission must contain 2..512 waypoints")
    result = []
    for index, point in enumerate(points):
        if not isinstance(point, dict):
            raise ValueError("waypoint must be an object")
        x = point.get("east_m")
        y = point.get("north_m")
        if not isinstance(x, (int, float)) or isinstance(x, bool) or not isinstance(y, (int, float)) or isinstance(y, bool):
            raise ValueError("waypoint coordinates must be numeric")
        if not math.isfinite(x) or not math.isfinite(y) or abs(x) > 1000 or abs(y) > 1000:
            raise ValueError("waypoint is outside the supported local map bounds")
        if point.get("sequence") != index:
            raise ValueError("waypoint sequence is not contiguous")
        result.append({"x": float(x), "y": float(y)})
    return result


def with_headings(points):
    if len(points) < 2:
        raise ValueError("at least two points are required")
    result = []
    for index, point in enumerate(points):
        following = points[min(index + 1, len(points) - 1)]
        previous = points[max(0, index - 1)]
        dx = following["x"] - point["x"] if index < len(points) - 1 else point["x"] - previous["x"]
        dy = following["y"] - point["y"] if index < len(points) - 1 else point["y"] - previous["y"]
        yaw = math.atan2(dy, dx) if dx or dy else 0.0
        result.append({"x": point["x"], "y": point["y"], "yaw": yaw})
    return result
