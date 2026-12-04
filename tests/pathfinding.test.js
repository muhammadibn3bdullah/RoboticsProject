import test from 'node:test'
import assert from 'node:assert/strict'
import { findPath, findDronePath, inflateObstacles, smoothPath, smoothDronePath, smoothPathBSpline, optimizePathElasticBand, smoothDronePathBSpline, optimizeDronePathElasticBand } from '../src/pathfinding.js'
import { pidControlStep, chooseMpcControl } from '../src/control.js'
import { simulateSensorScan } from '../src/perception.js'
import { isGatewayRiskMapFresh, isPublishIntervalElapsed } from '../src/integration/contracts.js'

const base = {
  width: 8,
  height: 8,
  walls: new Set(),
  start: { x: 0, y: 0 },
  goal: { x: 7, y: 7 }
}

test('A* finds the optimal cardinal path on an empty grid', () => {
  const result = findPath(base)
  assert.equal(result.found, true)
  assert.equal(result.cost, 14)
  assert.equal(result.path.length, 15)
})

test('Dijkstra agrees with A* on uniform terrain', () => {
  const astar = findPath({ ...base, algorithm: 'astar' })
  const dijkstra = findPath({ ...base, algorithm: 'dijkstra' })
  assert.equal(astar.cost, dijkstra.cost)
})

test('weighted A* returns the optimal route when the weight is one', () => {
  const astar = findPath({ ...base, algorithm: 'astar' })
  const weighted = findPath({ ...base, algorithm: 'weighted', heuristicWeight: 1 })
  assert.equal(astar.cost, weighted.cost)
})

test('greedy best-first finds a valid path', () => {
  const result = findPath({ ...base, algorithm: 'greedy' })
  assert.equal(result.found, true)
  assert.deepEqual(result.path[0], base.start)
  assert.deepEqual(result.path.at(-1), base.goal)
})

test('search routes around an obstacle wall', () => {
  const walls = new Set(Array.from({ length: 7 }, (_, y) => `3,${y}`))
  const result = findPath({ ...base, start: { x: 0, y: 3 }, goal: { x: 7, y: 3 }, walls })
  assert.equal(result.found, true)
  assert.ok(result.path.every(point => !walls.has(`${point.x},${point.y}`)))
  assert.ok(result.cost > 7)
})

test('search reports no route when the goal is enclosed', () => {
  const walls = new Set(['6,7', '7,6', '6,6'])
  const result = findPath({ ...base, walls })
  assert.equal(result.found, false)
  assert.equal(result.path.length, 0)
  assert.equal(result.cost, Infinity)
})

test('diagonal movement uses octile cost', () => {
  const result = findPath({ ...base, diagonal: true })
  assert.equal(result.found, true)
  assert.ok(Math.abs(result.cost - 7 * Math.SQRT2) < 1e-9)
  assert.equal(result.path.length, 8)
})

test('diagonal movement cannot cut through obstacle corners', () => {
  const result = findPath({ width: 2, height: 2, walls: new Set(['1,0', '0,1']), start: { x: 0, y: 0 }, goal: { x: 1, y: 1 }, diagonal: true })
  assert.equal(result.found, false)
})

test('clearance inflates obstacles by the robot radius', () => {
  const inflated = inflateObstacles({ width: 5, height: 5, walls: new Set(['2,2']), radius: 1 })
  assert.deepEqual([...inflated].sort(), ['1,2', '2,1', '2,2', '2,3', '3,2'].sort())
})

test('clearance prevents routes that pass too close to a wall', () => {
  const walls = new Set(Array.from({ length: 8 }, (_, y) => `3,${y}`))
  const result = findPath({ ...base, walls, clearance: 1, start: { x: 0, y: 4 }, goal: { x: 7, y: 4 } })
  assert.equal(result.found, false)
})

test('terrain costs influence route selection', () => {
  const terrain = new Map(Array.from({ length: 6 }, (_, x) => [`${x},3`, 5]))
  const result = findPath({ width: 7, height: 7, walls: new Set(), terrain, start: { x: 0, y: 3 }, goal: { x: 6, y: 3 }, algorithm: 'astar' })
  assert.equal(result.found, true)
  assert.ok(result.cost < 30)
  assert.ok(result.path.some(point => point.y !== 3))
})

test('turn penalties are included in the optimized cost', () => {
  const withoutPenalty = findPath({ ...base, turnPenalty: 0 })
  const withPenalty = findPath({ ...base, turnPenalty: 2 })
  assert.equal(withPenalty.found, true)
  assert.ok(withPenalty.cost >= withoutPenalty.cost)
})

test('path smoothing preserves endpoints and avoids blocked cells', () => {
  const walls = new Set(['3,3', '3,4', '3,5'])
  const path = [{ x: 0, y: 4 }, { x: 1, y: 4 }, { x: 2, y: 4 }, { x: 2, y: 5 }, { x: 2, y: 6 }, { x: 3, y: 6 }, { x: 4, y: 6 }]
  const result = smoothPath(path, walls)
  assert.deepEqual(result[0], path[0])
  assert.deepEqual(result.at(-1), path.at(-1))
  assert.ok(result.every(point => !walls.has(`${point.x},${point.y}`)))
})

test('start equal to goal has zero path cost', () => {
  const result = findPath({ ...base, goal: { ...base.start } })
  assert.equal(result.found, true)
  assert.equal(result.cost, 0)
  assert.equal(result.path.length, 1)
})

test('invalid grid dimensions are rejected', () => {
  assert.throws(() => findPath({ ...base, width: 0 }), TypeError)
})

test('blocked endpoints produce no route', () => {
  const result = findPath({ ...base, walls: new Set(['0,0']) })
  assert.equal(result.found, false)
})

test('A* and Dijkstra agree across deterministic obstacle maps', () => {
  let seed = 73421
  const random = () => {
    seed = (seed * 48271) % 2147483647
    return seed / 2147483647
  }
  for (const diagonal of [false, true]) {
    for (let sample = 0; sample < 40; sample += 1) {
      const walls = new Set()
      for (let y = 0; y < 12; y += 1) {
        for (let x = 0; x < 12; x += 1) {
          if (random() < 0.24 && !(x === 0 && y === 0) && !(x === 11 && y === 11)) walls.add(`${x},${y}`)
        }
      }
      const input = { width: 12, height: 12, walls, start: { x: 0, y: 0 }, goal: { x: 11, y: 11 }, diagonal }
      const astar = findPath({ ...input, algorithm: 'astar' })
      const dijkstra = findPath({ ...input, algorithm: 'dijkstra' })
      assert.equal(astar.found, dijkstra.found)
      assert.equal(astar.cost, dijkstra.cost)
    }
  }
})


test('drone planner climbs above a low obstacle and returns to goal altitude', () => {
  const result = findDronePath({
    width: 7,
    height: 3,
    maxAltitude: 5,
    obstacles: new Map(Array.from({ length: 3 }, (_, y) => [`3,${y}`, 2])),
    start: { x: 0, y: 1 },
    goal: { x: 6, y: 1 },
    algorithm: 'astar'
  })
  assert.equal(result.found, true)
  assert.equal(result.path[0].z, 1)
  assert.equal(result.path.at(-1).z, 1)
  assert.ok(result.path.some(point => point.z >= 3))
  assert.ok(result.path.every(point => point.z > (new Map(Array.from({ length: 3 }, (_, y) => [`3,${y}`, 2])).get(`${point.x},${point.y}`) ?? 0)))
})

test('drone planner routes around a tall obstacle when vertical clearance is unavailable', () => {
  const obstacles = new Map(Array.from({ length: 3 }, (_, index) => [`3,${index + 1}`, 5]))
  const result = findDronePath({
    width: 7,
    height: 5,
    maxAltitude: 3,
    obstacles,
    start: { x: 0, y: 2 },
    goal: { x: 6, y: 2 }
  })
  assert.equal(result.found, true)
  assert.ok(result.path.every(point => point.x !== 3 || point.y === 0 || point.y === 4))
})

test('drone planner reports no flight corridor above a full-height barrier', () => {
  const obstacles = new Map(Array.from({ length: 5 }, (_, y) => [`3,${y}`, 5]))
  const result = findDronePath({
    width: 7,
    height: 5,
    maxAltitude: 5,
    obstacles,
    start: { x: 0, y: 2 },
    goal: { x: 6, y: 2 }
  })
  assert.equal(result.found, false)
  assert.equal(result.reason, 'no-safe-flight-corridor')
})

test('drone A* and Dijkstra agree on the same voxel map', () => {
  const input = {
    width: 8,
    height: 6,
    maxAltitude: 5,
    obstacles: new Map([['3,0', 2], ['3,1', 2], ['3,2', 2], ['3,3', 2], ['5,2', 3]]),
    start: { x: 0, y: 3 },
    goal: { x: 7, y: 3 },
    verticalPenalty: 0.25,
    turnPenalty: 0.1,
    energyWeight: 0.35,
    riskWeight: 1.1,
    windVector: { x: -1, y: 0 },
    windStrength: 0.7
  }
  const astar = findDronePath({ ...input, algorithm: 'astar' })
  const dijkstra = findDronePath({ ...input, algorithm: 'dijkstra' })
  assert.equal(astar.found, dijkstra.found)
  assert.equal(astar.cost, dijkstra.cost)
})

test('drone endpoint inside an obstacle column is rejected', () => {
  const result = findDronePath({
    width: 4,
    height: 4,
    obstacles: new Map([['1,1', 4]]),
    start: { x: 1, y: 1 },
    goal: { x: 3, y: 3 }
  })
  assert.equal(result.found, false)
  assert.equal(result.reason, 'endpoint-blocked')
})

test('drone diagonal motion cannot cut through occupied voxel corners', () => {
  const result = findDronePath({
    width: 2,
    height: 2,
    maxAltitude: 1,
    obstacles: new Map([['1,0', 1], ['0,1', 1]]),
    start: { x: 0, y: 0 },
    goal: { x: 1, y: 1 }
  })
  assert.equal(result.found, false)
})

test('drone obstacle clearance forces additional altitude', () => {
  const input = {
    width: 7,
    height: 3,
    maxAltitude: 6,
    obstacles: new Map(Array.from({ length: 3 }, (_, y) => [`3,${y}`, 2])),
    start: { x: 0, y: 1 },
    goal: { x: 6, y: 1 }
  }
  const withoutClearance = findDronePath(input)
  const withClearance = findDronePath({ ...input, obstacleClearance: 2 })
  assert.equal(withClearance.found, true)
  assert.ok(Math.max(...withClearance.path.map(point => point.z)) > Math.max(...withoutClearance.path.map(point => point.z)))
})


test('drone planner reports separate non-negative energy, wind, risk and vertical costs', () => {
  const result = findDronePath({
    width: 7,
    height: 5,
    maxAltitude: 5,
    obstacles: new Map([['3,1', 2], ['3,2', 2], ['3,3', 2]]),
    start: { x: 0, y: 2 },
    goal: { x: 6, y: 2 },
    windVector: { x: -1, y: 0 },
    windStrength: 1.5,
    energyWeight: 0.3,
    riskWeight: 1.2
  })
  assert.equal(result.found, true)
  assert.ok(result.energyCost > 0)
  assert.ok(result.windCost > 0)
  assert.ok(result.riskCost >= 0)
  assert.ok(result.verticalCost >= 0)
  assert.ok(result.cost >= result.distanceCost)
})

test('drone wind cost is zero in calm air and non-negative with a headwind', () => {
  const input = {
    width: 6,
    height: 5,
    maxAltitude: 4,
    obstacles: new Map(),
    start: { x: 0, y: 2 },
    goal: { x: 5, y: 2 },
    energyWeight: 0
  }
  const calm = findDronePath(input)
  const headwind = findDronePath({ ...input, windVector: { x: -1, y: 0 }, windStrength: 2 })
  assert.equal(calm.windCost, 0)
  assert.ok(headwind.windCost > 0)
  assert.ok(headwind.cost > calm.cost)
})

test('drone quadratic smoothing preserves endpoints and creates fractional flight samples', () => {
  const path = [{ x: 0, y: 0, z: 2 }, { x: 1, y: 0, z: 2 }, { x: 1, y: 1, z: 2 }, { x: 2, y: 1, z: 2 }]
  const smoothed = smoothDronePath(path, new Map(), { width: 4, height: 4, maxAltitude: 5 })
  assert.deepEqual(smoothed[0], path[0])
  assert.deepEqual(smoothed.at(-1), path.at(-1))
  assert.ok(smoothed.length > path.length)
  assert.ok(smoothed.some(point => !Number.isInteger(point.x) || !Number.isInteger(point.y) || !Number.isInteger(point.z)))
})

test('drone smoothing never returns samples that intersect obstacle columns', () => {
  const path = [{ x: 0, y: 1, z: 3 }, { x: 1, y: 1, z: 3 }, { x: 1, y: 2, z: 3 }, { x: 2, y: 2, z: 3 }]
  const obstacles = new Map([['1,1', 2], ['1,2', 2]])
  const smoothed = smoothDronePath(path, obstacles, { width: 4, height: 4, maxAltitude: 5 })
  assert.ok(smoothed.every(point => {
    const obstacleHeight = obstacles.get(`${Math.round(point.x)},${Math.round(point.y)}`)
    return obstacleHeight === undefined || point.z > obstacleHeight
  }))
})


test('ground B-spline smoothing preserves endpoints and rejects collision samples', () => {
  const path = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }]
  const smooth = smoothPathBSpline(path, new Set(), { width: 4, height: 3 })
  assert.deepEqual(smooth[0], path[0])
  assert.deepEqual(smooth.at(-1), path.at(-1))
  assert.ok(smooth.length > path.length)
  const blocked = new Set(['1,0'])
  const rejected = smoothPathBSpline(path, blocked, { width: 4, height: 3 })
  assert.deepEqual(rejected, path)
})

test('ground elastic band preserves endpoints and stays collision-free', () => {
  const path = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 1 }, { x: 3, y: 1 }]
  const blocked = new Set(['2,2'])
  const optimized = optimizePathElasticBand(path, blocked, { width: 5, height: 4 })
  assert.deepEqual(optimized[0], path[0])
  assert.deepEqual(optimized.at(-1), path.at(-1))
  assert.ok(optimized.every(point => !blocked.has(`${Math.round(point.x)},${Math.round(point.y)}`)))
})

test('drone B-spline smoothing preserves endpoints and checks flight clearance', () => {
  const path = [{ x: 0, y: 0, z: 3 }, { x: 1, y: 0, z: 3 }, { x: 1, y: 1, z: 3 }, { x: 2, y: 1, z: 3 }, { x: 3, y: 1, z: 3 }]
  const smooth = smoothDronePathBSpline(path, new Map(), { width: 4, height: 3, maxAltitude: 5 })
  assert.deepEqual(smooth[0], path[0])
  assert.deepEqual(smooth.at(-1), path.at(-1))
  assert.ok(smooth.length > path.length)
  const obstacles = new Map([['1,0', 4]])
  const rejected = smoothDronePathBSpline(path, obstacles, { width: 4, height: 3, maxAltitude: 5 })
  assert.deepEqual(rejected, path)
})

test('drone elastic band maintains a collision-free path within flight bounds', () => {
  const path = [{ x: 0, y: 0, z: 3 }, { x: 1, y: 0, z: 3 }, { x: 1, y: 1, z: 3 }, { x: 2, y: 1, z: 3 }, { x: 3, y: 1, z: 3 }]
  const obstacles = new Map([['2,2', 2]])
  const optimized = optimizeDronePathElasticBand(path, obstacles, { width: 4, height: 4, maxAltitude: 5 })
  assert.deepEqual(optimized[0], path[0])
  assert.deepEqual(optimized.at(-1), path.at(-1))
  assert.ok(optimized.every(point => point.x >= 0 && point.x < 4 && point.y >= 0 && point.y < 4 && point.z >= 1 && point.z <= 5))
})

test('PID controller turns toward the target and clamps integral state', () => {
  const result = pidControlStep({ targetHeading: Math.PI / 2, heading: 0, dt: 0.02 })
  assert.ok(result.angularVelocity > 0)
  assert.ok(result.angularVelocity <= 2.4)
  assert.ok(Number.isFinite(result.memory.integral))
})

test('MPC-lite selects a finite receding-horizon control command', () => {
  const result = chooseMpcControl({
    position: { x: 0, y: 0 },
    heading: 0,
    target: { x: 3, y: 1 },
    nextTarget: { x: 4, y: 1 },
    obstacles: new Set(['1,0']),
    horizon: 5
  })
  assert.ok(result.linearVelocity > 0)
  assert.ok(Number.isFinite(result.angularVelocity))
  assert.ok(Number.isFinite(result.predictedCost))
})


test('synthetic LiDAR produces a bounded 270-degree ray fan and first returns', () => {
  const scan = simulateSensorScan({
    width: 10,
    height: 6,
    obstacles: new Map([['4,2', 3], ['6,2', 2]]),
    origin: { x: 2.5, y: 2.5, z: 1 },
    heading: 0,
    range: 7,
    sensorModel: 'lidar',
    rayCount: 80
  })
  assert.equal(scan.rays.length, 80)
  assert.ok(scan.points.length > 0)
  assert.ok(scan.points.every(point => point.distance <= 7 && Number.isFinite(point.x) && Number.isFinite(point.y)))
})

test('synthetic RGB-D mode creates vertical depth samples from obstacle height', () => {
  const scan = simulateSensorScan({
    width: 8,
    height: 6,
    obstacles: new Map([['4,2', 3]]),
    origin: { x: 2.5, y: 2.5, z: 1 },
    heading: 0,
    range: 5,
    sensorModel: 'rgbd',
    rayCount: 100
  })
  assert.ok(scan.points.length > 0)
  assert.ok(scan.points.some(point => point.z > 1))
  assert.ok(scan.points.every(point => point.z <= 3))
})

test('drone horizontal LiDAR does not return obstacles below its sensor altitude', () => {
  const obstacles = new Map([['4,2', 2]])
  const low = simulateSensorScan({ width: 8, height: 6, obstacles, origin: { x: 2.5, y: 2.5, z: 1 }, heading: 0, range: 5, sensorModel: 'lidar', vehicle: 'drone' })
  const high = simulateSensorScan({ width: 8, height: 6, obstacles, origin: { x: 2.5, y: 2.5, z: 4 }, heading: 0, range: 5, sensorModel: 'lidar', vehicle: 'drone' })
  assert.ok(low.points.length > 0)
  assert.equal(high.points.length, 0)
})


test('ground planner applies the selected B-spline post-processor', () => {
  const result = findPath({
    width: 8,
    height: 6,
    walls: new Set(),
    start: { x: 0, y: 0 },
    goal: { x: 7, y: 4 },
    diagonal: true,
    useSmoothing: true,
    smoothingMethod: 'bspline'
  })
  assert.equal(result.found, true)
  assert.ok(result.smoothedPath.length > result.path.length)
  assert.deepEqual(result.smoothedPath[0], result.path[0])
  assert.deepEqual(result.smoothedPath.at(-1), result.path.at(-1))
})

test('drone planner applies the selected elastic-band post-processor', () => {
  const result = findDronePath({
    width: 7,
    height: 6,
    maxAltitude: 5,
    obstacles: new Map(),
    start: { x: 0, y: 2 },
    goal: { x: 6, y: 2 },
    smoothingMethod: 'elastic-band'
  })
  assert.equal(result.found, true)
  assert.deepEqual(result.smoothedPath[0], result.path[0])
  assert.deepEqual(result.smoothedPath.at(-1), result.path.at(-1))
})

import { normalizeRiskMap, buildRiskNavigationLayers, buildMetricMission, validateOperatorCommand } from '../src/integration/contracts.js'

test('ground A* respects IoT hard-blocked zones', () => {
  const result = findPath({
    width: 7, height: 5, walls: new Set(), terrain: new Map(),
    riskCosts: new Map(),
    start: { x: 0, y: 2 }, goal: { x: 6, y: 2 }, diagonal: false
  })
  assert.equal(result.found, true)
  const hardMap = new Set(['3,1', '3,2', '3,3'])
  const blocked = findPath({
    width: 7, height: 5, walls: hardMap, terrain: new Map(),
    start: { x: 0, y: 2 }, goal: { x: 6, y: 2 }, diagonal: false
  })
  assert.equal(blocked.found, true)
  assert.ok(blocked.path.every(point => !hardMap.has(`${point.x},${point.y}`)))
})

test('ground A* accounts for non-negative IoT risk costs', () => {
  const riskCosts = new Map(Array.from({ length: 5 }, (_, x) => [`${x},2`, 8]))
  const result = findPath({
    width: 7, height: 5, walls: new Set(), terrain: new Map(), riskCosts,
    start: { x: 0, y: 2 }, goal: { x: 6, y: 2 }, diagonal: false
  })
  assert.equal(result.found, true)
  assert.ok(result.path.some(point => point.y !== 2))
})

test('drone planner prices low-altitude IoT hazards and can route above them', () => {
  const result = findDronePath({
    width: 7, height: 1, maxAltitude: 4, obstacles: new Map(),
    start: { x: 0, y: 0, z: 1 }, goal: { x: 6, y: 0, z: 1 },
    energyWeight: 0, riskWeight: 0, verticalPenalty: 0.05,
    externalRiskZones: [{ x: 3, y: 0, radius: 1.1, minAltitude: 1, maxAltitude: 2, severity: 100 }]
  })
  assert.equal(result.found, true)
  assert.ok(result.path.some(point => point.z > 2))
})

test('RoboRoute risk maps are validated and converted into navigation layers', () => {
  const normalized = normalizeRiskMap({
    schema: 'roboroute.riskmap.v1', type: 'risk_map', seq: 3, mode: 'AUTO',
    zones: [{ id: 'zone_a', x: 3, y: 2, radius_cells: 1, state: 'BLOCKED', severity: 100,
      ground_policy: 'BLOCK', drone_policy: 'BLOCK', ground_cost: 0,
      min_altitude_level: 1, max_altitude_level: 3, reason: 'PERSON_PRESENT' }]
  }, 8, 6)
  const layers = buildRiskNavigationLayers(normalized.zones, 8, 6)
  assert.ok(layers.groundBlocked.has('3,2'))
  assert.equal(layers.droneObstacles.get('3,2'), 3)
  assert.throws(() => normalizeRiskMap({ schema: 'roboroute.riskmap.v1', type: 'risk_map', seq: 4, zones: [{ id: 'x', x: 80, y: 1 }] }, 8, 6))
})

test('RoboRoute blocked or unknown state overrides contradictory clear policies', () => {
  const normalized = normalizeRiskMap({
    schema: 'roboroute.riskmap.v1', type: 'risk_map', seq: 1, mode: 'AUTO',
    zones: [{ id: 'zone_a', x: 2, y: 1, radius_cells: 1, state: 'UNKNOWN', severity: 100,
      ground_policy: 'CLEAR', drone_policy: 'CLEAR', ground_cost: 0,
      min_altitude_level: 1, max_altitude_level: 2 }]
  }, 6, 4)
  const layers = buildRiskNavigationLayers(normalized.zones, 6, 4)
  assert.ok(layers.groundBlocked.has('2,1'))
  assert.ok(layers.droneObstacles.has('2,1'))
})

test('RoboRoute PAUSE mode blocks the full ground and drone grid', () => {
  const layers = buildRiskNavigationLayers([], 4, 3, 'PAUSE')
  assert.equal(layers.paused, true)
  assert.equal(layers.groundBlocked.size, 12)
  assert.equal(layers.droneObstacles.size, 12)
  assert.ok([...layers.droneObstacles.values()].every(height => height === 64))
})

test('RoboRoute caution zones produce ground penalties and altitude-banded drone risks', () => {
  const normalized = normalizeRiskMap({
    schema: 'roboroute.riskmap.v1', type: 'risk_map', seq: 4, mode: 'CAUTIOUS',
    zones: [{ id: 'zone_b', x: 2, y: 2, radius_cells: 2, state: 'CAUTION', severity: 70,
      ground_policy: 'PENALTY', drone_policy: 'PENALTY', ground_cost: 8,
      min_altitude_level: 1, max_altitude_level: 2, reason: 'LOW_TRACTION' }]
  }, 8, 6)
  const layers = buildRiskNavigationLayers(normalized.zones, 8, 6)
  assert.ok(layers.groundRisk.get('2,2') > 0)
  assert.deepEqual(layers.droneRiskZones[0], { x: 2, y: 2, radius: 2, minAltitude: 1, maxAltitude: 2, severity: 70 })
})

test('metric missions use ENU consistently and convert drone altitude from a configurable origin', () => {
  const mission = buildMetricMission({
    path: [{ x: 1, y: 1, z: 1 }, { x: 2, y: 1, z: 2 }], vehicle: 'drone',
    resolution: 0.5, altitudeScale: 0.5, originX: 10, originY: 20,
    originAltitude: 1.5, gridWidth: 8, gridHeight: 6
  })
  assert.equal(mission.coordinate_frame, 'ENU')
  assert.equal(mission.waypoints[0].east_m, 10.5)
  assert.equal(mission.waypoints[0].north_m, 22)
  assert.equal(mission.waypoints[0].altitude_m, 2)
})

test('browser-to-gateway commands are allow-listed and range checked', () => {
  assert.doesNotThrow(() => validateOperatorCommand({ command: 'set_mode', value: 'CAUTIOUS' }))
  assert.throws(() => validateOperatorCommand({ command: 'delete_all', value: true }))
  assert.throws(() => validateOperatorCommand({ command: 'set_grip_threshold', value: 999 }))
})


test('Gateway risk map freshness requires an actual recent timestamp', () => {
  assert.equal(isGatewayRiskMapFresh(1000, 5000, 5000), true)
  assert.equal(isGatewayRiskMapFresh(1000, 6001, 5000), false)
  assert.equal(isGatewayRiskMapFresh(0, 1000, 5000), false)
  assert.equal(isGatewayRiskMapFresh(2000, 1000, 5000), false)
})

test('mission MQTT publishing enforces the one-message-per-second limit', () => {
  assert.equal(isPublishIntervalElapsed(0, 10000, 1100), true)
  assert.equal(isPublishIntervalElapsed(10000, 11099, 1100), false)
  assert.equal(isPublishIntervalElapsed(10000, 11100, 1100), true)
})
