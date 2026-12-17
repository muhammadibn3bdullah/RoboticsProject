#!/usr/bin/env node
/**
 * Browser-side probe for the RoboRoute Sentinel MQTT chain.
 *
 * Runs the real browser modules (src/integration/mqtt_ws.js, contracts.js and
 * execution_gate.js) against a real broker over WebSocket, the same way src/app.js
 * does, and prints what the app would derive from each risk map.
 *
 * It also drives the execution gate: every hop it asks the Gateway for a clearance,
 * waits for the answer, and records when the gate grants motion and when it holds.
 * That is the same request/answer exchange the browser uses while a route executes,
 * so a PASS here means the live stack can stop a moving robot and let it continue.
 *
 *   node integrations/iot_roboroute_sentinel/sim/browser_probe.mjs \
 *     --prefix cs412/roboroute_sentinel/sim_abc --seconds 30
 */
import { MqttWebSocketClient } from '../../../src/integration/mqtt_ws.js'
import { buildRiskNavigationLayers, normalizeRiskMap, riskMapIncomplete } from '../../../src/integration/contracts.js'
import {
  createGate,
  gateAcceptClearance,
  gateBlockReason,
  gateIssueRequest,
  gateTick,
  normalizeClearance
} from '../../../src/integration/execution_gate.js'

const GRID_WIDTH = 28
const GRID_HEIGHT = 18
const STALE_AFTER_MS = 5000
const GATE_TICK_MS = 250

function parseArgs(argv) {
  const args = {
    prefix: '',
    url: 'wss://broker.emqx.io:8084/mqtt',
    seconds: 30,
    schedule: '11:CAUTIOUS,19:PAUSE,22:AUTO',
    quiet: false
  }
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index]
    const value = argv[index + 1]
    if (key === '--prefix') { args.prefix = value; index += 1 }
    else if (key === '--url') { args.url = value; index += 1 }
    else if (key === '--seconds') { args.seconds = Number(value); index += 1 }
    else if (key === '--schedule') { args.schedule = value; index += 1 }
    else if (key === '--quiet') { args.quiet = true }
    else if (key === '--help' || key === '-h') {
      console.log('usage: node browser_probe.mjs --prefix PREFIX [--url URL] [--seconds N] [--schedule "11:CAUTIOUS,19:PAUSE,22:AUTO"]')
      process.exit(0)
    }
  }
  if (!args.prefix) throw new Error('--prefix is required')
  return args
}

const args = parseArgs(process.argv.slice(2))
const observations = []
const transitions = []
const clearanceAnswers = []
let commandsSent = 0
let highestBlockedCells = 0
let riskMaps = 0
let decisions = 0
let statuses = 0
let lastSeq = -1
let lastMapAt = 0
let lastMode = 'AUTO'
let lastZones = []
let lastDecisionState = ''
let gatewayOnline = true
let unmatchedAnswers = 0
let movingFrames = 0
let heldFrames = 0

const gate = createGate()
const startedAt = Date.now()

function log(message) {
  if (!args.quiet) console.log(`[browser] ${message}`)
}

function recordTransition(verdict) {
  const previous = transitions.at(-1)
  const changed = !previous || previous.phase !== verdict.phase || previous.reason !== verdict.reason
  if (!changed) return
  transitions.push({
    at: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
    phase: verdict.phase,
    reason: verdict.reason,
    moving: verdict.moving === true
  })
  log(`gate ${verdict.phase}${verdict.reason ? ` (${verdict.reason})` : ''} moving=${verdict.moving === true}`)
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
  lastMapAt = Date.now()
  lastMode = normalized.mode
  lastZones = normalized.zones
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
      lastDecisionState = String(decision.state ?? '')
      log(`decision state=${decision.state} mode=${decision.mode} speed=${decision.recommended_speed_scale}`)
      return
    }
    if (topic === `${args.prefix}/gateway/clearance`) {
      let clearance
      try {
        clearance = normalizeClearance(JSON.parse(rawPayload))
      } catch (error) {
        log(`rejected clearance: ${error.message}`)
        return
      }
      const request = { reqId: gate.reqId }
      const result = gateAcceptClearance(gate, clearance, Date.now() - startedAt)
      clearanceAnswers.push({ reqId: clearance.reqId, grant: clearance.grant, reason: clearance.reason, matched: result.accepted })
      if (!result.accepted) {
        unmatchedAnswers += 1
        log(`clearance for ${clearance.reqId} does not answer ${request.reqId ?? 'no request'}`)
        return
      }
      log(`clearance ${clearance.grant} reason=${clearance.reason} req=${clearance.reqId} risk_seq=${clearance.riskSeq}`)
      return
    }
    if (topic === `${args.prefix}/gateway/status`) {
      statuses += 1
      try {
        const status = JSON.parse(rawPayload)
        gatewayOnline = status.online !== false
      } catch { /* a malformed status must not take the gate offline */ }
    }
  }
})

function publishCommand(mode) {
  try {
    client.publish(`${args.prefix}/browser/command`, JSON.stringify({ command: 'set_mode', value: mode }))
    commandsSent += 1
    log(`published operator command set_mode=${mode}`)
  } catch (error) {
    log(`could not publish operator command: ${error.message}`)
  }
}

const schedule = args.schedule
  .split(',')
  .map(entry => entry.trim())
  .filter(Boolean)
  .map(entry => {
    const [at, mode] = entry.split(':')
    return { at: Number(at), mode }
  })
const commandTimers = schedule.map(item => setTimeout(() => publishCommand(item.mode), item.at * 1000))

await client.connect()
client.subscribe(`${args.prefix}/gateway/risk_map`)
client.subscribe(`${args.prefix}/gateway/decision`)
client.subscribe(`${args.prefix}/gateway/status`)
client.subscribe(`${args.prefix}/gateway/clearance`)
log(`subscribed to ${args.prefix}/gateway/{risk_map,decision,status,clearance}`)

// The gate loop the browser runs while a route executes.
const gateTimer = setInterval(() => {
  const now = Date.now() - startedAt
  const blockReason = gateBlockReason({
    mapFresh: lastMapAt > 0 && Date.now() - lastMapAt <= STALE_AFTER_MS,
    everReceived: lastMapAt > 0,
    incomplete: riskMapIncomplete(lastZones),
    mode: lastMode,
    decisionState: lastDecisionState,
    gatewayOnline
  })
  const verdict = gateTick(gate, { now, blockReason })
  if (verdict.action === 'request') {
    const request = gateIssueRequest(gate, { now, missionId: 'probe-exec', step: gate.reqSeq + 1, pose: { x: 3, y: 9, z: 1 }, remaining: 20 })
    try {
      client.publish(`${args.prefix}/pathfinder/clearance_request`, JSON.stringify(request))
    } catch (error) {
      log(`could not publish clearance request: ${error.message}`)
    }
  }
  if (verdict.moving) movingFrames += 1
  else if (verdict.phase === 'held') heldFrames += 1
  recordTransition(verdict)
}, GATE_TICK_MS)

await new Promise(resolve => setTimeout(resolve, args.seconds * 1000))
clearInterval(gateTimer)
for (const timer of commandTimers) clearTimeout(timer)
client.disconnect()

const states = [...new Set(observations.flatMap(item => item.zoneStates.split(' ').map(entry => entry.split('=')[1].split('/')[0])))]
const modes = [...new Set(observations.map(item => item.mode))]
const phases = [...new Set(transitions.map(item => item.phase))]
const summary = {
  prefix: args.prefix,
  broker: args.url,
  elapsedSeconds: Math.round((Date.now() - startedAt) / 1000),
  riskMaps,
  decisions,
  statuses,
  commandsSent,
  states,
  modes,
  highestBlockedCells,
  gatePhases: phases,
  gateTransitions: transitions.length,
  movingFrames,
  heldFrames,
  clearanceAnswers: clearanceAnswers.length,
  unmatchedAnswers
}
console.log(`[browser] summary ${JSON.stringify(summary)}`)
console.log(`[browser] gate timeline ${JSON.stringify(transitions)}`)

const sawClear = states.includes('CLEAR')
const sawBlocked = states.includes('BLOCKED')
const sawModeChange = commandsSent > 0 && modes.includes('CAUTIOUS')
const sawPause = modes.includes('PAUSE')
const sawGrant = transitions.some(item => item.phase === 'granted')
const sawHold = transitions.some(item => item.phase === 'held')
const answered = clearanceAnswers.some(item => item.matched && item.grant === 'CLEAR')
const refused = clearanceAnswers.some(item => item.matched && item.grant === 'HOLD')
const ok = riskMaps > 0 && sawClear && sawBlocked && sawModeChange && sawPause
  && sawGrant && sawHold && answered && refused && unmatchedAnswers === 0
if (!ok) {
  console.error(`[browser] FAILED expected a CLEAR zone, a BLOCKED zone, CAUTIOUS and PAUSE modes, a granted hop, a held hop and no unmatched clearance answers`)
  process.exit(1)
}
console.log('[browser] PASS')
process.exit(0)
