// Execution gate: the IoT layer's authority over a route that is already running.
//
// The risk map decides where a plan may go. This module decides whether the robot may
// take its next step. Every hop of an executing route needs a clearance from the
// Gateway, the clearance expires, and a hazard that appears mid-hop revokes it. A
// missing answer is never a pass: the robot waits where it is.

export const CLEARANCE_REQUEST_SCHEMA = 'roboroute.clearance_request.v1'
export const CLEARANCE_SCHEMA = 'roboroute.clearance.v1'

// A grant covers one hop: at most this much travel, and never longer than the lease.
// The Gateway sends its own lease; the application takes the smaller of the two.
export const GATE_LEASE_MS = 4000
export const GATE_MAX_LEASE_MS = 8000
export const GATE_REQUEST_TIMEOUT_MS = 2500
export const GATE_RETRY_MS = 2500
export const GRANT_DISTANCE_CELLS = 2.5

const ID_PATTERN = /^[a-z0-9_-]{1,32}$/
const GRANTS = new Set(['CLEAR', 'HOLD'])
const REASONS = new Set([
  'ROUTE_CLEAR', 'CAUTIOUS_MARGIN', 'ZONE_BLOCKED', 'OPERATOR_PAUSE',
  'NODE_STALE_OR_MISSING', 'GATEWAY_STALE', 'OPERATOR_OVERRIDE', 'UNSPECIFIED'
])

export function normalizeClearance(payload) {
  if (!payload || payload.schema !== CLEARANCE_SCHEMA) throw new Error('Unsupported clearance schema')
  const reqId = String(payload.req_id ?? '')
  if (!ID_PATTERN.test(reqId)) throw new Error('Clearance request identifier is invalid')
  const grant = String(payload.grant ?? '')
  if (!GRANTS.has(grant)) throw new Error('Clearance grant must be CLEAR or HOLD')
  const state = String(payload.state ?? 'UNKNOWN')
  if (!['CLEAR', 'CAUTION', 'BLOCKED', 'UNKNOWN'].includes(state)) throw new Error('Clearance state is invalid')
  const mode = String(payload.mode ?? 'AUTO')
  if (!['AUTO', 'CAUTIOUS', 'PAUSE'].includes(mode)) throw new Error('Clearance mode is invalid')
  const lease = Number(payload.lease_ms)
  const riskSeq = Number(payload.risk_seq)
  const seq = Number(payload.seq)
  const speedScale = Number(payload.speed_scale ?? 0)
  if (!Number.isFinite(lease) || lease < 0) throw new Error('Clearance lease is invalid')
  if (!Number.isInteger(riskSeq) || riskSeq < 0) throw new Error('Clearance risk sequence is invalid')
  if (!Number.isInteger(seq) || seq < 0) throw new Error('Clearance sequence is invalid')
  if (!Number.isFinite(speedScale) || speedScale < 0 || speedScale > 1) throw new Error('Clearance speed scale is invalid')
  const reason = String(payload.reason ?? 'UNSPECIFIED')
  if (!REASONS.has(reason)) throw new Error('Clearance reason is invalid')
  return {
    reqId,
    grant,
    state,
    mode,
    reason,
    speedScale,
    riskSeq,
    seq,
    sessionId: String(payload.session_id ?? '').slice(0, 64),
    leaseMs: Math.min(lease, GATE_MAX_LEASE_MS),
    blocked: Array.isArray(payload.blocked) ? payload.blocked.slice(0, 4).map(item => String(item).slice(0, 48)) : []
  }
}

// A clearance belongs to one request. Anything else is a late answer to a hop that has
// already ended, and accepting it would move the robot on authority it never asked for.
export function clearanceAnswers(request, clearance) {
  if (!request || !clearance) return false
  return String(clearance.reqId ?? '') === String(request.reqId ?? '')
}

export function createGate() {
  return {
    phase: 'idle',
    reqId: null,
    reqSeq: 0,
    requestedAt: 0,
    leaseUntil: 0,
    overrideUntil: 0,
    retryAt: 0,
    consumed: 0,
    speedScale: 1,
    reason: '',
    state: 'UNKNOWN',
    blockReason: '',
    grants: 0,
    holds: 0,
    overrides: 0,
    requests: 0,
    lastAnswerAt: 0
  }
}

// The live risk layer outranks every grant: BLOCKED, PAUSE, a stale map, an incomplete
// map and an offline gateway all stop the robot where it is.
export function gateBlockReason({
  mapFresh = false, everReceived = false, incomplete = false, mode = 'AUTO',
  decisionState = '', gatewayOnline = true
} = {}) {
  if (gatewayOnline === false) return 'GATEWAY_OFFLINE'
  if (!everReceived) return 'NO_GATEWAY_MAP'
  if (!mapFresh) return 'RISK_MAP_STALE'
  if (mode === 'PAUSE') return 'GATEWAY_PAUSE'
  if (incomplete) return 'RISK_MAP_INCOMPLETE'
  if (decisionState === 'BLOCKED' || decisionState === 'UNKNOWN') return 'GATEWAY_BLOCKED'
  return ''
}

function holdReasonText(reason) {
  return reason || 'GATEWAY_HOLD'
}

export function gateIssueRequest(gate, { now = 0, missionId = '', step = 0, pose = null, remaining = 0 } = {}) {
  gate.reqSeq += 1
  gate.requests += 1
  gate.reqId = `gate-${gate.reqSeq.toString(36)}-${Math.floor(now).toString(36)}`
  gate.requestedAt = now
  gate.phase = 'requesting'
  gate.consumed = 0
  return {
    schema: CLEARANCE_REQUEST_SCHEMA,
    req_id: gate.reqId,
    mission_id: String(missionId ?? '').slice(0, 40),
    step: Math.max(0, Math.trunc(step)),
    x: Number((pose?.x ?? 0).toFixed(2)),
    y: Number((pose?.y ?? 0).toFixed(2)),
    z: Number((pose?.z ?? 1).toFixed(2)),
    remaining_cells: Number(Math.max(0, remaining).toFixed(2))
  }
}

export function gateAcceptClearance(gate, clearance, now) {
  if (!clearance || !clearanceAnswers({ reqId: gate.reqId }, clearance)) {
    return { accepted: false, phase: gate.phase, reason: gate.reason }
  }
  gate.lastAnswerAt = now
  gate.state = clearance.state
  if (clearance.grant === 'CLEAR') {
    gate.phase = 'granted'
    gate.reason = clearance.reason
    gate.speedScale = clearance.speedScale > 0 ? clearance.speedScale : 1
    gate.leaseUntil = now + Math.min(clearance.leaseMs, GATE_LEASE_MS)
    gate.consumed = 0
    gate.retryAt = 0
    gate.grants += 1
    return { accepted: true, phase: 'granted', reason: clearance.reason }
  }
  gate.phase = 'held'
  gate.reason = holdReasonText(clearance.reason)
  gate.speedScale = 0
  gate.leaseUntil = 0
  gate.retryAt = now + GATE_RETRY_MS
  gate.holds += 1
  return { accepted: true, phase: 'held', reason: gate.reason }
}

// Called after the robot moves, with the distance it just travelled in cells. A hop
// ends on distance even when the lease still has time left, so the Gateway gets a say
// about the part of the route the robot is about to enter, not only the part it left.
export function gateConsume(gate, cells) {
  if (gate.phase !== 'granted') return gate.phase
  gate.consumed += Math.max(0, Number(cells) || 0)
  if (gate.consumed >= GRANT_DISTANCE_CELLS) {
    gate.phase = 'idle'
    gate.leaseUntil = 0
    gate.overrideUntil = 0
  }
  return gate.phase
}

// An operator can move the robot one hop without a Gateway answer. The override ends
// with that hop: the next step needs a fresh clearance like any other.
export function gateOverride(gate, now) {
  gate.phase = 'granted'
  gate.reason = 'OPERATOR_OVERRIDE'
  gate.speedScale = 1
  gate.consumed = 0
  gate.leaseUntil = now + GATE_LEASE_MS
  gate.overrideUntil = now + GATE_LEASE_MS
  gate.retryAt = 0
  gate.overrides += 1
  gate.grants += 1
  return { phase: 'granted', reason: 'OPERATOR_OVERRIDE' }
}

// One frame of the gate. Returns whether the robot may move, and what the caller must
// do about it: publish a request, keep waiting, or nothing.
export function gateTick(gate, { now = 0, blockReason = '' } = {}) {
  const overriding = now < gate.overrideUntil
  if (blockReason && !overriding) {
    if (gate.blockReason !== blockReason) {
      if (gate.phase === 'granted') gate.holds += 1
      gate.phase = 'held'
      gate.blockReason = blockReason
      gate.reason = blockReason
      gate.reqId = null
      gate.leaseUntil = 0
      gate.speedScale = 0
      gate.retryAt = now + GATE_RETRY_MS
      // Ask once even while the layer already says no, so the reason on screen is the
      // Gateway's own refusal rather than only the application's reading of the map.
      return { phase: 'held', moving: false, action: 'request', reason: blockReason }
    }
    if (now >= gate.retryAt) {
      gate.retryAt = now + GATE_RETRY_MS
      return { phase: 'held', moving: false, action: 'request', reason: blockReason }
    }
    return { phase: 'held', moving: false, action: 'none', reason: blockReason }
  }
  if (!blockReason && gate.blockReason) {
    // The hazard cleared, but that is not a clearance: a grant obtained while the layer
    // said no is discarded and the robot asks again before it moves.
    gate.blockReason = ''
    gate.phase = 'idle'
    gate.reason = ''
    gate.leaseUntil = 0
    gate.retryAt = 0
  }
  if (gate.phase === 'granted') {
    if (now < gate.leaseUntil) {
      return { phase: 'granted', moving: true, action: 'none', reason: gate.reason, speedScale: gate.speedScale }
    }
    gate.phase = 'idle'
    gate.leaseUntil = 0
    gate.overrideUntil = 0
  }
  if (gate.phase === 'requesting' && now - gate.requestedAt < GATE_REQUEST_TIMEOUT_MS) {
    return { phase: 'requesting', moving: false, action: 'none', reason: 'WAITING_FOR_GATEWAY' }
  }
  if (now < gate.retryAt) {
    return { phase: gate.phase, moving: false, action: 'none', reason: gate.reason }
  }
  // No grant covers this step, so ask for one. Silence is not consent: the request
  // times out into a hold and is repeated, never into motion.
  return { phase: 'requesting', moving: false, action: 'request', reason: 'WAITING_FOR_GATEWAY' }
      }
