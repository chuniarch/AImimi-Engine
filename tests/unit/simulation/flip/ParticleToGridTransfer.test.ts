import { describe, expect, it } from 'vitest'
import { EngineError } from '@/errors/EngineError/BaseError'
import { ParticlePool } from '@/rendering/particles/ParticlePool'
import { MacGrid3D } from '@/simulation/flip/MacGrid3D'
import {
  ParticleToGridTransfer,
  type P2GParticleData
} from '@/simulation/flip/ParticleToGridTransfer'
import { InvalidParticleToGridError } from '@/simulation/flip/errors/InvalidParticleToGridError'

/** A/B 沿用上课位置；本课刻意改成不同的 x 速度，以看清加权平均。 */
function ab(): P2GParticleData {
  return {
    count: 2,
    positions: new Float32Array([0.25, 0.5, 0.25, 0.75, 0.5, 0.25]),
    velocities: new Float32Array([2, 0, 0, 6, 0, 0])
  }
}

function fixture() {
  const grid = new MacGrid3D({ nx: 2, ny: 2, nz: 2, cellSize: 0.5 })
  return { grid, transfer: new ParticleToGridTransfer(grid) }
}

/** 记录速度、权重和有效性；失败不能留下“旧速度配新权重”的混合状态。 */
function snapshot(f: ReturnType<typeof fixture>) {
  return [
    f.grid.u,
    f.grid.v,
    f.grid.w,
    f.transfer.u.weightSums,
    f.transfer.v.weightSums,
    f.transfer.w.weightSums,
    f.transfer.u.valid,
    f.transfer.v.valid,
    f.transfer.w.valid
  ].map((a) => Array.from(a))
}

describe('ParticleToGridTransfer equal-mass trilinear P2G', () => {
  it('A/B 对共享 u 面分别贡献 0.25，归一化后为 4m/s', () => {
    const f = fixture()
    const input = ab()
    f.transfer.transfer(input)
    expect(Array.from(f.grid.u)).toEqual([2, 4, 6, 2, 4, 6, 0, 0, 0, 0, 0, 0])
    expect(Array.from(f.transfer.u.weightSums)).toEqual([
      0.25, 0.5, 0.25, 0.25, 0.5, 0.25, 0, 0, 0, 0, 0, 0
    ])
    expect(Array.from(f.transfer.u.valid)).toEqual([1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0])
    expect(Array.from(input.positions)).toEqual(Array.from(ab().positions))
    expect(Array.from(input.velocities)).toEqual(Array.from(ab().velocities))
  })

  /** 相距不等的两颗粒子，能抓出“对所有邻居都等分”或“直接平均粒子”的错误。 */
  it('距离改变时按不同权重平均，不能固定除以粒子数', () => {
    const f = fixture()
    const data = ab()
    data.positions[0] = 0.125
    f.transfer.transfer(data)
    expect(f.transfer.u.weightSums[1]).toBe(0.375)
    expect(f.grid.u[1]).toBeCloseTo(14 / 3, 12)
    expect(f.grid.u[0]).toBe(2)
  })

  /** 三个分量分别使用半格偏移；期望表由纸笔计算，不调用生产权重函数。 */
  it('单粒子完整八邻域的 u/v/w 权重和各自布局正确', () => {
    const f = fixture()
    f.transfer.transfer({
      count: 1,
      positions: new Float32Array([0.375, 0.375, 0.375]),
      velocities: new Float32Array([2, -3, 5])
    })
    expect(Array.from(f.transfer.u.weightSums)).toEqual([
      0.140625, 0.421875, 0, 0.046875, 0.140625, 0, 0.046875, 0.140625, 0, 0.015625, 0.046875, 0
    ])
    expect(Array.from(f.transfer.v.weightSums)).toEqual([
      0.140625, 0.046875, 0.421875, 0.140625, 0, 0, 0.046875, 0.015625, 0.140625, 0.046875, 0, 0
    ])
    expect(Array.from(f.transfer.w.weightSums)).toEqual([
      0.140625, 0.046875, 0.046875, 0.015625, 0.421875, 0.140625, 0.140625, 0.046875, 0, 0, 0, 0
    ])
    for (const [meta, values, expected] of [
      [f.transfer.u, f.grid.u, 2],
      [f.transfer.v, f.grid.v, -3],
      [f.transfer.w, f.grid.w, 5]
    ] as const) {
      expect(meta.weightSums.reduce((a, b) => a + b, 0)).toBe(1)
      for (let i = 0; i < values.length; i++) {
        expect(meta.valid[i]).toBe(meta.weightSums[i]! > 0 ? 1 : 0)
        expect(values[i]).toBe(meta.valid[i] ? expected : 0)
      }
    }
  })

  it('零速度但有权重的面有效；无人贡献的零占位无效', () => {
    const f = fixture()
    f.transfer.transfer(ab())
    expect(f.grid.v[2]).toBe(0)
    expect(f.transfer.v.weightSums[2]).toBe(1)
    expect(f.transfer.v.valid[2]).toBe(1)
    expect(f.grid.v[0]).toBe(0)
    expect(f.transfer.v.valid[0]).toBe(0)
  })

  it('重复 transfer 不叠加上一轮权重；工作数组复用', () => {
    const f = fixture()
    const weights = f.transfer.u.weightSums
    const valid = f.transfer.u.valid
    f.transfer.transfer(ab())
    const expected = snapshot(f)
    f.transfer.transfer(ab())
    expect(snapshot(f)).toEqual(expected)
    expect(f.transfer.u.weightSums).toBe(weights)
    expect(f.transfer.u.valid).toBe(valid)
  })

  it('活跃数变为零时，速度占位、权重和有效性全部清空', () => {
    const f = fixture()
    f.transfer.transfer(ab())
    f.transfer.transfer({
      count: 0,
      positions: new Float32Array(0),
      velocities: new Float32Array(0)
    })
    expect(snapshot(f).every((a) => a.every((v) => v === 0))).toBe(true)
  })

  it('先回收 A 后，直接接受池的紧凑 B 批次，不使用 ID 作为数组地址', () => {
    const f = fixture()
    const pool = new ParticlePool(2, 'world')
    try {
      const a = pool.spawn({ position: [0.25, 0.5, 0.25], velocity: [2, 0, 0] })
      const b = pool.spawn({ position: [0.75, 0.5, 0.25], velocity: [6, 0, 0] })
      pool.release(a)
      const batch = pool.readKinematics()
      const before = pool.read(b)
      const sourceRevision = pool.source.revision
      f.transfer.transfer(batch)
      expect(batch.ids).toEqual([b])
      expect(f.grid.u[4]).toBe(6)
      expect(f.grid.u[3]).toBe(0)
      expect(f.transfer.u.valid[3]).toBe(0)
      expect(pool.read(b)).toEqual(before)
      expect(pool.kinematicsRevision).toBe(batch.revision)
      expect(pool.source.revision).toBe(sourceRevision)
      // P2G 只读批次，仍可以由原池接受它。
      pool.commitKinematics(batch)
    } finally {
      pool.dispose()
    }
  })

  it('原点平移与格长改变不改变相同归一坐标的权重', () => {
    const g = new MacGrid3D({ nx: 2, ny: 2, nz: 2, cellSize: 2, origin: [10, -2, 4] })
    const t = new ParticleToGridTransfer(g)
    t.transfer({
      count: 2,
      positions: new Float32Array([11, 0, 5, 13, 0, 5]),
      velocities: ab().velocities
    })
    const f = fixture()
    f.transfer.transfer(ab())
    expect(Array.from(g.u)).toEqual(Array.from(f.grid.u))
    expect(Array.from(t.u.weightSums)).toEqual(Array.from(f.transfer.u.weightSums))
  })

  /** 有限网格截断支撑，不 clamp 粒子，不把漏掉的权重重新分给边界面。 */
  it('原点粒子的每分量仅剩 0.25 支撑权重，仍归一化为原速度', () => {
    const f = fixture()
    f.transfer.transfer({
      count: 1,
      positions: new Float32Array([0, 0, 0]),
      velocities: new Float32Array([2, -3, 5])
    })
    for (const [meta, values, expected] of [
      [f.transfer.u, f.grid.u, 2],
      [f.transfer.v, f.grid.v, -3],
      [f.transfer.w, f.grid.w, 5]
    ] as const) {
      expect(meta.weightSums[0]).toBe(0.25)
      expect(meta.weightSums.reduce((a, b) => a + b, 0)).toBe(0.25)
      expect(values[0]).toBe(expected)
      expect(meta.valid.reduce((a, b) => a + b, 0)).toBe(1)
    }
  })

  it('非对称网格仍对所有有效面保持同一个常量速度', () => {
    const g = new MacGrid3D({ nx: 2, ny: 3, nz: 4, cellSize: 0.5 })
    const t = new ParticleToGridTransfer(g)
    t.transfer({
      count: 2,
      positions: new Float32Array([0.375, 0.625, 1.125, 0.625, 1.125, 1.625]),
      velocities: new Float32Array([2, -3, 5, 2, -3, 5])
    })
    for (const [meta, values, expected] of [
      [t.u, g.u, 2],
      [t.v, g.v, -3],
      [t.w, g.w, 5]
    ] as const) {
      expect(meta.valid.some((x) => x === 1)).toBe(true)
      for (let i = 0; i < values.length; i++) if (meta.valid[i]) expect(values[i]).toBe(expected)
    }
  })

  it.each([
    null,
    undefined,
    [],
    { count: -1 },
    { count: 0.5 },
    { count: NaN },
    { count: Number.MAX_SAFE_INTEGER },
    { count: 1, positions: [0, 0, 0], velocities: new Float32Array(3) },
    { count: 1, positions: new Float64Array(3), velocities: new Float32Array(3) },
    { count: 1, positions: new Float32Array(3), velocities: new Float32Array(2) },
    { count: 1, positions: new Float32Array(6), velocities: new Float32Array(3) }
  ])('拒绝无效输入 %j，保留已有网格与传输元数据', (value) => {
    const f = fixture()
    f.transfer.transfer(ab())
    const before = snapshot(f)
    expect(() => f.transfer.transfer(value as P2GParticleData)).toThrow(InvalidParticleToGridError)
    expect(snapshot(f)).toEqual(before)
  })

  it.each(['position-nan', 'velocity-nan', 'velocity-infinity', 'outside-min', 'outside-max'])(
    '后一颗粒子无效 %s 时，不能先清空或改写 A 的结果',
    (kind) => {
      const f = fixture()
      f.transfer.transfer(ab())
      const before = snapshot(f)
      const data = ab()
      if (kind === 'position-nan') data.positions[4] = NaN
      if (kind === 'velocity-nan') data.velocities[4] = NaN
      if (kind === 'velocity-infinity') data.velocities[4] = Infinity
      if (kind === 'outside-min') data.positions[3] = -0.25
      if (kind === 'outside-max') data.positions[3] = 1
      expect(() => f.transfer.transfer(data)).toThrow(InvalidParticleToGridError)
      expect(snapshot(f)).toEqual(before)
    }
  )

  it('拒绝共享内存输入，不能把单线程验证当成跨线程快照协议', () => {
    const f = fixture()
    f.transfer.transfer(ab())
    const before = snapshot(f)
    const data = ab()
    const positions = new Float32Array(new SharedArrayBuffer(data.positions.byteLength))
    positions.set(data.positions)
    expect(() => f.transfer.transfer({ ...data, positions })).toThrow(InvalidParticleToGridError)
    expect(snapshot(f)).toEqual(before)
  })

  it('工作区预算包含 sums、weights、valid，超限在分配前拒绝', () => {
    const g = new MacGrid3D({ nx: 2, ny: 2, nz: 2, cellSize: 0.5 })
    expect(() => new ParticleToGridTransfer(g, 611)).toThrow(InvalidParticleToGridError)
    expect(new ParticleToGridTransfer(g, 612).workspaceByteLength).toBe(612)
    expect(() => new ParticleToGridTransfer(g, NaN)).toThrow(InvalidParticleToGridError)
    expect(() => new ParticleToGridTransfer(null as unknown as MacGrid3D)).toThrow(
      InvalidParticleToGridError
    )
  })

  it('领域错误沿用 EngineError 并保留字段和原因', () => {
    const error = new InvalidParticleToGridError('positions', 'outside domain')
    expect(error).toBeInstanceOf(EngineError)
    expect(error.code).toBe('INVALID_PARTICLE_TO_GRID')
    expect(error.context).toEqual({ fieldName: 'positions', reason: 'outside domain' })
    expect(Object.isFrozen(error.context)).toBe(true)
  })
})
