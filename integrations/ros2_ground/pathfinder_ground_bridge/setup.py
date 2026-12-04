from setuptools import find_packages, setup

package_name = "pathfinder_ground_bridge"

setup(
    name=package_name,
    version="0.1.0",
    packages=find_packages(exclude=["test"]),
    data_files=[
        ("share/ament_index/resource_index/packages", ["resource/" + package_name]),
        ("share/" + package_name, ["package.xml"]),
        ("share/" + package_name + "/launch", ["launch/bridge.launch.py"]),
    ],
    install_requires=["setuptools"],
    zip_safe=True,
    maintainer="Pathfinder contributors",
    maintainer_email="maintainers@example.invalid",
    description="MQTT to ROS 2 Nav2 mission bridge for Pathfinder ground robot",
    license="MIT",
    entry_points={"console_scripts": [
        "ground_bridge = pathfinder_ground_bridge.node:main",
        "odom_tf = pathfinder_ground_bridge.odom_tf:main",
    ]},
)
