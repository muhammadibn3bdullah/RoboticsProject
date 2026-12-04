import math
import unittest
from pathfinder_px4_bridge.mission_math import validate_drone_mission, enu_to_ned, build_ned_setpoints, validate_risk_map, route_intersects_blocked_risk


def mission(vehicle="drone"):
    return {"schema":"pathfinder.mission.v1", "vehicle":vehicle, "coordinate_frame":"ENU", "units":"metres",
            "waypoints":[{"sequence":0,"east_m":3.0,"north_m":4.0,"altitude_m":5.0,"x_cell":1,"y_cell":2,"z_level":1},
                          {"sequence":1,"east_m":5.0,"north_m":7.0,"altitude_m":6.0,"x_cell":2,"y_cell":1,"z_level":2}]}


class Px4MissionMathTests(unittest.TestCase):
    def test_enu_to_ned_swaps_east_north_and_negates_up(self):
        result = enu_to_ned({"east_m":3,"north_m":4,"altitude_m":5}, 1, 2, 1)
        self.assertEqual(result, {"north_m":2.0,"east_m":2.0,"down_m":-4.0})

    def test_valid_drone_mission(self):
        self.assertEqual(len(validate_drone_mission(mission())), 2)

    def test_reject_ground_mission(self):
        with self.assertRaises(ValueError): validate_drone_mission(mission("ground"))

    def test_reject_altitude_outside_sitl_envelope(self):
        payload=mission(); payload["waypoints"][0]["altitude_m"]=0.5
        with self.assertRaises(ValueError): validate_drone_mission(payload)

    def test_reject_voxel_coordinates_outside_pathfinder_grid(self):
        payload=mission(); payload["waypoints"][0]["x_cell"]=99
        with self.assertRaises(ValueError): validate_drone_mission(payload)

    def test_reject_non_contiguous_sequence(self):
        payload=mission(); payload["waypoints"][1]["sequence"]=3
        with self.assertRaises(ValueError): validate_drone_mission(payload)

    def test_ned_yaw_follows_enu_waypoint_direction(self):
        points=validate_drone_mission(mission())
        setpoints=build_ned_setpoints(points)
        self.assertAlmostEqual(setpoints[0]["yaw_rad"], math.atan2(2,3))

    def test_risk_map_blocks_intersecting_low_altitude_waypoint(self):
        points=validate_drone_mission(mission())
        payload={"schema":"roboroute.riskmap.v1","type":"risk_map","seq":1,
                 "zones":[{"x":1,"y":2,"radius_cells":1,"max_altitude_level":2,
                           "drone_policy":"BLOCK","state":"BLOCKED"}]}
        _, _, _, zones=validate_risk_map(payload)
        self.assertTrue(route_intersects_blocked_risk(points, zones))

    def test_drone_can_pass_above_low_altitude_risk_band(self):
        payload_mission=mission()
        payload_mission["waypoints"][0]["z_level"]=2
        payload_mission["waypoints"][1]["z_level"]=3
        points=validate_drone_mission(payload_mission)
        payload={"schema":"roboroute.riskmap.v1","type":"risk_map","seq":1,
                 "zones":[{"x":1,"y":2,"radius_cells":1,"max_altitude_level":1,
                           "drone_policy":"BLOCK","state":"BLOCKED"}]}
        _, _, _, zones=validate_risk_map(payload)
        self.assertFalse(route_intersects_blocked_risk(points, zones))

    def test_route_segment_crossing_blocked_zone_is_detected(self):
        points=[{"x_cell":0.0,"y_cell":2.0,"z_level":1.0},
                {"x_cell":4.0,"y_cell":2.0,"z_level":1.0}]
        zones=[{"x":2,"y":2,"radius":0.5,"max_altitude":1,
                "policy":"BLOCK","state":"BLOCKED"}]
        self.assertTrue(route_intersects_blocked_risk(points, zones))

    def test_gateway_pause_blocks_any_drone_route(self):
        points=validate_drone_mission(mission())
        self.assertTrue(route_intersects_blocked_risk(points, [], mode="PAUSE"))

    def test_reject_invalid_gateway_mode(self):
        payload={"schema":"roboroute.riskmap.v1","type":"risk_map","seq":1,
                 "mode":"FLY_ANYWAY","zones":[]}
        with self.assertRaises(ValueError): validate_risk_map(payload)

    def test_route_segment_crossing_zone_above_altitude_band_is_safe(self):
        points=[{"x_cell":0.0,"y_cell":2.0,"z_level":2.0},
                {"x_cell":4.0,"y_cell":2.0,"z_level":2.0}]
        zones=[{"x":2,"y":2,"radius":0.5,"max_altitude":1,
                "policy":"BLOCK","state":"BLOCKED"}]
        self.assertFalse(route_intersects_blocked_risk(points, zones))

    def test_unknown_risk_zone_is_fail_closed(self):
        points=validate_drone_mission(mission())
        payload={"schema":"roboroute.riskmap.v1","type":"risk_map","seq":1,
                 "zones":[{"x":1,"y":2,"radius_cells":1,"max_altitude_level":2,
                           "drone_policy":"PENALTY","state":"UNKNOWN"}]}
        _, _, _, zones=validate_risk_map(payload)
        self.assertTrue(route_intersects_blocked_risk(points, zones))

    def test_reject_risk_map_outside_grid(self):
        payload={"schema":"roboroute.riskmap.v1","type":"risk_map","seq":1,
                 "zones":[{"x":30,"y":2,"radius_cells":1,"max_altitude_level":2,
                           "drone_policy":"BLOCK","state":"BLOCKED"}]}
        with self.assertRaises(ValueError): validate_risk_map(payload)


if __name__ == "__main__": unittest.main()
