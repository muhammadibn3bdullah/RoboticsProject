import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildMetricMission,
  buildRiskNavigationLayers,
  explainPlanFailure,
  isGatewayRiskMapFresh,
  isPublishIntervalElapsed,
  normalizeRiskMap,
  riskLayerReport,
  validateOperatorCommand,
  validateTopicPrefix
} from '../src/integration/contracts.js'
import { MqttWebSocketClient, mqttInternals } from '../src/integration/mqtt_ws.js'

const WIDTH = 28
const HEIGHT = 18

function zone(overrides = {}) {
  return {
    id: 'zone_a',
    label: 'People and obstacle watch',
    x: 12,
    y: 5,
    radius_cells: 2,
    state: 'BLOCKED',
    severity: 100,
    ground_policy: 'BLOCK',
    drone_policy: 'BLOCK',
    ground_cost: 0,
    min_altitude_level: 1,
    max_altitude_level: 4,
    reason: 'PERSON_PRESENT',
    ...overrides
  }
}

function riskMap(overrides = {}) {
  return { schema: 'roboroute.riskmap.v1', type: 'risk_map', seq: 7, mode: 'AUTO', session_id: 'sess-1', zones: [zone()], ...overrides }
}

test('risk map: accepts a well formed gateway payload', () => {
  const normalized = normalizeRiskMap(riskMap(), WIDTH, HEIGHT)
  assert.equal(normalized.seq, 7)
  assert.equal(normalized.mode, 'AUTO')
  assert.equal(normalized.sessionId, 'sess-1')
  assert.equal(normalized.zones.length, 1)
  assert.equal(normalized.zones[0].state, 'BLOCKED')
})

test('risk map: rejects a foreign schema, a bad sequence and an invalid mode', () => {
  assert.throws(() => normalizeRiskMap(riskMap({ schema: 'other.v1' }), WIDTH, HEIGHT), /schema/)
  assert.throws(() => normalizeRiskMap(riskMap({ seq: -1 }), WIDTH, HEIGHT), /sequence/)
  assert.throws(() => normalizeRiskMap(riskMap({ seq: 7.5 }), WIDTH, HEIGHT), /sequence/)
  assert.throws(() => normalizeRiskMap(riskMap({ mode: 'TURBO' }), WIDTH, HEIGHT), /mode/)
})

test('risk map: rejects zones outside the grid, oversized lists and bad ids', () => {
  assert.throws(() => normalizeRiskMap(riskMap({ zones: [zone({ x: WIDTH })] }), WIDTH, HEIGHT), /outside/)
  assert.throws(() => normalizeRiskMap(riskMap({ zones: [zone({ id: 'zone a!' })] }), WIDTH, HEIGHT), /zone id/)
  const many = Array.from({ length: 33 }, (_, index) => zone({ id: `z${index}` }))
  assert.throws(() => normalizeRiskMap(riskMap({ zones: many }), WIDTH, HEIGHT), /too large/)
  assert.throws(() => normalizeRiskMap(riskMap({ zones: [zone({ radius_cells: 9 })] }), WIDTH, HEIGHT), /radius/)
  assert.throws(() => normalizeRiskMap(riskMap({ zones: [zone({ min_altitude_level: 4, max_altitude_level: 2 })] }), WIDTH, HEIGHT), /altitude/)
})

test('risk map: a CLEAR policy cannot override a blocked or unknown sensor state', () => {
  const blocked = normalizeRiskMap(riskMap({ zones: [zone({ state: 'BLOCKED', ground_policy: 'CLEAR', drone_policy: 'CLEAR' })] }), WIDTH, HEIGHT)
  assert.equal(blocked.zones[0].ground_policy, 'BLOCK')
  assert.equal(blocked.zones[0].drone_policy, 'BLOCK')
  const unknown = normalizeRiskMap(riskMap({ zones: [zone({ state: 'UNKNOWN', ground_policy: 'PENALTY', drone_policy: 'PENALTY' })] }), WIDTH, HEIGHT)
  assert.equal(unknown.zones[0].ground_policy, 'BLOCK')
  assert.equal(unknown.zones[0].drone_policy, 'BLOCK')
})

test('navigation layers: a blocked zone occupies the ground cells inside its radius', () => {
  const normalized = normalizeRiskMap(riskMap(), WIDTH, HEIGHT)
  const layers = buildRiskNavigationLayers(normalized.zones, WIDTH, HEIGHT, normalized.mode)
  assert.equal(layers.paused, false)
  assert.ok(layers.groundBlocked.has('12,5'))
  assert.ok(layers.groundBlocked.has('14,5'))
  assert.ok(!layers.groundBlocked.has('15,5'))
  assert.ok(layers.groundBlocked.size > 0)
  assert.equal(layers.droneObstacles.get('12,5'), 4)
})

test('navigation layers: a penalty zone costs ground cells without blocking them', () => {
  const normalized = normalizeRiskMap(riskMap({ zones: [zone({ state: 'CAUTION', ground_policy: 'PENALTY', drone_policy: 'PENALTY', ground_cost: 8, max_altitude_level: 2 })] }), WIDTH, HEIGHT)
  const layers = buildRiskNavigationLayers(normalized.zones, WIDTH, HEIGHT, 'AUTO')
  assert.equal(layers.groundBlocked.size, 0)
  assert.ok(layers.groundRisk.get('12,5') > 0)
  assert.equal(layers.droneRiskZones.length, 1)
  assert.equal(layers.droneRiskZones[0].maxAltitude, 2)
})

test('navigation layers: gateway PAUSE blocks every ground cell', () => {
  const layers = buildRiskNavigationLayers([], WIDTH, HEIGHT, 'PAUSE')
  assert.equal(layers.paused, true)
  assert.equal(layers.groundBlocked.size, WIDTH * HEIGHT)
})

test('freshness and rate limit boundaries', () => {
  assert.equal(isGatewayRiskMapFresh(1000, 6000, 5000), true)
  assert.equal(isGatewayRiskMapFresh(1000, 6001, 5000), false)
  assert.equal(isGatewayRiskMapFresh(0, 1000, 5000), false)
  assert.equal(isPublishIntervalElapsed(0, 1100, 1100), true)
  assert.equal(isPublishIntervalElapsed(0, 1099, 1100), false)
})

test('topic prefix validation strips slashes and rejects wildcards', () => {
  assert.equal(validateTopicPrefix('/cs412/roboroute_sentinel/team/'), 'cs412/roboroute_sentinel/team')
  assert.throws(() => validateTopicPrefix(''), /Topic prefix/)
  assert.throws(() => validateTopicPrefix('team/#'), /Topic prefix/)
  assert.throws(() => validateTopicPrefix('team/+'), /Topic prefix/)
  assert.throws(() => validateTopicPrefix('team a'), /Topic prefix/)
  assert.throws(() => validateTopicPrefix('a//b'), /Topic prefix/)
})

test('metric mission: converts grid cells to a local ENU frame', () => {
  const mission = buildMetricMission({
    path: [{ x: 0, y: 17, z: 1 }, { x: 4, y: 13, z: 2 }],
    vehicle: 'ground',
    resolution: 0.5,
    altitudeScale: 0.5,
    originX: 10,
    originY: 20,
    originAltitude: 1,
    gridWidth: WIDTH,
    gridHeight: HEIGHT
  })
  assert.equal(mission.schema, 'pathfinder.mission.v1')
  assert.equal(mission.coordinate_frame, 'ENU')
  assert.equal(mission.waypoints.length, 2)
  assert.equal(mission.waypoints[0].east_m, 10)
  assert.equal(mission.waypoints[0].north_m, 20)
  assert.equal(mission.waypoints[0].altitude_m, 0)
  assert.equal(mission.waypoints[1].east_m, 12)
  assert.equal(mission.waypoints[1].north_m, 22)
  assert.equal(mission.waypoints[1].altitude_m, 0)
})

test('metric mission: rejects a short route, bad calibration and off-grid waypoints', () => {
  const base = { path: [{ x: 0, y: 0 }, { x: 1, y: 1 }], vehicle: 'drone', gridWidth: WIDTH, gridHeight: HEIGHT }
  assert.throws(() => buildMetricMission({ ...base, path: [{ x: 0, y: 0 }] }), /waypoints/)
  assert.throws(() => buildMetricMission({ ...base, resolution: 0 }), /calibration/)
  assert.throws(() => buildMetricMission({ ...base, vehicle: 'boat' }), /vehicle/)
  assert.throws(() => buildMetricMission({ ...base, path: [{ x: 0, y: 0 }, { x: WIDTH, y: 1 }] }), /outside/)
})

test('operator commands: allow-list, ranges and size cap', () => {
  assert.equal(validateOperatorCommand({ command: 'set_mode', value: 'CAUTIOUS' }), '{"command":"set_mode","value":"CAUTIOUS"}')
  assert.equal(validateOperatorCommand({ command: 'set_distance_threshold', value: 120 }), '{"command":"set_distance_threshold","value":120}')
  assert.throws(() => validateOperatorCommand({ command: 'reboot' }), /allow-listed/)
  assert.throws(() => validateOperatorCommand({ command: 'set_mode', value: 'TURBO' }), /Mode/)
  assert.throws(() => validateOperatorCommand({ command: 'set_distance_threshold', value: 5 }), /20/)
  assert.throws(() => validateOperatorCommand({ command: 'set_grip_threshold', value: 95 }), /10/)
  assert.throws(() => validateOperatorCommand([1, 2]), /object/)
  assert.throws(() => validateOperatorCommand({ command: 'set_mode', value: 'AUTO', pad: 'x'.repeat(300) }), /too large/)
})

test('MQTT encoding: remaining length matches the MQTT 3.1.1 variable length format', () => {
  assert.deepEqual([...mqttInternals.encodeRemainingLength(0)], [0])
  assert.deepEqual([...mqttInternals.encodeRemainingLength(127)], [127])
  assert.deepEqual([...mqttInternals.encodeRemainingLength(128)], [0x80, 0x01])
  assert.deepEqual([...mqttInternals.encodeRemainingLength(16383)], [0xff, 0x7f])
  assert.deepEqual([...mqttInternals.encodeRemainingLength(16384)], [0x80, 0x80, 0x01])
  assert.deepEqual([...mqttInternals.encodeRemainingLength(268435455)], [0xff, 0xff, 0xff, 0x7f])
  assert.throws(() => mqttInternals.encodeRemainingLength(268435456), /limit/)
  assert.throws(() => mqttInternals.encodeRemainingLength(-1), /limit/)
})

test('MQTT encoding: remaining length decodes back to the same value', () => {
  for (const value of [0, 1, 127, 128, 300, 16383, 16384, 2097151, 268435455]) {
    const encoded = mqttInternals.encodeRemainingLength(value)
    const decoded = mqttInternals.decodeRemainingLength(Uint8Array.of(0x30, ...encoded))
    assert.equal(decoded.value, value)
    assert.equal(decoded.nextOffset, encoded.length + 1)
  }
})

test('MQTT encoding: UTF-8 fields carry a two byte length prefix', () => {
  const encoded = mqttInternals.encodeUtf8('cs412/roboroute')
  assert.equal((encoded[0] << 8) | encoded[1], 15)
  assert.equal(new TextDecoder().decode(encoded.slice(2)), 'cs412/roboroute')
  assert.throws(() => mqttInternals.encodeUtf8('x'.repeat(65536)), /too long/)
})

function utf8(value) {
  const body = new TextEncoder().encode(value)
  return Uint8Array.of((body.length >> 8) & 0xff, body.length & 0xff, ...body)
}

function publishPacket(topic, payload, qos = 0) {
  const topicField = utf8(topic)
  const payloadField = new TextEncoder().encode(payload)
  const packetId = qos > 0 ? Uint8Array.of(0x00, 0x2a) : new Uint8Array(0)
  const body = Uint8Array.of(...topicField, ...packetId, ...payloadField)
  const remaining = mqttInternals.encodeRemainingLength(body.length)
  return Uint8Array.of(0x30 | (qos << 1), ...remaining, ...body)
}

class FakeSocket {
  static OPEN = 1
  static CLOSED = 3
  static instances = []

  constructor(url, protocol) {
    this.url = url
    this.protocol = protocol
    this.readyState = 0
    this.binaryType = 'blob'
    this.sent = []
    FakeSocket.instances.push(this)
  }

  send(data) {
    this.sent.push(Uint8Array.from(data))
  }

  close() {
    this.readyState = FakeSocket.CLOSED
    this.onclose?.({ reason: 'closed by test' })
  }

  open() {
    this.readyState = FakeSocket.OPEN
    this.onopen?.()
  }

  deliver(bytes) {
    const copy = Uint8Array.from(bytes)
    this.onmessage?.({ data: copy.buffer })
  }
}

function installFakeSocket() {
  FakeSocket.instances = []
  globalThis.WebSocket = FakeSocket
}

test('MQTT client: connect resolves on CONNACK, publishes and receives QoS 0 and QoS 1', async () => {
  installFakeSocket()
  const received = []
  const states = []
  const client = new MqttWebSocketClient({
    url: 'wss://broker.example/mqtt',
    clientId: 'pf-test',
    onState: kind => states.push(kind),
    onMessage: (topic, payload) => received.push([topic, payload])
  })
  const connecting = client.connect()
  const socket = FakeSocket.instances[0]
  assert.equal(socket.url, 'wss://broker.example/mqtt')
  assert.equal(socket.protocol, 'mqtt')
  socket.open()
  const connectPacket = socket.sent[0]
  assert.equal(connectPacket[0], 0x10)
  assert.equal(new TextDecoder().decode(connectPacket.slice(connectPacket.length - 7)), 'pf-test')
  socket.deliver(Uint8Array.of(0x20, 0x02, 0x00, 0x00))
  await connecting
  assert.equal(client.connected, true)
  assert.ok(states.includes('connected'))

  client.subscribe('cs412/team/gateway/risk_map')
  const subscribePacket = socket.sent.at(-1)
  assert.equal(subscribePacket[0], 0x82)
  assert.ok(new TextDecoder().decode(subscribePacket).includes('cs412/team/gateway/risk_map'))

  client.publish('cs412/team/browser/command', '{"command":"set_mode","value":"PAUSE"}')
  const publishPacketSent = socket.sent.at(-1)
  assert.equal(publishPacketSent[0], 0x30)
  assert.ok(new TextDecoder().decode(publishPacketSent).includes('browser/command'))

  socket.deliver(publishPacket('cs412/team/gateway/risk_map', '{"seq":1}', 0))
  socket.deliver(publishPacket('cs412/team/gateway/decision', '{"seq":1}', 1))
  assert.deepEqual(received, [
    ['cs412/team/gateway/risk_map', '{"seq":1}'],
    ['cs412/team/gateway/decision', '{"seq":1}']
  ])
  client.disconnect()
  assert.equal(client.connected, false)
})

test('MQTT client: a rejected CONNACK fails the connect promise', async () => {
  installFakeSocket()
  const client = new MqttWebSocketClient({ url: 'wss://broker.example/mqtt', clientId: 'pf-test' })
  const connecting = client.connect()
  const socket = FakeSocket.instances[0]
  socket.open()
  socket.deliver(Uint8Array.of(0x20, 0x02, 0x00, 0x05))
  await assert.rejects(connecting, /rejected connection/)
  assert.equal(client.connected, false)
})

test('MQTT client: subscribe and publish refuse to run before CONNACK', () => {
  installFakeSocket()
  const client = new MqttWebSocketClient({ url: 'wss://broker.example/mqtt', clientId: 'pf-test' })
  assert.throws(() => client.subscribe('a/b'), /Connect to MQTT/)
  assert.throws(() => client.publish('a/b', 'x'), /Connect to MQTT/)
})

test('MQTT client: packets split across frames are reassembled', async () => {
  installFakeSocket()
  const received = []
  const client = new MqttWebSocketClient({
    url: 'wss://broker.example/mqtt',
    clientId: 'pf-test',
    onMessage: (topic, payload) => received.push([topic, payload])
  })
  const connecting = client.connect()
  const socket = FakeSocket.instances[0]
  socket.open()
  socket.deliver(Uint8Array.of(0x20, 0x02, 0x00, 0x00))
  await connecting
  const packet = publishPacket('cs412/team/gateway/status', '{"online":true}')
  socket.deliver(packet.slice(0, 5))
  assert.equal(received.length, 0)
  socket.deliver(packet.slice(5))
  assert.deepEqual(received, [['cs412/team/gateway/status', '{"online":true}']])
  client.disconnect()
})

// An empty risk layer must not block anything: the default world plans normally with no
// gateway connected, which is what a cold page load looks like.
test('plan failure: an empty risk layer blocks nothing and reports no zones', () => {
  const report = riskLayerReport([], WIDTH, HEIGHT, { x: 2, y: 9 }, { x: 25, y: 9 }, 'AUTO')
  assert.equal(report.paused, false)
  assert.equal(report.blockedCells, 0)
  assert.equal(report.startBlocked, false)
  assert.equal(report.goalBlocked, false)
  const failure = explainPlanFailure({ reason: 'no-route', zones: [], width: WIDTH, height: HEIGHT, start: { x: 2, y: 9 }, goal: { x: 25, y: 9 } })
  assert.equal(failure.code, 'no-route')
  assert.match(failure.title, /NO ROUTE/)
  assert.match(failure.detail, /wall|clearance/)
})

test('plan failure: a stale map is named, with the way out', () => {
  const zones = normalizeRiskMap(riskMap(), WIDTH, HEIGHT).zones
  const failure = explainPlanFailure({ zones, width: WIDTH, height: HEIGHT, start: { x: 2, y: 9 }, goal: { x: 25, y: 9 }, stale: true, prefix: 'z1337' })
  assert.equal(failure.code, 'risk-map-stale')
  assert.match(failure.title, /STALE/)
  assert.match(failure.detail, /release the risk layer/i)
  assert.match(failure.detail, /z1337/)
})

test('plan failure: an UNKNOWN zone names the beacon that has not reported', () => {
  const zones = normalizeRiskMap(riskMap({ zones: [zone({ id: 'zone_b', state: 'UNKNOWN' })] }), WIDTH, HEIGHT).zones
  const failure = explainPlanFailure({ zones, width: WIDTH, height: HEIGHT, start: { x: 2, y: 9 }, goal: { x: 25, y: 9 }, incomplete: true })
  assert.equal(failure.code, 'risk-map-incomplete')
  assert.match(failure.detail, /zone_b/)
})

test('plan failure: a blocked zone on the corridor is named with its cell count', () => {
  const zones = normalizeRiskMap(riskMap(), WIDTH, HEIGHT).zones
  const report = riskLayerReport(zones, WIDTH, HEIGHT, { x: 2, y: 9 }, { x: 25, y: 9 }, 'AUTO')
  assert.ok(report.blockedCells > 0)
  assert.deepEqual(report.blockedZoneIds, ['zone_a'])
  const failure = explainPlanFailure({ reason: 'no-route', zones, width: WIDTH, height: HEIGHT, start: { x: 2, y: 9 }, goal: { x: 25, y: 9 } })
  assert.equal(failure.code, 'risk-zones-block-route')
  assert.match(failure.detail, /zone_a/)
})

test('plan failure: a start inside a blocked zone says so instead of blaming the planner', () => {
  const zones = normalizeRiskMap(riskMap({ zones: [zone({ x: 2, y: 9, radius_cells: 2 })] }), WIDTH, HEIGHT).zones
  const report = riskLayerReport(zones, WIDTH, HEIGHT, { x: 2, y: 9 }, { x: 25, y: 9 }, 'AUTO')
  assert.equal(report.startBlocked, true)
  assert.deepEqual(report.startZoneIds, ['zone_a'])
  const failure = explainPlanFailure({ reason: 'endpoint-blocked', zones, width: WIDTH, height: HEIGHT, start: { x: 2, y: 9 }, goal: { x: 25, y: 9 } })
  assert.equal(failure.code, 'endpoint-in-risk-zone')
  assert.match(failure.title, /START IS INSIDE/)
})

test('plan failure: gateway PAUSE outranks every other reason', () => {
  const failure = explainPlanFailure({ reason: 'no-route', zones: [], width: WIDTH, height: HEIGHT, start: { x: 2, y: 9 }, goal: { x: 25, y: 9 }, paused: true })
  assert.equal(failure.code, 'gateway-pause')
  assert.match(failure.title, /PAUSE/)
})
