export function gridPointToWorld(point, width, height, cellSize = 1.18) {
  const values = [point?.x, point?.y, width, height, cellSize]
  if (!values.every(Number.isFinite) || width < 1 || height < 1 || cellSize <= 0) {
    throw new TypeError('Grid point and world dimensions must be finite, with positive dimensions and cell size')
  }
  return {
    x: (point.x - (width - 1) / 2) * cellSize,
    z: (point.y - (height - 1) / 2) * cellSize
  }
}

export function voxelPointToWorld(point, width, height, cellSize = 1.18, altitudeStep = 0.82) {
  const horizontal = gridPointToWorld(point, width, height, cellSize)
  const altitude = point?.z ?? 1
  if (!Number.isFinite(altitude) || altitude < 0 || !Number.isFinite(altitudeStep) || altitudeStep <= 0) {
    throw new TypeError('Voxel altitude and altitude step must be finite and non-negative')
  }
  return { ...horizontal, y: altitude * altitudeStep }
}
