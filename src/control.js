const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value))

export function wrapAngle(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle))
}

export function pidControlStep({
  targetHeading,
  heading,
  dt,
  memory = { integral: 0, previousError: 0 },
  kp = 2.6,
  ki = 0.08,
  kd = 0.16,
  maxAngularVelocity = 2.4
}) {
  const safeDt = clamp(Number(dt) || 0, 0.001, 0.1)
  const error = wrapAngle(targetHeading - heading)
  const integral = clamp((memory.integral ?? 0) + error * safeDt, -1.5, 1.5)
  const derivative = (error - (memory.previousError ?? error)) / safeDt
  const angularVelocity = clamp(kp * error + ki * integral + kd * derivative, -maxAngularVelocity, maxAngularVelocity)
  return {
    angularVelocity,
    headingError: error,
    memory: { integral, previousError: error }
  }
}

function obstaclePenalty(point, obstacles, radius = 1.15) {
  let penalty = 0
  for (const key of obstacles) {
    const [x, y] = key.split(',').map(Number)
    const distance = Math.hypot(point.x - x, point.y - y)
    if (distance < radius) penalty += ((radius - distance) / radius) ** 2 * 5
  }
  return penalty
}

export function chooseMpcControl({
  position,
  heading,
  target,
  nextTarget = target,
  obstacles = new Set(),
  maxSpeed = 1.8,
  maxAngularVelocity = 2.4,
  horizon = 7,
  predictionStep = 0.12
}) {
  const targetHeading = Math.atan2(target.y - position.y, target.x - position.x)
  const desiredHeadingAtHorizon = Math.atan2(nextTarget.y - target.y, nextTarget.x - target.x)
  const angularCandidates = [-1, -0.5, 0, 0.5, 1].map(scale => scale * maxAngularVelocity)
  const speedCandidates = [0.35, 0.65, 1].map(scale => scale * maxSpeed)
  let best = { linearVelocity: 0, angularVelocity: 0, predictedCost: Infinity }

  for (const angularVelocity of angularCandidates) {
    for (const linearVelocity of speedCandidates) {
      let predicted = { ...position }
      let predictedHeading = heading
      let cost = 0
      for (let step = 0; step < horizon; step += 1) {
        predictedHeading = wrapAngle(predictedHeading + angularVelocity * predictionStep)
        predicted = {
          x: predicted.x + Math.cos(predictedHeading) * linearVelocity * predictionStep,
          y: predicted.y + Math.sin(predictedHeading) * linearVelocity * predictionStep
        }
        const remaining = Math.hypot(target.x - predicted.x, target.y - predicted.y)
        cost += remaining * remaining * 0.035 + obstaclePenalty(predicted, obstacles) * 0.18
      }
      const terminalHeadingError = wrapAngle(desiredHeadingAtHorizon - predictedHeading)
      cost += Math.hypot(target.x - predicted.x, target.y - predicted.y) ** 2
      cost += terminalHeadingError ** 2 * 0.45
      cost += angularVelocity ** 2 * 0.025
      cost += (maxSpeed - linearVelocity) ** 2 * 0.08
      if (cost < best.predictedCost) best = { linearVelocity, angularVelocity, predictedCost: cost }
    }
  }

  return { ...best, targetHeading }
}
