import unittest
from pathfinder_ground_bridge.mission_math import validate_ground_mission, with_headings
from pathfinder_ground_bridge.risk_policy import validate_gateway_risk_map, ensure_ground_mission_allowed


def mission(vehicle="ground"):
    return {"schema":"pathfinder.mission.v1", "vehicle":vehicle, "coordinate_frame":"ENU", "units":"metres",
            "waypoints":[{"sequence":0,"east_m":1.0,"north_m":2.0,"altitude_m":0.0},
                          {"sequence":1,"east_m":2.0,"north_m":2.0,"altitude_m":0.0}]}


class GroundMissionMathTests(unittest.TestCase):
    def test_valid_ground_mission_converts_enu_to_map_xy(self):
        self.assertEqual(validate_ground_mission(mission()), [{"x":1.0,"y":2.0},{"x":2.0,"y":2.0}])

    def test_reject_drone_mission(self):
        with self.assertRaises(ValueError): validate_ground_mission(mission("drone"))

    def test_reject_invalid_sequence(self):
        payload=mission(); payload["waypoints"][1]["sequence"]=4
        with self.assertRaises(ValueError): validate_ground_mission(payload)

    def test_reject_boolean_coordinate(self):
        payload=mission(); payload["waypoints"][0]["east_m"]=True
        with self.assertRaises(ValueError): validate_ground_mission(payload)

    def test_gateway_risk_map_validation_and_session_reset(self):
        payload = {"schema": "roboroute.riskmap.v1", "type": "risk_map", "seq": 1,
                   "session_id": "new-boot", "mode": "AUTO", "zones": []}
        sequence, session, mode, zones = validate_gateway_risk_map(payload, "old-boot", 99)
        self.assertEqual((sequence, session, mode, zones), (1, "new-boot", "AUTO", []))

    def test_gateway_risk_map_rejects_replayed_sequence(self):
        payload = {"schema": "roboroute.riskmap.v1", "type": "risk_map", "seq": 2,
                   "session_id": "boot-a", "mode": "AUTO", "zones": []}
        with self.assertRaises(ValueError):
            validate_gateway_risk_map(payload, "boot-a", 2)

    def test_gateway_pause_blocks_mission_dispatch(self):
        with self.assertRaises(ValueError):
            ensure_ground_mission_allowed("PAUSE", 10.0, 11.0, 5.0)

    def test_stale_gateway_blocks_mission_dispatch(self):
        with self.assertRaises(ValueError):
            ensure_ground_mission_allowed("AUTO", 10.0, 16.0, 5.0)

    def test_fresh_gateway_allows_cautious_mission(self):
        self.assertTrue(ensure_ground_mission_allowed("CAUTIOUS", 10.0, 12.0, 5.0))

    def test_headings_follow_eastward_path(self):
        points=with_headings(validate_ground_mission(mission()))
        self.assertAlmostEqual(points[0]["yaw"], 0.0)
        self.assertAlmostEqual(points[1]["yaw"], 0.0)


if __name__ == "__main__": unittest.main()
