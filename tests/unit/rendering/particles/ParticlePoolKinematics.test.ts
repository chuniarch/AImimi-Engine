import { afterEach, describe, expect, it } from 'vitest'
import { ParticlePool } from '@/rendering/particles/ParticlePool'
import type { ParticleKinematicsBatch } from '@/rendering/particles/ParticleKinematicsBatch'
import { InvalidParticleError } from '@/rendering/core/errors/InvalidParticleError'
import { ResourceDisposedError } from '@/rendering/core/errors'

const pools: ParticlePool[] = []
/** 使用真实池和 Resource；本测试不 mock 任何提交行为。 */
function makePool(capacity = 2): ParticlePool {
  const pool = new ParticlePool(capacity, 'world')
  pools.push(pool)
  return pool
}
function makeAB() {
  const pool = makePool()
  const a = pool.spawn({ position: [0.25, 0.5, 0.25] })
  const b = pool.spawn({ position: [0.75, 0.5, 0.25], velocity: [2, -1, 0] })
  return { pool, a, b }
}
afterEach(() => {
  for (const pool of pools.splice(0)) pool.dispose()
})

describe('ParticlePool kinematics batch', () => {
  /** 捕捉错位布局、漏读速度或把内部数组暴露给工作区。 */
  it('A/B 紧凑读取且修改工作区不会写穿到池', () => {
    const { pool, a, b } = makeAB()
    const batch = pool.readKinematics()
    expect(batch.count).toBe(2)
    expect(batch.ids).toEqual([a, b])
    expect(batch.revision).toBe(pool.kinematicsRevision)
    expect(batch.positions).toEqual(new Float32Array([0.25, 0.5, 0.25, 0.75, 0.5, 0.25]))
    expect(batch.velocities).toEqual(new Float32Array([0, 0, 0, 2, -1, 0]))
    batch.positions[3] = 9
    batch.velocities[4] = 8
    expect(pool.read(b)).toMatchObject({ position: [0.75, 0.5, 0.25], velocity: [2, -1, 0] })
    expect(pool.readKinematics().positions[3]).toBe(0.75)
  })

  /** 捕捉逐粒子更新只提交位置、忘记速度，或错误触发显示 publish。 */
  it('一起提交位置与速度；仍需显式 publish 才改变显示快照', () => {
    const { pool, a, b } = makeAB()
    pool.publish(0)
    const sourceRevision = pool.source.revision
    const batch = pool.readKinematics()
    batch.positions.set([1.25, 0.25, 0.25], 3)
    batch.velocities.set([4, 0, -2], 3)
    pool.commitKinematics(batch)
    expect(pool.read(a).position).toEqual([0.25, 0.5, 0.25])
    expect(pool.read(b)).toMatchObject({
      id: b,
      slot: 1,
      position: [1.25, 0.25, 0.25],
      velocity: [4, 0, -2]
    })
    expect(pool.kinematicsRevision).toBe(batch.revision + 1)
    expect(pool.source.revision).toBe(sourceRevision)
    expect(pool.source.copySnapshot().positions[3]).toBe(0.75)
    batch.positions[3] = 99
    batch.velocities[3] = 99
    expect(pool.read(b).position[0]).toBe(1.25)
    expect(pool.read(b).velocity[0]).toBe(4)
    pool.publish(0.25)
    expect(pool.source.copySnapshot().positions[3]).toBe(1.25)
  })

  /** 捕捉把 batch row 当成 slot、把紧凑数组直接覆盖池前缀的错误。 */
  it('A 删除后 B 处于工作行 0，但仍提交回 slot 1', () => {
    const { pool, a, b } = makeAB()
    pool.release(a)
    const batch = pool.readKinematics()
    expect(batch.ids).toEqual([b])
    expect(batch.count).toBe(1)
    expect(batch.positions).toEqual(new Float32Array([0.75, 0.5, 0.25]))
    batch.positions.set([1, 2, 3])
    batch.velocities.set([4, 5, 6])
    pool.commitKinematics(batch)
    expect(pool.read(b)).toMatchObject({ slot: 1, position: [1, 2, 3], velocity: [4, 5, 6] })
    const c = pool.spawn({ position: [7, 8, 9] })
    expect(pool.read(c).slot).toBe(0)
    expect(pool.read(b).position).toEqual([1, 2, 3])
  })

  /** 后面一个粒子非法时，前面的合法粒子也不能提前写回；失败后允许修正重试。 */
  it.each(['positions', 'velocities'] as const)(
    '%s 中 B 的 NaN 拒绝整批，修正后可重试',
    (field) => {
      const { pool, a, b } = makeAB()
      const beforeA = pool.read(a),
        beforeB = pool.read(b)
      const batch = pool.readKinematics()
      batch.positions.set([9, 8, 7], 0)
      batch.velocities.set([6, 5, 4], 0)
      batch[field][5] = NaN
      expect(() => pool.commitKinematics(batch)).toThrow(InvalidParticleError)
      expect(pool.read(a)).toEqual(beforeA)
      expect(pool.read(b)).toEqual(beforeB)
      expect(pool.kinematicsRevision).toBe(batch.revision)
      batch[field][5] = 0
      pool.commitKinematics(batch)
      expect(pool.read(a).position).toEqual([9, 8, 7])
      expect(pool.read(a).velocity).toEqual([6, 5, 4])
    }
  )

  /** Float32 计算溢出不能被作为有效物理结果提交。 */
  it('拒绝 Float32 溢出产生的 Infinity', () => {
    const { pool, b } = makeAB()
    const batch = pool.readKinematics()
    batch.velocities[3] = 1e40
    expect(() => pool.commitKinematics(batch)).toThrow(InvalidParticleError)
    expect(pool.read(b).velocity).toEqual([2, -1, 0])
  })

  /** 读批次之后的单粒子修改应让旧计算过期，不能静默覆盖较新的值。 */
  it.each(['position', 'velocity'] as const)('单粒子 %s 修改使旧批次过期', (field) => {
    const { pool, b } = makeAB()
    const batch = pool.readKinematics()
    if (field === 'position') pool.setPosition(b, [8, 8, 8])
    else pool.setVelocity(b, [8, 8, 8])
    const current = pool.read(b)
    expect(() => pool.commitKinematics(batch)).toThrow(InvalidParticleError)
    expect(pool.read(b)).toEqual(current)
  })

  /** 捕捉 A 被 C 替换但旧批次仍把 A 的数写入 C 槽位的 ABA 问题。 */
  it('A 删除、C 复用其槽位后拒绝旧批次', () => {
    const { pool, a, b } = makeAB()
    const batch = pool.readKinematics()
    pool.release(a)
    const c = pool.spawn({ position: [7, 7, 7], velocity: [8, 8, 8] })
    const current = pool.read(c)
    expect(() => pool.commitKinematics(batch)).toThrow(InvalidParticleError)
    expect(pool.read(c)).toEqual(current)
    expect(pool.read(b).position).toEqual([0.75, 0.5, 0.25])
  })

  it('仅新增或仅删除粒子也使旧批次过期', () => {
    const pool = makePool(3)
    const a = pool.spawn({ position: [0, 0, 0] })
    const first = pool.readKinematics()
    pool.spawn({ position: [1, 0, 0] })
    expect(() => pool.commitKinematics(first)).toThrow(InvalidParticleError)
    const second = pool.readKinematics()
    pool.release(a)
    expect(() => pool.commitKinematics(second)).toThrow(InvalidParticleError)
  })

  /** 版本相同不足以证明来自本池；避免别的池 ID=1 覆盖本池 ID=1。 */
  it('拒绝另一个池发出的同版本批次', () => {
    const left = makeAB(),
      right = makeAB()
    expect(left.pool.kinematicsRevision).toBe(right.pool.kinematicsRevision)
    const batch = left.pool.readKinematics()
    expect(() => right.pool.commitKinematics(batch)).toThrow(InvalidParticleError)
    left.pool.commitKinematics(batch)
  })

  /** 形状相同或复制外壳不是本池发出的工作批次。 */
  it('拒绝展开复制的批次外壳', () => {
    const { pool } = makeAB()
    const batch = pool.readKinematics()
    expect(() => pool.commitKinematics({ ...batch })).toThrow(InvalidParticleError)
    pool.commitKinematics(batch)
  })
  it.each([{ value: null }, { value: undefined }, { value: {} }])(
    '拒绝未签发的批次 $value',
    ({ value }) => {
      const { pool } = makeAB()
      expect(() => pool.commitKinematics(value as ParticleKinematicsBatch)).toThrow(
        InvalidParticleError
      )
    }
  )

  /** 防止重复应用同一旧计算，以及并行读出的另一个批次覆盖先提交的结果。 */
  it('成功提交后本批次和同版本另一批次都不能再次提交', () => {
    const { pool } = makeAB()
    const first = pool.readKinematics(),
      second = pool.readKinematics()
    pool.commitKinematics(first)
    expect(() => pool.commitKinematics(first)).toThrow(InvalidParticleError)
    expect(() => pool.commitKinematics(second)).toThrow(InvalidParticleError)
  })

  /** 发布显示快照不应冒充物理状态修改；无效输入和不存在的 release 也不应污染版本。 */
  it('只读、publish 和失败修改不让当前批次过期', () => {
    const { pool, b } = makeAB()
    const batch = pool.readKinematics()
    pool.read(b)
    pool.publish(0)
    expect(pool.release(999)).toBe(false)
    expect(() => pool.setPosition(b, [NaN, 0, 0])).toThrow(InvalidParticleError)
    expect(() => pool.setVelocity(b, [NaN, 0, 0])).toThrow(InvalidParticleError)
    expect(() => pool.spawn({ position: [NaN, 0, 0] })).toThrow(InvalidParticleError)
    expect(pool.kinematicsRevision).toBe(batch.revision)
    pool.commitKinematics(batch)
  })

  /** 防止外部替换寻址元数据；数值数组则刻意允许写候选状态。 */
  it('冻结批次外壳和 ID 列表，保留工作数组可写', () => {
    const { pool } = makeAB()
    const batch = pool.readKinematics()
    expect(Reflect.set(batch, 'count', 1)).toBe(false)
    expect(Reflect.set(batch, 'positions', new Float32Array(3))).toBe(false)
    expect(Reflect.set(batch.ids, '0', 999)).toBe(false)
    batch.positions[0] = 9
    expect(batch.positions[0]).toBe(9)
  })

  /** 所有数组都可以为空；成功提交仍代表一次提交，随后不能重复。 */
  it('空池可以读取、提交空批次', () => {
    const pool = makePool()
    const batch = pool.readKinematics()
    expect(batch.count).toBe(0)
    expect(batch.ids).toEqual([])
    expect(batch.positions.length).toBe(0)
    expect(batch.velocities.length).toBe(0)
    pool.commitKinematics(batch)
    expect(pool.kinematicsRevision).toBe(batch.revision + 1)
    expect(() => pool.commitKinematics(batch)).toThrow(InvalidParticleError)
  })

  /** 外部将工作 buffer 转移走后，拒绝不完整数据，不能半写池。 */
  it('工作数组被 detach 后拒绝提交', () => {
    const { pool, a } = makeAB()
    const before = pool.read(a)
    const batch = pool.readKinematics()
    structuredClone(batch.positions.buffer, { transfer: [batch.positions.buffer as ArrayBuffer] })
    expect(() => pool.commitKinematics(batch)).toThrow(InvalidParticleError)
    expect(pool.read(a)).toEqual(before)
  })

  /** Resource 生命周期继续约束两个新入口。 */
  it('释放后拒绝读取或提交未完成批次', () => {
    const { pool } = makeAB()
    const batch = pool.readKinematics()
    pool.dispose()
    expect(() => pool.readKinematics()).toThrow(ResourceDisposedError)
    expect(() => pool.commitKinematics(batch)).toThrow(ResourceDisposedError)
  })
})
