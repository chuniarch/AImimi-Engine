import { afterEach, describe, expect, it } from 'vitest'
import { ParticlePool } from '@/rendering/particles/ParticlePool'
import { InvalidParticleError } from '@/rendering/core/errors/InvalidParticleError'
import { ResourceDisposedError } from '@/rendering/core/errors'
import type { Vec3Tuple } from '@/rendering/core/math/tuples'

const pools: ParticlePool[] = []
/** 测试自己管理临时资源，不往业务类里添加测试专用清理入口。 */
function createPool(capacity: number): ParticlePool {
  const pool = new ParticlePool(capacity)
  pools.push(pool)
  return pool
}
afterEach(() => {
  for (const pool of pools.splice(0)) pool.dispose()
})

describe('ParticlePool velocity storage', () => {
  /** 防止把所有速度写到槽 0；A/B 必须仍沿用原有唯一身份分配。 */
  it('A 默认静止，B 的速度属于自己的槽，并且不会自动改变位置', () => {
    const pool = createPool(2)
    const a = pool.spawn({ position: [0.25, 0.5, 0.25] })
    const b = pool.spawn({ position: [0.75, 0.5, 0.25], velocity: [2, -1, 0] })
    expect(pool.read(a)).toMatchObject({ id: 1, slot: 0, velocity: [0, 0, 0] })
    expect(pool.read(b)).toMatchObject({
      id: 2,
      slot: 1,
      velocity: [2, -1, 0],
      position: [0.75, 0.5, 0.25]
    })
    pool.setVelocity(b, [-2, 3, 0.5])
    expect(pool.read(b).velocity).toEqual([-2, 3, 0.5])
    expect(pool.read(a).velocity).toEqual([0, 0, 0])
    expect(pool.read(b).position).toEqual([0.75, 0.5, 0.25])
  })

  /** 防止复用 A 的槽时把 A 的旧速度交给 C，或让旧 ID 修改新生命周期。 */
  it('C 复用 A 的槽时初始化为零速度，旧 A 不能修改 C', () => {
    const pool = createPool(1)
    const a = pool.spawn({ position: [0, 0, 0], velocity: [4, -3, 2] })
    const slot = pool.read(a).slot
    pool.release(a)
    const c = pool.spawn({ position: [1, 1, 1] })
    expect(c).not.toBe(a)
    expect(pool.read(c)).toMatchObject({ slot, velocity: [0, 0, 0] })
    expect(() => pool.setVelocity(a, [9, 9, 9])).toThrow(InvalidParticleError)
    expect(pool.read(c).velocity).toEqual([0, 0, 0])
  })

  /** 移除验证或先分配再验证会吞槽/ID；覆盖 JS 调用者可能带来的无效值。 */
  it.each(
    [null, [NaN, 0, 0], [Infinity, 0, 0], [1e40, 0, 0], [1, 2], ['1', 0, 0]].map((invalid) => ({
      invalid
    }))
  )('非法初速度 $invalid 不消费槽或 ID', ({ invalid }) => {
    const pool = createPool(1)
    expect(() =>
      pool.spawn({ position: [0, 0, 0], velocity: invalid as unknown as Vec3Tuple })
    ).toThrow(InvalidParticleError)
    expect(pool.count).toBe(0)
    const id = pool.spawn({ position: [0, 0, 0] })
    expect(pool.read(id)).toMatchObject({ id: 1, slot: 0, velocity: [0, 0, 0] })
  })

  /** 防止逐分量写入中途报错后留下半个向量，且失败不能发布半步显示数据。 */
  it('修改速度失败时保留原值与已发布状态', () => {
    const pool = createPool(1)
    const a = pool.spawn({ position: [0, 1, 0], velocity: [1, 2, 3] })
    pool.publish(0)
    const revision = pool.source.revision
    expect(() => pool.setVelocity(a, [9, Infinity, 9])).toThrow(InvalidParticleError)
    expect(pool.read(a).velocity).toEqual([1, 2, 3])
    expect(pool.source.revision).toBe(revision)
  })

  /** 防止保存输入引用或把内部数组直接返回；数值继续遵循池的 Float32 语义。 */
  it('输入与读取记录独立，旧读取结果不随下一次修改变化', () => {
    const pool = createPool(1)
    const input: [number, number, number] = [0.1, -2, 3]
    const a = pool.spawn({ position: [0, 0, 0], velocity: input })
    input[0] = 99
    const old = pool.read(a)
    expect(old.velocity).toEqual([0.10000000149011612, -2, 3])
    expect(Reflect.set(old.velocity, '0', 77)).toBe(false)
    pool.setVelocity(a, [5, 6, 7])
    expect(old.velocity).toEqual([0.10000000149011612, -2, 3])
    expect(pool.read(a).velocity).toEqual([5, 6, 7])
  })

  /** 速度修改不应暗中触发绘制发布；显示沿用同一套 ID 和位置。 */
  it('setVelocity 不发布，显式 publish 沿用粒子身份', () => {
    const pool = createPool(1)
    const a = pool.spawn({ position: [0, 1, 0], velocity: [0, -1, 0] })
    pool.setVelocity(a, [0, -2, 0])
    expect(pool.source.revision).toBe(0)
    pool.publish(0.1)
    const snapshot = pool.source.copySnapshot()
    expect(snapshot.ids).toEqual([a])
    expect(snapshot.slots).toEqual([0])
    expect(snapshot.positions).toEqual(new Float32Array([0, 1, 0]))
  })

  /** 新入口必须遵守 Resource 释放契约，不能重新写入已释放池。 */
  it('释放后拒绝修改速度', () => {
    const pool = createPool(1)
    const a = pool.spawn({ position: [0, 0, 0] })
    pool.dispose()
    expect(() => pool.setVelocity(a, [1, 0, 0])).toThrow(ResourceDisposedError)
  })
})
