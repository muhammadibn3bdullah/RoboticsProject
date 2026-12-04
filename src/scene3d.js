import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js'
import { OrbitControls } from 'https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/environments/RoomEnvironment.js'
import { gridPointToWorld, voxelPointToWorld } from './world3d-math.js'

const CELL = 1.18
const ALTITUDE_STEP = 0.82
const COLORS = {
  floor: 0x242d33,
  grid: 0x53636d,
  path: 0x6ef0c4,
  dronePath: 0x78cfff,
  blocked: 0xff6174,
  caution: 0xffbf69,
  unknown: 0xb998ff,
  clear: 0x62d8a5
}

const pointKey = p => `${p.x},${p.y},${p.z ?? 1}`
const worldX = (x, width) => gridPointToWorld({ x, y: 0 }, width, 1, CELL).x
const worldZ = (z, height) => gridPointToWorld({ x: 0, y: z }, 1, height, CELL).z

function material(color, roughness = 0.72, metalness = 0.04, extra = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra })
}

function addBox(parent, dimensions, position, mat, cast = true, receive = true) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...dimensions), mat)
  mesh.position.set(...position)
  mesh.castShadow = cast
  mesh.receiveShadow = receive
  parent.add(mesh)
  return mesh
}

function cylinderBetween(parent, a, b, radius, mat, radialSegments = 16) {
  const start = new THREE.Vector3(...a)
  const end = new THREE.Vector3(...b)
  const delta = new THREE.Vector3().subVectors(end, start)
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, delta.length(), radialSegments), mat)
  mesh.position.copy(start).add(end).multiplyScalar(0.5)
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize())
  mesh.castShadow = true
  parent.add(mesh)
  return mesh
}

function makeFloorTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#515a60'
  ctx.fillRect(0, 0, 512, 512)
  let seed = 17
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let i = 0; i < 12000; i += 1) {
    const alpha = 0.025 + rand() * 0.09
    const shade = rand() > 0.5 ? 255 : 5
    ctx.fillStyle = `rgba(${shade},${shade},${shade},${alpha})`
    const size = 0.5 + rand() * 2.4
    ctx.fillRect(rand() * 512, rand() * 512, size, size)
  }
  for (let y = 0; y <= 512; y += 64) {
    ctx.strokeStyle = 'rgba(8,14,18,.12)'
    ctx.lineWidth = 2
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(512, y); ctx.stroke()
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(2, 2)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function makeRobot() {
  const root = new THREE.Group()
  const chassis = new THREE.Group()
  root.add(chassis)
  const bodyMat = material(0x1c2a35, 0.34, 0.58)
  const topMat = material(0x72858e, 0.38, 0.46)
  const rubber = material(0x10171c, 0.92, 0.02)
  const rim = material(0x82949c, 0.3, 0.74)
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x6ccbe3, roughness: 0.18, metalness: 0.2, transparent: true, opacity: 0.82 })
  addBox(chassis, [0.98, 0.24, 0.76], [0, 0.34, 0], bodyMat)
  addBox(chassis, [0.72, 0.12, 0.63], [-0.02, 0.52, 0], topMat)
  addBox(chassis, [0.26, 0.09, 0.42], [0.35, 0.43, 0], material(0x243b48, 0.24, 0.6))
  // Front bumper and headlamps
  addBox(chassis, [0.08, 0.15, 0.68], [0.51, 0.31, 0], material(0x9eabb0, 0.32, 0.55))
  const ledMat = new THREE.MeshStandardMaterial({ color: 0x8dffdb, emissive: 0x2dd7ad, emissiveIntensity: 2.4 })
  for (const side of [-1, 1]) {
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), ledMat)
    led.position.set(0.56, 0.4, side * 0.22)
    chassis.add(led)
  }
  // LiDAR turret
  const lidarBase = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.19, 0.09, 24), rim)
  lidarBase.position.set(-0.16, 0.64, 0)
  chassis.add(lidarBase)
  const lidar = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.145, 0.19, 24), glass)
  lidar.position.set(-0.16, 0.77, 0)
  chassis.add(lidar)
  const lidarCap = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.035, 24), bodyMat)
  lidarCap.position.set(-0.16, 0.88, 0)
  chassis.add(lidarCap)
  // Four rubber wheels with metal hubs
  const wheels = []
  for (const x of [-0.29, 0.31]) {
    for (const z of [-0.43, 0.43]) {
      const wheel = new THREE.Group()
      wheel.position.set(x, 0.23, z)
      const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.14, 24), rubber)
      tire.rotation.z = Math.PI / 2
      tire.castShadow = true
      wheel.add(tire)
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.148, 20), rim)
      hub.rotation.z = Math.PI / 2
      wheel.add(hub)
      chassis.add(wheel)
      wheels.push(wheel)
    }
  }
  root.userData.wheels = wheels
  root.userData.chassis = chassis
  return root
}

function makeDrone() {
  const root = new THREE.Group()
  const frame = new THREE.Group()
  root.add(frame)
  const carbon = material(0x202a31, 0.3, 0.72)
  const shell = material(0xd6e1e5, 0.28, 0.34)
  const rubber = material(0x151a1e, 0.85, 0.03)
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x8edaff, roughness: 0.12, metalness: 0.25, clearcoat: 1 })
  const core = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.18, 0.42), shell)
  core.castShadow = true
  frame.add(core)
  const belly = addBox(frame, [0.38, 0.08, 0.31], [0, -0.12, 0], carbon)
  const battery = addBox(frame, [0.25, 0.13, 0.21], [-0.04, 0.16, 0], material(0x35434b, 0.44, 0.42))
  const cameraPod = new THREE.Group()
  cameraPod.position.set(0.22, -0.2, 0)
  frame.add(cameraPod)
  const cameraBody = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.13, 0.16), carbon)
  cameraBody.castShadow = true
  cameraPod.add(cameraBody)
  const lens = new THREE.Mesh(new THREE.SphereGeometry(0.055, 20, 14), glass)
  lens.position.x = 0.1
  cameraPod.add(lens)
  const rotors = []
  for (const x of [-0.62, 0.62]) {
    for (const z of [-0.58, 0.58]) {
      cylinderBetween(frame, [0, 0.015, 0], [x, 0.035, z], 0.045, carbon, 12)
      const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.13, 0.11, 24), material(0x74858b, 0.26, 0.72))
      motor.position.set(x, 0.08, z)
      motor.castShadow = true
      frame.add(motor)
      const motorCap = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.05, 20), carbon)
      motorCap.position.set(x, 0.16, z)
      frame.add(motorCap)
      const rotor = new THREE.Group()
      rotor.position.set(x, 0.2, z)
      const bladeMat = material(0x24343d, 0.24, 0.32, { transparent: true, opacity: 0.76 })
      const bladeA = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.018, 0.07), bladeMat)
      const bladeB = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.018, 0.07), bladeMat)
      bladeB.rotation.y = Math.PI / 2
      rotor.add(bladeA, bladeB)
      frame.add(rotor)
      rotors.push(rotor)
    }
  }
  // Landing skids
  for (const z of [-0.23, 0.23]) {
    cylinderBetween(frame, [-0.27, -0.17, z], [-0.27, -0.34, z], 0.022, carbon, 10)
    cylinderBetween(frame, [0.27, -0.17, z], [0.27, -0.34, z], 0.022, carbon, 10)
    cylinderBetween(frame, [-0.34, -0.34, z], [0.34, -0.34, z], 0.028, rubber, 12)
  }
  const navLightA = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), new THREE.MeshStandardMaterial({ color: 0xff5b5b, emissive: 0x9d1515, emissiveIntensity: 1.5 }))
  const navLightB = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), new THREE.MeshStandardMaterial({ color: 0x54c8ff, emissive: 0x126da4, emissiveIntensity: 1.5 }))
  navLightA.position.set(0, 0.04, -0.67); navLightB.position.set(0, 0.04, 0.67)
  frame.add(navLightA, navLightB)
  root.userData.rotors = rotors
  root.userData.frame = frame
  return root
}

export function createScene3D(container, { width, height, onReady = () => {} } = {}) {
  if (!container) throw new Error('3D scene mount is missing')
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x111b22)
  scene.fog = new THREE.FogExp2(0x111b22, 0.018)
  const camera = new THREE.PerspectiveCamera(43, 1, 0.1, 240)
  camera.position.set(0, 17, 23)
  camera.lookAt(0, 0, 0)

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.7))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.12
  container.appendChild(renderer.domElement)
  const pmrem = new THREE.PMREMGenerator(renderer)
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture

  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.065
  controls.minDistance = 8
  controls.maxDistance = 42
  controls.maxPolarAngle = Math.PI * 0.48
  controls.target.set(0, 0.2, 0)

  scene.add(new THREE.HemisphereLight(0xc5e6f5, 0x2a3138, 1.45))
  const key = new THREE.DirectionalLight(0xfff0db, 3.05)
  key.position.set(-10, 18, 9)
  key.castShadow = true
  key.shadow.mapSize.set(2048, 2048)
  key.shadow.camera.left = -24; key.shadow.camera.right = 24
  key.shadow.camera.top = 24; key.shadow.camera.bottom = -24
  key.shadow.bias = -0.00015
  scene.add(key)
  const fill = new THREE.DirectionalLight(0x8dcfff, 1.15)
  fill.position.set(11, 9, -12)
  scene.add(fill)
  const warm = new THREE.PointLight(0xffba74, 35, 40, 2)
  warm.position.set(-8, 7, -6)
  scene.add(warm)

  const world = new THREE.Group()
  scene.add(world)
  const dynamic = new THREE.Group()
  scene.add(dynamic)
  const floorTexture = makeFloorTexture()

  const robot = makeRobot()
  const drone = makeDrone()
  dynamic.add(robot, drone)
  drone.visible = false
  const pathGroup = new THREE.Group(); dynamic.add(pathGroup)
  const visitedGroup = new THREE.Group(); dynamic.add(visitedGroup)
  const riskGroup = new THREE.Group(); dynamic.add(riskGroup)
  const sensorGroup = new THREE.Group(); dynamic.add(sensorGroup)
  const markerGroup = new THREE.Group(); dynamic.add(markerGroup)
  let mapSignature = ''
  let planSignature = ''
  let dimensions = { width: width || 28, height: height || 18 }
  let activeVehicle = 'ground'
  let lastState = null
  let animationId = 0
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  const clock = new THREE.Clock()

  function clearGroup(group) {
    const geometries = new Set()
    const materials = new Set()
    while (group.children.length) {
      const child = group.children[0]
      group.remove(child)
      child.traverse?.(object => {
        if (object.geometry) geometries.add(object.geometry)
        if (object.material) {
          for (const mat of Array.isArray(object.material) ? object.material : [object.material]) materials.add(mat)
        }
      })
    }
    geometries.forEach(geometry => geometry.dispose())
    materials.forEach(mat => {
      if (mat.map && mat.map !== floorTexture) mat.map.dispose()
      mat.dispose()
    })
  }

  function buildWarehouse(w, h) {
    clearGroup(world)
    dimensions = { width: w, height: h }
    const worldWidth = w * CELL
    const worldDepth = h * CELL
    floorTexture.repeat.set(Math.max(1, worldWidth / 8), Math.max(1, worldDepth / 8))
    const concreteFloor = new THREE.MeshStandardMaterial({ map: floorTexture, color: 0xffffff, roughness: 0.94, metalness: 0.015 })
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(worldWidth + 5, worldDepth + 5), concreteFloor)
    ground.rotation.x = -Math.PI / 2
    ground.position.y = 0.005
    ground.receiveShadow = true
    world.add(ground)
    const grid = new THREE.GridHelper(Math.max(worldWidth, worldDepth), Math.max(w, h), 0x78909a, 0x42545d)
    grid.position.y = 0.018
    grid.material.transparent = true
    grid.material.opacity = 0.23
    world.add(grid)
    // Safety lane paint and perimeter curbs give the space a recognizable indoor robotics setting.
    const laneMat = new THREE.MeshStandardMaterial({ color: 0xd2a64e, roughness: 0.8, metalness: 0.02 })
    for (const z of [-worldDepth / 2 + 0.28, worldDepth / 2 - 0.28]) {
      const line = new THREE.Mesh(new THREE.BoxGeometry(worldWidth + 1.5, 0.012, 0.045), laneMat)
      line.position.set(0, 0.028, z); world.add(line)
    }
    const curbMat = material(0x34434a, 0.82, 0.08)
    for (const x of [-worldWidth / 2 - 0.5, worldWidth / 2 + 0.5]) {
      const curb = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, worldDepth + 2), curbMat)
      curb.position.set(x, 0.11, 0); curb.castShadow = true; curb.receiveShadow = true; world.add(curb)
    }
    // Distant warehouse structure: tall columns and roof girders, kept outside the navigation field.
    const steel = material(0x394b55, 0.48, 0.62)
    const wallMat = material(0x25343d, 0.86, 0.13)
    for (const x of [-worldWidth / 2 - 2.1, worldWidth / 2 + 2.1]) {
      for (const z of [-worldDepth / 2 - 1.7, 0, worldDepth / 2 + 1.7]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.24, 5.6, 0.24), steel)
        post.position.set(x, 2.8, z); post.castShadow = true; world.add(post)
      }
      const sideWall = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.8, worldDepth + 5), wallMat)
      sideWall.position.set(x * 1.12, 1.4, 0); sideWall.castShadow = true; world.add(sideWall)
    }
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(worldWidth + 7, 2.8, 0.14), wallMat)
    backWall.position.set(0, 1.4, -worldDepth / 2 - 3.2); backWall.castShadow = true; world.add(backWall)
    // Distant pallet racks along the far edge, outside the editable grid.
    const rackMat = material(0x344d59, 0.4, 0.56)
    const shelfMat = material(0x6f7e83, 0.58, 0.42)
    for (let rack = 0; rack < 3; rack += 1) {
      const x = -worldWidth / 2 + 2.5 + rack * (worldWidth / 3)
      for (const z of [-worldDepth / 2 - 1.2]) {
        for (const side of [-0.72, 0.72]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.11, 2.4, 0.11), rackMat)
          leg.position.set(x + side, 1.2, z); leg.castShadow = true; world.add(leg)
        }
        for (let level = 0; level < 3; level += 1) {
          const shelf = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.09, 0.62), shelfMat)
          shelf.position.set(x, 0.42 + level * 0.78, z); shelf.castShadow = true; shelf.receiveShadow = true; world.add(shelf)
          const box = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.48, 0.5), material(level % 2 ? 0x9c805c : 0x7a8a8f, 0.88, 0.02))
          box.position.set(x, 0.72 + level * 0.78, z); box.castShadow = true; world.add(box)
        }
      }
    }
    // Suspended industrial fixtures.
    for (let i = -1; i <= 1; i += 1) {
      const fixture = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.08, 0.18), material(0xaac4cc, 0.28, 0.3, { emissive: 0x9bbbc5, emissiveIntensity: 0.65 }))
      fixture.position.set(i * worldWidth * 0.29, 5.1, 0)
      world.add(fixture)
    }
  }

  function buildObstacles(obstacles = [], terrain = []) {
    clearGroup(markerGroup)
    const concrete = material(0x59666d, 0.9, 0.04)
    const top = material(0x7e8b90, 0.78, 0.08)
    const hazardYellow = material(0xe1b35a, 0.56, 0.12)
    for (const obstacle of obstacles) {
      const height = Math.max(1, Number(obstacle.height) || 1)
      const h = height * ALTITUDE_STEP
      const x = worldX(obstacle.x, dimensions.width)
      const z = worldZ(obstacle.y, dimensions.height)
      const block = new THREE.Mesh(new THREE.BoxGeometry(CELL * 0.92, h, CELL * 0.92), concrete)
      block.position.set(x, h / 2, z)
      block.castShadow = true; block.receiveShadow = true; markerGroup.add(block)
      const cap = new THREE.Mesh(new THREE.BoxGeometry(CELL * 0.9, 0.045, CELL * 0.9), top)
      cap.position.set(x, h + 0.025, z); cap.castShadow = true; markerGroup.add(cap)
      // Small amber corner bumpers communicate hard industrial obstacles.
      for (const sx of [-1, 1]) {
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.055, Math.min(0.55, h * 0.6), 0.06), hazardYellow)
        stripe.position.set(x + sx * CELL * 0.43, Math.min(h, 0.42), z + CELL * 0.43)
        markerGroup.add(stripe)
      }
    }
    const terrainMaterials = {
      rough: material(0x8b7654, 0.98, 0.01),
      mud: material(0x62536e, 0.98, 0.01)
    }
    for (const patch of terrain) {
      const tile = new THREE.Mesh(new THREE.BoxGeometry(CELL * 0.93, 0.025, CELL * 0.93), terrainMaterials[patch.type] ?? terrainMaterials.rough)
      tile.position.set(worldX(patch.x, dimensions.width), 0.045, worldZ(patch.y, dimensions.height))
      tile.receiveShadow = true; markerGroup.add(tile)
    }
  }

  function buildMarkers(start, goal) {
    const marker = (p, color, label) => {
      const group = new THREE.Group()
      group.position.set(worldX(p.x, dimensions.width), 0.04, worldZ(p.y, dimensions.height))
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.045, 10, 36), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.45, roughness: 0.28, metalness: 0.25 }))
      ring.rotation.x = Math.PI / 2
      group.add(ring)
      const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.56, 12), material(color, 0.34, 0.22))
      pin.position.y = 0.3; group.add(pin)
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.6 }))
      beacon.position.y = 0.63; group.add(beacon)
      group.userData.label = label
      markerGroup.add(group)
    }
    marker(start, 0x5ce0b7, 'START')
    marker(goal, 0xff7385, 'GOAL')
  }

  function buildRiskZones(zones = [], mode = 'AUTO') {
    clearGroup(riskGroup)
    if (mode === 'PAUSE') {
      const overlay = new THREE.Mesh(new THREE.PlaneGeometry(dimensions.width * CELL, dimensions.height * CELL), new THREE.MeshBasicMaterial({ color: 0xff3f57, transparent: true, opacity: 0.13, depthWrite: false }))
      overlay.rotation.x = -Math.PI / 2; overlay.position.y = 0.07; riskGroup.add(overlay)
    }
    for (const zone of zones) {
      const colour = zone.state === 'BLOCKED' ? COLORS.blocked : zone.state === 'UNKNOWN' ? COLORS.unknown : zone.state === 'CAUTION' ? COLORS.caution : COLORS.clear
      const radius = Math.max(0.3, (Number(zone.radius_cells) || 1) * CELL)
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 0.035, 48, 1, false), new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: zone.state === 'BLOCKED' ? 0.17 : 0.1, depthWrite: false }))
      disc.position.set(worldX(zone.x, dimensions.width), 0.085, worldZ(zone.y, dimensions.height))
      riskGroup.add(disc)
      const ring = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.035, 8, 64), new THREE.MeshStandardMaterial({ color: colour, emissive: colour, emissiveIntensity: 0.65, transparent: true, opacity: 0.88 }))
      ring.rotation.x = Math.PI / 2
      ring.position.copy(disc.position); ring.position.y = 0.12
      riskGroup.add(ring)
      if (activeVehicle === 'drone') {
        const low = Number(zone.min_altitude_level ?? 0) * ALTITUDE_STEP
        const high = Number(zone.max_altitude_level ?? 2) * ALTITUDE_STEP
        const volume = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, Math.max(0.18, high - low), 32, 1, true), new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false }))
        volume.position.set(disc.position.x, (low + high) / 2, disc.position.z)
        riskGroup.add(volume)
      }
    }
  }

  function buildPlan(path = [], visited = [], vehicle = 'ground') {
    clearGroup(pathGroup)
    clearGroup(visitedGroup)
    if (visited.length) {
      const geometry = new THREE.BoxGeometry(0.18, 0.035, 0.18)
      const mat = new THREE.MeshStandardMaterial({ color: 0x56a6c3, emissive: 0x16445b, emissiveIntensity: 0.55, transparent: true, opacity: 0.55 })
      const mesh = new THREE.InstancedMesh(geometry, mat, Math.min(visited.length, 1600))
      const dummy = new THREE.Object3D()
      visited.slice(0, 1600).forEach((p, i) => {
        dummy.position.set(worldX(p.x, dimensions.width), 0.075 + (vehicle === 'drone' ? (p.z ?? 1) * 0.008 : 0), worldZ(p.y, dimensions.height))
        dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix)
      })
      mesh.instanceMatrix.needsUpdate = true
      visitedGroup.add(mesh)
    }
    if (path.length < 2) return
    const positions = path.map(p => new THREE.Vector3(worldX(p.x, dimensions.width), vehicle === 'drone' ? Math.max(0.35, (p.z ?? 1) * ALTITUDE_STEP) : 0.16, worldZ(p.y, dimensions.height)))
    const curve = new THREE.CatmullRomCurve3(positions)
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(40, positions.length * 8), 0.042, 8, false), new THREE.MeshStandardMaterial({ color: vehicle === 'drone' ? COLORS.dronePath : COLORS.path, emissive: vehicle === 'drone' ? 0x174b79 : 0x145a49, emissiveIntensity: 1.15, roughness: 0.26, metalness: 0.12 }))
    tube.castShadow = true
    pathGroup.add(tube)
    const pulse = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), new THREE.MeshStandardMaterial({ color: 0xf3fff9, emissive: vehicle === 'drone' ? 0x45aaff : 0x65f4c3, emissiveIntensity: 1.8 }))
    pulse.position.copy(positions[0]); pulse.position.y += 0.05; pathGroup.add(pulse)
  }

  function buildSensors(sensors = {}) {
    clearGroup(sensorGroup)
    const points = sensors.points ?? []
    if (points.length) {
      const geometry = new THREE.BufferGeometry().setFromPoints(points.map(p => new THREE.Vector3(worldX(p.x, dimensions.width), (p.z ?? 0.3) * ALTITUDE_STEP, worldZ(p.y, dimensions.height))))
      const dots = new THREE.Points(geometry, new THREE.PointsMaterial({ color: 0x8bdcff, size: 0.105, sizeAttenuation: true }))
      sensorGroup.add(dots)
    }
    const rays = sensors.rays ?? []
    if (rays.length) {
      const vertices = []
      for (const ray of rays.slice(0, 400)) {
        vertices.push(new THREE.Vector3(worldX(ray.from.x, dimensions.width), 0.25, worldZ(ray.from.y, dimensions.height)))
        vertices.push(new THREE.Vector3(worldX(ray.to.x, dimensions.width), 0.25, worldZ(ray.to.y, dimensions.height)))
      }
      const geometry = new THREE.BufferGeometry().setFromPoints(vertices)
      sensorGroup.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0x68cefa, transparent: true, opacity: 0.42 })))
    }
  }

  function updateVehicle(data, elapsed) {
    activeVehicle = data.vehicle ?? activeVehicle
    const isDrone = activeVehicle === 'drone'
    robot.visible = !isDrone
    drone.visible = isDrone
    const p = data.robot ?? data.start ?? { x: 2, y: 9, z: 1 }
    const x = worldX(p.x, dimensions.width)
    const z = worldZ(p.y, dimensions.height)
    if (isDrone) {
      const droneWorld = voxelPointToWorld(p, dimensions.width, dimensions.height, CELL, ALTITUDE_STEP)
      drone.position.set(droneWorld.x, Math.max(0.65, droneWorld.y), droneWorld.z)
      drone.rotation.y = -(data.heading ?? 0)
      if (!reducedMotion && data.running) {
        drone.userData.rotors.forEach((rotor, index) => { rotor.rotation.y += elapsed * (index % 2 ? -34 : 34) })
      }
    } else {
      robot.position.set(x, 0.02, z)
      robot.rotation.y = -(data.heading ?? 0)
      if (!reducedMotion && data.running) {
        robot.userData.wheels.forEach(wheel => { wheel.rotation.x += elapsed * 4.6 })
      }
    }
  }

  function resize() {
    const bounds = container.getBoundingClientRect()
    const w = Math.max(1, bounds.width)
    const h = Math.max(1, bounds.height)
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }

  function resetCamera() {
    camera.position.set(0, 17, 23)
    controls.target.set(0, 0.2, 0)
    controls.update()
  }

  function update(data) {
    if (!data) return
    lastState = data
    const w = data.width ?? dimensions.width
    const h = data.height ?? dimensions.height
    const mapData = {
      width: w,
      height: h,
      obstacles: data.obstacles ?? [],
      terrain: data.terrain ?? [],
      start: data.start ?? { x: 2, y: 9 },
      goal: data.goal ?? { x: 25, y: 9 }
    }
    const nextMap = JSON.stringify(mapData)
    if (nextMap !== mapSignature) {
      buildWarehouse(w, h)
      buildObstacles(mapData.obstacles, mapData.terrain)
      buildMarkers(mapData.start, mapData.goal)
      mapSignature = nextMap
      planSignature = ''
    }
    const nextPlan = JSON.stringify({ path: data.path ?? [], visited: data.visited ?? [], vehicle: data.vehicle })
    if (nextPlan !== planSignature) {
      buildPlan(data.path ?? [], data.visited ?? [], data.vehicle)
      planSignature = nextPlan
    }
    const riskKey = JSON.stringify({ zones: data.riskZones ?? [], mode: data.riskMode ?? 'AUTO', vehicle: data.vehicle })
    if (riskKey !== update.lastRiskKey) {
      buildRiskZones(data.riskZones ?? [], data.riskMode ?? 'AUTO')
      update.lastRiskKey = riskKey
    }
    const sensorKey = JSON.stringify(data.sensors ?? {})
    if (sensorKey !== update.lastSensorKey) {
      buildSensors(data.sensors ?? {})
      update.lastSensorKey = sensorKey
    }
    updateVehicle(data, 1 / 60)
  }

  const observer = new ResizeObserver(resize)
  observer.observe(container)
  resize()
  buildWarehouse(dimensions.width, dimensions.height)
  buildMarkers({ x: 2, y: 9 }, { x: 25, y: 9 })

  function render() {
    const delta = Math.min(clock.getDelta(), 0.05)
    controls.update()
    if (lastState) updateVehicle(lastState, delta)
    renderer.render(scene, camera)
    animationId = requestAnimationFrame(render)
  }
  render()
  onReady()

  return {
    update,
    resize,
    resetCamera,
    dispose() {
      cancelAnimationFrame(animationId)
      observer.disconnect()
      controls.dispose()
      renderer.dispose()
      pmrem.dispose()
      container.removeChild(renderer.domElement)
    }
  }
}
