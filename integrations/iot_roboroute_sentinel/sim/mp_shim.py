"""Run the RoboRoute Sentinel MicroPython firmware on CPython.

The three Wokwi projects are plain MicroPython. This module supplies the small
MicroPython surface they use (`machine`, `network`, the `time.ticks_*` helpers,
`ujson`, `ubinascii`, and the MicroPython socket API that the vendored
`umqtt.simple` expects), so the exact firmware files can be executed on a
desktop against a real MQTT broker without Wokwi or an ESP32.

Only the hardware surface is emulated. The firmware sources are read from disk
unchanged apart from the topic prefix and client id, which the runner rewrites
the same way a student edits them inside a Wokwi project.

Sensor values come from a JSON control file (env MP_SHIM_CONTROL) that is
re-read whenever it changes on disk:

    {"distance_cm": 150, "presence": false, "emergency": false,
     "grip_pct": 80, "landing_unsafe": false}

Env:
    MP_SHIM_ROLE     node_a | node_b | gateway   (decides what the pins mean)
    MP_SHIM_CONTROL  path to the JSON control file
"""
import json
import os
import socket as _real_socket
import struct
import sys
import time as _time
import types

_STATE = {
    "role": os.environ.get("MP_SHIM_ROLE", "gateway"),
    "control_path": os.environ.get("MP_SHIM_CONTROL", ""),
    "control_mtime": None,
    "control": {},
    "outputs": {},
}


def _control():
    path = _STATE["control_path"]
    if not path:
        return _STATE["control"]
    try:
        mtime = os.stat(path).st_mtime_ns
    except OSError:
        return _STATE["control"]
    if mtime != _STATE["control_mtime"]:
        try:
            with open(path, "r", encoding="utf-8") as handle:
                _STATE["control"] = json.load(handle)
            _STATE["control_mtime"] = mtime
        except (OSError, ValueError):
            pass
    return _STATE["control"]


def _control_number(name, default):
    value = _control().get(name, default)
    return default if value is None else value


class Pin(object):
    OUT = 1
    IN = 0
    PULL_UP = 2
    PULL_DOWN = 3

    def __init__(self, number, mode=None, pull=None, value=None):
        self.number = int(number)
        self.mode = mode
        self.pull = pull
        self._value = 0 if value is None else int(value)

    def init(self, mode=None, pull=None, value=None):
        if mode is not None:
            self.mode = mode
        if pull is not None:
            self.pull = pull
        if value is not None:
            self._value = int(value)

    def value(self, level=None):
        if level is None:
            return self._read()
        self._value = 1 if level else 0
        _STATE["outputs"][self.number] = self._value
        return None

    def on(self):
        self.value(1)

    def off(self):
        self.value(0)

    def _read(self):
        role = _STATE["role"]
        control = _control()
        if self.pull == Pin.PULL_UP:
            # Pull-up inputs in this firmware mean "active low".
            if role == "node_a" and self.number == 21:
                return 0 if control.get("emergency") else 1
            if role == "node_b" and self.number == 18:
                return 0 if control.get("landing_unsafe") else 1
            return 1
        if role == "node_a" and self.number == 19:
            return 1 if control.get("presence") else 0
        return self._value


class ADC(object):
    ATTN_11DB = 3
    WIDTH_12BIT = 12

    def __init__(self, pin):
        self.pin = pin
        self._atten = 0

    def atten(self, level):
        self._atten = level

    def read(self):
        grip = float(_control_number("grip_pct", 80))
        return int(round(max(0.0, min(100.0, grip)) * 4095 / 100))


def _unique_id():
    role = _STATE["role"].encode()
    return (role + b"\x00" * 6)[:6]


def _time_pulse_us(pin, level, timeout_us=1000000):
    distance = _control().get("distance_cm")
    if distance is None:
        return -2
    return int(round(float(distance) * 58.0))


class _WLAN(object):
    STA_IF = 0
    AP_IF = 1

    def __init__(self, interface):
        self.interface = interface
        self._active = False

    def active(self, state=None):
        if state is None:
            return self._active
        self._active = bool(state)

    def isconnected(self):
        return self._active

    def connect(self, ssid=None, password=None):
        self._active = True

    def ifconfig(self):
        return ("10.0.0.42", "255.255.255.0", "10.0.0.1", "10.0.0.1")


def _install_time_helpers():
    def ticks_ms():
        return int(_time.monotonic() * 1000) & 0x3FFFFFFF

    def ticks_add(ticks, delta):
        return (ticks + delta) & 0x3FFFFFFF

    def ticks_diff(end, start):
        diff = (end - start) & 0x3FFFFFFF
        if diff > 0x1FFFFFFF:
            diff -= 0x3FFFFFFF
        return diff

    _time.ticks_ms = ticks_ms
    _time.ticks_add = ticks_add
    _time.ticks_diff = ticks_diff
    _time.sleep_ms = lambda ms: _time.sleep(ms / 1000.0)
    _time.sleep_us = lambda us: _time.sleep(us / 1000000.0)


_CPYTHON_SOCKET = _real_socket.socket


class _MicroPythonSocket(object):
    """Wraps a CPython socket with the MicroPython stream API."""

    def __init__(self, *args, **kwargs):
        self._sock = _CPYTHON_SOCKET(*args, **kwargs)
        self._timeout = None

    def connect(self, address):
        self._sock.settimeout(10)
        self._sock.connect(address)
        self.settimeout(self._timeout)

    def settimeout(self, value):
        self._timeout = value
        self._sock.settimeout(value)

    def setblocking(self, flag):
        self.settimeout(None if flag else 0.0)

    def write(self, data, length=None):
        if isinstance(data, str):
            data = data.encode("utf-8")
        payload = data if length is None else data[:length]
        self._sock.sendall(payload)
        return len(payload)

    def read(self, size=-1):
        if size is None or size < 0:
            chunks = []
            while True:
                chunk = self._sock.recv(1024)
                if not chunk:
                    break
                chunks.append(chunk)
            return b"".join(chunks)
        data = b""
        while len(data) < size:
            try:
                chunk = self._sock.recv(size - len(data))
            except BlockingIOError:
                if not data:
                    return None
                _time.sleep(0.002)
                continue
            except _real_socket.timeout:
                return None
            if not chunk:
                if not data:
                    raise OSError(-1)
                break
            data += chunk
        return data

    def readline(self):
        data = b""
        while not data.endswith(b"\n"):
            chunk = self.read(1)
            if chunk is None:
                return data or None
            data += chunk
        return data

    def close(self):
        try:
            self._sock.close()
        except OSError:
            pass

    def __getattr__(self, name):
        return getattr(self._sock, name)


def install():
    """Install the MicroPython modules into the current interpreter."""
    if getattr(sys, "_mp_shim_installed", False):
        return
    sys._mp_shim_installed = True

    _install_time_helpers()

    machine = types.ModuleType("machine")
    machine.Pin = Pin
    machine.ADC = ADC
    machine.unique_id = _unique_id
    machine.time_pulse_us = _time_pulse_us
    machine.reset = lambda: None
    machine.freq = lambda: 240000000
    sys.modules["machine"] = machine

    network = types.ModuleType("network")
    network.WLAN = _WLAN
    network.STA_IF = _WLAN.STA_IF
    network.AP_IF = _WLAN.AP_IF
    sys.modules["network"] = network

    sys.modules["ujson"] = json
    sys.modules["ubinascii"] = __import__("binascii")

    # umqtt.simple imports `socket` and uses the MicroPython stream API.
    _real_socket.socket = _MicroPythonSocket
