import { it } from 'vitest'
import assert from 'node:assert/strict'
import { createFlipDamBreakScene } from '@/scenes/particles/createFlipDamBreakScene'

it('从静止推进溃坝两秒，保持粒子数、箱壁约束并降低散度', () => {
  const { solver, pool, scene } = createFlipDamBreakScene(1.7)
  function measure() {
    const state = pool.readKinematics()
    assert.equal(state.count, 2400)
    let right = 0,
      meanY = 0,
      topRight = 0,
      rightCount = 0
    for (let i = 0; i < state.positions.length; i += 3) {
      const x = state.positions[i]!,
        y = state.positions[i + 1]!,
        z = state.positions[i + 2]!
      assert.ok(x > 0 && x < 2 && y > 0 && y < 1.4 && z > 0 && z < 0.6)
      right = Math.max(right, x)
      meanY += y / state.count
      if (x > 1.75) {
        topRight = Math.max(y, topRight)
        rightCount++
      }
    }
    assert.ok(state.velocities.every(Number.isFinite))
    return { right, meanY, topRight, rightCount }
  }
  try {
    const start = measure()
    let crest = 0,
      firstArrival = -1,
      worstRatio = 0
    for (let i = 1; i <= 240; i++) {
      solver.step()
      if (solver.projection.beforeRms > 1e-4)
        worstRatio = Math.max(worstRatio, solver.projection.afterRms / solver.projection.beforeRms)
      const m = measure()
      if (m.rightCount > 10 && firstArrival < 0) firstArrival = i
      crest = Math.max(crest, m.topRight)
    }
    assert.ok(firstArrival > 0 && firstArrival < 180)
    assert.ok(crest > 0.25)
    assert.ok(measure().meanY < start.meanY)
    assert.ok(worstRatio < 0.1)
  } finally {
    scene.dispose()
  }
}, 30000)
