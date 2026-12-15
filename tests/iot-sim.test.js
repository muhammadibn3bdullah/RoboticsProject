import test from 'node:test'
import assert from 'node:assert/strict'
import { hazardHoldAnswered, riskMapEchoesRequest, riskMapIncomplete, riskMapSignature, simAckMatches, simulatedGripForTerrain, terrainLabel } from '../src/integration/contracts.js'

const zone = (over = {}) => ({
  id: 'zone_a', state: 'CAUTION', x: 12, y: 5, radius_cells: 2, severity: 20,
  ground_policy: 'PENALTY', drone_policy: 'PENALTY', reason: 'OBJECT_IN_NEAR_FIELD', ...over
})

test('a drifting sensor reading does not look like a new hazard', () => {
  const a = riskMapSignature('AUTO', [zone({ severity: 20 })])
  const b = riskMapSignature('AUTO', [zone({ severity: 23 })])
  const c = riskMapSignature('AUTO', [zone({ severity: 24 })])
  assert.equal(a, b)
  assert.equal(b, c)
})

test('a real hazard change still changes the signature', () => {
  const clear = riskMapSignature('AUTO', [zone({ state: 'CLEAR', ground_policy: 'CLEAR', severity: 0 })])
  const blocked = riskMapSignature('AUTO', [zone({ state: 'BLOCKED', ground_policy: 'BLOCK', severity: 95 })])
  const moved = riskMapSignature('AUTO', [zone({ x: 13 })])
  const paused = riskMapSignature('PAUSE', [zone()])
  assert.notEqual(clear, blocked)
  assert.notEqual(clear, moved)
  assert.notEqual(clear, paused)
})

test('simulated surface mapping is documented and total', () => {
  assert.equal(simulatedGripForTerrain('mud'), 10)
  assert.equal(simulatedGripForTerrain('rough'), 30)
  assert.equal(simulatedGripForTerrain(4), 10, 'the grid stores MUD as the multiplier 4')
  assert.equal(simulatedGripForTerrain(2), 30, 'the grid stores ROUGH as the multiplier 2')
  assert.equal(simulatedGripForTerrain('wall'), null)
  assert.equal(simulatedGripForTerrain(undefined), null)
  assert.equal(terrainLabel(4), 'MUD')
  assert.equal(terrainLabel(2), 'ROUGH')
})

test('a hold is released only by a fresh answer for the node we asked', () => {
  const pending = { zone: 'zone_a', sentAt: 1000 }
  const clearA = { id: 'zone_a', state: 'CLEAR' }
  const blockedA = { id: 'zone_a', state: 'BLOCKED' }
  const unknownA = { id: 'zone_a', state: 'UNKNOWN' }
  const clearB = { id: 'zone_b', state: 'CLEAR' }
  assert.equal(hazardHoldAnswered(pending, [blockedA], 2000), true)
  assert.equal(hazardHoldAnswered(pending, [clearA], 2000), true, 'same risk state still answers')
  assert.equal(hazardHoldAnswered(pending, [clearB], 2000), false, 'other node does not answer')
  assert.equal(hazardHoldAnswered(pending, [unknownA], 2000), false, 'UNKNOWN is not an answer')
  assert.equal(hazardHoldAnswered(pending, [clearA], 900), false, 'a map older than the request does not answer')
  assert.equal(hazardHoldAnswered(null, [clearA], 2000), false, 'no pending hold')
  assert.equal(hazardHoldAnswered(pending, [], 2000), false, 'empty map')
})

test('a fresh UNKNOWN zone still blocks planning', () => {
  assert.equal(riskMapIncomplete([{ id: 'zone_a', state: 'UNKNOWN' }]), true)
  assert.equal(riskMapIncomplete([{ id: 'zone_a', state: 'CLEAR' }, { id: 'zone_b', state: 'UNKNOWN' }]), true)
  assert.equal(riskMapIncomplete([{ id: 'zone_a', state: 'BLOCKED' }, { id: 'zone_b', state: 'CLEAR' }]), false, 'BLOCKED is real hazard data, not incomplete')
  assert.equal(riskMapIncomplete([]), false, 'an empty zone list is a valid all-clear map')
  assert.equal(riskMapIncomplete(undefined), true, 'no map at all is not usable')
})

test('an unrelated fresh update cannot be mistaken for an answer', () => {
  const pending = { zone: 'zone_a', sentAt: 5000 }
  assert.equal(hazardHoldAnswered(pending, [{ id: 'zone_b', state: 'BLOCKED' }], 9000), false)
})

test('a same-result acknowledgment still counts as the node answering', () => {
  const pending = { zone: 'zone_a', sentAt: 5000 }
  assert.equal(hazardHoldAnswered(pending, [{ id: 'zone_a', state: 'CLEAR' }], 6000), true)
})

test('a missing acknowledgment keeps the hold', () => {
  const pending = { zone: 'zone_a', sentAt: 5000 }
  assert.equal(hazardHoldAnswered(pending, [], 9000), false, 'no zones at all')
  assert.equal(hazardHoldAnswered(pending, [{ id: 'zone_a', state: 'UNKNOWN' }], 9000), false, 'still unknown')
  assert.equal(hazardHoldAnswered(pending, [{ id: 'zone_a', state: 'CLEAR' }], 4000), false, 'older than the request')
  assert.equal(hazardHoldAnswered(pending, [{ id: 'zone_a', state: 'CLEAR' }], null), false, 'no arrival time')
})

test('only the node that received this request can acknowledge it', () => {
  const pending = { zone: 'zone_b', reqId: 'sim-abc-1', sentAt: 1000 }
  const ack = (over = {}) => ({ schema: 'roboroute.sim_ack.v1', zone: 'zone_b', req_id: 'sim-abc-1', accepted: true, ...over })
  assert.equal(simAckMatches(pending, ack()), true)
  assert.equal(simAckMatches(pending, ack({ accepted: false })), true, 'a rejection is still a matched answer')
  assert.equal(simAckMatches(pending, ack({ zone: 'zone_a' })), false, 'wrong node')
  assert.equal(simAckMatches(pending, ack({ req_id: 'sim-abc-2' })), false, 'different request')
  assert.equal(simAckMatches(pending, ack({ schema: 'roboroute.sim_range.v1' })), false, 'wrong schema')
  assert.equal(simAckMatches(pending, ack({ accepted: 'yes' })), false, 'accepted must be a boolean')
  assert.equal(simAckMatches(pending, ack({ req_id: '' })), false, 'empty request id')
  assert.equal(simAckMatches(null, ack()), false, 'no pending hold')
  assert.equal(simAckMatches(pending, null), false, 'no payload')
})

test('only a map that carries our request id proves the reading reached the decision', () => {
  const zones = [
    { id: 'zone_a', state: 'BLOCKED', source_req_id: 'sim-abc-1' },
    { id: 'zone_b', state: 'CLEAR', source_req_id: '' }
  ]
  assert.equal(riskMapEchoesRequest(zones, 'zone_a', 'sim-abc-1'), true)
  assert.equal(riskMapEchoesRequest(zones, 'zone_a', 'sim-abc-2'), false, 'different request')
  assert.equal(riskMapEchoesRequest(zones, 'zone_b', 'sim-abc-1'), false, 'other zone did not use it')
  assert.equal(riskMapEchoesRequest([], 'zone_a', 'sim-abc-1'), false, 'no zones')
  assert.equal(riskMapEchoesRequest(zones, 'zone_a', ''), false, 'no request id')
  assert.equal(riskMapEchoesRequest(undefined, 'zone_a', 'sim-abc-1'), false, 'no map')
})
