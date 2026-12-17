#!/usr/bin/env python3
"""Run the whole RoboRoute Sentinel chain on one machine, through a real broker.

    python3 integrations/iot_roboroute_sentinel/sim/run_stack.py
    python3 integrations/iot_roboroute_sentinel/sim/run_stack.py --prefix cs412/roboroute_sentinel/myteam --seconds 30

It copies the three Wokwi project folders, rewrites only TOPIC_PREFIX and
CLIENT_ID (exactly the edit a student makes inside Wokwi), then starts:

  * Node A firmware (node_obstacle/main.py)  - ultrasonic, PIR, emergency switch
  * Node B firmware (node_surface/main.py)   - grip potentiometer, landing switch
  * Gateway firmware (gateway/main.py)       - decisions and risk maps
  * browser_probe.mjs                        - the real browser MQTT + contract modules

Sensor values are driven on a timeline so the run covers CLEAR, BLOCKED and an
operator mode change. Everything travels over the MQTT broker; nothing is
passed between the processes by any other means.

Exit code 0 means the browser-side modules saw a CLEAR zone, a BLOCKED zone, the
CAUTIOUS and PAUSE modes the probe requested over the broker, and an execution gate
that granted a hop on a CLEAR clearance, held while the Gateway reported BLOCKED or
PAUSE, and granted again once CLEAR came back.
"""
import argparse
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
IOT_ROOT = HERE.parent
REPO_ROOT = HERE.parents[2]

SAFE = {"distance_cm": 180, "presence": False, "emergency": False, "grip_pct": 80, "landing_unsafe": False}

# (seconds after the devices start, control values, label)
TIMELINE = [
    (0.0, dict(SAFE), "both zones safe"),
    (5.0, dict(SAFE, distance_cm=30), "Node A obstacle at 30 cm"),
    (9.0, dict(SAFE, presence=True), "Node A person detected"),
    (13.0, dict(SAFE), "both zones safe again (probe requested CAUTIOUS)"),
    (17.0, dict(SAFE, grip_pct=25), "Node B traction low"),
]


def patch_config(source, destination, prefix, client_id, broker=None):
    text = source.read_text(encoding="utf-8")
    text, prefix_hits = re.subn(r'^TOPIC_PREFIX = .*$', f'TOPIC_PREFIX = "{prefix}"', text, count=1, flags=re.M)
    text, client_hits = re.subn(r'^CLIENT_ID = .*$', f'CLIENT_ID = "{client_id}"', text, count=1, flags=re.M)
    if broker:
        text = re.sub(r'^MQTT_BROKER = .*$', f'MQTT_BROKER = "{broker}"', text, count=1, flags=re.M)
    if not prefix_hits or not client_hits:
        raise SystemExit(f"Could not find TOPIC_PREFIX/CLIENT_ID in {source}")
    destination.write_text(text, encoding="utf-8")


NOISY = {"TX ", "Accepted telemetry"}
KEEP = ("DECISION", "Rejected", "Gateway command", "online", "RESULT", "error", "Error", "Traceback", "Wi-Fi")


def stream(process, label, lock, verbose=False):
    for line in process.stdout:
        if not verbose and label != "browser" and not any(token in line for token in KEEP):
            continue
        with lock:
            prefix = "" if line.startswith(f"[{label}]") else f"[{label}] "
            sys.stdout.write(f"{prefix}{line}")
            sys.stdout.flush()


def write_control(path, values):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(values), encoding="utf-8")
    os.replace(temp, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--prefix", default=f"cs412/roboroute_sentinel/sim_{secrets.token_hex(4)}")
    parser.add_argument("--broker", default="broker.emqx.io")
    parser.add_argument("--url", default="wss://broker.emqx.io:8084/mqtt")
    parser.add_argument("--seconds", type=float, default=32.0, help="total run length")
    parser.add_argument("--no-probe", action="store_true", help="skip the browser-side probe")
    parser.add_argument("--verbose", action="store_true", help="also print every telemetry line")
    args = parser.parse_args()

    node = shutil.which("node")
    if not args.no_probe and not node:
        raise SystemExit("node is required for the browser-side probe; install Node.js 20+ or pass --no-probe")

    workdir = Path(tempfile.mkdtemp(prefix="roboroute-sim-"))
    control_path = workdir / "control.json"
    write_control(control_path, SAFE)

    projects = {}
    for name, client_id in (
        ("node_obstacle", "sim-zone-a"),
        ("node_surface", "sim-zone-b"),
        ("gateway", "sim-gateway"),
    ):
        destination = workdir / name
        destination.mkdir(parents=True, exist_ok=True)
        for item in (IOT_ROOT / name).iterdir():
            if item.is_file():
                shutil.copy2(item, destination / item.name)
        patch_config(destination / "main.py", destination / "main.py",
                     args.prefix, f"{client_id}-{secrets.token_hex(3)}", args.broker)
        projects[name] = destination

    print(f"prefix : {args.prefix}")
    print(f"broker : {args.broker} (devices) / {args.url} (browser)")
    print(f"workdir: {workdir}")
    print("")

    lock = threading.Lock()
    processes = []
    probe_started = time.monotonic()
    if not args.no_probe:
        probe = subprocess.Popen(
            [node, str(HERE / "browser_probe.mjs"), "--prefix", args.prefix, "--url", args.url,
             "--seconds", str(args.seconds)],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
        processes.append(("browser", probe))
        threading.Thread(target=stream, args=(probe, "browser", lock, args.verbose), daemon=True).start()
        # Give the browser probe a moment to subscribe before the devices publish.
        time.sleep(2.0)

    for role, project, label in (
        ("node_a", projects["node_obstacle"], "node-a"),
        ("node_b", projects["node_surface"], "node-b"),
        ("gateway", projects["gateway"], "gateway"),
    ):
        env = dict(os.environ, MP_SHIM_ROLE=role, MP_SHIM_CONTROL=str(control_path), PYTHONUNBUFFERED="1")
        process = subprocess.Popen(
            [sys.executable, str(HERE / "mp_run.py"), str(project)],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1, env=env)
        processes.append((label, process))
        threading.Thread(target=stream, args=(process, label, lock, args.verbose), daemon=True).start()

    device_start = time.monotonic()
    # Leave room for the browser probe to finish and print its verdict first.
    device_seconds = max(1.0, args.seconds - (device_start - probe_started) - 2.0)
    try:
        for offset, values, label in TIMELINE:
            if offset >= device_seconds:
                break
            target = device_start + offset
            delay = target - time.monotonic()
            if delay > 0:
                time.sleep(delay)
            write_control(control_path, values)
            print(f"--- t+{offset:.0f}s  {label}")
        remaining = device_start + device_seconds - time.monotonic()
        if remaining > 0:
            time.sleep(remaining)
        for label, process in processes:
            if label == "browser":
                try:
                    process.wait(timeout=max(10.0, args.seconds))
                except subprocess.TimeoutExpired:
                    pass
    finally:
        for _, process in processes:
            process.terminate()
        codes = {}
        for label, process in processes:
            try:
                codes[label] = process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                codes[label] = -1
        shutil.rmtree(workdir, ignore_errors=True)

    print("")
    print("exit codes:", json.dumps(codes))
    if not args.no_probe:
        if codes.get("browser") == 0:
            print("RESULT: PASS - browser modules received CLEAR and BLOCKED risk maps over the broker, the Gateway followed the operator commands, and the execution gate granted, held and re-granted hops on live clearances")
            return 0
        print("RESULT: FAIL - see the [browser] lines above")
        return 1
    print("RESULT: devices stopped; browser probe skipped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
