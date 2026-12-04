from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node
from launch_ros.parameter_descriptions import ParameterValue


def generate_launch_description():
    return LaunchDescription([
        DeclareLaunchArgument("sitl_acknowledged", default_value="false"),
        DeclareLaunchArgument("enable_sitl_offboard", default_value="false"),
        DeclareLaunchArgument("topic_prefix", default_value="cs412/roboroute_sentinel/team_demo_7f31"),
        Node(
            package="pathfinder_px4_bridge",
            executable="px4_bridge",
            name="pathfinder_px4_bridge",
            output="screen",
            parameters=[{
                "topic_prefix": LaunchConfiguration("topic_prefix"),
                "mqtt_enabled": True,
                "sitl_acknowledged": ParameterValue(LaunchConfiguration("sitl_acknowledged"), value_type=bool),
                "enable_sitl_offboard": ParameterValue(LaunchConfiguration("enable_sitl_offboard"), value_type=bool),
                "require_fresh_iot_risk_map": True,
                "maximum_altitude_m": 30.0,
                "waypoint_tolerance_m": 0.8,
            }],
        )
    ])
