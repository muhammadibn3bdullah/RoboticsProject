import { findPath, findDronePath } from './pathfinding.js'
import { pidControlStep, chooseMpcControl, wrapAngle } from './control.js'
import { simulateSensorScan } from './perception.js'
import { MqttWebSocketClient } from './integration/mqtt_ws.js'
import { buildMetricMission, buildRiskNavigationLayers, explainPlanFailure, isGatewayRiskMapFresh, isPublishIntervalElapsed, normalizeRiskMap, hazardHoldAnswered, riskMapIncomplete, terrainLabel, riskMapEchoesRequest, riskMapSignature, simAckMatches, simulatedGripForTerrain, validateOperatorCommand, validateTopicPrefix } from './integration/contracts.js'
import { createGate, gateAcceptClearance, gateBlockReason, gateConsume, gateIssueRequest, gateOverride, gateTick, normalizeClearance } from './integration/execution_gate.js'

const columns = 28
const rows = 18
const trackWidth = 0.42
const baseVelocity = 0.36
const canvas = document.querySelector('#gridCanvas')
const context = canvas.getContext('2d')
let scene3d = null
let activeWorldView = '3d'
const sceneMount = document.querySelector('#scene3d')
const sceneFallback = document.querySelector('#sceneFallback')
const sceneVehicleLabel = document.querySelector('#sceneVehicleLabel')
const mapHint = document.querySelector('#mapHint')

try {
  const { createScene3D } = await import('./scene3d.js')
  scene3d = createScene3D(sceneMount, { width: columns, height: rows })
} catch (error) {
  activeWorldView = 'grid'
  sceneFallback.hidden = false
  sceneFallback.textContent = `3D renderer unavailable: ${error.message}. The 2D planner remains available.`
  const sceneButton = document.querySelector('[data-view="3d"]')
  if (sceneButton) { sceneButton.disabled = true; sceneButton.title = '3D renderer unavailable; check the internet connection' }
}

function setWorldView(view) {
  activeWorldView = view === '3d' && scene3d ? '3d' : 'grid'
  const is3d = activeWorldView === '3d'
  sceneMount.hidden = !is3d
  canvas.hidden = is3d
  sceneFallback.hidden = Boolean(scene3d)
  document.querySelectorAll('[data-view]').forEach(button => {
    const selected = button.dataset.view === activeWorldView
    button.classList.toggle('active', selected)
    button.setAttribute('aria-pressed', String(selected))
  })
  mapHint.textContent = is3d
    ? 'DRAG TO ORBIT · SCROLL TO ZOOM · SWITCH TO 2D GRID TO EDIT CELLS'
    : 'DRAG TO PAINT · SELECT A TOOL TO CHANGE THE WORLD MODEL'
  if (is3d) requestAnimationFrame(() => scene3d?.resize())
  else requestAnimationFrame(resizeCanvas)
}

function syncScene3D() {
  if (!scene3d) return
  const obstacles = [...walls].map(key => {
    const [x, y] = key.split(',').map(Number)
    return { x, y, height: wallHeights.get(key) ?? state.wallHeight }
  })
  const terrainItems = [...terrain].map(([key, value]) => {
    const [x, y] = key.split(',').map(Number)
    return { x, y, type: value >= 4 ? 'mud' : 'rough' }
  })
  const path = state.result?.found
    ? (state.useSmoothing ? state.result.smoothedPath : state.result.path)
    : []
  scene3d.update({
    width: columns,
    height: rows,
    vehicle: state.vehicle,
    obstacles,
    terrain: terrainItems,
    riskZones: appliedRiskZones(),
    riskMode: effectiveIotMode(),
    start,
    goal,
    path,
    visited: state.result?.visited?.slice(0, state.visitedVisible) ?? [],
    robot: state.robotPosition,
    heading: state.robotHeading,
    running: state.running,
    sensors: { points: state.sensorPoints, rays: state.sensorRays }
  })
  sceneVehicleLabel.textContent = state.vehicle === 'drone' ? 'QUADROTOR / 3D FLIGHT' : 'GROUND ROBOT / 2D NAVIGATION'
}

const canvasWrap = document.querySelector('#canvasWrap')
const walls = new Set()
const terrain = new Map()
const wallHeights = new Map()
const start = { x: 2, y: 9 }
const goal = { x: 25, y: 9 }
const state = {
  mode: 'wall',
  vehicle: 'ground',
  maxAltitude: 6,
  wallHeight: 2,
  robotPosition: null,
  diagonal: false,
  algorithm: 'astar',
  result: null,
  visitedVisible: 0,
  robotHeading: 0,
  running: false,
  pointerDown: false,
  animationFrame: 0,
  animationStarted: 0,
  speed: 1,
  lastCell: null,
  simPath: [],
  replanCount: 0,
  turnPenalty: 0.4,
  clearance: 0,
  heuristicWeight: 1.65,
  energyWeight: 0.18,
  riskWeight: 0.8,
  windStrength: 0,
  sensorRange: 7,
  sensorModel: 'lidar',
  sensorPoints: [],
  sensorRays: [],
  sensorOrigin: null,
  lastScanAt: 0,
  smoothingMethod: 'bezier',
  controllerMode: 'open-loop',
  controllerMemory: { integral: 0, previousError: 0 },
  controlPathIndex: 0,
  lastControlTimestamp: 0,
  useSmoothing: true,
  mqttClient: null,
  mqttPrefix: '',
  mqttLastCommandAt: 0,
  mqttLastMissionAt: 0,
  mqttLastSimRangeAt: 0,
  mqttLastSimSurfaceAt: 0,
  awaitingGatewayHazard: false,
  pendingHazard: null,
  iotRiskZones: [],
  iotRiskMode: 'AUTO',
  iotRiskReceivedAt: 0,
  iotRiskStale: false,
  iotRiskSeq: -1,
  iotRiskSession: '',
  iotRiskSignature: '',
  iotDecision: null,
  iotGatewayStatus: null,
  planFailure: null,
  riskMapWatchdog: 0,
  iotLayerReleased: false,
  executionGate: createGate(),
  gateStatusText: '',
  gateFrameAt: 0,
  gateMissionId: '',
  gateResumeAvailable: false
}

const ui = {
  find: document.querySelector('#findButton'),
  simulate: document.querySelector('#simulateButton'),
  stop: document.querySelector('#stopButton'),
  inject: document.querySelector('#injectButton'),
  compare: document.querySelector('#compareButton'),
  exportRoute: document.querySelector('#exportButton'),
  algorithm: document.querySelector('#algorithmSelect'),
  speed: document.querySelector('#speedSlider'),
  speedValue: document.querySelector('#speedValue'),
  clearance: document.querySelector('#clearanceSlider'),
  clearanceValue: document.querySelector('#clearanceValue'),
  turn: document.querySelector('#turnSlider'),
  turnValue: document.querySelector('#turnValue'),
  weight: document.querySelector('#weightSlider'),
  weightValue: document.querySelector('#weightValue'),
  smoothing: document.querySelector('#smoothToggle'),
  smoothingMethod: document.querySelector('#smoothingMethodSelect'),
  sensorType: document.querySelector('#sensorTypeSelect'),
  sensorRange: document.querySelector('#sensorRangeSlider'),
  sensorRangeValue: document.querySelector('#sensorRangeValue'),
  scan: document.querySelector('#scanButton'),
  sensorPointCount: document.querySelector('#sensorPointCount'),
  controller: document.querySelector('#controllerSelect'),
  wallHeight: document.querySelector('#wallHeightSlider'),
  obstacleHeightControls: document.querySelector('#obstacleHeightControls'),
  wallHeightValue: document.querySelector('#wallHeightValue'),
  flightCeiling: document.querySelector('#flightCeilingSlider'),
  flightCeilingValue: document.querySelector('#flightCeilingValue'),
  flightCeilingCaption: document.querySelector('#flightCeilingCaption'),
  droneCostControls: document.querySelector('#droneCostControls'),
  windDirection: document.querySelector('#windDirectionSelect'),
  windStrength: document.querySelector('#windStrengthSlider'),
  windStrengthValue: document.querySelector('#windStrengthValue'),
  energyWeight: document.querySelector('#energyWeightSlider'),
  energyWeightValue: document.querySelector('#energyWeightValue'),
  riskWeight: document.querySelector('#riskWeightSlider'),
  riskWeightValue: document.querySelector('#riskWeightValue'),
  droneCostMetrics: document.querySelector('#droneCostMetrics'),
  sensorLegend: document.querySelector('#sensorLegend'),
  energyCost: document.querySelector('#energyCost'),
  riskCost: document.querySelector('#riskCost'),
  windCost: document.querySelector('#windCost'),
  verticalCost: document.querySelector('#verticalCost'),
  profile: document.querySelector('#droneProfile'),
  profileCanvas: document.querySelector('#profileCanvas'),
  profileAltitude: document.querySelector('#profileAltitude'),
  vehicleDescription: document.querySelector('#vehicleDescription'),
  movementSegments: document.querySelector('.segmented'),
  clearanceLabel: document.querySelector('#clearanceLabel'),
  clearanceCaption: document.querySelector('#clearanceCaption'),
  metricDistanceLabel: document.querySelector('#metricDistanceLabel'),
  metricTurnsLabel: document.querySelector('#metricTurnsLabel'),
  metricCostNote: document.querySelector('#metricCostNote'),
  motionModelRow: document.querySelector('#motionModelRow'),
  smoothingRow: document.querySelector('#smoothingRow'),
  turnLabel: document.querySelector('#turnLabel'),
  telemetryTitle: document.querySelector('#telemetryTitle'),
  telemetryLabels: ['#telemetryLabelA', '#telemetryLabelB', '#telemetryLabelC', '#telemetryLabelD'].map(selector => document.querySelector(selector)),
  pathCost: document.querySelector('#pathCost'),
  distanceCost: document.querySelector('#distanceCost'),
  turnCount: document.querySelector('#turnCount'),
  nodesVisited: document.querySelector('#nodesVisited'),
  searchTime: document.querySelector('#searchTime'),
  pathSteps: document.querySelector('#pathSteps'),
  heading: document.querySelector('#headingValue'),
  linear: document.querySelector('#linearValue'),
  leftWheel: document.querySelector('#leftWheelValue'),
  rightWheel: document.querySelector('#rightWheelValue'),
  status: document.querySelector('#statusText'),
  statusIndicator: document.querySelector('#statusIndicator'),
  replanCount: document.querySelector('#replanCount'),
  resultMode: document.querySelector('#resultMode'),
  coordinates: document.querySelector('#coordinateReadout'),
  empty: document.querySelector('#emptyOverlay'),
  comparison: document.querySelector('#comparisonBody'),
  mqttUrl: document.querySelector('#mqttUrl'),
  mqttPrefix: document.querySelector('#mqttPrefix'),
  mqttState: document.querySelector('#mqttState'),
  mqttConnect: document.querySelector('#mqttConnectButton'),
  mqttDisconnect: document.querySelector('#mqttDisconnectButton'),
  gatewaySummary: document.querySelector('#gatewaySummary'),
  iotRiskZonesList: document.querySelector('#iotRiskZonesList'),
  applyIotRiskMap: document.querySelector('#applyIotRiskMapButton'),
  releaseRiskMap: document.querySelector('#releaseRiskMapButton'),
  gateToggle: document.querySelector('#iotGateToggle'),
  gateSummary: document.querySelector('#gateSummary'),
  resumeExecution: document.querySelector('#resumeExecutionButton'),
  planReason: document.querySelector('#planReason'),
  emptyTitle: document.querySelector('#emptyOverlay strong'),
  emptyDetail: document.querySelector('#emptyOverlay span'),
  simRange: document.querySelector('#simRangeToggle'),
  mapResolution: document.querySelector('#mapResolution'),
  altitudeScale: document.querySelector('#altitudeScale'),
  originEast: document.querySelector('#originEast'),
  originNorth: document.querySelector('#originNorth'),
  originAltitude: document.querySelector('#originAltitude'),
  sendMission: document.querySelector('#sendMissionButton'),
  operatorCommand: document.querySelector('#operatorCommand'),
  sendCommand: document.querySelector('#sendCommandButton')
}

const palette = {
  grid: 'rgba(133, 160, 190, 0.12)',
  wall: '#526176',
  wallTop: '#8b9bb0',
  visited: 'rgba(47, 136, 167, 0.34)',
  path: '#65e6c2',
  pathGlow: 'rgba(101, 230, 194, 0.26)',
  start: '#65e6c2',
  goal: '#ff7487',
  robot: '#e8f5ff',
  rough: '#b48b52',
  mud: '#8b6b9e',
  clearance: 'rgba(255, 194, 105, 0.12)'
}

const keyOf = point => `${point.x},${point.y}`
const profileContext = ui.profileCanvas.getContext('2d')
const IOT_RISK_STALE_AFTER_MS = 5000
const normalizeAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle))

// While the operator has released the layer, gateway zones are shown but never applied:
// a live gateway keeps publishing, so a release that the next message undid would be no
// recovery at all. Re-engaging is an explicit press, and reconnect restores it too.
function appliedRiskZones() {
  return state.iotLayerReleased ? [] : state.iotRiskZones
}

function effectiveIotMode() {
  if (state.iotLayerReleased) return 'AUTO'
  return state.iotRiskStale ? 'PAUSE' : state.iotRiskMode
}

function hasFreshGatewayRiskMap() {
  return isGatewayRiskMapFresh(state.iotRiskReceivedAt, Date.now(), IOT_RISK_STALE_AFTER_MS)
}

// An UNKNOWN zone means the Gateway has not heard from that beacon. A map like that is
// fresh but not usable, so it blocks planning and execution rather than passing as safe.
// One explicit opt-in covers the simulated inputs and the automatic re-plan that goes with
// them. Off by default, so an ordinary session behaves exactly as published.
function simulationMode() {
  return Boolean(ui.simRange?.checked)
}

function incompleteRiskMap() {
  if (!state.mqttClient?.connected || state.iotLayerReleased) return false
  return riskMapIncomplete(state.iotRiskZones)
}

// --- Execution gate ---------------------------------------------------------
// The risk map decides where a plan may go; the gate decides whether the robot may
// take its next step. It is armed whenever the IoT layer is live and has not been
// released, so a route that is already running still answers to the Gateway.
const GATE_HOLD_LABELS = {
  GATEWAY_BLOCKED: 'GATEWAY REPORTS A BLOCKED ZONE',
  GATEWAY_PAUSE: 'GATEWAY IN PAUSE MODE',
  RISK_MAP_STALE: 'RISK MAP STALE · NO CONFIRMATION',
  RISK_MAP_INCOMPLETE: 'RISK MAP INCOMPLETE · UNKNOWN ZONE',
  NO_GATEWAY_MAP: 'NO GATEWAY MAP YET',
  GATEWAY_OFFLINE: 'GATEWAY OFFLINE',
  ZONE_BLOCKED: 'CLEARANCE REFUSED · ZONE BLOCKED',
  NODE_STALE_OR_MISSING: 'CLEARANCE REFUSED · NODE STALE',
  OPERATOR_PAUSE: 'CLEARANCE REFUSED · GATEWAY PAUSE',
  GATEWAY_STALE: 'CLEARANCE REFUSED · GATEWAY STALE',
  WAITING_FOR_GATEWAY: 'WAITING FOR A GATEWAY ANSWER'
}

function gateHoldLabel(reason) {
  return GATE_HOLD_LABELS[reason] ?? String(reason || 'GATEWAY HOLD')
}

function gateEnabled() {
  return Boolean(ui.gateToggle?.checked) && Boolean(state.mqttClient?.connected) && !state.iotLayerReleased
}

function currentGateBlockReason() {
  if (!gateEnabled()) return ''
  return gateBlockReason({
    mapFresh: hasFreshGatewayRiskMap(),
    everReceived: Boolean(state.iotRiskReceivedAt),
    incomplete: riskMapIncomplete(state.iotRiskZones),
    mode: effectiveIotMode(),
    decisionState: String(state.iotDecision?.state ?? ''),
    gatewayOnline: state.iotGatewayStatus?.online !== false
  })
}

function renderGateSummary() {
  if (!ui.gateSummary) return
  const gate = state.executionGate
  if (!gateEnabled()) {
    ui.gateSummary.textContent = state.mqttClient?.connected
      ? 'Gate OFF · the risk layer is released or the gate is disabled, so execution does not wait for the Gateway.'
      : 'Gate idle · connect MQTT to hold every hop for a Gateway clearance.'
    return
  }
  const phaseText = { granted: 'GRANTED', requesting: 'WAITING', held: 'HOLDING', idle: 'IDLE' }[gate.phase] ?? String(gate.phase).toUpperCase()
  const detail = gate.reason ? ` · ${gateHoldLabel(gate.reason)}` : ''
  ui.gateSummary.textContent = `Gate ${phaseText}${detail} · grants ${gate.grants} · holds ${gate.holds} · overrides ${gate.overrides}`
}

function setGateResumeAvailable(available) {
  if (!ui.resumeExecution || state.gateResumeAvailable === available) return
  state.gateResumeAvailable = available
  ui.resumeExecution.disabled = !available
}

function publishClearanceRequest(timestamp = performance.now()) {
  const client = state.mqttClient
  if (!client?.connected || !state.mqttPrefix) return false
  const pose = state.robotPosition ?? start
  const payload = gateIssueRequest(state.executionGate, {
    now: timestamp,
    missionId: state.gateMissionId,
    step: state.executionGate.reqSeq + 1,
    pose,
    remaining: remainingRouteLength(state.simPath, pose)
  })
  try {
    client.publish(`${state.mqttPrefix}/pathfinder/clearance_request`, JSON.stringify(payload))
    return true
  } catch (error) {
    ui.gatewaySummary.textContent = `Clearance request failed: ${error.message}`
    return false
  }
}

function handleClearance(payload) {
  let clearance
  try {
    clearance = normalizeClearance(payload)
  } catch (error) {
    ui.gatewaySummary.textContent = `Rejected Gateway clearance: ${error.message}`
    return
  }
  const result = gateAcceptClearance(state.executionGate, clearance, performance.now())
  if (!result.accepted) return
  state.gateStatusText = ''
  renderGateSummary()
  if (result.phase === 'granted') {
    if (state.running) updateStatus(`IOT CLEARANCE GRANTED · ${gateHoldLabel(clearance.reason)} · CONTINUING`, 'success')
    return
  }
  if (state.running) updateStatus(`IOT CLEARANCE REFUSED · ${gateHoldLabel(clearance.reason)}`, 'error')
  if (clearance.blocked.length) ui.gatewaySummary.textContent = `Clearance HOLD · ${clearance.blocked.join(', ')}`
}

// One frame of the gate: may the robot move, and if not, why not.
function gateFrame(timestamp) {
  const gate = state.executionGate
  if (!gateEnabled()) {
    if (gate.phase !== 'idle') {
      gate.phase = 'idle'
      gate.leaseUntil = 0
      state.gateStatusText = ''
      renderGateSummary()
    }
    return { moving: true, speedScale: 1, reason: '' }
  }
  const verdict = gateTick(gate, { now: timestamp, blockReason: currentGateBlockReason() })
  if (verdict.action === 'request') publishClearanceRequest(timestamp)
  if (!verdict.moving) {
    const text = verdict.phase === 'requesting'
      ? 'WAITING FOR IOT CLEARANCE · ROBOT HOLDING'
      : `IOT HOLD · ${gateHoldLabel(verdict.reason)}`
    if (text !== state.gateStatusText) {
      state.gateStatusText = text
      updateStatus(text, verdict.phase === 'held' ? 'error' : 'active')
      renderGateSummary()
    }
    return { moving: false, speedScale: 0, reason: verdict.reason }
  }
  if (state.gateStatusText) {
    state.gateStatusText = ''
    renderGateSummary()
  }
  return { moving: true, speedScale: verdict.speedScale ?? 1, reason: verdict.reason }
}

function operatorOverrideHop() {
  if (!state.running) {
    updateStatus('OVERRIDE IGNORED · NO TRAJECTORY RUNNING', 'error')
    return
  }
  if (!gateEnabled()) {
    updateStatus('OVERRIDE IGNORED · EXECUTION IS NOT GATED', 'error')
    return
  }
  gateOverride(state.executionGate, performance.now())
  state.gateStatusText = ''
  renderGateSummary()
  updateStatus('OPERATOR OVERRIDE · ONE HOP WITHOUT A GATEWAY CLEARANCE', 'active')
  ui.gatewaySummary.textContent = `Operator override #${state.executionGate.overrides}: one hop granted locally. The hop after it needs a fresh Gateway clearance.`
}

function currentConfig(overrides = {}) {
  const iotLayers = buildRiskNavigationLayers(appliedRiskZones(), columns, rows, effectiveIotMode())
  return {
    width: columns,
    height: rows,
    walls: new Set([...walls, ...iotLayers.groundBlocked]),
    obstacles: new Map([...walls].map(key => [key, wallHeights.get(key) ?? state.wallHeight])),
    terrain: new Map(terrain),
    riskCosts: iotLayers.groundRisk,
    start: { ...start },
    goal: { ...goal },
    algorithm: ui.algorithm.value,
    diagonal: state.diagonal,
    turnPenalty: state.turnPenalty,
    clearance: state.clearance,
    heuristicWeight: state.heuristicWeight,
    useSmoothing: state.useSmoothing,
    smoothingMethod: state.smoothingMethod,
    ...overrides
  }
}

function dronePlannerOptions(overrides = {}) {
  const iotLayers = buildRiskNavigationLayers(appliedRiskZones(), columns, rows, effectiveIotMode())
  const effectiveObstacles = new Map([...walls].map(key => [key, wallHeights.get(key) ?? state.wallHeight]))
  for (const [key, height] of iotLayers.droneObstacles) effectiveObstacles.set(key, Math.max(effectiveObstacles.get(key) ?? 0, height))
  const windVectors = {
    calm: { x: 0, y: 0 },
    east: { x: 1, y: 0 },
    west: { x: -1, y: 0 },
    north: { x: 0, y: -1 },
    south: { x: 0, y: 1 }
  }
  return {
    width: columns,
    height: rows,
    maxAltitude: state.maxAltitude,
    obstacles: effectiveObstacles,
    externalRiskZones: iotLayers.droneRiskZones,
    algorithm: ui.algorithm.value,
    obstacleClearance: state.clearance,
    verticalPenalty: 0.35,
    turnPenalty: state.turnPenalty,
    heuristicWeight: state.heuristicWeight,
    energyWeight: state.energyWeight,
    riskWeight: state.riskWeight,
    riskRadius: 3,
    windVector: windVectors[ui.windDirection.value] ?? windVectors.calm,
    windStrength: state.windStrength,
    smoothingMethod: state.smoothingMethod,
    ...overrides
  }
}

function resizeCanvas() {
  const bounds = canvasWrap.getBoundingClientRect()
  const ratio = window.devicePixelRatio || 1
  canvas.width = Math.max(1, Math.floor(bounds.width * ratio))
  canvas.height = Math.max(1, Math.floor(bounds.height * ratio))
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  draw()
}

function geometry() {
  const bounds = canvas.getBoundingClientRect()
  const cellSize = Math.min(bounds.width / columns, bounds.height / rows)
  const width = cellSize * columns
  const height = cellSize * rows
  return { cellSize, left: (bounds.width - width) / 2, top: (bounds.height - height) / 2, width, height }
}

function roundedRect(ctx, x, y, width, height, radius) {
  ctx.beginPath()
  ctx.roundRect(x, y, width, height, radius)
}

function drawCell(x, y, fill, inset = 2) {
  const { cellSize, left, top } = geometry()
  const size = Math.max(1, cellSize - inset * 2)
  context.fillStyle = fill
  roundedRect(context, left + x * cellSize + inset, top + y * cellSize + inset, size, size, Math.max(2, cellSize * 0.12))
  context.fill()
}

function drawTerrain(x, y, color, label) {
  const { cellSize, left, top } = geometry()
  const px = left + x * cellSize
  const py = top + y * cellSize
  drawCell(x, y, color, 2)
  context.save()
  context.strokeStyle = 'rgba(8, 15, 24, 0.38)'
  context.lineWidth = Math.max(1, cellSize * 0.06)
  context.beginPath()
  for (let offset = -cellSize; offset < cellSize * 2; offset += cellSize * 0.3) {
    context.moveTo(px + offset, py + cellSize * 0.86)
    context.lineTo(px + offset + cellSize * 0.55, py + cellSize * 0.14)
  }
  context.stroke()
  if (cellSize > 17) {
    context.fillStyle = 'rgba(8, 15, 24, 0.72)'
    context.font = `700 ${Math.max(7, cellSize * 0.32)}px DM Mono, monospace`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText(label, px + cellSize / 2, py + cellSize / 2)
  }
  context.restore()
}

function drawMarker(point, color, label) {
  const { cellSize, left, top } = geometry()
  const x = left + (point.x + 0.5) * cellSize
  const y = top + (point.y + 0.5) * cellSize
  const radius = Math.max(5, cellSize * 0.28)
  context.save()
  context.shadowColor = color
  context.shadowBlur = Math.max(8, cellSize * 0.45)
  context.fillStyle = color
  context.beginPath()
  context.arc(x, y, radius, 0, Math.PI * 2)
  context.fill()
  context.shadowBlur = 0
  context.strokeStyle = 'rgba(5, 13, 21, 0.92)'
  context.lineWidth = Math.max(1.5, cellSize * 0.08)
  context.beginPath()
  context.arc(x, y, radius * 0.56, 0, Math.PI * 2)
  context.stroke()
  if (cellSize >= 18) {
    context.fillStyle = '#07131b'
    context.font = `700 ${Math.max(7, cellSize * 0.28)}px DM Mono, monospace`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText(label, x, y)
  }
  context.restore()
}

function draw() {
  syncScene3D()
  const bounds = canvas.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return
  context.clearRect(0, 0, bounds.width, bounds.height)
  const { cellSize, left, top, width, height } = geometry()
  context.fillStyle = 'rgba(7, 14, 25, 0.36)'
  roundedRect(context, left - 7, top - 7, width + 14, height + 14, 12)
  context.fill()

  const inflated = state.result?.inflated ?? new Set()
  if (state.clearance > 0 && state.vehicle === 'ground') {
    for (const key of inflated) {
      if (walls.has(key)) continue
      const [x, y] = key.split(',').map(Number)
      drawCell(x, y, palette.clearance, 1)
    }
  }

  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const key = `${x},${y}`
      const px = left + x * cellSize
      const py = top + y * cellSize
      context.strokeStyle = palette.grid
      context.lineWidth = 1
      context.strokeRect(px, py, cellSize, cellSize)
      if (walls.has(key)) {
        const height = wallHeights.get(key) ?? state.wallHeight
        const wallTone = state.vehicle === 'drone' ? `hsl(${190 - height * 13} 28% ${36 - height * 2}%)` : palette.wall
        drawCell(x, y, wallTone, 2)
        context.fillStyle = state.vehicle === 'drone' ? `hsl(${190 - height * 13} 38% ${54 - height * 2}%)` : palette.wallTop
        roundedRect(context, px + cellSize * 0.2, py + cellSize * 0.18, cellSize * 0.6, cellSize * 0.12, 2)
        context.fill()
        if (state.vehicle === 'drone' && cellSize > 17) {
          context.fillStyle = '#eef7ff'
          context.font = `700 ${Math.max(7, cellSize * 0.27)}px DM Mono, monospace`
          context.textAlign = 'center'
          context.textBaseline = 'middle'
          context.fillText(String(height), px + cellSize / 2, py + cellSize / 2)
        }
      } else if (terrain.has(key)) {
        const cost = terrain.get(key)
        drawTerrain(x, y, cost >= 4 ? palette.mud : palette.rough, cost >= 4 ? 'M' : 'R')
      }
    }
  }

  drawIoTRiskZones()

  if (state.result) {
    const visible = state.result.visited.slice(0, state.visitedVisible)
    for (const point of visible) {
      if ((point.x === start.x && point.y === start.y) || (point.x === goal.x && point.y === goal.y)) continue
      drawCell(point.x, point.y, palette.visited, 3)
    }

    if (state.visitedVisible >= state.result.visited.length && state.result.found) {
      const path = state.useSmoothing ? state.result.smoothedPath : state.result.path
      context.beginPath()
      path.forEach((point, index) => {
        const px = left + (point.x + 0.5) * cellSize
        const py = top + (point.y + 0.5) * cellSize
        if (index === 0) context.moveTo(px, py)
        else context.lineTo(px, py)
      })
      context.strokeStyle = palette.pathGlow
      context.lineWidth = Math.max(7, cellSize * 0.62)
      context.lineCap = 'round'
      context.lineJoin = 'round'
      context.stroke()
      context.strokeStyle = palette.path
      context.lineWidth = Math.max(2.5, cellSize * 0.16)
      context.stroke()
      for (const point of path) {
        if ((point.x === start.x && point.y === start.y) || (point.x === goal.x && point.y === goal.y)) continue
        const tint = state.vehicle === 'drone' ? `rgba(92, 190, 255, ${0.1 + Math.min(0.5, (point.z ?? 1) / 14)})` : 'rgba(101, 230, 194, 0.12)'
        drawCell(point.x, point.y, tint, 5)
      }
    }
  }

  drawMarker(start, palette.start, 'S')
  drawMarker(goal, palette.goal, 'G')
  if ((state.running && state.robotPosition) || state.sensorRays.length) drawSensorHorizon(state.robotPosition ?? start)
  drawSensorOverlay()
  if (state.robotPosition) drawRobot(state.robotPosition, state.robotHeading)
  if (state.vehicle === 'drone') drawProfile()
}

function drawSensorHorizon(position) {
  const { cellSize, left, top } = geometry()
  const x = left + (position.x + 0.5) * cellSize
  const y = top + (position.y + 0.5) * cellSize
  context.save()
  context.beginPath()
  context.arc(x, y, state.sensorRange * cellSize, 0, Math.PI * 2)
  context.fillStyle = 'rgba(111, 184, 255, 0.035)'
  context.fill()
  context.setLineDash([5, 5])
  context.strokeStyle = 'rgba(111, 184, 255, 0.32)'
  context.lineWidth = 1.25
  context.stroke()
  context.restore()
}

function drawSensorOverlay() {
  if (!state.sensorRays.length && !state.sensorPoints.length) return
  const { cellSize, left, top } = geometry()
  const toCanvas = point => ({ x: left + point.x * cellSize, y: top + point.y * cellSize })
  context.save()
  context.lineWidth = 0.7
  context.strokeStyle = state.sensorModel === 'rgbd' ? 'rgba(255, 185, 109, 0.12)' : 'rgba(111, 184, 255, 0.13)'
  for (const ray of state.sensorRays) {
    const from = toCanvas(ray.from)
    const to = toCanvas(ray.to)
    context.globalAlpha = ray.hit ? 0.62 : 0.2
    context.beginPath()
    context.moveTo(from.x, from.y)
    context.lineTo(to.x, to.y)
    context.stroke()
  }
  context.globalAlpha = 1
  for (const point of state.sensorPoints) {
    const location = toCanvas(point)
    const radius = Math.max(1.3, Math.min(3.2, cellSize * 0.075))
    context.fillStyle = state.sensorModel === 'rgbd'
      ? `hsl(${Math.max(18, 46 - point.z * 4)} 92% 68%)`
      : '#8bd9ff'
    context.globalAlpha = 0.78
    context.beginPath()
    context.arc(location.x, location.y - (state.sensorModel === 'rgbd' ? Math.min(5, point.z * 0.55) : 0), radius, 0, Math.PI * 2)
    context.fill()
  }
  context.restore()
}

function scanEnvironment({ silent = false } = {}) {
  const current = state.robotPosition ?? { ...start, z: 1 }
  const origin = { x: current.x + 0.5, y: current.y + 0.5, z: current.z ?? 1 }
  const iotLayers = buildRiskNavigationLayers(state.iotRiskZones, columns, rows, effectiveIotMode())
  const sensorObstacles = state.vehicle === 'drone'
    ? dronePlannerOptions().obstacles
    : new Map([...walls].map(key => [key, wallHeights.get(key) ?? state.wallHeight]))
  if (state.vehicle === 'ground') {
    for (const key of iotLayers.groundBlocked) sensorObstacles.set(key, 1)
  }
  const scan = simulateSensorScan({
    width: columns,
    height: rows,
    obstacles: sensorObstacles,
    origin,
    heading: state.robotHeading,
    range: state.sensorRange,
    sensorModel: state.sensorModel,
    vehicle: state.vehicle
  })
  state.sensorOrigin = scan.origin
  state.sensorRays = scan.rays
  state.sensorPoints = scan.points
  state.lastScanAt = performance.now()
  ui.sensorPointCount.textContent = String(scan.points.length)
  ui.sensorLegend.hidden = false
  draw()
  if (!silent) updateStatus(`${state.sensorModel.toUpperCase()} SCAN COMPLETE · ${scan.points.length} RETURNS`, 'success')
  return scan.points
}

function drawRobot(position, heading) {
  if (state.vehicle === 'drone') {
    drawDrone(position)
    return
  }
  const { cellSize, left, top } = geometry()
  const x = left + (position.x + 0.5) * cellSize
  const y = top + (position.y + 0.5) * cellSize
  const radius = Math.max(6, cellSize * 0.31)
  context.save()
  context.translate(x, y)
  context.rotate(heading)
  context.shadowColor = '#d7f5ff'
  context.shadowBlur = 18
  context.fillStyle = palette.robot
  context.beginPath()
  context.moveTo(radius * 1.15, 0)
  context.lineTo(-radius * 0.8, -radius * 0.74)
  context.lineTo(-radius * 0.5, 0)
  context.lineTo(-radius * 0.8, radius * 0.74)
  context.closePath()
  context.fill()
  context.shadowBlur = 0
  context.fillStyle = '#152b3c'
  context.beginPath()
  context.arc(-radius * 0.2, 0, radius * 0.16, 0, Math.PI * 2)
  context.fill()
  context.restore()
}


function drawDrone(position) {
  const { cellSize, left, top } = geometry()
  const x = left + (position.x + 0.5) * cellSize
  const y = top + (position.y + 0.5) * cellSize
  const rotor = Math.max(3, cellSize * 0.12)
  const spread = Math.max(5, cellSize * 0.23)
  context.save()
  context.translate(x, y)
  context.shadowColor = '#8ed7ff'
  context.shadowBlur = 18
  context.strokeStyle = '#c7edff'
  context.lineWidth = Math.max(1.5, cellSize * 0.07)
  context.beginPath()
  context.moveTo(-spread, -spread)
  context.lineTo(spread, spread)
  context.moveTo(-spread, spread)
  context.lineTo(spread, -spread)
  context.stroke()
  context.fillStyle = '#8ed7ff'
  for (const [dx, dy] of [[-spread, -spread], [spread, -spread], [-spread, spread], [spread, spread]]) {
    context.beginPath()
    context.arc(dx, dy, rotor, 0, Math.PI * 2)
    context.fill()
  }
  context.fillStyle = '#f4fbff'
  context.beginPath()
  context.roundRect(-rotor * 1.35, -rotor * 1.35, rotor * 2.7, rotor * 2.7, 2)
  context.fill()
  context.restore()
}

function drawProfile() {
  const bounds = ui.profileCanvas.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return
  const ratio = window.devicePixelRatio || 1
  ui.profileCanvas.width = Math.max(1, Math.floor(bounds.width * ratio))
  ui.profileCanvas.height = Math.max(1, Math.floor(bounds.height * ratio))
  profileContext.setTransform(ratio, 0, 0, ratio, 0, 0)
  profileContext.clearRect(0, 0, bounds.width, bounds.height)
  const pad = { left: 34, right: 16, top: 12, bottom: 20 }
  const plotWidth = bounds.width - pad.left - pad.right
  const plotHeight = bounds.height - pad.top - pad.bottom
  const maxZ = state.maxAltitude
  const path = state.result?.found ? (state.useSmoothing ? state.result.smoothedPath : state.result.path) : []
  const count = Math.max(2, path.length)
  profileContext.strokeStyle = 'rgba(145, 176, 202, 0.12)'
  profileContext.lineWidth = 1
  for (let level = 1; level <= maxZ; level += 1) {
    const y = pad.top + plotHeight - ((level - 1) / Math.max(1, maxZ - 1)) * plotHeight
    profileContext.beginPath()
    profileContext.moveTo(pad.left, y)
    profileContext.lineTo(bounds.width - pad.right, y)
    profileContext.stroke()
    profileContext.fillStyle = '#70869a'
    profileContext.font = '9px DM Mono, monospace'
    profileContext.textAlign = 'right'
    profileContext.fillText(String(level), pad.left - 9, y + 3)
  }
  if (path.length > 0) {
    const xAt = index => pad.left + (index / Math.max(1, count - 1)) * plotWidth
    const yAt = altitude => pad.top + plotHeight - ((altitude - 1) / Math.max(1, maxZ - 1)) * plotHeight
    profileContext.fillStyle = 'rgba(255, 116, 135, 0.32)'
    path.forEach((point, index) => {
      const obstacle = wallHeights.get(`${Math.round(point.x)},${Math.round(point.y)}`) ?? 0
      if (obstacle > 0) {
        const x = xAt(index)
        const y = yAt(Math.min(maxZ, obstacle))
        profileContext.fillRect(x - 3, y, 6, pad.top + plotHeight - y)
      }
    })
    profileContext.beginPath()
    path.forEach((point, index) => {
      const x = xAt(index)
      const y = yAt(point.z)
      if (index === 0) profileContext.moveTo(x, y)
      else profileContext.lineTo(x, y)
    })
    profileContext.strokeStyle = '#8ed7ff'
    profileContext.lineWidth = 2.5
    profileContext.lineJoin = 'round'
    profileContext.lineCap = 'round'
    profileContext.shadowColor = 'rgba(85, 184, 245, 0.45)'
    profileContext.shadowBlur = 8
    profileContext.stroke()
    profileContext.shadowBlur = 0
    const current = state.robotPosition
    if (current) {
      const currentIndex = path.reduce((best, point, index) => {
        const bestPoint = path[best]
        const distance = Math.hypot(point.x - current.x, point.y - current.y, point.z - (current.z ?? 1))
        const bestDistance = Math.hypot(bestPoint.x - current.x, bestPoint.y - current.y, bestPoint.z - (current.z ?? 1))
        return distance < bestDistance ? index : best
      }, 0)
      const x = xAt(currentIndex)
      const y = yAt(current.z ?? 1)
      profileContext.fillStyle = '#eaf8ff'
      profileContext.beginPath()
      profileContext.arc(x, y, 4, 0, Math.PI * 2)
      profileContext.fill()
    }
  } else {
    profileContext.fillStyle = '#6f8296'
    profileContext.font = '10px DM Mono, monospace'
    profileContext.textAlign = 'center'
    profileContext.fillText('Plan a flight to inspect vertical clearance', bounds.width / 2, bounds.height / 2)
  }
  ui.profileAltitude.textContent = `MAX ALTITUDE ${maxZ}`
}

function setVehicle(vehicle) {
  state.vehicle = vehicle
  document.querySelectorAll('[data-vehicle]').forEach(button => {
    const selected = button.dataset.vehicle === vehicle
    button.classList.toggle('active', selected)
    button.setAttribute('aria-pressed', String(selected))
  })
  const drone = vehicle === 'drone'
  ui.vehicleDescription.textContent = drone
    ? 'The quadrotor uses a 3D global planner with estimated energy, wind exposure, obstacle-risk costs, and a simulated local range-sensor alert.'
    : 'The ground robot follows a planar route, respects its footprint clearance, and pays for terrain and heading changes.'
  ui.profile.hidden = !drone
  ui.droneCostControls.hidden = !drone
  ui.droneCostMetrics.hidden = !drone || !state.result?.found
  ui.obstacleHeightControls.hidden = !drone
  ui.motionModelRow.hidden = drone
  ui.movementSegments.hidden = drone
  ui.turnLabel.textContent = drone ? '3D DIRECTION CHANGE COST' : 'TURNING PENALTY'
  ui.clearanceLabel.textContent = drone ? 'AIRBORNE OBSTACLE CLEARANCE' : 'ROBOT FOOTPRINT CLEARANCE'
  ui.clearanceCaption.textContent = drone ? 'NO EXTRA ALTITUDE' : 'POINT ROBOT'
  ui.metricDistanceLabel.textContent = drone ? '3D FLIGHT DISTANCE' : 'GEOMETRIC DISTANCE'
  ui.metricTurnsLabel.textContent = drone ? '3D DIRECTION CHANGES' : 'HEADING CHANGES'
  ui.metricCostNote.textContent = drone ? 'distance + energy + risk + wind' : 'terrain + motion + turns'
  document.querySelectorAll('[data-mode="rough"], [data-mode="mud"]').forEach(button => { button.hidden = drone })
  if (drone && ['rough', 'mud'].includes(state.mode)) state.mode = 'wall'
  document.querySelectorAll('[data-mode]').forEach(button => button.classList.toggle('active', button.dataset.mode === state.mode))
  ui.telemetryTitle.textContent = drone ? 'DRONE STATE / MULTIROTOR' : 'ROBOT STATE / DIFFERENTIAL DRIVE'
  const labels = drone ? ['HEADING', 'HORIZONTAL SPEED', 'ALTITUDE', 'CONTROL MODE'] : ['HEADING', 'CELL SPEED', 'LEFT WHEEL', 'RIGHT WHEEL']
  ui.telemetryLabels.forEach((label, index) => { label.textContent = labels[index] })
  ui.flightCeiling.hidden = !drone
  ui.flightCeilingCaption.hidden = !drone
  document.querySelector('#flightCeilingRow').hidden = !drone
  ui.clearanceValue.textContent = drone ? `${state.clearance} LEVELS` : `${state.clearance} CELLS`
  ui.profileAltitude.textContent = `MAX ALTITUDE ${state.maxAltitude}`
  clearResult()
  updateStatus(drone ? 'QUADROTOR 3D FLIGHT MODEL ACTIVE' : 'DIFFERENTIAL-DRIVE GROUND MODEL ACTIVE', 'success')
}

function updateStatus(message, tone = 'idle') {
  ui.status.textContent = message
  ui.statusIndicator.className = `status-indicator ${tone}`
}

function updateMetrics(result) {
  ui.pathCost.textContent = result.found ? result.cost.toFixed(2) : '—'
  ui.distanceCost.textContent = result.found ? result.distanceCost.toFixed(2) : '—'
  ui.turnCount.textContent = result.found ? String(result.turnCount) : '—'
  ui.nodesVisited.textContent = result.visited.length.toLocaleString()
  ui.searchTime.textContent = `${result.duration.toFixed(2)} ms`
  const route = state.useSmoothing ? result.smoothedPath : result.path
  ui.pathSteps.textContent = result.found ? String(Math.max(0, route.length - 1)) : '—'
  ui.resultMode.textContent = result.found ? `${result.algorithm.toUpperCase()} / ${state.vehicle === 'drone' ? '3D FLIGHT' : state.diagonal ? '8-WAY' : '4-WAY'}` : 'NO FEASIBLE ROUTE'
  const drone = state.vehicle === 'drone' && result.found
  ui.droneCostMetrics.hidden = !drone
  ui.energyCost.textContent = drone ? (result.energyCost ?? 0).toFixed(2) : '—'
  ui.riskCost.textContent = drone ? (result.riskCost ?? 0).toFixed(2) : '—'
  ui.windCost.textContent = drone ? (result.windCost ?? 0).toFixed(2) : '—'
  ui.verticalCost.textContent = drone ? (result.verticalCost ?? 0).toFixed(2) : '—'
}

// A failed plan shows the reason in three places the operator actually looks at:
// the result chip, the overlay on the map, and a line under the planner output. The
// gateway risk layer is named first because a stale or partial map can block an
// otherwise empty-looking map.
function renderPlanFailure(failure) {
  state.planFailure = failure
  ui.resultMode.textContent = failure.title
  ui.emptyTitle.textContent = failure.title
  ui.emptyDetail.textContent = failure.detail
  ui.planReason.textContent = failure.detail
  ui.planReason.hidden = false
  ui.releaseRiskMap.disabled = !state.iotRiskZones.length
  draw()
}

function clearPlanFailure() {
  state.planFailure = null
  ui.planReason.textContent = ''
  ui.planReason.hidden = true
  ui.emptyTitle.textContent = 'NO FEASIBLE ROUTE'
  ui.emptyDetail.textContent = 'Modify the world model and plan again'
}

function currentPlanFailure(reason = '') {
  return explainPlanFailure({
    reason,
    zones: appliedRiskZones(),
    width: columns,
    height: rows,
    start,
    goal,
    mode: state.iotRiskMode,
    stale: state.iotRiskStale,
    incomplete: incompleteRiskMap(),
    paused: state.iotRiskMode === 'PAUSE',
    prefix: state.mqttPrefix
  })
}

function clearResult() {
  cancelAnimationFrame(state.animationFrame)
  state.result = null
  state.visitedVisible = 0
  state.robotPosition = null
  state.running = false
  state.animationStarted = 0
  state.simPath = []
  state.sensorPoints = []
  state.sensorRays = []
  state.sensorOrigin = null
  state.lastScanAt = 0
  state.lastControlTimestamp = 0
  state.controlPathIndex = 0
  ui.sensorPointCount.textContent = '0'
  ui.profile.hidden = state.vehicle !== 'drone'
  ui.find.disabled = false
  ui.simulate.disabled = true
  ui.exportRoute.disabled = !state.result?.found
  ui.stop.disabled = true
  ui.inject.disabled = true
  ui.empty.hidden = true
  for (const element of [ui.pathCost, ui.distanceCost, ui.turnCount, ui.nodesVisited, ui.searchTime, ui.pathSteps]) element.textContent = '—'
  ui.resultMode.textContent = 'NO ACTIVE PLAN'
  clearPlanFailure()
  ui.droneCostMetrics.hidden = true
  ui.sensorLegend.hidden = true
  for (const element of [ui.energyCost, ui.riskCost, ui.windCost, ui.verticalCost]) element.textContent = '—'
  updateKinematics(0, 0)
  draw()
}

function clearMap() {
  walls.clear()
  terrain.clear()
  wallHeights.clear()
  clearResult()
  updateStatus('WORLD MODEL CLEARED')
}

function applyCell(x, y) {
  const key = `${x},${y}`
  if (state.mode === 'start' || state.mode === 'goal') {
    if (walls.has(key)) return
    const target = state.mode === 'start' ? start : goal
    target.x = x
    target.y = y
  } else if (x === start.x && y === start.y) {
    return
  } else if (x === goal.x && y === goal.y) {
    return
  } else if (state.mode === 'wall') {
    walls.add(key)
    wallHeights.set(key, state.wallHeight)
    terrain.delete(key)
  } else if (state.mode === 'erase') {
    walls.delete(key)
    wallHeights.delete(key)
    terrain.delete(key)
  } else if (state.mode === 'rough') {
    walls.delete(key)
    wallHeights.delete(key)
    terrain.set(key, 2)
  } else if (state.mode === 'mud') {
    walls.delete(key)
    wallHeights.delete(key)
    terrain.set(key, 4)
  }
  if (state.running && (state.mode === 'wall' || state.mode === 'rough' || state.mode === 'mud')) {
    // The map changed under a moving robot. Stop where it is, send the reading to
    // the matching beacon, and wait for the Gateway: the route is only rebuilt from
    // the Gateway's risk map, never locally, and the robot never drives through a
    // wall it has just been given.
    draw()
    const robot = state.robotPosition ?? start
    stopAnimation()
    const sent = state.mode === 'wall'
      ? publishSimulatedRange(robot, { x, y })
      : publishSimulatedSurface()
    if (!sent) {
      state.awaitingGatewayHazard = false
      state.pendingHazard = null
      ui.simulate.disabled = true
      updateStatus('EDIT NOT SENT TO A BEACON · ROBOT STOPPED · PLAN NAVIGATION TO CONTINUE', 'error')
      return
    }
    state.awaitingGatewayHazard = true
    state.pendingHazard = { zone: state.mode === 'wall' ? 'zone_a' : 'zone_b', sentAt: Date.now(), reqId: state.simReqId, acked: false, rejected: false }
    updateStatus(state.mode === 'wall'
      ? 'OBSTACLE ADDED · HOLDING FOR GATEWAY DECISION'
      : 'GROUND CHANGED · HOLDING FOR GATEWAY DECISION', 'active')
    return
  }
  clearResult()
  draw()
}

function pointFromPointer(event) {
  const bounds = canvas.getBoundingClientRect()
  const { cellSize, left, top } = geometry()
  const x = Math.floor((event.clientX - bounds.left - left) / cellSize)
  const y = Math.floor((event.clientY - bounds.top - top) / cellSize)
  if (x < 0 || y < 0 || x >= columns || y >= rows) return null
  return { x, y }
}

canvas.addEventListener('pointerdown', event => {
  const point = pointFromPointer(event)
  if (!point) return
  state.pointerDown = true
  state.lastCell = keyOf(point)
  canvas.setPointerCapture(event.pointerId)
  applyCell(point.x, point.y)
})

canvas.addEventListener('pointermove', event => {
  const point = pointFromPointer(event)
  if (point) ui.coordinates.innerHTML = `X: ${String(point.x).padStart(2, '0')} &nbsp; Y: ${String(point.y).padStart(2, '0')}`
  if (!state.pointerDown || !point || state.mode === 'start' || state.mode === 'goal') return
  const key = keyOf(point)
  if (key === state.lastCell) return
  state.lastCell = key
  applyCell(point.x, point.y)
})

function finishPointer() {
  state.pointerDown = false
  state.lastCell = null
}

canvas.addEventListener('pointerup', finishPointer)
canvas.addEventListener('pointercancel', finishPointer)

for (const button of document.querySelectorAll('[data-mode]')) {
  button.addEventListener('click', () => {
    state.mode = button.dataset.mode
    document.querySelectorAll('[data-mode]').forEach(item => item.classList.toggle('active', item === button))
  })
}

for (const button of document.querySelectorAll('[data-movement]')) {
  button.addEventListener('click', () => {
    state.diagonal = button.dataset.movement === '8'
    document.querySelectorAll('[data-movement]').forEach(item => item.classList.toggle('active', item === button))
    clearResult()
    updateStatus(state.diagonal ? '8-DIRECTION MOTION MODEL' : '4-DIRECTION MOTION MODEL')
  })
}

for (const button of document.querySelectorAll('[data-vehicle]')) {
  button.addEventListener('click', () => setVehicle(button.dataset.vehicle))
}

ui.wallHeight.addEventListener('input', () => {
  state.wallHeight = Number(ui.wallHeight.value)
  ui.wallHeightValue.textContent = `${state.wallHeight} LEVELS`
  clearResult()
})

ui.flightCeiling.addEventListener('input', () => {
  state.maxAltitude = Number(ui.flightCeiling.value)
  ui.flightCeilingValue.textContent = `${state.maxAltitude} LEVELS`
  clearResult()
})

ui.windStrength.addEventListener('input', () => {
  state.windStrength = Number(ui.windStrength.value)
  ui.windStrengthValue.textContent = state.windStrength.toFixed(1)
  clearResult()
})

ui.energyWeight.addEventListener('input', () => {
  state.energyWeight = Number(ui.energyWeight.value)
  ui.energyWeightValue.textContent = state.energyWeight.toFixed(2)
  clearResult()
})

ui.riskWeight.addEventListener('input', () => {
  state.riskWeight = Number(ui.riskWeight.value)
  ui.riskWeightValue.textContent = state.riskWeight.toFixed(2)
  clearResult()
})

ui.windDirection.addEventListener('change', () => {
  clearResult()
  updateStatus(`${ui.windDirection.value.toUpperCase()} WIND MODEL SELECTED`)
})

ui.algorithm.addEventListener('change', () => {
  state.algorithm = ui.algorithm.value
  clearResult()
  updateStatus(`${state.algorithm.toUpperCase()} SELECTED`)
})

ui.speed.addEventListener('input', () => {
  state.speed = Number(ui.speed.value)
  ui.speedValue.textContent = `${state.speed.toFixed(1)}×`
})

ui.clearance.addEventListener('input', () => {
  state.clearance = Number(ui.clearance.value)
  ui.clearanceValue.textContent = state.vehicle === 'drone' ? `${state.clearance} LEVELS` : `${state.clearance} CELLS`
  clearResult()
})

ui.turn.addEventListener('input', () => {
  state.turnPenalty = Number(ui.turn.value) / 10
  ui.turnValue.textContent = state.turnPenalty.toFixed(1)
  clearResult()
})

ui.weight.addEventListener('input', () => {
  state.heuristicWeight = Number(ui.weight.value)
  ui.weightValue.textContent = `${state.heuristicWeight.toFixed(2)}×`
  if (ui.algorithm.value === 'weighted') clearResult()
})

ui.smoothing.addEventListener('change', () => {
  state.useSmoothing = ui.smoothing.checked
  if (state.result?.found) {
    updateMetrics(state.result)
    draw()
  }
})

ui.smoothingMethod.addEventListener('change', () => {
  state.smoothingMethod = ui.smoothingMethod.value
  clearResult()
  updateStatus(`${state.smoothingMethod.toUpperCase()} TRAJECTORY OPTIMIZER SELECTED`)
})

ui.sensorType.addEventListener('change', () => {
  state.sensorModel = ui.sensorType.value
  scanEnvironment()
})

ui.sensorRange.addEventListener('input', () => {
  state.sensorRange = Number(ui.sensorRange.value)
  ui.sensorRangeValue.textContent = `${state.sensorRange.toFixed(1)} CELLS`
  if (state.sensorRays.length) scanEnvironment({ silent: true })
})

ui.scan.addEventListener('click', () => scanEnvironment())

ui.controller.addEventListener('change', () => {
  state.controllerMode = ui.controller.value
  state.controllerMemory = { integral: 0, previousError: 0 }
  updateStatus(`${state.controllerMode.toUpperCase()} CONTROLLER SELECTED`)
})

function revealVisited() {
  if (!state.result) return
  state.running = true
  ui.find.disabled = true
  ui.simulate.disabled = true
  ui.stop.disabled = false
  const total = state.result.visited.length
  const batch = Math.max(1, Math.ceil(total / 90))
  const tick = () => {
    state.visitedVisible = Math.min(total, state.visitedVisible + batch)
    draw()
    if (state.visitedVisible < total) {
      state.animationFrame = requestAnimationFrame(tick)
    } else {
      state.running = false
      ui.find.disabled = false
      ui.stop.disabled = true
      ui.simulate.disabled = !state.result.found
      updateStatus(state.result.found ? 'PLAN GENERATED' : (state.planFailure?.title ?? 'NO FEASIBLE ROUTE'), state.result.found ? 'success' : 'error')
      ui.empty.hidden = state.result.found
    }
  }
  state.animationFrame = requestAnimationFrame(tick)
}

function search() {
  markIoTRiskMapStale()
  if (state.running) stopAnimation()
  clearResult()
  state.algorithm = ui.algorithm.value
  state.smoothingMethod = ui.smoothingMethod.value
  state.controllerMode = ui.controller.value
  if (effectiveIotMode() === 'PAUSE' || incompleteRiskMap()) {
    state.result = { found: false, path: [], smoothedPath: [], visited: [], duration: 0,
      cost: 0, distanceCost: 0, turnCount: 0, algorithm: ui.algorithm.value }
    updateMetrics(state.result)
    ui.exportRoute.disabled = true
    ui.sendMission.disabled = true
    ui.empty.hidden = false
    const failure = currentPlanFailure()
    renderPlanFailure(failure)
    updateStatus(failure.title, 'error')
    return
  }
  const config = currentConfig()
  state.result = state.vehicle === 'drone'
    ? findDronePath(dronePlannerOptions({ start, goal, algorithm: config.algorithm }))
    : findPath(config)
  updateMetrics(state.result)
  if (state.result.found) clearPlanFailure()
  else renderPlanFailure(currentPlanFailure(state.result.reason))
  ui.exportRoute.disabled = !state.result.found
  ui.sendMission.disabled = !state.result.found || !state.mqttClient?.connected || !hasFreshGatewayRiskMap() || effectiveIotMode() === 'PAUSE'
  updateStatus(state.vehicle === 'drone' ? 'SEARCHING 3D FLIGHT VOLUME' : 'SEARCHING GROUND MAP', 'active')
  revealVisited()
}

function updateKinematics(heading, targetHeading, linearSpeed = baseVelocity, controlledAngularVelocity = null) {
  const error = normalizeAngle(targetHeading - heading)
  const angularVelocity = controlledAngularVelocity ?? Math.max(-1.25, Math.min(1.25, error * 1.8))
  const left = linearSpeed - angularVelocity * trackWidth / 2
  const right = linearSpeed + angularVelocity * trackWidth / 2
  ui.heading.textContent = `${(heading * 180 / Math.PI).toFixed(1)}°`
  if (state.vehicle === 'drone') {
    ui.linear.textContent = `${linearSpeed.toFixed(2)} cells/s`
    ui.leftWheel.textContent = `${(state.robotPosition?.z ?? 1).toFixed(1)} lvl`
    ui.rightWheel.textContent = `${Math.abs(state.robotPosition?.z ?? 1) > 1 ? 'ALTITUDE TRACK' : 'HOLD ALTITUDE'}`
  } else {
    ui.linear.textContent = `${linearSpeed.toFixed(2)} cells/s`
    ui.leftWheel.textContent = `${left.toFixed(2)} cells/s`
    ui.rightWheel.textContent = `${right.toFixed(2)} cells/s`
  }
}

function activePath(result = state.result) {
  if (!result?.found) return []
  return state.useSmoothing ? result.smoothedPath : result.path
}

function simulate() {
  markIoTRiskMapStale()
  if (effectiveIotMode() === 'PAUSE' || incompleteRiskMap()) {
    updateStatus(incompleteRiskMap() && !state.iotRiskStale
      ? 'EXECUTION BLOCKED · GATEWAY RISK MAP INCOMPLETE'
      : 'EXECUTION BLOCKED · GATEWAY PAUSE OR STALE RISK MAP', 'error')
    return
  }
  if (gateEnabled() && !hasFreshGatewayRiskMap()) {
    updateStatus('EXECUTION BLOCKED · WAIT FOR A FRESH GATEWAY RISK MAP', 'error')
    return
  }
  if (!state.result?.found || state.running) return
  state.running = true
  state.executionGate = createGate()
  state.gateMissionId = `exec-${Date.now().toString(36)}`
  state.gateStatusText = ''
  state.gateFrameAt = 0
  setGateResumeAvailable(gateEnabled())
  renderGateSummary()
  state.simPath = activePath().map(point => ({ ...point }))
  state.robotPosition = { ...state.simPath[0], z: state.simPath[0].z ?? 1 }
  state.robotHeading = 0
  state.animationStarted = 0
  state.lastControlTimestamp = 0
  state.controlPathIndex = 0
  state.controllerMemory = { integral: 0, previousError: 0 }
  state.lastScanAt = 0
  ui.simulate.disabled = true
  ui.find.disabled = true
  ui.stop.disabled = false
  ui.inject.disabled = true
  ui.sensorLegend.hidden = false
  scanEnvironment({ silent: true })
  updateStatus(state.vehicle === 'drone' ? 'DRONE EXECUTING 3D FLIGHT PATH' : 'ROBOT EXECUTING TRAJECTORY', 'active')
  state.animationFrame = requestAnimationFrame(animateRobot)
}

function completeExecution() {
  const path = state.simPath
  const last = path.at(-1)
  const previous = path.at(-2) ?? last
  state.robotPosition = { ...last }
  state.robotHeading = Math.atan2(last.y - previous.y, last.x - previous.x)
  updateKinematics(state.robotHeading, state.robotHeading, 0, 0)
  state.running = false
  state.executionGate.phase = 'idle'
  state.executionGate.leaseUntil = 0
  state.gateStatusText = ''
  setGateResumeAvailable(false)
  renderGateSummary()
  ui.find.disabled = false
  ui.stop.disabled = true
  ui.inject.disabled = true
  ui.sensorLegend.hidden = !state.sensorPoints.length
  ui.simulate.disabled = false
  ui.exportRoute.disabled = false
  updateStatus('GOAL REACHED · MISSION COMPLETE', 'success')
  draw()
}

function maybeAutoScan(timestamp) {
  if (timestamp - state.lastScanAt >= 420) scanEnvironment({ silent: true })
}

function animateControlledRobot(timestamp) {
  const path = state.simPath
  if (!state.running || path.length === 0) return
  // Every hop needs a Gateway clearance. While the gate holds, the robot keeps its pose
  // and the control clock keeps running, so the next step starts from where it stopped.
  const gate = gateFrame(timestamp)
  if (!gate.moving) {
    state.lastControlTimestamp = timestamp
    updateKinematics(state.robotHeading, state.robotHeading, 0, 0)
    draw()
    state.animationFrame = requestAnimationFrame(animateRobot)
    return
  }
  const dt = state.lastControlTimestamp
    ? Math.max(0.005, Math.min(0.05, (timestamp - state.lastControlTimestamp) / 1000))
    : 1 / 60
  state.lastControlTimestamp = timestamp
  const current = state.robotPosition
  const finalPoint = path.at(-1)
  const distanceToGoal = Math.hypot(finalPoint.x - current.x, finalPoint.y - current.y, (finalPoint.z ?? 1) - (current.z ?? 1))
  if (distanceToGoal < 0.34) {
    completeExecution()
    return
  }

  const searchFrom = Math.max(0, state.controlPathIndex - 1)
  const searchTo = Math.min(path.length - 1, state.controlPathIndex + 20)
  let nearestIndex = state.controlPathIndex
  let nearestDistance = Infinity
  for (let index = searchFrom; index <= searchTo; index += 1) {
    const candidate = path[index]
    const distance = Math.hypot(candidate.x - current.x, candidate.y - current.y, (candidate.z ?? 1) - (current.z ?? 1))
    if (distance < nearestDistance) {
      nearestDistance = distance
      nearestIndex = index
    }
  }
  state.controlPathIndex = Math.max(state.controlPathIndex, nearestIndex)
  let targetIndex = state.controlPathIndex
  let lookahead = 0
  while (targetIndex < path.length - 1 && lookahead < 1.05) {
    const next = path[targetIndex + 1]
    const previous = path[targetIndex]
    lookahead += Math.hypot(next.x - previous.x, next.y - previous.y, (next.z ?? 1) - (previous.z ?? 1))
    targetIndex += 1
  }
  const target = path[targetIndex]
  const nextTarget = path[Math.min(path.length - 1, targetIndex + 2)]
  const deltaX = target.x - current.x
  const deltaY = target.y - current.y
  const horizontalDistance = Math.hypot(deltaX, deltaY)
  const targetHeading = horizontalDistance < 0.08 ? state.robotHeading : Math.atan2(deltaY, deltaX)
  const maxSpeed = 1.85 * state.speed * (gate.speedScale ?? 1)
  let linearVelocity = 0
  let angularVelocity = 0

  if (state.controllerMode === 'pid') {
    const output = pidControlStep({
      targetHeading,
      heading: state.robotHeading,
      dt,
      memory: state.controllerMemory
    })
    state.controllerMemory = output.memory
    angularVelocity = output.angularVelocity
    const alignment = Math.max(0.04, Math.cos(output.headingError))
    linearVelocity = horizontalDistance < 0.08 ? 0 : maxSpeed * alignment
  } else {
    const activeObstacles = new Set([...walls].filter(key => {
      const [obstacleX, obstacleY] = key.split(',').map(Number)
      const nearby = Math.hypot(obstacleX - current.x, obstacleY - current.y) <= 5
      if (!nearby) return false
      if (state.vehicle !== 'drone') return true
      return (wallHeights.get(key) ?? state.wallHeight) >= (current.z ?? 1)
    }))
    const output = chooseMpcControl({
      position: current,
      heading: state.robotHeading,
      target,
      nextTarget,
      obstacles: activeObstacles,
      maxSpeed,
      maxAngularVelocity: 2.4,
      horizon: 7,
      predictionStep: 0.12
    })
    angularVelocity = output.angularVelocity
    linearVelocity = horizontalDistance < 0.08 ? 0 : output.linearVelocity
  }

  const nextHeading = wrapAngle(state.robotHeading + angularVelocity * dt)
  const nextPosition = {
    x: current.x + Math.cos(nextHeading) * linearVelocity * dt,
    y: current.y + Math.sin(nextHeading) * linearVelocity * dt,
    z: current.z ?? 1
  }
  if (state.vehicle === 'drone') {
    const altitudeError = (target.z ?? 1) - nextPosition.z
    const verticalVelocity = Math.max(-1.25, Math.min(1.25, altitudeError * 2.2))
    nextPosition.z = Math.max(1, Math.min(state.maxAltitude, nextPosition.z + verticalVelocity * dt))
  }

  const cellX = Math.round(nextPosition.x)
  const cellY = Math.round(nextPosition.y)
  const cellKey = `${cellX},${cellY}`
  const outside = cellX < 0 || cellY < 0 || cellX >= columns || cellY >= rows
  const groundCollision = state.vehicle === 'ground' && (state.result?.inflated ?? walls).has(cellKey)
  const obstacleHeight = wallHeights.get(cellKey) ?? 0
  const droneCollision = state.vehicle === 'drone' && obstacleHeight > 0 && nextPosition.z <= obstacleHeight + state.clearance
  if (outside || groundCollision || droneCollision) {
    state.running = false
    ui.find.disabled = false
    ui.stop.disabled = true
    ui.inject.disabled = true
    ui.simulate.disabled = true
    updateStatus('CONTROLLER SAFETY STOP · COLLISION BOUNDARY', 'error')
    draw()
    return
  }

  state.robotPosition = nextPosition
  state.robotHeading = nextHeading
  gateConsume(state.executionGate, Math.hypot(nextPosition.x - current.x, nextPosition.y - current.y, (nextPosition.z ?? 1) - (current.z ?? 1)))
  updateKinematics(nextHeading, targetHeading, linearVelocity, angularVelocity)
  updateInjectAvailability(path)
  maybeAutoScan(timestamp)
  draw()
  state.animationFrame = requestAnimationFrame(animateRobot)
}

function animateRobot(timestamp) {
  if (!state.running || state.simPath.length === 0) return
  if (state.controllerMode !== 'open-loop') {
    animateControlledRobot(timestamp)
    return
  }
  const gate = gateFrame(timestamp)
  const frameDelta = state.gateFrameAt ? timestamp - state.gateFrameAt : 0
  state.gateFrameAt = timestamp
  if (!gate.moving) {
    // Open-loop motion is a function of elapsed time, so a hold shifts the start of the
    // clock forward by the time spent waiting; the robot resumes exactly where it stopped.
    if (frameDelta > 0) state.animationStarted += frameDelta
    updateKinematics(state.robotHeading, state.robotHeading, 0, 0)
    draw()
    state.animationFrame = requestAnimationFrame(animateRobot)
    return
  }
  // A CAUTION clearance comes with a reduced speed scale, so the IoT answer changes how
  // fast the robot moves, not only whether it moves.
  if (frameDelta > 0 && gate.speedScale < 1) state.animationStarted += frameDelta * (1 - gate.speedScale)
  if (!state.animationStarted) state.animationStarted = timestamp
  const path = state.simPath
  const speed = state.speed / 360
  const travelled = Math.min(path.slice(1).reduce((sum, point, index) => {
    const previous = path[index]
    return sum + Math.hypot(point.x - previous.x, point.y - previous.y, (point.z ?? 1) - (previous.z ?? 1))
  }, 0), (timestamp - state.animationStarted) * speed)
  let remaining = travelled
  let segmentIndex = 0
  while (segmentIndex < path.length - 1) {
    const segmentLength = Math.hypot(path[segmentIndex + 1].x - path[segmentIndex].x, path[segmentIndex + 1].y - path[segmentIndex].y, (path[segmentIndex + 1].z ?? 1) - (path[segmentIndex].z ?? 1))
    if (remaining <= segmentLength) break
    remaining -= segmentLength
    segmentIndex += 1
  }
  if (segmentIndex >= path.length - 1) {
    completeExecution()
    return
  }
  const current = path[segmentIndex]
  const next = path[segmentIndex + 1]
  const segmentLength = Math.hypot(next.x - current.x, next.y - current.y, (next.z ?? 1) - (current.z ?? 1))
  const fraction = segmentLength > 0 ? remaining / segmentLength : 0
  const targetHeading = Math.atan2(next.y - current.y, next.x - current.x)
  const previousHeading = state.robotHeading
  state.robotHeading = previousHeading + normalizeAngle(targetHeading - previousHeading) * Math.min(1, fraction + 0.12)
  const previousPosition = state.robotPosition
  state.robotPosition = {
    x: current.x + (next.x - current.x) * fraction,
    y: current.y + (next.y - current.y) * fraction,
    z: (current.z ?? 1) + ((next.z ?? 1) - (current.z ?? 1)) * fraction
  }
  if (previousPosition) {
    gateConsume(state.executionGate, Math.hypot(state.robotPosition.x - previousPosition.x, state.robotPosition.y - previousPosition.y))
  }
  updateKinematics(state.robotHeading, targetHeading)
  updateInjectAvailability(path)
  maybeAutoScan(timestamp)
  draw()
  state.animationFrame = requestAnimationFrame(animateRobot)
}

function stopAnimation() {
  cancelAnimationFrame(state.animationFrame)
  state.running = false
  state.executionGate.phase = 'idle'
  state.executionGate.leaseUntil = 0
  state.gateStatusText = ''
  setGateResumeAvailable(false)
  renderGateSummary()
  ui.find.disabled = false
  ui.stop.disabled = true
  ui.inject.disabled = true
  ui.sensorLegend.hidden = true
  ui.simulate.disabled = !state.result?.found
  updateStatus(state.robotPosition ? 'TRAJECTORY PAUSED' : 'PLANNING PAUSED')
  draw()
}

function replanFromRobot(timestamp = performance.now(), statusMessage = 'LOCAL SENSOR ALERT · GLOBAL ROUTE UPDATED') {
  const current = state.robotPosition ?? start
  const snapped = { x: Math.max(0, Math.min(columns - 1, Math.round(current.x))), y: Math.max(0, Math.min(rows - 1, Math.round(current.y))) }
  const result = state.vehicle === 'drone'
    ? findDronePath(dronePlannerOptions({ start: { ...snapped, z: Math.max(1, Math.round(current.z ?? 1)) }, goal }))
    : findPath(currentConfig({ start: snapped }))
  state.result = result
  updateMetrics(result)
  ui.exportRoute.disabled = !result.found
  ui.sendMission.disabled = !result.found || !state.mqttClient?.connected || !hasFreshGatewayRiskMap() || effectiveIotMode() === 'PAUSE'
  state.visitedVisible = result.visited.length
  if (!result.found) {
    state.running = false
    ui.find.disabled = false
    ui.stop.disabled = true
    ui.inject.disabled = true
    ui.sensorLegend.hidden = true
    ui.simulate.disabled = true
    ui.empty.hidden = false
    updateStatus('RE-PLAN FAILED · NO SAFE ROUTE', 'error')
    draw()
    return
  }
  const nextPath = activePath(result).map(point => ({ ...point }))
  nextPath[0] = { ...current }
  state.simPath = nextPath
  state.animationStarted = timestamp
  state.lastControlTimestamp = timestamp
  state.controlPathIndex = 0
  state.controllerMemory = { integral: 0, previousError: 0 }
  updateStatus(statusMessage, 'success')
  draw()
}

const ALERT_LOOKAHEAD_CELLS = 1.0

function nearestRouteIndex(path, current) {
  let nearestIndex = 0
  let nearestDistance = Infinity
  path.forEach((point, index) => {
    const distance = Math.hypot(point.x - current.x, point.y - current.y, (point.z ?? 1) - (current.z ?? 1))
    if (distance < nearestDistance) {
      nearestDistance = distance
      nearestIndex = index
    }
  })
  return nearestIndex
}

function remainingRouteLength(path = state.simPath, current = state.robotPosition ?? start) {
  if (!path || path.length < 2) return 0
  let total = 0
  for (let index = nearestRouteIndex(path, current) + 1; index < path.length; index += 1) {
    const previous = path[index - 1]
    const point = path[index]
    total += Math.hypot(point.x - previous.x, point.y - previous.y, (point.z ?? 1) - (previous.z ?? 1))
  }
  return total
}

function updateInjectAvailability(path = state.simPath) {
  ui.inject.disabled = !state.running || remainingRouteLength(path) < ALERT_LOOKAHEAD_CELLS
}

function alertCellIsFree(x, y) {
  const key = `${x},${y}`
  return x >= 0 && y >= 0 && x < columns && y < rows && !walls.has(key) && key !== keyOf(start) && key !== keyOf(goal)
}

// Walk the remaining route (sampling along each segment, not only at the waypoints),
// then widen outward from it, and return the first free cell inside the local sensor
// horizon. Returns null when nothing can be injected.
function pickAlertCell(path, current) {
  const range = state.sensorRange
  const nearestIndex = nearestRouteIndex(path, current)
  const ahead = []
  const seen = new Set()
  let travelled = 0
  for (let index = nearestIndex; index < path.length - 1; index += 1) {
    const from = path[index]
    const to = path[index + 1]
    const segment = Math.hypot(to.x - from.x, to.y - from.y, (to.z ?? 1) - (from.z ?? 1))
    const steps = Math.max(1, Math.ceil(segment / 0.4))
    for (let step = 1; step <= steps; step += 1) {
      const fraction = step / steps
      const x = Math.round(from.x + (to.x - from.x) * fraction)
      const y = Math.round(from.y + (to.y - from.y) * fraction)
      const z = (from.z ?? 1) + ((to.z ?? 1) - (from.z ?? 1)) * fraction
      const key = `${x},${y}`
      if (seen.has(key)) continue
      seen.add(key)
      ahead.push({
        x,
        y,
        z,
        routeDistance: travelled + segment * fraction,
        detectionDistance: Math.hypot(x - current.x, y - current.y, z - (current.z ?? 1))
      })
    }
    travelled += segment
  }
  for (const cell of ahead) {
    if (cell.detectionDistance < ALERT_LOOKAHEAD_CELLS || cell.detectionDistance > range) continue
    if (!alertCellIsFree(cell.x, cell.y)) continue
    return cell
  }
  for (const anchor of ahead) {
    if (anchor.detectionDistance > range + 1) continue
    for (let radius = 1; radius <= 3; radius += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue
          const x = anchor.x + dx
          const y = anchor.y + dy
          if (!alertCellIsFree(x, y)) continue
          const detectionDistance = Math.hypot(x - current.x, y - current.y, anchor.z - (current.z ?? 1))
          if (detectionDistance < ALERT_LOOKAHEAD_CELLS || detectionDistance > range) continue
          return { x, y, z: anchor.z, routeDistance: anchor.routeDistance, detectionDistance }
        }
      }
    }
  }
  return null
}

function injectObstacle() {
  if (!state.running) {
    updateStatus('RANGE ALERT IGNORED · NO TRAJECTORY RUNNING', 'error')
    return
  }
  const path = state.simPath
  if (!path || path.length < 2 || remainingRouteLength(path) < ALERT_LOOKAHEAD_CELLS) {
    updateStatus('RANGE ALERT IGNORED · NO ROUTE LEFT AHEAD', 'error')
    return
  }
  const current = state.robotPosition ?? start
  const target = pickAlertCell(path, current)
  if (!target) {
    updateStatus('RANGE ALERT IGNORED · NO FREE CELL IN SENSOR RANGE', 'error')
    return
  }
  const key = `${target.x},${target.y}`
  walls.add(key)
  wallHeights.set(key, state.vehicle === 'drone' ? Math.min(6, Math.max(state.wallHeight, Math.ceil((current.z ?? 1) + 1))) : state.wallHeight)
  terrain.delete(key)
  state.replanCount += 1
  ui.replanCount.textContent = `RE-PLANS ${state.replanCount}`
  replanFromRobot(performance.now(), 'LOCAL RANGE SENSOR · OBSTACLE DETECTED')
  publishSimulatedRange(current, target)
}

let simRequestCounter = 0
function nextSimRequestId() {
  simRequestCounter += 1
  return `sim-${Date.now().toString(36)}-${simRequestCounter.toString(36)}`
}

// Opt-in simulation inputs. The application is the only component that knows where
// the robot and the terrain are, so it can feed the two Wokwi beacons; the beacons
// still validate, still publish ordinary telemetry, and still only ever become more
// restrictive, so a synthetic reading can never clear a real hazard.
function publishSimulatedRange(robot, cell) {
  if (!ui.simRange?.checked) return false
  const client = state.mqttClient
  if (!client?.connected || !state.mqttPrefix) return false
  const now = Date.now()
  if (!isPublishIntervalElapsed(state.mqttLastSimRangeAt, now, 1000)) return false
  const metresPerCell = Number(ui.mapResolution.value) || 0.5
  const cells = Math.hypot(cell.x - robot.x, cell.y - robot.y, (cell.z ?? 1) - (robot.z ?? 1))
  const distanceCm = Math.min(400, Math.max(2, Number((cells * metresPerCell * 100).toFixed(1))))
  try {
    state.simReqId = nextSimRequestId()
    client.publish(`${state.mqttPrefix}/nodes/zone_a/simulated_range`,
      JSON.stringify({ schema: 'roboroute.sim_range.v1', distance_cm: distanceCm, seq: state.replanCount, req_id: state.simReqId }))
    state.mqttLastSimRangeAt = now
    updateStatus(`SIM RANGE SENT TO NODE A · ${distanceCm} cm`, 'active')
    return true
  } catch (error) {
    updateStatus(`SIM RANGE NOT SENT · ${error.message}`, 'error')
    return false
  }
}

function publishSimulatedSurface() {
  if (!ui.simRange?.checked) return false
  const client = state.mqttClient
  if (!client?.connected || !state.mqttPrefix) return false
  const now = Date.now()
  if (!isPublishIntervalElapsed(state.mqttLastSimSurfaceAt, now, 1000)) return false
  const robot = state.robotPosition ?? start
  let worst = null
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      const key = `${Math.round(robot.x) + dx},${Math.round(robot.y) + dy}`
      const kind = terrain.get(key)
      const grip = simulatedGripForTerrain(kind)
      if (grip !== null && (worst === null || grip < worst.grip)) worst = { kind, grip }
    }
  }
  if (!worst) {
    updateStatus('NO MUD OR ROUGH TERRAIN NEAR THE ROBOT · NOTHING SENT TO NODE B', 'error')
    return false
  }
  try {
    state.simReqId = nextSimRequestId()
    client.publish(`${state.mqttPrefix}/nodes/zone_b/simulated_surface`,
      JSON.stringify({ schema: 'roboroute.sim_surface.v1', grip_pct: worst.grip, req_id: state.simReqId }))
    state.mqttLastSimSurfaceAt = now
    updateStatus(`SIM SURFACE SENT TO NODE B · ${terrainLabel(worst.kind)} · ${worst.grip}%`, 'active')
    return true
  } catch (error) {
    updateStatus(`SIM SURFACE NOT SENT · ${error.message}`, 'error')
    return false
  }
}

function generateRandomMap() {
  clearResult()
  walls.clear()
  terrain.clear()
  wallHeights.clear()
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const distanceStart = Math.hypot(x - start.x, y - start.y)
      const distanceGoal = Math.hypot(x - goal.x, y - goal.y)
      if (distanceStart < 3 || distanceGoal < 3) continue
      const roll = Math.random()
      if (roll < 0.13) {
        const key = `${x},${y}`
        walls.add(key)
        wallHeights.set(key, 1 + Math.floor(Math.random() * 5))
      } else if (roll < 0.18) terrain.set(`${x},${y}`, 2)
      else if (roll < 0.205) terrain.set(`${x},${y}`, 4)
    }
  }
  draw()
  updateStatus('RANDOM COST MAP GENERATED')
}

function loadWarehouse() {
  clearResult()
  walls.clear()
  terrain.clear()
  wallHeights.clear()
  for (let x = 5; x < 23; x += 1) {
    if (x !== 9 && x !== 18) {
      for (const y of [3, 4, 8, 9, 13, 14]) {
        const key = `${x},${y}`
        walls.add(key)
        wallHeights.set(key, y < 6 ? 2 : y < 11 ? 4 : 3)
      }
    }
  }
  for (let x = 4; x < 24; x += 1) {
    for (const y of [6, 11]) {
      if (!walls.has(`${x},${y}`)) terrain.set(`${x},${y}`, 2)
    }
  }
  for (const y of [5, 10, 15]) {
    for (let x = 4; x < 24; x += 1) {
      if (x % 5 === 0 && !walls.has(`${x},${y}`)) terrain.set(`${x},${y}`, 4)
    }
  }
  draw()
  updateStatus('WAREHOUSE ENVIRONMENT LOADED')
}

function exportRouteJSON() {
  const path = activePath()
  if (!path.length) {
    updateStatus('PLAN A ROUTE BEFORE EXPORTING', 'error')
    return
  }
  const document = {
    schema: 'pathfinder.route.v1',
    generatedAt: new Date().toISOString(),
    vehicle: state.vehicle,
    planner: state.algorithm,
    smoothing: state.useSmoothing ? state.smoothingMethod : 'disabled',
    controllerProfile: state.controllerMode,
    coordinateFrame: {
      type: 'grid',
      xAxis: 'east / right',
      yAxis: 'south / down',
      zAxis: 'up',
      unit: 'grid cells / altitude levels; not metres'
    },
    simulationLimits: [
      'This JSON is a grid-coordinate planner artifact, not the metric pathfinder.mission.v1 MQTT handoff.',
      'Separate ROS 2/Nav2 and PX4 SITL adapter source packages are provided in the repository; they require their own installed and validated simulator runtime.',
      'No physical vehicle is controlled. Vehicle dynamics, speed limits, geofencing, failsafes, and time parameterization require downstream SITL validation.'
    ],
    waypoints: path.map((point, index) => ({
      sequence: index,
      x: Number(point.x.toFixed(4)),
      y: Number(point.y.toFixed(4)),
      z: Number((point.z ?? 1).toFixed(4))
    }))
  }
  const blob = new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = window.document.createElement('a')
  anchor.href = url
  anchor.download = `pathfinder-${state.vehicle}-route.json`
  anchor.click()
  URL.revokeObjectURL(url)
  updateStatus(`${path.length} WAYPOINTS EXPORTED · SIMULATION DATA ONLY`, 'success')
}


function setMqttState(kind, message) {
  ui.mqttState.textContent = kind === 'connected' ? 'CONNECTED' : kind === 'error' ? 'ERROR' : kind === 'socket-open' ? 'NEGOTIATING' : 'OFFLINE'
  ui.mqttState.className = `connection-pill ${kind === 'connected' ? 'connected' : kind === 'error' ? 'error' : ''}`
  if (kind === 'connected') {
    ui.mqttConnect.disabled = true
    ui.mqttDisconnect.disabled = false
    ui.sendCommand.disabled = false
    ui.sendMission.disabled = !state.result?.found || !hasFreshGatewayRiskMap() || effectiveIotMode() === 'PAUSE'
  } else {
    ui.mqttConnect.disabled = false
    ui.mqttDisconnect.disabled = true
    ui.sendCommand.disabled = true
    ui.sendMission.disabled = true
  }
  if (message) ui.gatewaySummary.textContent = message
  renderGateSummary()
  if (kind !== 'connected') setGateResumeAvailable(false)
}

function renderIoTRiskZones() {
  ui.iotRiskZonesList.replaceChildren()
  if (!state.iotRiskZones.length) {
    const empty = document.createElement('span')
    empty.className = 'empty-targets'
    empty.textContent = 'No IoT risk zones received.'
    ui.iotRiskZonesList.append(empty)
  } else {
    state.iotRiskZones.forEach(zone => {
      const item = document.createElement('div')
      item.className = 'iot-target'
      const left = document.createElement('span')
      const title = document.createElement('strong')
      title.textContent = zone.label
      left.append(title, document.createTextNode(` · ${zone.x},${zone.y} · ${zone.reason}`))
      const right = document.createElement('span')
      right.textContent = `${zone.state} / ${zone.severity}%`
      item.append(left, right)
      ui.iotRiskZonesList.append(item)
    })
  }
  ui.applyIotRiskMap.disabled = state.iotRiskZones.length === 0
  ui.releaseRiskMap.disabled = state.iotRiskZones.length === 0
  draw()
}

function drawIoTRiskZones() {
  if (!state.iotRiskZones.length) return
  const { cellSize, left, top } = geometry()
  context.save()
  for (const zone of state.iotRiskZones) {
    const cx = left + (zone.x + 0.5) * cellSize
    const cy = top + (zone.y + 0.5) * cellSize
    const color = zone.state === 'BLOCKED' ? '#ff667e' : zone.state === 'UNKNOWN' ? '#bb92ff' : zone.state === 'CAUTION' ? '#ffbe68' : '#63d6a6'
    context.beginPath()
    context.arc(cx, cy, Math.max(cellSize * 0.45, zone.radius_cells * cellSize), 0, Math.PI * 2)
    context.fillStyle = `${color}18`
    context.fill()
    context.setLineDash([5, 4])
    context.strokeStyle = `${color}bb`
    context.lineWidth = 1.5
    context.stroke()
    context.setLineDash([])
    context.fillStyle = color
    context.font = `700 ${Math.max(7, cellSize * 0.25)}px DM Mono, monospace`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText(zone.id.toUpperCase(), cx, cy)
  }
  context.restore()
}

function handleMqttMessage(topic, rawPayload) {
  let payload
  try { payload = JSON.parse(rawPayload) } catch {
    ui.gatewaySummary.textContent = `Ignored invalid JSON from ${topic}`
    return
  }
  const prefix = state.mqttPrefix
  if (topic === `${prefix}/gateway/risk_map`) {
    try {
      const normalized = normalizeRiskMap(payload, columns, rows)
      if (normalized.sessionId !== state.iotRiskSession) {
        state.iotRiskSession = normalized.sessionId
        state.iotRiskSeq = -1
      }
      if (normalized.seq <= state.iotRiskSeq) return
      const previousMode = effectiveIotMode()
      const signature = riskMapSignature(normalized.mode, normalized.zones)
      // The first map of a session, and any map that still contains an UNKNOWN zone,
      // is a baseline, not a hazard report: it must not invalidate a plan the operator
      // has just made. UNKNOWN zones already fail closed through the freshness check.
      const baseline = !state.iotRiskSignature
      const hasUnknownZone = normalized.zones.some(zone => zone.state === 'UNKNOWN')
      const changed = !baseline && !hasUnknownZone && signature !== state.iotRiskSignature
      clearTimeout(state.riskMapWatchdog)
      state.riskMapWatchdog = 0
      state.iotRiskSeq = normalized.seq
      state.iotRiskZones = normalized.zones
      state.iotRiskMode = normalized.mode
      state.iotRiskReceivedAt = Date.now()
      state.iotRiskStale = false
      state.iotRiskSignature = signature
      renderIoTRiskZones()
      if (state.iotLayerReleased) {
        // Shown for information only: the operator released the layer, and a map that
        // silently re-applied itself would make the release useless against a live gateway.
        ui.gatewaySummary.textContent = `Risk layer RELEASED · gateway map #${normalized.seq} (${normalized.mode}, ${normalized.zones.length} zone(s)) not applied · press RE-ENGAGE RISK LAYER`
        ui.sendMission.disabled = true
        return
      }
      ui.gatewaySummary.textContent = `RoboRoute risk map #${normalized.seq} · ${normalized.mode} · ${normalized.zones.length} zone(s)`
      if (previousMode === 'PAUSE' && normalized.mode !== 'PAUSE') updateStatus('GATEWAY RESUMED · RE-PLAN BEFORE EXECUTION', 'active')
      ui.sendMission.disabled = !state.result?.found || !state.mqttClient?.connected || !hasFreshGatewayRiskMap() || effectiveIotMode() === 'PAUSE'
      const pending = state.pendingHazard
      // The map must carry the id of the reading the Gateway used, which proves the reading
      // reached the decision rather than merely the node. This is checked on every map, not
      // only on a changed one: an echoed answer can arrive with an otherwise identical map,
      // and a later edit may already have cleared the plan.
      const answered = Boolean(pending && !pending.rejected
        && riskMapEchoesRequest(normalized.zones, pending.zone, pending.reqId)
        && hazardHoldAnswered(pending, normalized.zones, state.iotRiskReceivedAt))
      if (pending) {
        if (!answered) {
          updateStatus(pending.rejected
            ? 'READING REJECTED BY THE NODE · ROBOT STOPPED'
            : 'HOLDING · WAITING FOR A GATEWAY MAP THAT CARRIES THIS READING', pending.rejected ? 'error' : 'active')
        } else if (effectiveIotMode() !== 'PAUSE' && hasFreshGatewayRiskMap()) {
          state.pendingHazard = null
          state.awaitingGatewayHazard = false
          if (state.result?.found) {
            replanFromRobot(performance.now(), 'ROUTE RE-CALCULATED · GATEWAY USED THIS READING · PRESS PLAN NAVIGATION TO CONTINUE')
          } else {
            updateStatus('GATEWAY USED THIS READING · PRESS PLAN NAVIGATION TO CONTINUE', 'active')
          }
          ui.simulate.disabled = true
        }
      } else if (changed && state.result?.found) {
        // Automatic re-planning is part of the simulation opt-in. With the toggle off the
        // published behavior is kept exactly: stop, clear the plan, wait for the operator
        // to press APPLY RISK MAP & RE-PLAN.
        if (state.running && gateEnabled()) {
          // While a route is running the execution gate owns motion: a hazard holds the
          // robot where it is and keeps the route, so a CLEAR can release it without a
          // re-plan. Simulation mode still rebuilds the route around the new zones.
          if (effectiveIotMode() !== 'PAUSE' && simulationMode()) {
            state.replanCount += 1
            ui.replanCount.textContent = `RE-PLANS ${state.replanCount}`
            replanFromRobot(performance.now(), 'IOT RISK MAP CHANGED · ROUTE RE-PLANNED AUTOMATICALLY')
          } else {
            updateStatus('IOT RISK MAP CHANGED · ROBOT HOLDING FOR A CLEARANCE', 'active')
          }
        } else if (state.running && effectiveIotMode() !== 'PAUSE' && simulationMode()) {
          // A live map change while driving is a hazard report from the IoT layer:
          // re-plan from the robot's current pose instead of stopping and waiting
          // for a button press.
          state.replanCount += 1
          ui.replanCount.textContent = `RE-PLANS ${state.replanCount}`
          replanFromRobot(performance.now(), 'IOT RISK MAP CHANGED · ROUTE RE-PLANNED AUTOMATICALLY')
        } else {
          if (state.running) stopAnimation()
          state.pendingHazard = null
          state.awaitingGatewayHazard = false
          clearResult()
          updateStatus(state.running ? 'GATEWAY PAUSE · NAVIGATION STOPPED' : 'IOT RISK MAP CHANGED · RE-PLAN TO APPLY NEW ZONES', 'active')
        }
      }
    } catch (error) {
      ui.gatewaySummary.textContent = `Rejected Gateway risk map: ${error.message}`
    }
  } else if (topic === `${prefix}/gateway/decision`) {
    state.iotDecision = payload
    ui.gatewaySummary.textContent = `Gateway decision: ${payload.state ?? 'UNKNOWN'} · mode ${payload.mode ?? 'AUTO'} · speed ${Number(payload.recommended_speed_scale ?? 0).toFixed(2)}x · ${payload.summary ?? ''}`
  } else if (topic === `${prefix}/gateway/clearance`) {
    handleClearance(payload)
  } else if (topic.endsWith('/ack')) {
    if (simAckMatches(state.pendingHazard, payload)) {
      state.pendingHazard.acked = payload.accepted === true
      state.pendingHazard.ackedAt = Date.now()
      state.pendingHazard.rejected = payload.accepted !== true
      updateStatus(payload.accepted
        ? 'READING ACCEPTED BY THE NODE · WAITING FOR THE GATEWAY MAP'
        : 'READING REJECTED BY THE NODE · ROBOT STOPPED', payload.accepted ? 'active' : 'error')
    }
  } else if (topic === `${prefix}/gateway/status`) {
    state.iotGatewayStatus = payload
    ui.gatewaySummary.textContent = `Gateway ${payload.online === false ? 'OFFLINE' : 'ONLINE'} · ${payload.system ?? 'RoboRoute Sentinel'} · ${payload.message ?? 'status received'}`
  }
}

async function connectMqtt() {
  if (state.mqttClient?.connected) return
  try {
    const prefix = validateTopicPrefix(ui.mqttPrefix.value)
    const url = ui.mqttUrl.value.trim()
    if (!/^wss?:\/\//i.test(url)) throw new Error('Broker URL must start with ws:// or wss://')
    state.mqttPrefix = prefix
    const clientId = `pf-ui-${Math.random().toString(16).slice(2, 12)}`
    const client = new MqttWebSocketClient({
      url,
      clientId,
      onState: (kind, message) => {
        if (kind === 'disconnected' || kind === 'error') state.mqttClient = null
        setMqttState(kind, message)
      },
      onMessage: handleMqttMessage
    })
    state.mqttClient = client
    await client.connect()
    client.subscribe(`${prefix}/gateway/risk_map`)
    client.subscribe(`${prefix}/gateway/decision`)
    client.subscribe(`${prefix}/gateway/status`)
    client.subscribe(`${prefix}/gateway/clearance`)
    client.subscribe(`${prefix}/nodes/zone_a/ack`)
    client.subscribe(`${prefix}/nodes/zone_b/ack`)
    ui.gatewaySummary.textContent = `Connected · subscribed to ${prefix}/gateway/{risk_map,decision,status,clearance}`
    // A prefix mismatch is the quiet failure mode: MQTT is up, nothing ever arrives, and the
    // page looks healthy. Say so instead of waiting for the operator to guess.
    clearTimeout(state.riskMapWatchdog)
    state.riskMapWatchdog = setTimeout(() => {
      if (!state.mqttClient?.connected || state.iotRiskReceivedAt) return
      ui.gatewaySummary.textContent = `Connected to ${url} but no risk map arrived on ${prefix}/gateway/risk_map within 8 s. The Wokwi gateway publishes on its own TOPIC_PREFIX; both must match (z1337).`
      updateStatus('MQTT CONNECTED · NO GATEWAY RISK MAP · CHECK THE TOPIC PREFIX', 'error')
    }, 8000)
  } catch (error) {
    state.mqttClient = null
    setMqttState('error', error.message)
  }
}

function disconnectMqtt() {
  state.mqttClient?.disconnect()
  state.mqttClient = null
  clearTimeout(state.riskMapWatchdog)
  state.riskMapWatchdog = 0
  setMqttState('disconnected', 'MQTT disconnected. The gateway risk layer was released; local planning is available again.')
  releaseGatewayRiskLayer('IOT LAYER RELEASED · LOCAL PLANNING AVAILABLE')
  state.iotLayerReleased = false
  ui.releaseRiskMap.textContent = 'RELEASE RISK LAYER'
  ui.releaseRiskMap.disabled = true
}

function publishMetricMission() {
  markIoTRiskMapStale()
  if (!hasFreshGatewayRiskMap()) {
    updateStatus('MISSION BLOCKED · WAIT FOR A FRESH GATEWAY RISK MAP', 'error')
    return
  }
  if (effectiveIotMode() === 'PAUSE') {
    updateStatus('MISSION BLOCKED · GATEWAY PAUSE OR STALE RISK MAP', 'error')
    return
  }
  const client = state.mqttClient
  if (!client?.connected) {
    updateStatus('CONNECT MQTT BEFORE SENDING A MISSION', 'error')
    return
  }
  const now = Date.now()
  if (!isPublishIntervalElapsed(state.mqttLastMissionAt, now, 1100)) {
    updateStatus('MISSION RATE LIMIT · WAIT BEFORE THE NEXT PUBLISH', 'error')
    return
  }
  const path = activePath()
  try {
    const mission = buildMetricMission({
      path,
      vehicle: state.vehicle,
      resolution: Number(ui.mapResolution.value),
      altitudeScale: Number(ui.altitudeScale.value),
      originX: Number(ui.originEast.value),
      originY: Number(ui.originNorth.value),
      originAltitude: Number(ui.originAltitude.value),
      gridWidth: columns,
      gridHeight: rows
    })
    client.publish(`${state.mqttPrefix}/pathfinder/mission`, JSON.stringify(mission))
    state.mqttLastMissionAt = now
    updateStatus(`${mission.waypoints.length} METRIC WAYPOINTS PUBLISHED · ${state.vehicle.toUpperCase()}`, 'success')
    ui.gatewaySummary.textContent = `Mission ${mission.mission_id} published to ${state.mqttPrefix}/pathfinder/mission. This is a simulator handoff, not a live-vehicle command.`
  } catch (error) {
    updateStatus(error.message.toUpperCase(), 'error')
  }
}

function sendGatewayCommand() {
  const client = state.mqttClient
  if (!client?.connected) return
  const now = Date.now()
  if (now - state.mqttLastCommandAt < 1100) {
    updateStatus('RATE LIMIT · WAIT BEFORE THE NEXT MQTT COMMAND', 'error')
    return
  }
  try {
    const command = validateOperatorCommand(JSON.parse(ui.operatorCommand.value))
    client.publish(`${state.mqttPrefix}/browser/command`, command)
    state.mqttLastCommandAt = now
    updateStatus('BROWSER COMMAND SENT TO GATEWAY', 'success')
  } catch (error) {
    updateStatus(`COMMAND REJECTED · ${error.message}`, 'error')
  }
}

function compareAlgorithms() {
  const algorithms = [
    { id: 'astar', label: 'A* Search', optimal: 'YES' },
    { id: 'dijkstra', label: 'Dijkstra', optimal: 'YES' },
    { id: 'weighted', label: 'Weighted A*', optimal: 'NOT GUARANTEED' },
    { id: 'greedy', label: 'Greedy Best-First', optimal: 'NO' }
  ]
  const results = algorithms.map(algorithm => {
    const config = currentConfig({ algorithm: algorithm.id })
    const result = state.vehicle === 'drone'
      ? findDronePath(dronePlannerOptions({ start, goal, algorithm: algorithm.id }))
      : findPath(config)
    return { ...algorithm, result }
  })
  ui.comparison.innerHTML = results.map(({ id, label, optimal, result }) => `
    <tr class="${id === ui.algorithm.value ? 'selected-row' : ''}">
      <td><strong>${label}</strong>${id === ui.algorithm.value ? '<span class="current-tag">CURRENT</span>' : ''}</td>
      <td>${result.found ? '<span class="found-tag">YES</span>' : '<span class="failed-tag">NO</span>'}</td>
      <td>${result.found ? result.cost.toFixed(2) : '—'}</td>
      <td>${result.visited.length.toLocaleString()}</td>
      <td>${result.duration.toFixed(2)} ms</td>
      <td>${optimal}</td>
    </tr>
  `).join('')
  updateStatus(`${state.vehicle === 'drone' ? '3D FLIGHT' : 'GROUND'} PLANNERS BENCHMARKED`, 'success')
}


// The gateway risk layer is an overlay, not part of the map. Dropping it is an explicit
// operator action: the zones, the staleness flag and any pending hazard hold all go, the
// local world model is left untouched, and planning works again. Fail-closed semantics are
// unchanged while the layer is engaged; this is the way out of a stale or partial map
// without reloading the page.
function releaseGatewayRiskLayer(reason) {
  const hadLayer = state.iotRiskZones.length > 0 || state.iotRiskStale || Boolean(state.iotRiskReceivedAt) || state.iotLayerReleased
  state.iotLayerReleased = true
  ui.releaseRiskMap.textContent = 'RE-ENGAGE RISK LAYER'
  state.iotRiskZones = []
  state.iotRiskMode = 'AUTO'
  state.iotRiskReceivedAt = 0
  state.iotRiskStale = false
  state.iotRiskSeq = -1
  state.iotRiskSession = ''
  state.iotRiskSignature = ''
  state.pendingHazard = null
  state.awaitingGatewayHazard = false
  state.executionGate.phase = 'idle'
  state.executionGate.leaseUntil = 0
  state.gateStatusText = ''
  renderGateSummary()
  renderIoTRiskZones()
  ui.sendMission.disabled = true
  if (!hadLayer) return false
  const message = reason || 'RISK LAYER RELEASED · LOCAL PLANNING ONLY'
  ui.gatewaySummary.textContent = state.mqttClient?.connected
    ? `${message} · gateway maps are still shown but not applied; press RE-ENGAGE RISK LAYER to apply them again`
    : `${message} · MQTT offline`
  updateStatus(message, 'active')
  draw()
  return true
}

function reengageGatewayRiskLayer() {
  state.iotLayerReleased = false
  ui.releaseRiskMap.textContent = 'RELEASE RISK LAYER'
  ui.releaseRiskMap.disabled = state.iotRiskZones.length === 0
  updateStatus('RISK LAYER RE-ENGAGED · PRESS PLAN NAVIGATION', 'active')
  ui.gatewaySummary.textContent = 'Risk layer re-engaged. Gateway zones apply to navigation again.'
  renderIoTRiskZones()
}

function markIoTRiskMapStale() {
  if (state.iotLayerReleased) return false
  if (!state.iotRiskReceivedAt || state.iotRiskStale) return false
  if (hasFreshGatewayRiskMap()) return false
  state.iotRiskStale = true
  if (state.running) stopAnimation()
  clearResult()
  ui.sendMission.disabled = true
  ui.releaseRiskMap.disabled = !state.iotRiskZones.length
  ui.gatewaySummary.textContent = 'Gateway risk map stale (>5 s). Navigation is fail-closed until fresh telemetry returns; press RELEASE RISK LAYER to plan locally.'
  updateStatus('GATEWAY RISK MAP STALE · NAVIGATION BLOCKED', 'error')
  draw()
  return true
}

setInterval(markIoTRiskMapStale, 1000)

ui.mqttConnect.addEventListener('click', connectMqtt)
ui.mqttDisconnect.addEventListener('click', disconnectMqtt)
ui.sendMission.addEventListener('click', publishMetricMission)
ui.sendCommand.addEventListener('click', sendGatewayCommand)
ui.gateToggle.addEventListener('change', () => {
  state.gateStatusText = ''
  renderGateSummary()
  updateStatus(ui.gateToggle.checked
    ? 'EXECUTION GATE ARMED · EVERY HOP NEEDS AN IOT CLEARANCE'
    : 'EXECUTION GATE OFF · THE ROBOT MOVES WITHOUT AN IOT CLEARANCE', ui.gateToggle.checked ? 'active' : 'idle')
})
ui.resumeExecution.addEventListener('click', operatorOverrideHop)
ui.applyIotRiskMap.addEventListener('click', () => {
  if (!state.iotRiskZones.length) return
  search()
  updateStatus('PATH RE-PLANNED WITH GATEWAY RISK MAP', 'success')
})
ui.releaseRiskMap.addEventListener('click', () => {
  if (state.iotLayerReleased) {
    reengageGatewayRiskLayer()
    return
  }
  if (!releaseGatewayRiskLayer('RISK LAYER RELEASED · LOCAL PLANNING ONLY')) {
    updateStatus('NO GATEWAY RISK LAYER TO RELEASE', 'idle')
    return
  }
  if (!state.result?.found) updateStatus('RISK LAYER RELEASED · PRESS PLAN NAVIGATION', 'active')
})
ui.find.addEventListener('click', search)
ui.simulate.addEventListener('click', simulate)
ui.stop.addEventListener('click', stopAnimation)
ui.inject.addEventListener('click', injectObstacle)
ui.compare.addEventListener('click', compareAlgorithms)
ui.exportRoute.addEventListener('click', exportRouteJSON)
document.querySelector('#clearButton').addEventListener('click', clearMap)
document.querySelector('#resetButton').addEventListener('click', () => {
  walls.clear()
  terrain.clear()
  wallHeights.clear()
  state.wallHeight = 2
  ui.wallHeight.value = '2'
  ui.wallHeightValue.textContent = '2 LEVELS'
  start.x = 2
  start.y = 9
  goal.x = 25
  goal.y = 9
  state.replanCount = 0
  ui.replanCount.textContent = 'RE-PLANS 0'
  clearResult()
  updateStatus('DEFAULT WORLD RESTORED')
})
document.querySelector('#randomButton').addEventListener('click', generateRandomMap)
document.querySelector('#warehouseButton').addEventListener('click', loadWarehouse)
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => setWorldView(button.dataset.view)))
document.querySelector('#cameraResetButton').addEventListener('click', () => scene3d?.resetCamera())
window.addEventListener('resize', () => {
  resizeCanvas()
  scene3d?.resize()
})
window.addEventListener('keydown', event => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement) return
  if (event.code === 'Space') {
    event.preventDefault()
    if (state.running) stopAnimation()
    else if (state.result?.found) simulate()
    else search()
  }
})

resizeCanvas()
renderGateSummary()
setWorldView(scene3d ? '3d' : 'grid')
updateStatus(scene3d ? '3D WORLD MODEL READY' : '2D WORLD MODEL READY · 3D VIEW UNAVAILABLE')
updateKinematics(0, 0)
