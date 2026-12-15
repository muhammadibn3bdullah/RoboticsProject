import pathlib
import unittest

from risk_engine import (
    attach_source_request,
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

    def test_accepts_the_session_ids_the_firmware_generates(self):
        # ubinascii.hexlify(unique_id()) + "-" + ticks_ms(), the real format.
        for session_id in ("240ac4000110-4828", "6e6f64655f61-80367", "A_z-9", "a" * 64):
            payload = {"schema": "roboroute.telemetry.v1", "node_id": "zone_b", "session_id": session_id,
                       "seq": 1, "grip_pct": 80, "landing_unsafe": False}
            self.assertTrue(validate_telemetry("zone_b", payload))

    def test_rejects_session_ids_with_characters_outside_the_token_set(self):
        for session_id in ("", "a" * 65, "with space", "a/b", "a.b", "a:b", "a,b", "a+b", "sess\nion"):
            payload = {"schema": "roboroute.telemetry.v1", "node_id": "zone_b", "session_id": session_id,
                       "seq": 1, "grip_pct": 80, "landing_unsafe": False}
            with self.assertRaises(ValueError, msg="accepted %r" % (session_id,)):
                validate_telemetry("zone_b", payload)

    def test_session_id_check_does_not_use_unicode_aware_str_methods(self):
        # MicroPython has no str.isalnum(), so the validator must not rely on it.
        # These two characters pass CPython's isalnum() and must be rejected here,
        # which also proves the explicit ASCII path is the one running.
        for session_id in ("sess\u00e9ion", "sess\u0663ion"):
            payload = {"schema": "roboroute.telemetry.v1", "node_id": "zone_b", "session_id": session_id,
                       "seq": 1, "grip_pct": 80, "landing_unsafe": False}
            with self.assertRaises(ValueError, msg="accepted %r" % (session_id,)):
                validate_telemetry("zone_b", payload)

    def test_firmware_sources_avoid_str_methods_micropython_lacks(self):
        # Regression guard: these ran fine on CPython and failed on the ESP32.
        forbidden = (".isalnum(", ".casefold(", ".title(", ".capitalize(", ".zfill(",
                     ".removeprefix(", ".removesuffix(", ".ljust(", ".rjust(", ".center(")
        here = pathlib.Path(__file__).resolve().parent
        sources = [here / "risk_engine.py", here / "main.py",
                   here.parent / "node_obstacle" / "main.py", here.parent / "node_surface" / "main.py"]
        for source in sources:
            text = source.read_text(encoding="utf-8")
            for token in forbidden:
                self.assertNotIn(token, text, "%s uses %s, which MicroPython does not provide" % (source.name, token))

    def test_zone_carries_the_request_id_of_the_reading_it_used(self):
        reading = {"distance_cm": 20, "presence": False, "emergency": False, "sim_req_id": "sim-abc-1"}
        zone = attach_source_request(evaluate_zone_a(reading), reading)
        self.assertEqual(zone["source_req_id"], "sim-abc-1")

    def test_zone_without_a_simulated_reading_carries_no_request_id(self):
        reading = {"distance_cm": 180, "presence": False, "emergency": False}
        zone = attach_source_request(evaluate_zone_a(reading), reading)
        self.assertEqual(zone["source_req_id"], "")

    def test_stale_reading_still_carries_no_request_id(self):
        zone = attach_source_request(evaluate_zone_a(None), None)
        self.assertEqual(zone["state"], "UNKNOWN")
        self.assertEqual(zone["source_req_id"], "")

if __name__ == "__main__":
    unittest.main(verbosity=2)
