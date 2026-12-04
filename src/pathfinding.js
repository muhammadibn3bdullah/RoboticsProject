const DIRECTIONS = [
  { dx: 1, dy: 0, angle: 0 },
  { dx: 1, dy: 1, angle: Math.PI / 4 },
  { dx: 0, dy: 1, angle: Math.PI / 2 },
  { dx: -1, dy: 1, angle: 3 * Math.PI / 4 },
  { dx: -1, dy: 0, angle: Math.PI },
  { dx: -1, dy: -1, angle: -3 * Math.PI / 4 },
  { dx: 0, dy: -1, angle: -Math.PI / 2 },
  { dx: 1, dy: -1, angle: -Math.PI / 4 }
]

class MinHeap {
  constructor() {
    this.items = []
  }

  get size() {
    return this.items.length
  }

  push(item) {
    this.items.push(item)
    let index = this.items.length - 1
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2)
      if (this.items[parent].priority <= item.priority) break
      this.items[index] = this.items[parent]
      index = parent
    }
    this.items[index] = item
  }

  pop() {
    if (this.items.length === 0) return null
    const root = this.items[0]
    const last = this.items.pop()
    if (this.items.length === 0) return root
    let index = 0
    while (true) {
      const left = index * 2 + 1
      const right = left + 1
      if (left >= this.items.length) break
      let smaller = left
      if (right < this.items.length && this.items[right].priority < this.items[left].priority) smaller = right
      if (this.items[smaller].priority >= last.priority) break
      this.items[index] = this.items[smaller]
      index = smaller
    }
    this.items[index] = last
    return root
  }
}

const keyOf = point => `${point.x},${point.y}`
const stateKey = (point, direction) => `${point.x},${point.y},${direction}`
const parseStateKey = key => key.split(',').map(Number)

function heuristic(point, goal, diagonal) {
  const dx = Math.abs(point.x - goal.x)
  const dy = Math.abs(point.y - goal.y)
  return diagonal ? Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy) : dx + dy
}

function angularSteps(from, to) {
  if (from < 0) return 0
  const difference = Math.abs(from - to)
  return Math.min(difference, 8 - difference)
}

export function inflateObstacles({ width, height, walls, radius = 0 }) {
  const inflated = new Set()
  const reach = Math.max(0, Math.floor(radius))
  for (const key of walls) {
    const [x, y] = key.split(',').map(Number)
    for (let dy = -reach; dy <= reach; dy += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        if (dx * dx + dy * dy > reach * reach) continue
        const nx = x + dx
        const ny = y + dy
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) inflated.add(`${nx},${ny}`)
      }
    }
  }
  return inflated
}

function reconstructPath(cameFrom, currentKey) {
  const path = []
  while (currentKey !== undefined) {
    const [x, y] = parseStateKey(currentKey)
    path.push({ x, y })
    currentKey = cameFrom.get(currentKey)
  }
  return path.reverse()
}

function reconstructDirections(cameFrom, currentKey) {
  const directions = []
  while (currentKey !== undefined) {
    const [, , direction] = parseStateKey(currentKey)
    directions.push(direction)
    currentKey = cameFrom.get(currentKey)
  }
  return directions.reverse()
}

function priorityFor(algorithm, distance, estimate, weight) {
  if (algorithm === 'dijkstra') return distance
  if (algorithm === 'greedy') return estimate
  if (algorithm === 'weighted') return distance + weight * estimate
  return distance + estimate
}

function pointLineCells(start, end) {
  const points = []
  let x = start.x
  let y = start.y
  const dx = Math.abs(end.x - start.x)
  const dy = Math.abs(end.y - start.y)
  const sx = start.x < end.x ? 1 : -1
  const sy = start.y < end.y ? 1 : -1
  let error = dx - dy
  while (true) {
    points.push({ x, y })
    if (x === end.x && y === end.y) break
    const doubled = 2 * error
    if (doubled > -dy) {
      error -= dy
      x += sx
    }
    if (doubled < dx) {
      error += dx
      y += sy
    }
  }
  return points
}

export function smoothPath(path, blocked) {
  if (path.length < 3) return path.map(point => ({ ...point }))
  const result = [{ ...path[0] }]
  let anchor = 0
  while (anchor < path.length - 1) {
    let candidate = path.length - 1
    while (candidate > anchor + 1) {
      const cells = pointLineCells(path[anchor], path[candidate])
      const clear = cells.every(point => !blocked.has(keyOf(point)))
      const safeDiagonal = cells.every((point, index) => {
        if (index === 0) return true
        const previous = cells[index - 1]
        const dx = point.x - previous.x
        const dy = point.y - previous.y
        if (dx !== 0 && dy !== 0) return !blocked.has(`${previous.x + dx},${previous.y}`) && !blocked.has(`${previous.x},${previous.y + dy}`)
        return true
      })
      if (clear && safeDiagonal) break
      candidate -= 1
    }
    result.push({ ...path[candidate] })
    anchor = candidate
  }
  return result
}

function interpolate2D(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

function cubicBSplineSamples(path, samplesPerSpan = 10) {
  if (path.length < 3) return path.map(point => ({ ...point }))
  const controls = path.map(point => ({ ...point }))
  while (controls.length < 4) controls.splice(1, 0, { ...controls[0] })
  const degree = 3
  const lastKnot = controls.length - degree
  const knots = [0, 0, 0, 0]
  for (let knot = 1; knot < lastKnot; knot += 1) knots.push(knot)
  knots.push(lastKnot, lastKnot, lastKnot, lastKnot)
  const lastControl = controls.length - 1
  const evaluate = parameter => {
    if (parameter >= lastKnot) return { ...controls[lastControl] }
    let span = degree
    while (span < lastControl && !(parameter >= knots[span] && parameter < knots[span + 1])) span += 1
    const work = Array.from({ length: degree + 1 }, (_, index) => ({ ...controls[span - degree + index] }))
    for (let level = 1; level <= degree; level += 1) {
      for (let index = degree; index >= level; index -= 1) {
        const knotIndex = span - degree + index
        const denominator = knots[knotIndex + degree - level + 1] - knots[knotIndex]
        const alpha = denominator === 0 ? 0 : (parameter - knots[knotIndex]) / denominator
        work[index] = {
          x: (1 - alpha) * work[index - 1].x + alpha * work[index].x,
          y: (1 - alpha) * work[index - 1].y + alpha * work[index].y
        }
        if ('z' in work[index - 1] || 'z' in work[index]) {
          work[index].z = (1 - alpha) * (work[index - 1].z ?? 1) + alpha * (work[index].z ?? 1)
        }
      }
    }
    return work[degree]
  }
  const result = [{ ...path[0] }]
  for (let span = degree; span < controls.length; span += 1) {
    const start = knots[span]
    const end = knots[span + 1]
    if (end <= start) continue
    const samples = Math.max(2, samplesPerSpan)
    for (let step = 1; step <= samples; step += 1) {
      result.push(evaluate(start + (end - start) * (step / samples)))
    }
  }
  result[result.length - 1] = { ...path.at(-1) }
  return result
}

function isGroundPointClear(point, blocked, width = Infinity, height = Infinity) {
  if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) return false
  return !blocked.has(`${Math.round(point.x)},${Math.round(point.y)}`)
}

function isGroundPolylineClear(path, blocked, width = Infinity, height = Infinity) {
  for (let index = 1; index < path.length; index += 1) {
    const from = path[index - 1]
    const to = path[index]
    const distance = Math.hypot(to.x - from.x, to.y - from.y)
    const samples = Math.max(1, Math.ceil(distance * 16))
    let previousCell = null
    for (let sample = 0; sample <= samples; sample += 1) {
      const point = interpolate2D(from, to, sample / samples)
      if (!isGroundPointClear(point, blocked, width, height)) return false
      const cell = { x: Math.round(point.x), y: Math.round(point.y) }
      if (previousCell) {
        const dx = cell.x - previousCell.x
        const dy = cell.y - previousCell.y
        if (dx !== 0 && dy !== 0) {
          if (blocked.has(`${previousCell.x + dx},${previousCell.y}`) || blocked.has(`${previousCell.x},${previousCell.y + dy}`)) return false
        }
      }
      previousCell = cell
    }
  }
  return true
}

export function smoothPathBSpline(path, blocked, { width = Infinity, height = Infinity, samplesPerSpan = 10 } = {}) {
  if (path.length < 4) return path.map(point => ({ ...point }))
  const candidate = cubicBSplineSamples(path, samplesPerSpan)
  return isGroundPolylineClear(candidate, blocked, width, height)
    ? candidate
    : path.map(point => ({ ...point }))
}

export function optimizePathElasticBand(path, blocked, {
  width = Infinity,
  height = Infinity,
  iterations = 32,
  smoothness = 0.28,
  obstacleWeight = 0.22,
  influenceRadius = 1.7
} = {}) {
  if (path.length < 3) return path.map(point => ({ ...point }))
  let optimized = path.map(point => ({ ...point }))
  const obstacleCells = [...blocked].map(key => key.split(',').map(Number)).map(([x, y]) => ({ x, y }))
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next = optimized.map(point => ({ ...point }))
    for (let index = 1; index < optimized.length - 1; index += 1) {
      const point = optimized[index]
      const previous = optimized[index - 1]
      const following = optimized[index + 1]
      let dx = smoothness * (previous.x + following.x - 2 * point.x)
      let dy = smoothness * (previous.y + following.y - 2 * point.y)
      let repulseX = 0
      let repulseY = 0
      for (const obstacle of obstacleCells) {
        const vx = point.x - obstacle.x
        const vy = point.y - obstacle.y
        const distance = Math.hypot(vx, vy)
        if (distance > 0 && distance < influenceRadius) {
          const magnitude = (influenceRadius - distance) / influenceRadius
          repulseX += (vx / distance) * magnitude
          repulseY += (vy / distance) * magnitude
        }
      }
      dx += obstacleWeight * repulseX
      dy += obstacleWeight * repulseY
      const magnitude = Math.hypot(dx, dy)
      if (magnitude > 0.24) {
        dx *= 0.24 / magnitude
        dy *= 0.24 / magnitude
      }
      next[index] = {
        x: Math.max(0, Math.min(width - 1, point.x + dx)),
        y: Math.max(0, Math.min(height - 1, point.y + dy))
      }
    }
    optimized = next
  }
  if (isGroundPolylineClear(optimized, blocked, width, height)) return optimized
  for (let scale = 0.5; scale >= 0.0625; scale /= 2) {
    const blended = path.map((point, index) => index === 0 || index === path.length - 1
      ? { ...point }
      : interpolate2D(point, optimized[index], scale))
    if (isGroundPolylineClear(blended, blocked, width, height)) return blended
  }
  return path.map(point => ({ ...point }))
}

export function findPath({
  width,
  height,
  walls,
  terrain = new Map(),
  start,
  goal,
  algorithm = 'astar',
  diagonal = false,
  turnPenalty = 0,
  clearance = 0,
  heuristicWeight = 1.65,
  useSmoothing = false,
  smoothingMethod = 'line-of-sight',
  riskCosts = new Map()
}) {
  const startedAt = performance.now()
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new TypeError('Grid dimensions must be positive integers.')
  if (!(walls instanceof Set)) throw new TypeError('Walls must be provided as a Set.')
  if (!(terrain instanceof Map)) throw new TypeError('Terrain must be provided as a Map.')
  if (!(riskCosts instanceof Map)) throw new TypeError('Risk costs must be provided as a Map.')
  for (const value of riskCosts.values()) {
    if (!Number.isFinite(value) || value < 0) throw new TypeError('Risk costs must be finite and non-negative.')
  }
  if (!start || !goal || !Number.isFinite(start.x) || !Number.isFinite(start.y) || !Number.isFinite(goal.x) || !Number.isFinite(goal.y)) throw new TypeError('Start and goal must be valid points.')

  const inBounds = (x, y) => x >= 0 && y >= 0 && x < width && y < height
  const blocked = inflateObstacles({ width, height, walls, radius: clearance })
  const validEndpoint = point => Number.isInteger(point.x) && Number.isInteger(point.y) && inBounds(point.x, point.y) && !blocked.has(keyOf(point))
  const finish = result => ({ ...result, duration: performance.now() - startedAt, inflated: blocked })

  if (!validEndpoint(start) || !validEndpoint(goal)) {
    return finish({ path: [], smoothedPath: [], visited: [], cost: Infinity, distanceCost: Infinity, turnCount: 0, found: false, reason: 'endpoint-blocked' })
  }
  if (start.x === goal.x && start.y === goal.y) {
    const path = [{ ...start }]
    return finish({ path, smoothedPath: path, visited: path, cost: 0, distanceCost: 0, turnCount: 0, found: true })
  }

  const directions = diagonal ? DIRECTIONS : DIRECTIONS.filter((_, index) => index % 2 === 0)
  const minTerrainCost = Math.min(1, ...terrain.values())
  const estimate = point => heuristic(point, goal, diagonal) * minTerrainCost
  const open = new MinHeap()
  const cameFrom = new Map()
  const costs = new Map()
  const distanceCosts = new Map()
  const closed = new Set()
  const visitedKeys = new Set()
  const visited = []
  const initialKey = stateKey(start, -1)
  const goalKey = keyOf(goal)
  costs.set(initialKey, 0)
  distanceCosts.set(initialKey, 0)
  open.push({ x: start.x, y: start.y, direction: -1, key: initialKey, priority: priorityFor(algorithm, 0, estimate(start), heuristicWeight) })
  let finalState = null

  while (open.size > 0) {
    const current = open.pop()
    if (closed.has(current.key)) continue
    closed.add(current.key)
    const currentCellKey = keyOf(current)
    if (!visitedKeys.has(currentCellKey)) {
      visitedKeys.add(currentCellKey)
      visited.push({ x: current.x, y: current.y })
    }

    if (currentCellKey === goalKey) {
      finalState = current.key
      break
    }

    for (let index = 0; index < directions.length; index += 1) {
      const direction = directions[index]
      const next = { x: current.x + direction.dx, y: current.y + direction.dy }
      const nextCellKey = keyOf(next)
      if (!inBounds(next.x, next.y) || blocked.has(nextCellKey)) continue
      if (direction.dx !== 0 && direction.dy !== 0) {
        if (blocked.has(`${current.x + direction.dx},${current.y}`) || blocked.has(`${current.x},${current.y + direction.dy}`)) continue
      }

      const nextDirection = directions.indexOf(direction)
      const nextKey = stateKey(next, nextDirection)
      if (closed.has(nextKey)) continue
      const stepLength = direction.dx !== 0 && direction.dy !== 0 ? Math.SQRT2 : 1
      const terrainCost = Math.max(0.01, terrain.get(nextCellKey) ?? 1)
      const movementCost = stepLength * terrainCost
      const externalRiskCost = riskCosts.get(nextCellKey) ?? 0
      const turnCost = angularSteps(current.direction, nextDirection) * Math.max(0, turnPenalty)
      const nextDistanceCost = distanceCosts.get(current.key) + movementCost
      const nextCost = costs.get(current.key) + movementCost + externalRiskCost + turnCost
      if (nextCost >= (costs.get(nextKey) ?? Infinity)) continue
      costs.set(nextKey, nextCost)
      distanceCosts.set(nextKey, nextDistanceCost)
      cameFrom.set(nextKey, current.key)
      const h = estimate(next)
      open.push({ ...next, direction: nextDirection, key: nextKey, priority: priorityFor(algorithm, nextCost, h, heuristicWeight) })
    }
  }

  if (!finalState) {
    return finish({ path: [], smoothedPath: [], visited, cost: Infinity, distanceCost: Infinity, turnCount: 0, found: false, reason: 'no-route' })
  }

  const path = reconstructPath(cameFrom, finalState)
  const directionsUsed = reconstructDirections(cameFrom, finalState).slice(1)
  let turnCount = 0
  for (let index = 1; index < directionsUsed.length; index += 1) turnCount += angularSteps(directionsUsed[index - 1], directionsUsed[index])
  const smoothedPath = useSmoothing
    ? smoothingMethod === 'bspline'
      ? smoothPathBSpline(path, blocked, { width, height })
      : smoothingMethod === 'elastic-band'
        ? optimizePathElasticBand(path, blocked, { width, height })
        : smoothPath(path, blocked)
    : path.map(point => ({ ...point }))

  return finish({
    path,
    smoothedPath,
    visited,
    cost: costs.get(finalState),
    distanceCost: distanceCosts.get(finalState),
    turnCount,
    found: true,
    exploredStates: closed.size,
    algorithm
  })
}

function interpolate3D(a, b, t) {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t
  }
}

function quadraticBezier3D(a, control, b, samples) {
  const points = []
  for (let index = 1; index <= samples; index += 1) {
    const t = index / samples
    const inverse = 1 - t
    points.push({
      x: inverse * inverse * a.x + 2 * inverse * t * control.x + t * t * b.x,
      y: inverse * inverse * a.y + 2 * inverse * t * control.y + t * t * b.y,
      z: inverse * inverse * a.z + 2 * inverse * t * control.z + t * t * b.z
    })
  }
  return points
}

function sampleLine3D(a, b, density = 10) {
  const distance = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)
  const samples = Math.max(1, Math.ceil(distance * density))
  return Array.from({ length: samples }, (_, index) => interpolate3D(a, b, (index + 1) / samples))
}

export function smoothDronePath(path, obstacles, { obstacleClearance = 0, maxAltitude = Infinity, width = Infinity, height = Infinity } = {}) {
  if (path.length < 3) return path.map(point => ({ ...point }))
  const isClear = point => {
    if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height || point.z < 1 || point.z > maxAltitude) return false
    const key = `${Math.round(point.x)},${Math.round(point.y)}`
    const obstacleHeight = obstacles.get(key)
    return obstacleHeight === undefined || point.z > obstacleHeight + obstacleClearance
  }
  const result = [{ ...path[0] }]
  let cursor = path[0]
  for (let index = 1; index < path.length - 1; index += 1) {
    const previous = path[index - 1]
    const corner = path[index]
    const next = path[index + 1]
    const entry = interpolate3D(previous, corner, 0.58)
    const exit = interpolate3D(corner, next, 0.58)
    const approach = sampleLine3D(cursor, entry)
    const curve = quadraticBezier3D(entry, corner, exit, Math.max(5, Math.ceil(Math.hypot(exit.x - entry.x, exit.y - entry.y, exit.z - entry.z) * 10)))
    const candidate = [...approach, ...curve]
    if (!candidate.every(isClear)) return path.map(point => ({ ...point }))
    result.push(...candidate)
    cursor = exit
  }
  const finish = sampleLine3D(cursor, path.at(-1))
  if (!finish.every(isClear)) return path.map(point => ({ ...point }))
  result.push(...finish)
  return result
}

function isDronePointClear(point, obstacles, { obstacleClearance = 0, maxAltitude = Infinity, width = Infinity, height = Infinity } = {}) {
  if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height || point.z < 1 || point.z > maxAltitude) return false
  const obstacleHeight = obstacles.get(`${Math.round(point.x)},${Math.round(point.y)}`)
  return obstacleHeight === undefined || point.z > obstacleHeight + obstacleClearance
}

function isDronePolylineClear(path, obstacles, options = {}) {
  for (let index = 1; index < path.length; index += 1) {
    const from = path[index - 1]
    const to = path[index]
    const samples = sampleLine3D(from, to, 16)
    if (!samples.every(point => isDronePointClear(point, obstacles, options))) return false
  }
  return path.every(point => isDronePointClear(point, obstacles, options))
}

export function smoothDronePathBSpline(path, obstacles, options = {}) {
  if (path.length < 4) return path.map(point => ({ ...point }))
  const candidate = cubicBSplineSamples(path, options.samplesPerSpan ?? 10)
  return isDronePolylineClear(candidate, obstacles, options)
    ? candidate
    : path.map(point => ({ ...point }))
}

export function optimizeDronePathElasticBand(path, obstacles, {
  obstacleClearance = 0,
  maxAltitude = Infinity,
  width = Infinity,
  height = Infinity,
  iterations = 36,
  smoothness = 0.26,
  obstacleWeight = 0.3,
  influenceRadius = 2.2
} = {}) {
  if (path.length < 3) return path.map(point => ({ ...point }))
  const obstacleColumns = [...obstacles.entries()].map(([key, obstacleHeight]) => {
    const [x, y] = key.split(',').map(Number)
    return { x, y, height: obstacleHeight }
  })
  let optimized = path.map(point => ({ ...point }))
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const next = optimized.map(point => ({ ...point }))
    for (let index = 1; index < optimized.length - 1; index += 1) {
      const point = optimized[index]
      const previous = optimized[index - 1]
      const following = optimized[index + 1]
      const delta = {
        x: smoothness * (previous.x + following.x - 2 * point.x),
        y: smoothness * (previous.y + following.y - 2 * point.y),
        z: smoothness * (previous.z + following.z - 2 * point.z)
      }
      for (const obstacle of obstacleColumns) {
        const nearestZ = Math.max(1, Math.min(point.z, obstacle.height + obstacleClearance))
        let vx = point.x - obstacle.x
        let vy = point.y - obstacle.y
        let vz = point.z - nearestZ
        let distance = Math.hypot(vx, vy, vz)
        if (distance < influenceRadius) {
          if (distance < 1e-6) {
            vx = (index % 2 ? 1 : -1) * 0.1
            vy = 0.1
            distance = Math.hypot(vx, vy, vz)
          }
          const force = (influenceRadius - distance) / influenceRadius
          delta.x += obstacleWeight * force * vx / distance
          delta.y += obstacleWeight * force * vy / distance
          delta.z += obstacleWeight * force * vz / distance
        }
      }
      const magnitude = Math.hypot(delta.x, delta.y, delta.z)
      const scale = magnitude > 0.24 ? 0.24 / magnitude : 1
      next[index] = {
        x: Math.max(0, Math.min(width - 1, point.x + delta.x * scale)),
        y: Math.max(0, Math.min(height - 1, point.y + delta.y * scale)),
        z: Math.max(1, Math.min(maxAltitude, point.z + delta.z * scale))
      }
    }
    optimized = next
  }
  if (isDronePolylineClear(optimized, obstacles, { obstacleClearance, maxAltitude, width, height })) return optimized
  for (let scale = 0.5; scale >= 0.0625; scale /= 2) {
    const blended = path.map((point, index) => index === 0 || index === path.length - 1
      ? { ...point }
      : interpolate3D(point, optimized[index], scale))
    if (isDronePolylineClear(blended, obstacles, { obstacleClearance, maxAltitude, width, height })) return blended
  }
  return path.map(point => ({ ...point }))
}

export function findDronePath({
  width,
  height,
  maxAltitude = 6,
  obstacles = new Map(),
  start,
  goal,
  algorithm = 'astar',
  obstacleClearance = 0,
  verticalPenalty = 0.35,
  turnPenalty = 0.15,
  heuristicWeight = 1.25,
  energyWeight = 0.18,
  riskWeight = 0.8,
  riskRadius = 3,
  windVector = { x: 0, y: 0 },
  windStrength = 0,
  smoothingMethod = 'bezier',
  externalRiskZones = []
}) {
  const startedAt = performance.now()
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new TypeError('Map dimensions must be positive integers.')
  if (!Number.isInteger(maxAltitude) || maxAltitude < 1) throw new TypeError('Maximum altitude must be a positive integer.')
  if (!(obstacles instanceof Map)) throw new TypeError('Drone obstacles must be provided as a Map.')
  if (!Array.isArray(externalRiskZones)) throw new TypeError('External drone risk zones must be an array.')
  if (!start || !goal || ![start.x, start.y, goal.x, goal.y].every(Number.isInteger)) throw new TypeError('Drone endpoints must use integer grid coordinates.')

  const directions = []
  for (let dz = -1; dz <= 1; dz += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx === 0 && dy === 0 && dz === 0) continue
        directions.push({ dx, dy, dz, length: Math.hypot(dx, dy, dz) })
      }
    }
  }
  const minAltitude = 1
  const clearance = Math.max(0, obstacleClearance)
  const turnCost = Math.max(0, turnPenalty)
  const inBounds = point => point.x >= 0 && point.y >= 0 && point.z >= minAltitude && point.x < width && point.y < height && point.z <= maxAltitude
  const isBlocked = point => {
    const obstacleHeight = obstacles.get(keyOf(point))
    return obstacleHeight !== undefined && point.z <= obstacleHeight + clearance
  }
  const stateKey3d = (point, direction) => `${point.x},${point.y},${point.z},${direction}`
  const parse3d = key => key.split(',').map(Number)
  const heuristic = point => Math.hypot(point.x - droneGoal.x, point.y - droneGoal.y, point.z - droneGoal.z)
  const priority = (cost, estimate) => algorithm === 'dijkstra' ? cost : algorithm === 'greedy' ? estimate : algorithm === 'weighted' ? cost + heuristicWeight * estimate : cost + estimate
  const obstacleEntries = [...obstacles.entries()].map(([key, value]) => ({ point: key.split(',').map(Number), height: value }))
  const riskCache = new Map()
  const riskAt = point => {
    if (riskCache.has(`${point.x},${point.y},${point.z}`)) return riskCache.get(`${point.x},${point.y},${point.z}`)
    if (riskWeight <= 0 || riskRadius <= 0) return 0
    let total = 0
    for (const obstacle of obstacleEntries) {
      const horizontal = Math.hypot(point.x - obstacle.point[0], point.y - obstacle.point[1])
      const vertical = Math.max(0, point.z - obstacle.height - clearance)
      const separation = Math.hypot(horizontal, vertical)
      if (separation < riskRadius) {
        const exposure = (riskRadius - separation) / riskRadius
        total += riskWeight * exposure * exposure
      }
    }
    riskCache.set(`${point.x},${point.y},${point.z}`, total)
    return total
  }
  const externalRiskAt = point => {
    let total = 0
    for (const zone of externalRiskZones) {
      if (point.z < zone.minAltitude || point.z > zone.maxAltitude) continue
      const distance = Math.hypot(point.x - zone.x, point.y - zone.y)
      if (distance <= zone.radius) {
        const proximity = 1 - distance / Math.max(0.001, zone.radius + 0.001)
        total += Math.max(0, zone.severity) / 100 * 1.5 * Math.max(0.15, proximity)
      }
    }
    return total
  }
  const windMagnitude = Math.hypot(windVector.x ?? 0, windVector.y ?? 0)
  const windUnit = windMagnitude > 0 ? { x: windVector.x / windMagnitude, y: windVector.y / windMagnitude } : { x: 0, y: 0 }
  const windCostFor = (direction) => {
    const horizontalLength = Math.hypot(direction.dx, direction.dy)
    if (windStrength <= 0 || windMagnitude === 0 || horizontalLength === 0) return 0
    const alongWind = (direction.dx * windUnit.x + direction.dy * windUnit.y) / horizontalLength
    const crossWind = Math.abs(direction.dx * windUnit.y - direction.dy * windUnit.x) / horizontalLength
    return windStrength * horizontalLength * (Math.max(0, -alongWind) + crossWind * 0.2)
  }
  const finish = result => ({ ...result, duration: performance.now() - startedAt })
  const droneStart = { x: start.x, y: start.y, z: start.z ?? minAltitude }
  const droneGoal = { x: goal.x, y: goal.y, z: goal.z ?? minAltitude }
  const valid = point => inBounds(point) && !isBlocked(point)

  if (!valid(droneStart) || !valid(droneGoal)) return finish({ path: [], smoothedPath: [], visited: [], cost: Infinity, distanceCost: Infinity, turnCount: 0, found: false, reason: 'endpoint-blocked', algorithm })
  if (droneStart.x === droneGoal.x && droneStart.y === droneGoal.y && droneStart.z === droneGoal.z) {
    const path = [droneStart]
    return finish({ path, smoothedPath: path, visited: path, cost: 0, distanceCost: 0, turnCount: 0, found: true, exploredStates: 1, algorithm })
  }

  const open = new MinHeap()
  const cameFrom = new Map()
  const costs = new Map()
  const distances = new Map()
  const components = new Map()
  const closed = new Set()
  const visited = []
  const initialKey = stateKey3d(droneStart, -1)
  const goalCell = keyOf(droneGoal)
  costs.set(initialKey, 0)
  distances.set(initialKey, 0)
  components.set(initialKey, { energy: 0, risk: 0, wind: 0, vertical: 0, turns: 0 })
  open.push({ ...droneStart, direction: -1, key: initialKey, priority: priority(0, heuristic(droneStart)) })
  let finalState = null

  while (open.size > 0) {
    const current = open.pop()
    if (closed.has(current.key)) continue
    closed.add(current.key)
    visited.push({ x: current.x, y: current.y, z: current.z })

    if (keyOf(current) === goalCell && current.z === droneGoal.z) {
      finalState = current.key
      break
    }

    for (let index = 0; index < directions.length; index += 1) {
      const direction = directions[index]
      const next = { x: current.x + direction.dx, y: current.y + direction.dy, z: current.z + direction.dz }
      if (!valid(next)) continue
      const activeAxes = [direction.dx !== 0, direction.dy !== 0, direction.dz !== 0]
        .map((active, axis) => active ? axis : -1)
        .filter(axis => axis >= 0)
      let cornerBlocked = false
      if (activeAxes.length > 1) {
        for (let mask = 1; mask < (1 << activeAxes.length) - 1; mask += 1) {
          const intermediate = { x: current.x, y: current.y, z: current.z }
          for (let bit = 0; bit < activeAxes.length; bit += 1) {
            if (!(mask & (1 << bit))) continue
            const axis = activeAxes[bit]
            if (axis === 0) intermediate.x += direction.dx
            if (axis === 1) intermediate.y += direction.dy
            if (axis === 2) intermediate.z += direction.dz
          }
          if (isBlocked(intermediate)) {
            cornerBlocked = true
            break
          }
        }
      }
      if (cornerBlocked) continue
      const nextKey = stateKey3d(next, index)
      if (closed.has(nextKey)) continue
      const verticalCost = Math.abs(direction.dz) * Math.max(0, verticalPenalty)
      const energyCost = energyWeight * (direction.length + Math.max(0, direction.dz) * 1.4 + Math.max(0, -direction.dz) * 0.35)
      const windCost = windCostFor(direction)
      const riskCost = riskAt(next) + externalRiskAt(next)
      let extraTurn = 0
      if (current.direction >= 0) {
        const previousDirection = directions[current.direction]
        const dot = (previousDirection.dx * direction.dx + previousDirection.dy * direction.dy + previousDirection.dz * direction.dz) / (previousDirection.length * direction.length)
        extraTurn = Math.max(0, 1 - dot) * turnCost
      }
      const nextDistance = distances.get(current.key) + direction.length
      const nextCost = costs.get(current.key) + direction.length + verticalCost + energyCost + windCost + riskCost + extraTurn
      if (nextCost >= (costs.get(nextKey) ?? Infinity)) continue
      const previousComponents = components.get(current.key)
      costs.set(nextKey, nextCost)
      distances.set(nextKey, nextDistance)
      components.set(nextKey, {
        energy: previousComponents.energy + energyCost,
        risk: previousComponents.risk + riskCost,
        wind: previousComponents.wind + windCost,
        vertical: previousComponents.vertical + verticalCost,
        turns: previousComponents.turns + extraTurn
      })
      cameFrom.set(nextKey, current.key)
      open.push({ ...next, direction: index, key: nextKey, priority: priority(nextCost, heuristic(next)) })
    }
  }

  if (!finalState) return finish({ path: [], smoothedPath: [], visited, cost: Infinity, distanceCost: Infinity, turnCount: 0, found: false, reason: 'no-safe-flight-corridor', exploredStates: closed.size, algorithm })

  const path = []
  const directionsUsed = []
  let cursor = finalState
  while (cursor !== undefined) {
    const [x, y, z, direction] = parse3d(cursor)
    path.push({ x, y, z })
    directionsUsed.push(direction)
    cursor = cameFrom.get(cursor)
  }
  path.reverse()
  directionsUsed.reverse()
  let turns = 0
  for (let index = 2; index < directionsUsed.length; index += 1) {
    if (directionsUsed[index] !== directionsUsed[index - 1]) turns += 1
  }
  const smoothingOptions = { obstacleClearance: clearance, maxAltitude, width, height }
  const smoothedPath = smoothingMethod === 'bspline'
    ? smoothDronePathBSpline(path, obstacles, smoothingOptions)
    : smoothingMethod === 'elastic-band'
      ? optimizeDronePathElasticBand(path, obstacles, smoothingOptions)
      : smoothDronePath(path, obstacles, smoothingOptions)
  const finalComponents = components.get(finalState)

  return finish({
    path,
    smoothedPath,
    visited,
    cost: costs.get(finalState),
    distanceCost: distances.get(finalState),
    turnCount: turns,
    energyCost: finalComponents.energy,
    riskCost: finalComponents.risk,
    windCost: finalComponents.wind,
    verticalCost: finalComponents.vertical,
    turnCost: finalComponents.turns,
    found: true,
    exploredStates: closed.size,
    algorithm,
    finalAltitude: droneGoal.z
  })
}
