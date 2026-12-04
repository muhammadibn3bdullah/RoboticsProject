from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node


def generate_launch_description():
    return LaunchDescription([
        Node(
            package="pathfinder_ground_bridge",
            executable="odom_tf",
            name="pathfinder_odom_tf",
            output="screen",
        ),
        DeclareLaunchArgument("topic_prefix", default_value="cs412/roboroute_sentinel/team_demo_7f31"),
        DeclareLaunchArgument("mqtt_broker", default_value="broker.emqx.io"),
        DeclareLaunchArgument("mqtt_port", default_value="1883"),
        DeclareLaunchArgument("map_frame", default_value="map"),
        Node(
            package="pathfinder_ground_bridge",
            executable="ground_bridge",
            name="pathfinder_ground_bridge",
            output="screen",
            parameters=[{
                "topic_prefix": LaunchConfiguration("topic_prefix"),
                "mqtt_broker": LaunchConfiguration("mqtt_broker"),
                "mqtt_port": LaunchConfiguration("mqtt_port"),
                "map_frame": LaunchConfiguration("map_frame"),
            }],
        ),
    ])
