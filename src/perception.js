function validatePoint(point, label) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new TypeError(`${label} must contain finite x and y coordinates.`)
  }
}

/**
 * Generate synthetic range returns from a pre-existing obstacle map.
 * Coordinates are expressed in grid cells; this is not a physical sensor model.
 */
export function simulateSensorScan({
  width,
  height,
  obstacles,
  origin,
  heading = 0,
  range = 7,
  sensorModel = 'lidar',
  vehicle = 'ground',
  rayCount,
  fieldOfViewDegrees = 270
}) {
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw new TypeError('Sensor map dimensions must be positive integers.')
  }
  if (!(obstacles instanceof Map)) throw new TypeError('Sensor obstacles must be provided as a Map.')
  if (!['lidar', 'rgbd'].includes(sensorModel)) throw new TypeError('Sensor model must be lidar or rgbd.')
  if (!['ground', 'drone'].includes(vehicle)) throw new TypeError('Vehicle must be ground or drone.')
  validatePoint(origin, 'Sensor origin')
  if (!(range > 0) || !Number.isFinite(range)) throw new RangeError('Sensor range must be a positive finite number.')
  if (!(fieldOfViewDegrees > 0 && fieldOfViewDegrees <= 360)) throw new RangeError('Field of view must be in (0, 360].')

  const beamCount = rayCount ?? (sensorModel === 'rgbd' ? 128 : 160)
  if (!Number.isInteger(beamCount) || beamCount < 1) throw new RangeError('Ray count must be a positive integer.')
  const originZ = Number.isFinite(origin.z) ? origin.z : 1
  const fieldOfView = fieldOfViewDegrees * Math.PI / 180
  const firstAngle = heading - fieldOfView / 2
  const rays = []
  const points = []

  for (let index = 0; index < beamCount; index += 1) {
    const angle = beamCount === 1
      ? heading
      : firstAngle + fieldOfView * (index / (beamCount - 1))
    const dx = Math.cos(angle)
    const dy = Math.sin(angle)
    let end = { x: origin.x + dx * range, y: origin.y + dy * range }
    let hit = null

    for (let distance = 0.08; distance <= range; distance += 0.08) {
      const x = origin.x + dx * distance
      const y = origin.y + dy * distance
      const cellX = Math.floor(x)
      const cellY = Math.floor(y)
      if (cellX < 0 || cellY < 0 || cellX >= width || cellY >= height) {
        end = { x, y }
        break
      }
      const key = `${cellX},${cellY}`
      if (!obstacles.has(key)) continue
      const obstacleHeight = obstacles.get(key)
      if (vehicle === 'drone' && sensorModel === 'lidar' && originZ > obstacleHeight + 0.25) continue
      end = { x, y }
      hit = { x, y, height: obstacleHeight, distance, cell: key }
      break
    }

    rays.push({
      from: { x: origin.x, y: origin.y },
      to: end,
      hit: Boolean(hit),
      distance: hit?.distance ?? range
    })

    if (!hit) continue
    if (sensorModel === 'rgbd') {
      for (let z = 1; z <= hit.height + 0.001; z += 0.75) {
        points.push({ x: hit.x, y: hit.y, z: Math.min(hit.height, z), distance: hit.distance, cell: hit.cell })
      }
    } else {
      points.push({ x: hit.x, y: hit.y, z: vehicle === 'drone' ? originZ : 1, distance: hit.distance, cell: hit.cell })
    }
  }

  return { rays, points, origin: { ...origin }, sensorModel, rayCount: beamCount }
}
