"""Publish the odom->base_link transform from Gazebo bridge odometry."""
import rclpy
from rclpy.node import Node
from geometry_msgs.msg import TransformStamped
from nav_msgs.msg import Odometry
from tf2_ros import TransformBroadcaster, StaticTransformBroadcaster


class PathfinderOdomTf(Node):
    def __init__(self):
        super().__init__("pathfinder_odom_tf")
        self.dynamic_broadcaster = TransformBroadcaster(self)
        self.static_broadcaster = StaticTransformBroadcaster(self)
        self.create_subscription(Odometry, "/odom", self._on_odometry, 20)
        lidar = TransformStamped()
        lidar.header.stamp = self.get_clock().now().to_msg()
        lidar.header.frame_id = "base_link"
        lidar.child_frame_id = "lidar_link"
        lidar.transform.translation.x = 0.0
        lidar.transform.translation.y = 0.0
        lidar.transform.translation.z = 0.12
        lidar.transform.rotation.w = 1.0
        self.static_broadcaster.sendTransform(lidar)
        self.get_logger().info("Publishing odom->base_link and base_link->lidar_link transforms")

    def _on_odometry(self, message):
        transform = TransformStamped()
        transform.header.stamp = message.header.stamp
        transform.header.frame_id = message.header.frame_id or "odom"
        transform.child_frame_id = message.child_frame_id or "base_link"
        transform.transform.translation.x = message.pose.pose.position.x
        transform.transform.translation.y = message.pose.pose.position.y
        transform.transform.translation.z = message.pose.pose.position.z
        transform.transform.rotation = message.pose.pose.orientation
        self.dynamic_broadcaster.sendTransform(transform)


def main(args=None):
    rclpy.init(args=args)
    node = PathfinderOdomTf()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.shutdown()
