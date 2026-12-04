import unittest

from risk_engine import (
    build_outputs,
    evaluate_zone_a,
    evaluate_zone_b,
    validate_telemetry,
)


class RoboRouteRiskEngineTests(unittest.TestCase):
    def test_person_presence_blocks_ground_and_low_altitude_drone(self):
        reading = {"schema": "roboroute.telemetry.v1", "node_id": "zone_a", "session_id": "node-a-boot1", "seq": 1,
                   "distance_cm": 180, "presence": True, "emergency": False}
        validate_telemetry("zone_a", reading)
        zone = evaluate_zone_a(reading)
        self.assertEqual(zone["state"], "BLOCKED")
        self.assertEqual(zone["ground_policy"], "BLOCK")
        self.assertEqual(zone["max_altitude_level"], 3)

    def test_clear_readings_produce_clear_state(self):
        zone_a = evaluate_zone_a({"distance_cm": 300, "presence": False, "emergency": False})
        zone_b = evaluate_zone_b({"grip_pct": 90, "landing_unsafe": False})
        _, decision = build_outputs(2, "AUTO", [zone_a, zone_b])
        self.assertEqual(zone_a["state"], "CLEAR")
        self.assertEqual(zone_b["state"], "CLEAR")
        self.assertEqual(decision["state"], "CLEAR")

    def test_unsafe_landing_blocks_landing_band(self):
        zone = evaluate_zone_b({"grip_pct": 90, "landing_unsafe": True})
        self.assertEqual(zone["state"], "BLOCKED")
        self.assertEqual(zone["ground_policy"], "BLOCK")
        self.assertEqual(zone["drone_policy"], "BLOCK")
        self.assertEqual(zone["max_altitude_level"], 1)

    def test_close_obstacle_blocks_route(self):
        reading = {"schema": "roboroute.telemetry.v1", "node_id": "zone_a", "session_id": "node-a-boot1", "seq": 2,
                   "distance_cm": 30, "presence": False, "emergency": False}
        zone = evaluate_zone_a(reading)
        self.assertEqual(zone["state"], "BLOCKED")
        self.assertEqual(zone["reason"], "OBSTACLE_NEAR")

    def test_low_traction_reduces_speed_and_adds_path_cost(self):
        reading = {"schema": "roboroute.telemetry.v1", "node_id": "zone_b", "session_id": "node-b-boot1", "seq": 3,
                   "grip_pct": 20, "landing_unsafe": False}
        zone = evaluate_zone_b(reading, grip_threshold_pct=35)
        _, decision = build_outputs(3, "AUTO", [zone])
        self.assertEqual(zone["state"], "CAUTION")
        self.assertEqual(zone["ground_policy"], "PENALTY")
        self.assertLess(decision["recommended_speed_scale"], 1.0)

    def test_stale_or_missing_sensor_fails_closed(self):
        zone = evaluate_zone_a(None)
        self.assertEqual(zone["state"], "UNKNOWN")
        self.assertEqual(zone["ground_policy"], "BLOCK")
        risk_map, decision = build_outputs(4, "AUTO", [zone])
        self.assertEqual(risk_map["zones"][0]["state"], "UNKNOWN")
        self.assertEqual(decision["recommended_speed_scale"], 0.0)

    def test_invalid_sensor_values_are_rejected(self):
        bad = {"schema": "roboroute.telemetry.v1", "node_id": "zone_b", "session_id": "node-b-boot1", "seq": 5,
               "grip_pct": 130, "landing_unsafe": False}
        with self.assertRaises(ValueError):
            validate_telemetry("zone_b", bad)

    def test_browser_pause_command_policy_blocks_zones(self):
        zone_a = evaluate_zone_a({"distance_cm": 300, "presence": False, "emergency": False}, "PAUSE")
        zone_b = evaluate_zone_b({"grip_pct": 90, "landing_unsafe": False}, "PAUSE")
        _, decision = build_outputs(6, "PAUSE", [zone_a, zone_b])
        self.assertEqual(decision["state"], "BLOCKED")
        self.assertEqual(decision["recommended_speed_scale"], 0.0)

    def test_replayed_or_mismatched_node_payload_cannot_be_validated(self):
        payload = {"schema": "roboroute.telemetry.v1", "node_id": "zone_a", "session_id": "node-a-boot1", "seq": 1,
                   "distance_cm": 40, "presence": False, "emergency": False}
        with self.assertRaises(ValueError):
            validate_telemetry("zone_b", payload)

    def test_telemetry_requires_valid_node_boot_session(self):
        payload = {"schema": "roboroute.telemetry.v1", "node_id": "zone_a", "seq": 1,
                   "distance_cm": 40, "presence": False, "emergency": False}
        with self.assertRaises(ValueError):
            validate_telemetry("zone_a", payload)


if __name__ == "__main__":
    unittest.main(verbosity=2)
