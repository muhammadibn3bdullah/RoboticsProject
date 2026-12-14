# Cross-platform installation

Three installers are provided. Each downloads the latest repository archive, checks or installs Python 3.10+, asks which edition to install, and starts the browser app on localhost.

## Editions

- **Pathfinder only (path):** planner, 2D editor, 3D view, vehicle models and local simulated execution. The IoT panel and external integration source folders are removed.
- **Complete project + IoT (full-iot):** complete source, two ESP32 MicroPython sensor nodes, ESP32 decision Gateway, Wokwi diagrams, MQTT bridge, ROS 2/Nav2/Gazebo and PX4 adapter sources.

The lightweight installers do not create cloud Wokwi projects and do not install full ROS 2, Gazebo, Nav2, PX4 or AirSim runtimes. Those are separate simulation environments. Three.js is bundled in `vendor/three/`, so the 3D view needs no internet connection, only WebGL. The 2D planner remains the fallback if WebGL is unavailable.

## Linux

~~~bash
chmod +x install-linux.sh
./install-linux.sh
# or:
./install-linux.sh --mode path
./install-linux.sh --mode full-iot
~~~

When Python or curl is missing, the installer supports apt, dnf, pacman and zypper.

## macOS

~~~bash
chmod +x install-macos.sh
./install-macos.sh
# or:
./install-macos.sh --mode path
./install-macos.sh --mode full-iot
~~~

Python 3.10+ is required. If missing, the installer offers Homebrew and installs Python through it. You can decline and install Python from https://www.python.org/downloads/macos/.

## Windows PowerShell

~~~powershell
Set-ExecutionPolicy -Scope Process Bypass
.\install-windows.ps1
# or:
.\install-windows.ps1 -Mode path
.\install-windows.ps1 -Mode full-iot
~~~

If Python 3.10+ is missing, the installer offers Python 3.13 through winget. If winget is unavailable, install from https://www.python.org/downloads/windows/ and rerun.

## Download only the installer (Git is not required)

Linux:

~~~bash
curl -fsSL https://raw.githubusercontent.com/muhammadibn3bdullah/RoboticsProject/main/install-linux.sh -o install-linux.sh
bash install-linux.sh
~~~

macOS:

~~~bash
curl -fsSL https://raw.githubusercontent.com/muhammadibn3bdullah/RoboticsProject/main/install-macos.sh -o install-macos.sh
bash install-macos.sh
~~~

Windows PowerShell:

~~~powershell
Invoke-WebRequest https://raw.githubusercontent.com/muhammadibn3bdullah/RoboticsProject/main/install-windows.ps1 -OutFile install-windows.ps1
Set-ExecutionPolicy -Scope Process Bypass
.\install-windows.ps1
~~~

Without arguments, each installer asks whether to install Pathfinder only or the complete project + IoT. You may pass the mode directly to skip the prompt.

## Optional Node.js

Node.js 20+ is only needed for the test suite; the app itself runs on Python 3 alone. The installers check for it and never install it silently. When it is missing or older than 20, the installer says so and prints the install command for the platform, then finishes the installation without tests.

~~~bash
sudo apt-get install -y nodejs npm     # Debian / Ubuntu
sudo dnf install -y nodejs npm         # Fedora
brew install node                      # macOS
winget install --id OpenJS.NodeJS.LTS  # Windows
~~~

## What needs a network connection

| Step | Network needed | Detail |
|---|---|---|
| Downloading the installer or the project archive | Yes, once | The installer fetches the repository zip from `codeload.github.com` |
| Installing Python 3.10+, curl or ca-certificates when missing | Yes | Through apt, dnf, pacman or zypper on Linux, Homebrew on macOS, winget on Windows |
| Running the browser app | No | Three.js is bundled in `vendor/three/`, so the 3D view works offline. The only remaining request is the Google Fonts stylesheet, and the page falls back to system fonts |
| Running the test suite | No | The JavaScript, Gateway, Ground and PX4 suites are offline |
| `npm run sim:iot` | Yes | It talks to the public broker `broker.emqx.io` |
| Creating Wokwi projects, running ROS 2 / Gazebo / PX4 | Yes, separate | Not automated by the installer |

## What the installer checks and what it installs

| Item | Behaviour |
|---|---|
| Python 3.10+ | Checked. Installed through the system package manager (Linux), Homebrew (macOS) or winget (Windows) when missing or too old |
| `curl` and `ca-certificates` (Linux) | Checked and installed when missing |
| Node.js 20+ and npm | Checked only. Never installed; when absent, the tests are skipped and the app still runs |
| Project files | Downloaded, extracted, and checked for `index.html` before copying |
| Port | The first free port between 4173 and 4193, bound to 127.0.0.1 only |
| Wokwi cloud projects, ROS 2, Gazebo, Nav2, PX4, AirSim | Not installed and not created |

## Runtime, tests and shutdown

Python 3.10+ runs the static localhost server. Node.js 20+ is optional and only runs the test suite. When Node is available, Pathfinder-only mode runs the JS planner tests; full-iot mode runs the JS, IoT Gateway, ROS 2 policy and PX4 policy tests. The project binds to 127.0.0.1 and is not exposed to the local network. Press Ctrl+C in the installer terminal to stop it.

## Verifying the IoT chain locally

Full-iot includes a runner that executes the three ESP32 firmware files on your computer against the same public MQTT broker:

~~~bash
npm run sim:iot
~~~

It prints the sensor timeline, the Gateway decisions, and the risk maps the browser MQTT modules receive, then reports PASS when a CLEAR map, a BLOCKED map and an operator-requested CAUTIOUS mode were all observed. Use it before a Wokwi demo, and to check the MQTT path without opening three browser windows.

## What full-iot does not automate

The complete package contains source files for three independent Wokwi projects. Create them in your own Wokwi account, copy the files from integrations/iot_roboroute_sentinel, install umqtt.simple in the MicroPython REPL of each simulated ESP32, set a unique topic prefix and different client IDs. Follow docs/WOKWI_DEMO_RUNBOOK_AR.md.

The installer does not create or publish Wokwi cloud projects. It also does not install or configure large ROS 2/Gazebo/PX4 stacks; follow the integration-specific setup guides after installing their base environments.
