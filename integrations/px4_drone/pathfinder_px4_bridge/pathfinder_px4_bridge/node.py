"""MQTT-to-PX4 ROS 2 bridge. Dry-run by default; never arms the vehicle."""
import json
import queue
import time

import paho.mqtt.client as mqtt
import rclpy
from rclpy.node import Node
from std_msgs.msg import String
from px4_msgs.msg import OffboardControlMode, TrajectorySetpoint, VehicleCommand, VehicleLocalPosition

from .mission_math import validate_drone_mission, build_ned_setpoints, validate_risk_map, route_intersects_blocked_risk


class PathfinderPx4Bridge(Node):
    def __init__(self):
        super().__init__("pathfinder_px4_bridge")
        self.declare_parameter("topic_prefix", "cs412/roboroute_sentinel/team_demo_7f31")
        self.declare_parameter("mqtt_broker", "broker.emqx.io")
        self.declare_parameter("mqtt_port", 1883)
        self.declare_parameter("mqtt_enabled", True)
        self.declare_parameter("sitl_acknowledged", False)
        self.declare_parameter("enable_sitl_offboard", False)
        self.declare_parameter("origin_east_m", 0.0)
        self.declare_parameter("origin_north_m", 0.0)
        self.declare_parameter("origin_altitude_m", 0.0)
        self.declare_parameter("waypoint_tolerance_m", 0.8)
        self.declare_parameter("maximum_altitude_m", 30.0)
        self.declare_parameter("require_fresh_iot_risk_map", True)
        self.declare_parameter("risk_map_timeout_s", 5.0)

        self.prefix = str(self.get_parameter("topic_prefix").value).strip("/")
        self.events = queue.Queue(maxsize=8)
        self.status_pub = self.create_publisher(String, "/pathfinder/px4_bridge/status", 10)
        self.offboard_pub = self.create_publisher(OffboardControlMode, "/fmu/in/offboard_control_mode", 10)
        self.setpoint_pub = self.create_publisher(TrajectorySetpoint, "/fmu/in/trajectory_setpoint", 10)
        self.command_pub = self.create_publisher(VehicleCommand, "/fmu/in/vehicle_command", 10)
        self.local_position = None
        self.setpoints = []
        self.mission_points = []
        self.risk_zones = []
        self.risk_mode = "UNKNOWN"
        self.last_risk_received = None
        self.last_risk_seq = -1
        self.risk_session_id = ""
        self.current_index = 0
        self.active = False
        self.hold_active = False
        self.hold_setpoint = None
        self.stream_started = None
        self.mqtt_client = None
        self.timer = self.create_timer(0.1, self._tick)
        self.create_subscription(VehicleLocalPosition, "/fmu/out/vehicle_local_position", self._position_callback, 10)

        if bool(self.get_parameter("mqtt_enabled").value):
            client_id = "pathfinder-px4-" + str(time.time_ns() % 100000000)
            self.mqtt_client = mqtt.Client(client_id=client_id, clean_session=True)
            self.mqtt_client.on_connect = self._on_connect
            self.mqtt_client.on_message = self._on_message
            self.mqtt_client.connect(str(self.get_parameter("mqtt_broker").value),
                                     int(self.get_parameter("mqtt_port").value), keepalive=45)
            self.mqtt_client.loop_start()
        self._status("DRY_RUN_READY", "Waiting for a drone mission; PX4 offboard is disabled by default")

    def _on_connect(self, client, userdata, flags, rc):
        if rc == 0:
            client.subscribe(self.prefix + "/pathfinder/mission", qos=0)
            client.subscribe(self.prefix + "/gateway/risk_map", qos=0)
            self.get_logger().info("Subscribed to Pathfinder drone missions and Gateway risk maps")
        else:
            self.get_logger().error("MQTT connection rejected: %s" % rc)

    def _on_message(self, client, userdata, message):
        try:
            self.events.put_nowait((message.topic, message.payload.decode("utf-8")))
        except queue.Full:
            self.get_logger().warning("Mission queue full; dropping incoming mission")

    def _position_callback(self, msg):
        self.local_position = msg

    def _status(self, state, detail):
        msg = String()
        msg.data = json.dumps({"state": state, "detail": detail}, separators=(",", ":"))
        self.status_pub.publish(msg)
        self.get_logger().info(state + ": " + detail)

    def _tick(self):
        while not self.events.empty():
            topic, raw = self.events.get_nowait()
            if topic.endswith("/gateway/risk_map"):
                self._accept_risk_map(raw)
                continue
            try:
                if bool(self.get_parameter("require_fresh_iot_risk_map").value):
                    timeout = float(self.get_parameter("risk_map_timeout_s").value)
                    if self.last_risk_received is None or time.monotonic() - self.last_risk_received > timeout:
                        raise ValueError("no fresh Gateway risk map; mission dispatch is fail-closed")
                mission = json.loads(raw)
                points = validate_drone_mission(
                    mission,
                    min_altitude_m=1.5,
                    max_altitude_m=float(self.get_parameter("maximum_altitude_m").value))
                origin_east = float(self.get_parameter("origin_east_m").value)
                origin_north = float(self.get_parameter("origin_north_m").value)
                origin_alt = float(self.get_parameter("origin_altitude_m").value)
                self.mission_points = points
                self.setpoints = build_ned_setpoints(points, origin_east, origin_north, origin_alt)
                self.current_index = 0
                self.hold_active = False
                self.hold_setpoint = None
                if self._remaining_route_blocked():
                    raise ValueError("mission intersects a blocked/unknown IoT risk zone or Gateway PAUSE is active")
                self.active = True
                self.stream_started = time.monotonic()
                self._status("MISSION_VALIDATED", "%d ENU waypoints converted to PX4 local NED" % len(self.setpoints))
                if not self._offboard_enabled():
                    self._status("DRY_RUN_ONLY", "Setpoints will be previewed in ROS; enable SITL explicitly to stream to PX4")
            except Exception as exc:
                self.active = False
                self._status("MISSION_REJECTED", str(exc))

        if self.active and bool(self.get_parameter("require_fresh_iot_risk_map").value):
            timeout = float(self.get_parameter("risk_map_timeout_s").value)
            if self.last_risk_received is None or time.monotonic() - self.last_risk_received > timeout:
                self.active = False
                self.hold_active = True
                if self.local_position is not None:
                    self.hold_setpoint = {"north_m": float(self.local_position.x),
                                          "east_m": float(self.local_position.y),
                                          "down_m": float(self.local_position.z),
                                          "yaw_rad": float(self.local_position.heading)}
                self._status("IOT_GATEWAY_STALE", "Gateway risk map timed out; mission stopped and hold requested")
        if self.hold_active and self.hold_setpoint is None and self.local_position is not None:
            self.hold_setpoint = {"north_m": float(self.local_position.x),
                                  "east_m": float(self.local_position.y),
                                  "down_m": float(self.local_position.z),
                                  "yaw_rad": float(self.local_position.heading)}
        if self.hold_active and self._offboard_enabled() and self.hold_setpoint is not None:
            now_us = int(self.get_clock().now().nanoseconds // 1000)
            self._publish_offboard(now_us)
            self._publish_setpoint(now_us, self.hold_setpoint)
            return
        if not self.active or not self.setpoints:
            return
        point = self.setpoints[self.current_index]
        now_us = int(self.get_clock().now().nanoseconds // 1000)
        if self._offboard_enabled():
            self._publish_offboard(now_us)
            self._publish_setpoint(now_us, point)
            # PX4 requires a pre-stream interval before accepting OFFBOARD.
            if self.stream_started is not None and time.monotonic() - self.stream_started >= 1.5:
                self._request_offboard(now_us)
                if self.local_position is not None and self._arrived(point):
                    if self.current_index < len(self.setpoints) - 1:
                        self.current_index += 1
                        self._status("WAYPOINT_REACHED", "Advancing to waypoint %d" % self.current_index)
                    else:
                        self.active = False
                        self.hold_active = True
                        self.hold_setpoint = dict(point)
                        self._status("MISSION_COMPLETE", "Final waypoint reached; holding the final setpoint")
            return
        # Dry-run: publish a preview only; no vehicle command is ever sent.
        preview = String()
        preview.data = json.dumps({"mode": "DRY_RUN", "waypoint_index": self.current_index,
                                   "setpoint_ned": point}, separators=(",", ":"))
        self.status_pub.publish(preview)
        self.active = False

    def _accept_risk_map(self, raw):
        try:
            payload = json.loads(raw)
            sequence, session_id, mode, checked = validate_risk_map(payload)
            if session_id != self.risk_session_id:
                self.risk_session_id = session_id
                self.last_risk_seq = -1
            if sequence <= self.last_risk_seq:
                raise ValueError("risk-map sequence is stale")
            self.risk_zones = checked
            self.risk_mode = mode
            self.last_risk_seq = sequence
            self.last_risk_received = time.monotonic()
            if self.active and self._remaining_route_blocked():
                self.active = False
                self.hold_active = True
                if self.local_position is not None:
                    self.hold_setpoint = {"north_m": float(self.local_position.x),
                                          "east_m": float(self.local_position.y),
                                          "down_m": float(self.local_position.z),
                                          "yaw_rad": float(self.local_position.heading)}
                self._status("IOT_RISK_HOLD", "New Gateway risk map intersects the remaining flight route; holding and awaiting a new plan")
            else:
                self._status("IOT_RISK_MAP_UPDATED", "%d validated drone risk zones received; mode=%s" % (len(checked), mode))
        except Exception as exc:
            self._status("RISK_MAP_REJECTED", str(exc))

    def _remaining_route_blocked(self):
        return route_intersects_blocked_risk(
            self.mission_points[self.current_index:], self.risk_zones, self.risk_mode)

    def _offboard_enabled(self):
        return bool(self.get_parameter("sitl_acknowledged").value) and bool(self.get_parameter("enable_sitl_offboard").value)

    def _publish_offboard(self, timestamp):
        msg = OffboardControlMode()
        msg.timestamp = timestamp
        msg.position = True
        msg.velocity = False
        msg.acceleration = False
        msg.attitude = False
        msg.body_rate = False
        self.offboard_pub.publish(msg)

    def _publish_setpoint(self, timestamp, point):
        msg = TrajectorySetpoint()
        msg.timestamp = timestamp
        msg.position = [float(point["north_m"]), float(point["east_m"]), float(point["down_m"])]
        msg.yaw = float(point["yaw_rad"])
        self.setpoint_pub.publish(msg)

    def _request_offboard(self, timestamp):
        # Deliberately does not issue ARM. Operator arms only in a dedicated SITL session.
        msg = VehicleCommand()
        msg.timestamp = timestamp
        msg.command = VehicleCommand.VEHICLE_CMD_DO_SET_MODE
        msg.param1 = 1.0
        msg.param2 = 6.0
        msg.target_system = 1
        msg.target_component = 1
        msg.source_system = 1
        msg.source_component = 1
        msg.from_external = True
        self.command_pub.publish(msg)

    def _arrived(self, point):
        pos = self.local_position
        tol = float(self.get_parameter("waypoint_tolerance_m").value)
        dx = pos.x - point["north_m"]
        dy = pos.y - point["east_m"]
        dz = pos.z - point["down_m"]
        return dx*dx + dy*dy + dz*dz <= tol*tol

    def destroy_node(self):
        if self.mqtt_client is not None:
            self.mqtt_client.loop_stop()
            self.mqtt_client.disconnect()
        super().destroy_node()


def main(args=None):
    rclpy.init(args=args)
    node = PathfinderPx4Bridge()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.shutdown()
