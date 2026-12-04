"""MQTT-to-Nav2 bridge for Pathfinder ground missions."""
import json
import math
import queue
import time

import paho.mqtt.client as mqtt
import rclpy
from rclpy.action import ActionClient
from rclpy.node import Node
from std_msgs.msg import String
from geometry_msgs.msg import PoseStamped
from nav2_msgs.action import NavigateThroughPoses

from .mission_math import validate_ground_mission, with_headings
from .risk_policy import validate_gateway_risk_map, ensure_ground_mission_allowed


class PathfinderGroundBridge(Node):
    def __init__(self):
        super().__init__("pathfinder_ground_bridge")
        self.declare_parameter("topic_prefix", "cs412/roboroute_sentinel/team_demo_7f31")
        self.declare_parameter("mqtt_broker", "broker.emqx.io")
        self.declare_parameter("mqtt_port", 1883)
        self.declare_parameter("map_frame", "map")
        self.declare_parameter("mqtt_enabled", True)
        self.prefix = str(self.get_parameter("topic_prefix").value).strip("/")
        self.map_frame = str(self.get_parameter("map_frame").value)
        self.events = queue.Queue(maxsize=16)
        self.status_pub = self.create_publisher(String, "/pathfinder/ground_bridge/status", 10)
        self.risk_pub = self.create_publisher(String, "/pathfinder/iot/risk_map", 10)
        self.nav_client = ActionClient(self, NavigateThroughPoses, "navigate_through_poses")
        self.goal_handle = None
        self.mqtt_client = None
        self.risk_mode = "UNKNOWN"
        self.risk_session_id = ""
        self.risk_sequence = -1
        self.last_risk_received = None
        self.risk_timeout_s = 5.0
        self.create_timer(0.1, self._process_events)

        if bool(self.get_parameter("mqtt_enabled").value):
            client_id = "pathfinder-ground-" + str(self.get_clock().now().nanoseconds % 100000000)
            self.mqtt_client = mqtt.Client(client_id=client_id, clean_session=True)
            self.mqtt_client.on_connect = self._on_connect
            self.mqtt_client.on_message = self._on_message
            broker = str(self.get_parameter("mqtt_broker").value)
            port = int(self.get_parameter("mqtt_port").value)
            self.mqtt_client.connect(broker, port, keepalive=45)
            self.mqtt_client.loop_start()
        self._status("STARTED", "Waiting for Pathfinder mission and Nav2 action server")

    def _on_connect(self, client, userdata, flags, rc):
        if rc == 0:
            client.subscribe(self.prefix + "/pathfinder/mission", qos=0)
            client.subscribe(self.prefix + "/gateway/risk_map", qos=0)
            self.get_logger().info("Subscribed to Pathfinder mission and IoT risk map")
        else:
            self.get_logger().error("MQTT connection rejected: %s" % rc)

    def _on_message(self, client, userdata, message):
        try:
            self.events.put_nowait((message.topic, message.payload.decode("utf-8")))
        except queue.Full:
            self.get_logger().warning("Bridge event queue full; dropping oldest telemetry event")

    def _status(self, state, detail):
        message = String()
        message.data = json.dumps({"state": state, "detail": detail})
        self.status_pub.publish(message)
        self.get_logger().info(state + ": " + detail)

    def _process_events(self):
        self._check_risk_freshness()
        while not self.events.empty():
            topic, raw = self.events.get_nowait()
            if topic.endswith("/gateway/risk_map"):
                try:
                    risk_map = json.loads(raw)
                    sequence, session_id, mode, _ = validate_gateway_risk_map(
                        risk_map, self.risk_session_id, self.risk_sequence)
                    self.risk_session_id = session_id
                    self.risk_sequence = sequence
                    self.risk_mode = mode
                    self.last_risk_received = time.monotonic()
                    output = String()
                    output.data = json.dumps(risk_map, separators=(",", ":"))
                    self.risk_pub.publish(output)
                    if mode == "PAUSE":
                        self._cancel_active_goal()
                        self._status("GATEWAY_PAUSE", "Operator PAUSE received; current Nav2 goal cancelled")
                    else:
                        self._status("IOT_RISK_MAP_RECEIVED", "Published validated Gateway risk map for Nav2 costmap")
                except Exception as exc:
                    self._status("RISK_MAP_REJECTED", str(exc))
                continue

            try:
                ensure_ground_mission_allowed(
                    self.risk_mode, self.last_risk_received, time.monotonic(), self.risk_timeout_s)
                mission = json.loads(raw)
                points = with_headings(validate_ground_mission(mission))
                if not self.nav_client.server_is_ready():
                    self._status("NAV2_UNAVAILABLE", "NavigateThroughPoses action server is not ready; mission not dispatched")
                    continue
                if self.goal_handle is not None:
                    self.goal_handle.cancel_goal_async()
                    self.goal_handle = None
                goal = NavigateThroughPoses.Goal()
                for point in points:
                    pose = PoseStamped()
                    pose.header.frame_id = self.map_frame
                    pose.header.stamp = self.get_clock().now().to_msg()
                    pose.pose.position.x = point["x"]
                    pose.pose.position.y = point["y"]
                    pose.pose.position.z = 0.0
                    pose.pose.orientation.z = math.sin(point["yaw"] / 2.0)
                    pose.pose.orientation.w = math.cos(point["yaw"] / 2.0)
                    goal.poses.append(pose)
                future = self.nav_client.send_goal_async(goal, feedback_callback=self._feedback)
                future.add_done_callback(self._goal_response)
                self._status("MISSION_SUBMITTED", "%d ground waypoints submitted to Nav2" % len(points))
            except Exception as exc:
                self._status("MISSION_REJECTED", str(exc))

    def _cancel_active_goal(self):
        if self.goal_handle is not None:
            try:
                self.goal_handle.cancel_goal_async()
            finally:
                self.goal_handle = None

    def _check_risk_freshness(self):
        stale = (self.last_risk_received is None or
                 time.monotonic() - self.last_risk_received > self.risk_timeout_s)
        if stale and self.risk_mode != "UNKNOWN":
            self.risk_mode = "UNKNOWN"
            self._cancel_active_goal()
            self._status("IOT_GATEWAY_STALE_STOP", "Gateway risk map timed out; active Nav2 goal cancelled")

    def _goal_response(self, future):
        try:
            handle = future.result()
            if not handle.accepted:
                self._status("MISSION_NOT_ACCEPTED", "Nav2 rejected the goal")
                return
            self.goal_handle = handle
            result_future = handle.get_result_async()
            result_future.add_done_callback(self._goal_result)
        except Exception as exc:
            self._status("NAV2_ERROR", str(exc))

    def _goal_result(self, future):
        try:
            result = future.result()
            self._status("MISSION_FINISHED", "Nav2 result status=%s" % result.status)
        except Exception as exc:
            self._status("NAV2_RESULT_ERROR", str(exc))

    def _feedback(self, feedback_msg):
        # Feedback is intentionally compact: waypoint progress remains in ROS/Nav2 telemetry.
        feedback = feedback_msg.feedback
        self.get_logger().debug("Nav2 navigation feedback received")

    def destroy_node(self):
        if self.mqtt_client is not None:
            self.mqtt_client.loop_stop()
            self.mqtt_client.disconnect()
        super().destroy_node()


def main(args=None):
    rclpy.init(args=args)
    node = PathfinderGroundBridge()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.shutdown()
