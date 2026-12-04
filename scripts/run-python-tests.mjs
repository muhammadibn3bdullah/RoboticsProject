#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const suite = process.argv[2]
const suites = {
  iot: { cwd: 'integrations/iot_roboroute_sentinel/gateway', args: ['-m', 'unittest', '-v', 'test_risk_engine.py'] },
  ground: { cwd: 'integrations/ros2_ground/pathfinder_ground_bridge', args: ['-m', 'unittest', 'discover', '-s', 'test', '-v'], pythonPath: '.' },
  px4: { cwd: 'integrations/px4_drone/pathfinder_px4_bridge', args: ['-m', 'unittest', 'discover', '-s', 'test', '-v'], pythonPath: '.' },
}

function detectPython() {
  const candidates = process.platform === 'win32'
    ? [{ command: 'py', prefix: ['-3'] }, { command: 'python', prefix: [] }, { command: 'python3', prefix: [] }]
    : [{ command: 'python3', prefix: [] }, { command: 'python', prefix: [] }]
  for (const candidate of candidates) {
    const result = spawnSync(candidate.command, [...candidate.prefix, '--version'], { encoding: 'utf8', windowsHide: true })
    if (result.error || result.status !== 0) continue
    const version = (result.stdout + ' ' + result.stderr).match(/Python\\s+(\\d+)\\.(\\d+)/i)
    if (!version) continue
    const major = Number(version[1])
    const minor = Number(version[2])
    if (major > 3 || (major === 3 && minor >= 10)) return candidate
  }
  return null
}

if (!Object.hasOwn(suites, suite)) {
  console.error('Usage: node scripts/run-python-tests.mjs <iot|ground|px4>')
  process.exit(2)
}
const python = detectPython()
if (!python) {
  console.error('Python 3.10+ was not found. Ensure python3, python, or (on Windows) py -3 is available.')
  process.exit(1)
}
const selected = suites[suite]
const cwd = resolve(root, selected.cwd)
if (!existsSync(cwd)) {
  console.error('Test directory does not exist: ' + selected.cwd)
  process.exit(1)
}
const env = { ...process.env }
if (selected.pythonPath) {
  env.PYTHONPATH = env.PYTHONPATH
    ? selected.pythonPath + (process.platform === 'win32' ? ';' : ':') + env.PYTHONPATH
    : selected.pythonPath
}
console.log('Running ' + suite + ' tests with ' + python.command + ' ' + python.prefix.join(' ') + ' (Python 3.10+)')
const result = spawnSync(python.command, [...python.prefix, ...selected.args], { cwd, env, stdio: 'inherit', windowsHide: true })
if (result.error) {
  console.error('Could not start Python: ' + result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
