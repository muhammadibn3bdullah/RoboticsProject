const ID_PATTERN = /^[a-zA-Z0-9_-]{1,40}$/
const RISK_STATES = new Set(['CLEAR', 'CAUTION', 'BLOCKED', 'UNKNOWN'])
const POLICIES = new Set(['CLEAR', 'PENALTY', 'BLOCK'])


export function isGatewayRiskMapFresh(receivedAt, now, staleAfterMs = 5000) {
  return Number.isFinite(receivedAt) && Number.isFinite(now)
    && Number.isFinite(staleAfterMs) && receivedAt > 0
    && now >= receivedAt && now - receivedAt <= staleAfterMs
}

export function isPublishIntervalElapsed(lastPublishedAt, now, minimumIntervalMs = 1000) {
  return Number.isFinite(lastPublishedAt) && Number.isFinite(now)
    && Number.isFinite(minimumIntervalMs) && minimumIntervalMs >= 0
    && now >= lastPublishedAt && now - lastPublishedAt >= minimumIntervalMs
}

export function validateTopicPrefix(value) {
  const prefix = String(value ?? '').trim().replace(/^\/+|\/+$/g, '')
  if (!prefix || prefix.length > 120 || /[+#\s]/.test(prefix) || prefix.includes('//')) {
    throw new Error('Topic prefix must be 1–120 characters and cannot contain spaces, +, #, or //')
  }
  return prefix
}

export function normalizeRiskMap(payload, width, height) {
  if (!payload || payload.schema !== 'roboroute.riskmap.v1' || payload.type !== 'risk_map') {
    throw new Error('Unsupported RoboRoute risk-map schema')
  }
  if (!Array.isArray(payload.zones) || payload.zones.length > 32) {
    throw new Error('Risk-map zone list is invalid or too large')
  }
  const sequence = Number(payload.seq)
  if (!Number.isInteger(sequence) || sequence < 0) throw new Error('Risk-map sequence is invalid')
  const mode = String(payload.mode ?? 'AUTO')
  if (!['AUTO', 'CAUTIOUS', 'PAUSE'].includes(mode)) throw new Error('Gateway mode is invalid')
  const zones = payload.zones.map((zone, index) => {
    if (!zone || !ID_PATTERN.test(String(zone.id ?? ''))) throw new Error(`Invalid zone id at index ${index}`)
    if (!Number.isInteger(zone.x) || !Number.isInteger(zone.y)
      || zone.x < 0 || zone.x >= width || zone.y < 0 || zone.y >= height) {
      throw new Error(`Zone ${zone.id} is outside the Pathfinder grid`)
    }
    const radius = Number(zone.radius_cells)
    const severity = Number(zone.severity)
    const groundCost = Number(zone.ground_cost ?? 0)
    const minAltitude = Number(zone.min_altitude_level ?? 1)
    const maxAltitude = Number(zone.max_altitude_level ?? 1)
    const status = String(zone.state ?? 'UNKNOWN')
    let groundPolicy = String(zone.ground_policy ?? 'BLOCK')
    let dronePolicy = String(zone.drone_policy ?? 'BLOCK')
    if (!Number.isFinite(radius) || radius < 0 || radius > 8) throw new Error(`Invalid radius for ${zone.id}`)
    if (!Number.isFinite(severity) || severity < 0 || severity > 100) throw new Error(`Invalid severity for ${zone.id}`)
    if (!Number.isFinite(groundCost) || groundCost < 0 || groundCost > 50) throw new Error(`Invalid ground cost for ${zone.id}`)
    if (!Number.isInteger(minAltitude) || !Number.isInteger(maxAltitude) || minAltitude < 1 || maxAltitude < minAltitude || maxAltitude > 64) {
      throw new Error(`Invalid altitude band for ${zone.id}`)
    }
    if (!RISK_STATES.has(status)) throw new Error(`Invalid state for ${zone.id}`)
    if (!POLICIES.has(groundPolicy) || !POLICIES.has(dronePolicy)) throw new Error(`Invalid navigation policy for ${zone.id}`)
    // A contradictory CLEAR policy must never override an explicit blocked/unknown sensor state.
    if (status === 'BLOCKED' || status === 'UNKNOWN') {
      groundPolicy = 'BLOCK'
      dronePolicy = 'BLOCK'
    }
    return {
      id: String(zone.id),
      label: String(zone.label ?? zone.id).slice(0, 32),
      x: zone.x,
      y: zone.y,
      radius_cells: radius,
      state: status,
      severity,
      ground_policy: groundPolicy,
      drone_policy: dronePolicy,
      ground_cost: groundCost,
      min_altitude_level: minAltitude,
      max_altitude_level: maxAltitude,
      reason: String(zone.reason ?? 'UNSPECIFIED').slice(0, 48),
      source_req_id: String(zone.source_req_id ?? '').slice(0, 32)
    }
  })
  const sessionId = String(payload.session_id ?? 'legacy').slice(0, 64)
  if (!sessionId) throw new Error('Risk-map session identifier is invalid')
  return { seq: sequence, mode, sessionId, zones }
}

export function buildRiskNavigationLayers(zones, width, height, mode = 'AUTO') {
  const groundBlocked = new Set()
  const groundRisk = new Map()
  const droneObstacles = new Map()
  const droneRiskZones = []
  const paused = mode === 'PAUSE'

  if (paused) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const key = `${x},${y}`
        groundBlocked.add(key)
        droneObstacles.set(key, 64)
      }
    }
    return { groundBlocked, groundRisk, droneObstacles, droneRiskZones, paused: true }
  }

  for (const zone of zones) {
    const radius = Math.ceil(zone.radius_cells)
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (dx * dx + dy * dy > zone.radius_cells * zone.radius_cells) continue
        const x = zone.x + dx
        const y = zone.y + dy
        if (x < 0 || y < 0 || x >= width || y >= height) continue
        const key = `${x},${y}`
        if (zone.ground_policy === 'BLOCK') groundBlocked.add(key)
        else if (zone.ground_policy === 'PENALTY') {
          const proximity = 1 - Math.sqrt(dx * dx + dy * dy) / Math.max(1, zone.radius_cells + 0.001)
          groundRisk.set(key, Math.max(groundRisk.get(key) ?? 0, zone.ground_cost * Math.max(0.15, proximity)))
        }
        if (zone.drone_policy === 'BLOCK') {
          droneObstacles.set(key, Math.max(droneObstacles.get(key) ?? 0, zone.max_altitude_level))
        }
      }
    }
    if (zone.drone_policy === 'PENALTY') droneRiskZones.push({
      x: zone.x, y: zone.y, radius: zone.radius_cells,
      minAltitude: zone.min_altitude_level, maxAltitude: zone.max_altitude_level,
      severity: zone.severity
    })
  }
  return { groundBlocked, groundRisk, droneObstacles, droneRiskZones, paused: false }
}

export function buildMetricMission({ path, vehicle, resolution = 0.5, altitudeScale = 0.5, originX = 0, originY = 0, originAltitude = 1, gridWidth, gridHeight }) {
  if (!Array.isArray(path) || path.length < 2 || path.length > 2000) throw new Error('Plan a valid route with 2–2000 waypoints first')
  if (!['ground', 'drone'].includes(vehicle)) throw new Error('Unknown vehicle profile')
  const values = [resolution, altitudeScale, originX, originY, originAltitude]
  if (!values.every(Number.isFinite) || resolution <= 0 || altitudeScale <= 0) throw new Error('Map calibration values must be finite and positive')
  if (!Number.isInteger(gridWidth) || !Number.isInteger(gridHeight) || gridWidth < 2 || gridHeight < 2) {
    throw new Error('Grid dimensions are invalid')
  }
  const waypoints = path.map((point, sequence) => {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z ?? 1)) {
      throw new Error(`Waypoint ${sequence} contains a non-finite coordinate`)
    }
    if (point.x < 0 || point.x >= gridWidth || point.y < 0 || point.y >= gridHeight) {
      throw new Error(`Waypoint ${sequence} falls outside the grid`)
    }
    return {
      sequence,
      x_cell: Number(point.x.toFixed(4)),
      y_cell: Number(point.y.toFixed(4)),
      z_level: Number((point.z ?? 1).toFixed(4)),
      east_m: Number((originX + point.x * resolution).toFixed(4)),
      north_m: Number((originY + (gridHeight - 1 - point.y) * resolution).toFixed(4)),
      altitude_m: Number((vehicle === 'drone' ? originAltitude + (point.z ?? 1) * altitudeScale : 0).toFixed(4))
    }
  })
  return {
    schema: 'pathfinder.mission.v1',
    mission_id: `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    source: 'pathfinder-browser',
    vehicle,
    coordinate_frame: 'ENU',
    units: 'metres',
    map: { grid_width: gridWidth, grid_height: gridHeight, resolution_m: resolution, altitude_per_level_m: altitudeScale, origin_east_m: originX, origin_north_m: originY, origin_altitude_m: originAltitude, grid_y_axis: 'south_down' },
    waypoints
  }
}

export function validateOperatorCommand(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Command must be a JSON object')
  const encoded = JSON.stringify(value)
  if (encoded.length > 256) throw new Error('Command is too large (256 character limit)')
  const command = String(value.command ?? '')
  if (!['set_mode', 'set_distance_threshold', 'set_grip_threshold'].includes(command)) throw new Error('Command is not allow-listed')
  if (command === 'set_mode' && !['AUTO', 'CAUTIOUS', 'PAUSE'].includes(String(value.value))) throw new Error('Mode must be AUTO, CAUTIOUS, or PAUSE')
  if (command === 'set_distance_threshold' && (!Number.isFinite(Number(value.value)) || Number(value.value) < 20 || Number(value.value) > 250)) throw new Error('Distance threshold must be 20–250 cm')
  if (command === 'set_grip_threshold' && (!Number.isFinite(Number(value.value)) || Number(value.value) < 10 || Number(value.value) > 80)) throw new Error('Grip threshold must be 10–80%')
  return encoded
}

// Simulation-only material mapping for the Node B surface beacon. The grid stores
// terrain as cost multipliers (ROUGH x2, MUD x4); nothing in the project measures
// traction, so these two numbers are a documented demo mapping that must be
// confirmed before anyone treats them as calibrated. They are conservative:
// MUD sits under the Gateway's critical-traction cut-off, ROUGH under its caution
// threshold.
// The grid stores terrain as a cost multiplier (ROUGH = 2, MUD = 4), so both the
// numeric value and the name are accepted here. Simulation rule: rough ground warns,
// mud blocks. With the Gateway's own thresholds (caution <= 35, block <= 12) the values
// below produce exactly that.
export const SIM_SURFACE_GRIP = { 2: 30, 4: 10, rough: 30, mud: 10 }

export function simulatedGripForTerrain(kind) {
  if (kind === undefined || kind === null || kind === '') return null
  const value = SIM_SURFACE_GRIP[String(kind)]
  return value === undefined ? null : value
}

export function terrainLabel(kind) {
  if (String(kind) === '4' || kind === 'mud') return 'MUD'
  if (String(kind) === '2' || kind === 'rough') return 'ROUGH'
  return String(kind ?? '')
}

// Stable projection of a Gateway risk map. Sensor readings drift by a centimetre
// between frames, which moves severity slightly; comparing the raw zone objects
// would treat that drift as a new hazard and throw away the operator's plan on
// every message. State, geometry, policies and a coarse severity band still change
// when a real hazard appears.
export function riskMapSignature(mode, zones) {
  return JSON.stringify({
    mode: String(mode ?? 'AUTO'),
    zones: (zones ?? []).map(zone => ({
      id: String(zone?.id ?? ''),
      state: String(zone?.state ?? ''),
      x: Number(zone?.x ?? 0),
      y: Number(zone?.y ?? 0),
      radius: Number(zone?.radius_cells ?? 0),
      ground: String(zone?.ground_policy ?? ''),
      drone: String(zone?.drone_policy ?? ''),
      reason: String(zone?.reason ?? ''),
      severityBand: Math.round(Number(zone?.severity ?? 0) / 10) * 10
    }))
  })
}

// A map-edit hold is released only by a Gateway map published after the request that
// still names the node we asked about and no longer calls it UNKNOWN. A map that
// arrives before the request, a map that only mentions the other node, or a zone the
// Gateway has not answered yet all keep the robot stopped. A valid answer with the
// same risk state (for example CLEAR, because the reading did not change the zone)
// does release it.
export function hazardHoldAnswered(pending, zones, receivedAt) {
  if (!pending || !Array.isArray(zones)) return false
  const zone = zones.find(item => String(item?.id ?? '') === String(pending.zone ?? ''))
  if (!zone) return false
  if (String(zone.state ?? 'UNKNOWN') === 'UNKNOWN') return false
  const received = Number(receivedAt)
  const sentAt = Number(pending.sentAt)
  if (!Number.isFinite(received) || !Number.isFinite(sentAt)) return false
  return received > sentAt
}

// A risk map that still contains an UNKNOWN zone is incomplete: the Gateway has not
// heard from that beacon yet, or the beacon is stale. Freshness alone does not make
// such a map usable, so planning and execution refuse it even when it just arrived.
// BLOCKED zones are not incomplete: they are real hazard information and planning
// still routes around them.
export function riskMapIncomplete(zones) {
  if (!Array.isArray(zones)) return true
  return zones.some(zone => String(zone?.state ?? 'UNKNOWN') === 'UNKNOWN')
}

// A simulated reading is acknowledged by the node that received it, on that node's ack
// topic, carrying the identifier the application generated for the request. Only a
// matching identifier counts: a different zone, a different request, or a malformed ack
// leaves the hold in place. Older firmware never publishes acks, so the application stays
// held and stopped rather than guessing.
export function simAckMatches(pending, payload) {
  if (!pending || !payload) return false
  if (String(payload.schema ?? '') !== 'roboroute.sim_ack.v1') return false
  if (String(payload.zone ?? '') !== String(pending.zone ?? '')) return false
  if (String(payload.req_id ?? '') !== String(pending.reqId ?? '')) return false
  return typeof payload.accepted === 'boolean'
}

// True correlation: the Gateway copies the request id of the reading it actually used into
// the zone it built. A map that carries our id proves the reading reached the decision, not
// merely that the node received it. Older Gateways send no id, so the hold stays in place.
export function riskMapEchoesRequest(zones, zoneId, reqId) {
  if (!Array.isArray(zones) || !reqId) return false
  const zone = zones.find(item => String(item?.id ?? '') === String(zoneId ?? ''))
  if (!zone) return false
  return String(zone.source_req_id ?? '') === String(reqId)
}
