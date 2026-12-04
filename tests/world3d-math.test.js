import test from 'node:test'
import assert from 'node:assert/strict'
import { gridPointToWorld, voxelPointToWorld } from '../src/world3d-math.js'

test('ground-grid centre maps to the centre of the 3D world', () => {
  assert.deepEqual(gridPointToWorld({ x: 13.5, y: 8.5 }, 28, 18, 1), { x: 0, z: 0 })
})

test('grid axes remain aligned with cell centres in 3D', () => {
  assert.deepEqual(gridPointToWorld({ x: 0, y: 0 }, 4, 2, 2), { x: -3, z: -1 })
  assert.deepEqual(gridPointToWorld({ x: 3, y: 1 }, 4, 2, 2), { x: 3, z: 1 })
})

test('voxel altitude becomes world vertical height', () => {
  assert.deepEqual(voxelPointToWorld({ x: 2, y: 1, z: 4 }, 5, 3, 1, 0.5), { x: 0, z: 0, y: 2 })
})

test('invalid grid coordinates and altitude are rejected', () => {
  assert.throws(() => gridPointToWorld({ x: NaN, y: 0 }, 5, 5), TypeError)
  assert.throws(() => voxelPointToWorld({ x: 0, y: 0, z: -1 }, 5, 5), TypeError)
})
