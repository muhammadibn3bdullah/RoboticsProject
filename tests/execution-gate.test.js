import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CLEARANCE_REQUEST_SCHEMA,
  GATE_LEASE_MS,
  GATE_REQUEST_TIMEOUT_MS,
  GATE_RETRY_MS,
  GRANT_DISTANCE_CELLS,
  clearanceAnswers,
  createGate,
  gateAcceptClearance,
  gateBlockReason,
  gateConsume,
  gateIssueRequest,
  gateOverride,
  gateTick,
  normalizeClearance
} from '../src/integration/execution_gate.js'

function clearance(over = {}) {
  return {
    schema: 'roboroute.clearance.v1',
    req_id: 'gate-1-abc',
    grant: 'CLEAR',
    state: 'CLEAR',
    mode: 'AUTO',
    reason: 'ROUTE_CLEAR',
    speed_scale: 1,
    risk_seq: 12,
    session_id: 'gw-1',
    lease_ms: 4000,
    seq: 3,
    blocked: [],
    ...over
  }
}

// Drive the gate the way the animation loop does: tick, publish on request, feed the answer.
function tick(gate, now, blockReason = '') {
  return gateTick(gate, { now, blockReason })
}

test('a clearance request names the hop it is asking about', () => {
  const gate = createGate()
  const payload = gateIssueRequest(gate, { now: 1000, missionId: 'exec-abc', step: 2, pose: { x: 4.25, y: 6.5, z: 1 }, remaining: 7.125 })
  assert.equal(payload.schema, CLEARANCE_REQUEST_SCHEMA)
  assert.equal(payload.req_id, gate.reqId)
  assert.equal(payload.mission_id, 'exec-abc')
  assert.equal(payload.step, 2)
  assert.deepEqual([payload.x, payload.y, payload.z, payload.remaining_cells], [4.25, 6.5, 1, 7.13])
  assert.equal(gate.phase, 'requesting')
})

test('clearance payloads are validated before they can move a robot', () => {
  assert.equal(normalizeClearance(clearance()).grant, 'CLEAR')
  assert.equal(normalizeClearance(clearance({ grant: 'HOLD', reason: 'ZONE_BLOCKED' })).grant, 'HOLD')
  assert.throws(() => normalizeClearance(clearance({ schema: 'other.v1' })), /schema/)
  assert.throws(() => normalizeClearance(clearance({ req_id: '' })), /identifier/)
  assert.throws(() => normalizeClearance(clearance({ req_id: 'BAD ID' })), /identifier/)
  assert.throws(() => normalizeClearance(clearance({ grant: 'GO' })), /grant/)
  assert.throws(() => normalizeClearance(clearance({ state: 'MAYBE' })), /state/)
  assert.throws(() => normalizeClearance(clearance({ mode: 'TURBO' })), /mode/)
  assert.throws(() => normalizeClearance(clearance({ reason: 'BECAUSE' })), /reason/)
  assert.throws(() => normalizeClearance(clearance({ lease_ms: -1 })), /lease/)
  assert.throws(() => normalizeClearance(clearance({ risk_seq: 1.5 })), /risk sequence/)
  assert.throws(() => normalizeClearance(clearance({ speed_scale: 2 })), /speed scale/)
  assert.equal(normalizeClearance(clearance({ lease_ms: 60000 })).leaseMs, 8000, 'a long lease is capped')
})

test('an answer to a different request cannot move the robot', () => {
  assert.equal(clearanceAnswers({ reqId: 'gate-1-abc' }, normalizeClearance(clearance())), true)
  assert.equal(clearanceAnswers({ reqId: 'gate-2-def' }, normalizeClearance(clearance())), false)
  assert.equal(clearanceAnswers(null, normalizeClearance(clearance())), false)
  const gate = createGate()
  gateIssueRequest(gate, { now: 0 })
  const stale = normalizeClearance(clearance({ req_id: 'gate-9-old' }))
  assert.equal(gateAcceptClearance(gate, stale, 10).accepted, false)
  assert.equal(gate.phase, 'requesting')
})

test('a robot does not move until the gateway answers', () => {
  const gate = createGate()
  let now = 1000
  let verdict = tick(gate, now)
  assert.equal(verdict.moving, false)
  assert.equal(verdict.action, 'request', 'the first frame asks for a clearance')
  const request = gateIssueRequest(gate, { now })
  now += GATE_REQUEST_TIMEOUT_MS - 1
  verdict = tick(gate, now)
  assert.equal(verdict.moving, false)
  assert.equal(verdict.phase, 'requesting', 'still inside the answer window')
  now += 2
  verdict = tick(gate, now)
  assert.equal(verdict.moving, false, 'silence never becomes motion')
  assert.equal(verdict.action, 'request', 'the request is repeated instead')
  assert.ok(gateIssueRequest(gate, { now }))
  const granted = gateAcceptClearance(gate, normalizeClearance(clearance({ req_id: gate.reqId })), now)
  assert.equal(granted.accepted, true)
  verdict = tick(gate, now + 1)
  assert.equal(verdict.moving, true)
  assert.equal(request.step, 0)
})

test('a CLEAR grant expires and the robot has to ask again', () => {
  const gate = createGate()
  gateIssueRequest(gate, { now: 0 })
  gateAcceptClearance(gate, normalizeClearance(clearance({ req_id: gate.reqId })), 100)
  assert.equal(tick(gate, 100 + GATE_LEASE_MS - 1).moving, true)
  const expired = tick(gate, 100 + GATE_LEASE_MS + 1)
  assert.equal(expired.moving, false)
  assert.equal(expired.action, 'request')
  assert.equal(gate.grants, 1)
})

test('a grant ends after one hop of travel, not only on the lease', () => {
  const gate = createGate()
  gateIssueRequest(gate, { now: 0 })
  gateAcceptClearance(gate, normalizeClearance(clearance({ req_id: gate.reqId })), 100)
  gateConsume(gate, GRANT_DISTANCE_CELLS / 2)
  assert.equal(tick(gate, 200).moving, true)
  gateConsume(gate, GRANT_DISTANCE_CELLS / 2)
  const verdict = tick(gate, 300)
  assert.equal(verdict.moving, false, 'the hop is spent')
  assert.equal(verdict.action, 'request')
})

test('a HOLD answer stops the robot and names the reason', () => {
  const gate = createGate()
  gateIssueRequest(gate, { now: 0 })
  const result = gateAcceptClearance(gate, normalizeClearance(clearance({
    req_id: gate.reqId, grant: 'HOLD', state: 'BLOCKED', reason: 'ZONE_BLOCKED', speed_scale: 0
  })), 100)
  assert.equal(result.phase, 'held')
  assert.equal(result.reason, 'ZONE_BLOCKED')
  const held = tick(gate, 150)
  assert.equal(held.moving, false)
  assert.equal(held.reason, 'ZONE_BLOCKED')
  assert.equal(held.action, 'none', 'a refusal is not retried on every frame')
  assert.equal(tick(gate, 100 + GATE_RETRY_MS).action, 'request', 'it keeps asking, never assumes')
})

test('a hazard that appears mid-hop revokes a live grant immediately', () => {
  const gate = createGate()
  gateIssueRequest(gate, { now: 0 })
  gateAcceptClearance(gate, normalizeClearance(clearance({ req_id: gate.reqId })), 100)
  assert.equal(tick(gate, 200).moving, true)
  const blocked = tick(gate, 250, 'GATEWAY_BLOCKED')
  assert.equal(blocked.moving, false)
  assert.equal(blocked.phase, 'held')
  assert.equal(blocked.reason, 'GATEWAY_BLOCKED')
  assert.equal(gate.holds, 1)
  assert.equal(tick(gate, 260, 'GATEWAY_BLOCKED').moving, false, 'the hold persists while the hazard does')
  const cleared = tick(gate, 3000)
  assert.equal(cleared.moving, false, 'a cleared hazard is not a clearance')
  assert.equal(cleared.action, 'request')
})

test('the block reasons cover every fail-closed case', () => {
  const base = { mapFresh: true, everReceived: true, incomplete: false, mode: 'AUTO', decisionState: 'CLEAR', gatewayOnline: true }
  assert.equal(gateBlockReason(base), '')
  assert.equal(gateBlockReason({ ...base, gatewayOnline: false }), 'GATEWAY_OFFLINE')
  assert.equal(gateBlockReason({ ...base, everReceived: false }), 'NO_GATEWAY_MAP')
  assert.equal(gateBlockReason({ ...base, mapFresh: false }), 'RISK_MAP_STALE')
  assert.equal(gateBlockReason({ ...base, mode: 'PAUSE' }), 'GATEWAY_PAUSE')
  assert.equal(gateBlockReason({ ...base, incomplete: true }), 'RISK_MAP_INCOMPLETE')
  assert.equal(gateBlockReason({ ...base, decisionState: 'BLOCKED' }), 'GATEWAY_BLOCKED')
  assert.equal(gateBlockReason({ ...base, decisionState: 'UNKNOWN' }), 'GATEWAY_BLOCKED')
  assert.equal(gateBlockReason({ ...base, decisionState: 'CAUTION' }), '', 'CAUTION continues at the reduced speed')
})

test('an operator override moves exactly one hop and then the gate asks again', () => {
  const gate = createGate()
  gateIssueRequest(gate, { now: 0 })
  gateAcceptClearance(gate, normalizeClearance(clearance({ req_id: gate.reqId, grant: 'HOLD', state: 'BLOCKED', reason: 'ZONE_BLOCKED' })), 100)
  assert.equal(tick(gate, 200, 'GATEWAY_BLOCKED').moving, false)
  gateOverride(gate, 300)
  const overridden = tick(gate, 310, 'GATEWAY_BLOCKED')
  assert.equal(overridden.moving, true, 'the operator can move the robot one hop')
  assert.equal(overridden.reason, 'OPERATOR_OVERRIDE')
  assert.equal(gate.overrides, 1)
  gateConsume(gate, GRANT_DISTANCE_CELLS)
  const after = tick(gate, 400, 'GATEWAY_BLOCKED')
  assert.equal(after.moving, false, 'the override does not outlive its hop')
  assert.equal(after.reason, 'GATEWAY_BLOCKED')
})

test('a CAUTION grant carries the reduced speed scale through to motion', () => {
  const gate = createGate()
  gateIssueRequest(gate, { now: 0 })
  gateAcceptClearance(gate, normalizeClearance(clearance({
    req_id: gate.reqId, state: 'CAUTION', reason: 'CAUTIOUS_MARGIN', speed_scale: 0.45
  })), 100)
  assert.equal(tick(gate, 200).speedScale, 0.45)
})
