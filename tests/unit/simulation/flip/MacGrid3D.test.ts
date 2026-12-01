import { describe, expect, it } from 'vitest'
import { EngineError } from '@/errors/EngineError/BaseError'
import { MacGrid3D, type MacGrid3DOptions } from '@/simulation/flip/MacGrid3D'
import { InvalidMacGridError } from '@/simulation/flip/errors/InvalidMacGridError'
import { ParticlePool } from '@/rendering/particles/ParticlePool'

// 测试夹具留在测试内：正式测试不依赖教学目录或正式 examples。
/**
 * 用 ParticlePool.readKinematics() 返回的两颗粒子的位置查询 MAC 网格地址。
 * @remarks
 * 本函数只展示定位，没有 P2G、压力或时间推进；不把格心写回粒子位置。
 * world 坐标在这个场景约定为米，网格也使用同一坐标系。
 */
function inspectABMacGrid() {
  const pool = new ParticlePool(2, 'world')
  try {
    pool.spawn({ position: [0.25, 0.5, 0.25] })
    pool.spawn({ position: [0.75, 0.5, 0.25], velocity: [2, -1, 0] })
    const batch = pool.readKinematics()
    const sourceRevision = pool.source.revision
    const grid = new MacGrid3D({ nx: 2, ny: 2, nz: 2, cellSize: 0.5 })
    const rows = batch.ids.map((id, row) => {
      const offset = row * 3
      const x = batch.positions[offset]!
      const y = batch.positions[offset + 1]!
      const z = batch.positions[offset + 2]!
      const cell = grid.findCell(x, y, z)
      if (cell === null) throw new Error(`Fixture particle ${id} is outside the grid`)
      const [i, j, k] = cell
      return {
        id,
        position: [x, y, z],
        cell,
        cellIndex: grid.cellIndex(i, j, k),
        center: grid.cellCenter(i, j, k),
        leftU: grid.uIndex(i, j, k),
        rightU: grid.uIndex(i + 1, j, k)
      }
    })
    return {
      rows,
      poolUnchanged: pool.kinematicsRevision === batch.revision,
      sourceUnchanged: pool.source.revision === sourceRevision
    }
  } finally {
    pool.dispose()
  }
}

/** 不对称尺寸防止把 v/w 的行跨度误写成 u；期望值由纸笔计算。 */
function grid(): MacGrid3D {
  return new MacGrid3D({ nx: 2, ny: 3, nz: 4, cellSize: 0.5 })
}

describe('MacGrid3D storage and addressing', () => {
  it('包含两侧边界面并分配独立连续速度数组', () => {
    const g = grid()
    expect([g.cellCount, g.u.length, g.v.length, g.w.length]).toEqual([24, 36, 32, 30])
    expect(g.velocityByteLength).toBe(784)
    expect(g.u).toBeInstanceOf(Float64Array)
    expect(g.v).toBeInstanceOf(Float64Array)
    expect(g.w).toBeInstanceOf(Float64Array)
    expect(g.u.every((value) => value === 0)).toBe(true)
    expect(g.v.every((value) => value === 0)).toBe(true)
    expect(g.w.every((value) => value === 0)).toBe(true)
    g.u[0] = 2
    expect(g.v[0]).toBe(0)
    expect(g.w[0]).toBe(0)
    expect(grid().u[0]).toBe(0)
  })

  /** 逐轴跳跃与右上后角能抓出 x/y/z 展平顺序和各数组跨度错误。 */
  it('cell、u、v、w 使用各自的 x 最快跨度', () => {
    const g = grid()
    expect([
      g.cellIndex(1, 0, 0),
      g.cellIndex(0, 1, 0),
      g.cellIndex(0, 0, 1),
      g.cellIndex(1, 2, 3)
    ]).toEqual([1, 2, 6, 23])
    expect([g.uIndex(1, 0, 0), g.uIndex(0, 1, 0), g.uIndex(0, 0, 1), g.uIndex(2, 2, 3)]).toEqual([
      1, 3, 9, 35
    ])
    expect([g.vIndex(1, 0, 0), g.vIndex(0, 1, 0), g.vIndex(0, 0, 1), g.vIndex(1, 3, 3)]).toEqual([
      1, 2, 8, 31
    ])
    expect([g.wIndex(1, 0, 0), g.wIndex(0, 1, 0), g.wIndex(0, 0, 1), g.wIndex(1, 2, 4)]).toEqual([
      1, 2, 6, 29
    ])
  })

  it('有效地址没有别名也没有遗漏', () => {
    const g = grid()
    for (const [sx, sy, sz, indexer, length] of [
      [2, 3, 4, g.cellIndex.bind(g), 24],
      [3, 3, 4, g.uIndex.bind(g), 36],
      [2, 4, 4, g.vIndex.bind(g), 32],
      [2, 3, 5, g.wIndex.bind(g), 30]
    ] as const) {
      const indices = new Set<number>()
      for (let k = 0; k < sz; k++)
        for (let j = 0; j < sy; j++) for (let i = 0; i < sx; i++) indices.add(indexer(i, j, k))
      expect(indices.size).toBe(length)
      expect(Math.min(...indices)).toBe(0)
      expect(Math.max(...indices)).toBe(length - 1)
    }
  })

  /** 输入 origin 的后续改动不能平移已经建立的网格。 */
  it('格心和三种面中心采用不同半格偏移，并复制 origin', () => {
    const origin: [number, number, number] = [10, -2, 4]
    const g = new MacGrid3D({ nx: 2, ny: 3, nz: 4, cellSize: 0.5, origin })
    origin[0] = 999
    expect(g.cellCenter(1, 2, 3)).toEqual([10.75, -0.75, 5.75])
    expect(g.uFaceCenter(2, 2, 3)).toEqual([11, -0.75, 5.75])
    expect(g.vFaceCenter(1, 3, 3)).toEqual([10.75, -0.5, 5.75])
    expect(g.wFaceCenter(1, 2, 4)).toEqual([10.75, -0.75, 6])
    expect(g.origin).toEqual([10, -2, 4])
    expect(Object.isFrozen(g.origin)).toBe(true)
    expect(g.findCell(10.75, -0.75, 5.75)).toEqual([1, 2, 3])
  })

  it('用运动状态批次定位两个粒子时，粒子位置和发布版本保持不变', () => {
    const result = inspectABMacGrid()
    expect(result.rows).toEqual([
      {
        id: 1,
        position: [0.25, 0.5, 0.25],
        cell: [0, 1, 0],
        cellIndex: 2,
        center: [0.25, 0.75, 0.25],
        leftU: 3,
        rightU: 4
      },
      {
        id: 2,
        position: [0.75, 0.5, 0.25],
        cell: [1, 1, 0],
        cellIndex: 3,
        center: [0.75, 0.75, 0.25],
        leftU: 4,
        rightU: 5
      }
    ])
    expect(result.poolUnchanged).toBe(true)
    expect(result.sourceUnchanged).toBe(true)
  })

  it('共享面是同一存储，正速度对左格流出、右格流入', () => {
    const g = new MacGrid3D({ nx: 2, ny: 1, nz: 1, cellSize: 0.5 })
    g.u[g.uIndex(1, 0, 0)] = 2
    const outA = (g.u[g.uIndex(1, 0, 0)]! - g.u[g.uIndex(0, 0, 0)]!) / g.cellSize
    const outB = (g.u[g.uIndex(2, 0, 0)]! - g.u[g.uIndex(1, 0, 0)]!) / g.cellSize
    expect([outA, outB, outA + outB]).toEqual([4, -4, 0])
  })

  it('半开域内部边界归右侧格，域外返回 null 而不 clamp', () => {
    const g = grid()
    expect(g.findCell(0, 0, 0)).toEqual([0, 0, 0])
    expect(g.findCell(0.5, 0.5, 0.5)).toEqual([1, 1, 1])
    expect(g.findCell(0.999, 1.499, 1.999)).toEqual([1, 2, 3])
    for (const p of [
      [-0.001, 0, 0],
      [1, 0, 0],
      [0, 1.5, 0],
      [0, 0, 2],
      [4, 4, 4]
    ]) {
      expect(g.findCell(p[0]!, p[1]!, p[2]!)).toBeNull()
    }
  })

  it.each([NaN, Infinity, -Infinity])('非有限位置 %s 是错误，不当成普通越界', (value) => {
    expect(() => grid().findCell(value, 0, 0)).toThrow(InvalidMacGridError)
  })

  /** 少检查一条轴就可能把无效地址折叠到下一行的合法元素。 */
  it.each([
    'cellIndex',
    'uIndex',
    'vIndex',
    'wIndex',
    'cellCenter',
    'uFaceCenter',
    'vFaceCenter',
    'wFaceCenter'
  ] as const)('%s 拒绝负数、小数、非有限值和各轴上界', (method) => {
    const g = grid()
    const name = method[0]
    const limits =
      name === 'u' ? [3, 3, 4] : name === 'v' ? [2, 4, 4] : name === 'w' ? [2, 3, 5] : [2, 3, 4]
    for (let axis = 0; axis < 3; axis++)
      for (const invalid of [-1, 0.5, NaN, Infinity, limits[axis]!]) {
        const ijk = [0, 0, 0]
        ijk[axis] = invalid
        expect(() => g[method](ijk[0]!, ijk[1]!, ijk[2]!)).toThrow(InvalidMacGridError)
      }
  })

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])('拒绝无效格子数 %s', (nx) => {
    expect(() => new MacGrid3D({ nx, ny: 1, nz: 1, cellSize: 0.5 })).toThrow(InvalidMacGridError)
  })
  it('ny/nz 也必须满足格子数约束', () => {
    expect(() => new MacGrid3D({ nx: 1, ny: 0, nz: 1, cellSize: 1 })).toThrow(InvalidMacGridError)
    expect(() => new MacGrid3D({ nx: 1, ny: 1, nz: 0, cellSize: 1 })).toThrow(InvalidMacGridError)
  })
  it.each([0, -1, NaN, Infinity, Number.MIN_VALUE])(
    '拒绝不能用于网格运算的 cellSize %s',
    (cellSize) => {
      expect(() => new MacGrid3D({ nx: 1, ny: 1, nz: 1, cellSize })).toThrow(InvalidMacGridError)
    }
  )
  it.each([null, [], [0, 0], [0, 0, NaN], [0, 0, 0, 0]])('拒绝无效 origin %j', (origin) => {
    expect(
      () =>
        new MacGrid3D({ nx: 1, ny: 1, nz: 1, cellSize: 1, origin } as unknown as MacGrid3DOptions)
    ).toThrow(InvalidMacGridError)
  })
  it.each([null, undefined, [], 3])('拒绝无效 options %j', (options) => {
    expect(() => new MacGrid3D(options as unknown as MacGrid3DOptions)).toThrow(InvalidMacGridError)
  })
  it('分配前拒绝不安全尺寸乘积、物理范围溢出及半格塌缩', () => {
    expect(
      () => new MacGrid3D({ nx: 100000000, ny: 100000000, nz: 100000000, cellSize: 1 })
    ).toThrow(InvalidMacGridError)
    expect(() => new MacGrid3D({ nx: 2, ny: 1, nz: 1, cellSize: Number.MAX_VALUE })).toThrow(
      InvalidMacGridError
    )
    expect(() => new MacGrid3D({ nx: 2, ny: 1, nz: 1, cellSize: 1, origin: [1e20, 0, 0] })).toThrow(
      InvalidMacGridError
    )
  })
  it('三数组预算在创建前验证，允许恰好满足所需字节', () => {
    const options = { nx: 2, ny: 3, nz: 4, cellSize: 0.5 }
    expect(() => new MacGrid3D({ ...options, maxVelocityBytes: 783 })).toThrow(InvalidMacGridError)
    expect(new MacGrid3D({ ...options, maxVelocityBytes: 784 }).velocityByteLength).toBe(784)
    expect(() => new MacGrid3D({ ...options, maxVelocityBytes: NaN })).toThrow(InvalidMacGridError)
    expect(
      () => new MacGrid3D({ ...options, maxVelocityBytes: null } as unknown as MacGrid3DOptions)
    ).toThrow(InvalidMacGridError)
  })
  it('错误复用 EngineError，提供稳定 code 和字段上下文', () => {
    try {
      new MacGrid3D({ nx: 0, ny: 1, nz: 1, cellSize: 1 })
      throw new Error('should reject')
    } catch (error) {
      expect(error).toBeInstanceOf(EngineError)
      expect(error).toBeInstanceOf(InvalidMacGridError)
      expect((error as EngineError).code).toBe('INVALID_MAC_GRID')
      expect((error as EngineError).context?.fieldName).toBe('nx')
    }
  })
})
