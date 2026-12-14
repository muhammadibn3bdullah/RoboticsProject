"""Run one RoboRoute Sentinel firmware folder on CPython with the shim installed.

    python3 mp_run.py <project_dir>

The project directory must contain main.py (and simple.py, risk_engine.py).
"""
import runpy
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import mp_shim  # noqa: E402

mp_shim.install()

project = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(project))
runpy.run_path(str(project / "main.py"), run_name="__main__")
