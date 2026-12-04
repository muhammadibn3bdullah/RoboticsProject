from setuptools import find_packages, setup

package_name = "pathfinder_px4_bridge"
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
    description="MQTT mission adapter for PX4 ROS 2 offboard in simulation only",
    license="MIT",
    entry_points={"console_scripts": ["px4_bridge = pathfinder_px4_bridge.node:main"]},
)
