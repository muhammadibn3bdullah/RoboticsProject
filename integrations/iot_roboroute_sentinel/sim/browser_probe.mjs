#!/usr/bin/env node
/**
 * Browser-side probe for the RoboRoute Sentinel MQTT chain.
 *
 * Runs the real browser modules (src/integration/mqtt_ws.js and
 * src/integration/contracts.js) against a real broker over WebSocket, the same
 * way src/app.js does, and prints what the app would derive from each risk map.
 * It can also send one allow-listed operator command, which exercises the
 * browser -> broker -> Gateway direction.
 *
 *   node integrations/iot_roboroute_sentinel/sim/browser_probe.mjs \
 *     --prefix cs412/roboroute_sentinel/sim_abc --seconds 24
 */
import { MqttWebSocketClient } from '../../../src/integration/mqtt_ws.js'
import { buildRiskNavigationLayers, normalizeRiskMap } from '../../../src/integration/contracts.js'

const GRID_WIDTH = 28
const GRID_HEIGHT = 18

function parseArgs(argv) {
  const args = {
    prefix: '',
    url: 'wss://broker.emqx.io:8084/mqtt',
    seconds: 24,
    commandAt: 12,
    command: '{"command":"set_mode","value":"CAUTIOUS"}',
    quiet: false
  }
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index]
    const value = argv[index + 1]
    if (key === '--prefix') { args.prefix = value; index += 1 }
    else if (key === '--url') { args.url = value; index += 1 }
    else if (key === '--seconds') { args.seconds = Number(value); index += 1 }
    else if (key === '--command-at') { args.commandAt = Number(value); index += 1 }
    else if (key === '--command') { args.command = value; index += 1 }
    else if (key === '--quiet') { args.quiet = true }
    else if (key === '--help' || key === '-h') {
      console.log('usage: node browser_probe.mjs --prefix PREFIX [--url URL] [--seconds N] [--command-at N] [--command JSON]')
      process.exit(0)
    }
  }
  if (!args.prefix) throw new Error('--prefix is required')
  return args
}

const args = parseArgs(process.argv.slice(2))
const observations = []
let commandSent = false
let highestBlockedCells = 0
let riskMaps = 0
let decisions = 0
let statuses = 0
let lastSeq = -1

function log(message) {
  if (!args.quiet) console.log(`[browser] ${message}`)
}

function applyRiskMap(rawPayload) {
  let payload
  try {
    payload = JSON.parse(rawPayload)
  } catch {
    log('ignored invalid JSON risk map')
    return
  }
  const normalized = normalizeRiskMap(payload, GRID_WIDTH, GRID_HEIGHT)
  if (normalized.seq <= lastSeq) return
  lastSeq = normalized.seq
  riskMaps += 1
  const layers = buildRiskNavigationLayers(normalized.zones, GRID_WIDTH, GRID_HEIGHT, normalized.mode)
  highestBlockedCells = Math.max(highestBlockedCells, layers.groundBlocked.size)
  const zoneStates = normalized.zones.map(zone => `${zone.id}=${zone.state}/${zone.ground_policy}`).join(' ')
  observations.push({ seq: normalized.seq, mode: normalized.mode, zoneStates, blockedCells: layers.groundBlocked.size })
  log(`risk_map #${normalized.seq} mode=${normalized.mode} ${zoneStates} groundBlockedCells=${layers.groundBlocked.size} droneBlockedCells=${layers.droneObstacles.size}`)
}

const client = new MqttWebSocketClient({
  url: args.url,
  clientId: `pf-probe-${Math.random().toString(16).slice(2, 10)}`,
  keepAlive: 30,
  onState: (kind, message) => log(`state ${kind}: ${message}`),
  onMessage: (topic, rawPayload) => {
    if (topic === `${args.prefix}/gateway/risk_map`) {
      try {
        applyRiskMap(rawPayload)
      } catch (error) {
        log(`rejected risk map: ${error.message}`)
      }
      return
    }
    if (topic === `${args.prefix}/gateway/decision`) {
      decisions += 1
      const decision = JSON.parse(rawPayload)
      log(`decision state=${decision.state} mode=${decision.mode} speed=${decision.recommended_speed_scale}`)
      return
    }
    if (topic === `${args.prefix}/gateway/status`) {
      statuses += 1
      return
    }
  }
})

const started = Date.now()
const commandTimer = setTimeout(() => {
  try {
    client.publish(`${args.prefix}/browser/command`, args.command)
    commandSent = true
    log(`published operator command ${args.command}`)
  } catch (error) {
    log(`could not publish operator command: ${error.message}`)
  }
}, args.commandAt * 1000)

await client.connect()
client.subscribe(`${args.prefix}/gateway/risk_map`)
client.subscribe(`${args.prefix}/gateway/decision`)
client.subscribe(`${args.prefix}/gateway/status`)
log(`subscribed to ${args.prefix}/gateway/{risk_map,decision,status}`)

await new Promise(resolve => setTimeout(resolve, args.seconds * 1000))
clearTimeout(commandTimer)
client.disconnect()

const states = [...new Set(observations.flatMap(item => item.zoneStates.split(' ').map(entry => entry.split('=')[1].split('/')[0])))]
const modes = [...new Set(observations.map(item => item.mode))]
const summary = {
  prefix: args.prefix,
  broker: args.url,
  elapsedSeconds: Math.round((Date.now() - started) / 1000),
  riskMaps,
  decisions,
  statuses,
  commandSent,
  states,
  modes,
  highestBlockedCells
}
console.log(`[browser] summary ${JSON.stringify(summary)}`)

const sawClear = states.includes('CLEAR')
const sawBlocked = states.includes('BLOCKED')
const sawModeChange = commandSent && modes.includes('CAUTIOUS')
const ok = riskMaps > 0 && sawClear && sawBlocked && sawModeChange
if (!ok) {
  console.error(`[browser] FAILED expected a CLEAR zone, a BLOCKED zone and the CAUTIOUS mode after the operator command`)
  process.exit(1)
}
console.log('[browser] PASS')
process.exit(0)
