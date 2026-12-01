import { describe, expect, it } from 'vitest'
import { ParticlePool } from '@/rendering/particles/ParticlePool'
import { InvalidParticleError } from '@/rendering/core/errors/InvalidParticleError'
import { ResourceDisposedError } from '@/rendering/core/errors'

describe('ParticlePool optional lifetime owner', () => {
  /** ID 属于生命周期，slot 属于存储；C 复用 A 的 slot 不能复用 A 的 ID。 */
  it('A/B/C 回收和复用，B 身份不变，publish 才更新可消费状态', () => {
    const pool = new ParticlePool(2)
    const a = pool.spawn({ position: [0, 0, 0] })
    const b = pool.spawn({ position: [1, 0, 0] })
    expect(pool.source.copySnapshot().slots).toEqual([])
    pool.publish(0)
    const aSlot = pool.read(a).slot
    const bSlot = pool.read(b).slot
    pool.setPosition(b, [1, 0.9375, 0])
    expect(pool.release(a)).toBe(true)
    expect(pool.release(a)).toBe(false)
    pool.publish(1)
    expect(pool.source.copySnapshot().slots).toEqual([bSlot])
    const c = pool.spawn({ position: [0, 0, 0] })
    expect(c).not.toBe(a)
    expect(pool.read(c).slot).toBe(aSlot)
    expect(pool.read(b)).toMatchObject({ id: b, slot: bSlot, position: [1, 0.9375, 0] })
    pool.publish(1)
    expect(pool.source.copySnapshot().slots).toHaveLength(2)
    expect(() => pool.setPosition(a, [9, 9, 9])).toThrow(InvalidParticleError)
    pool.dispose()
    expect(pool.source.disposed).toBe(true)
  })
  it('容量溢出和非法 spawn/update 不吞 ID、不破坏旧状态', () => {
    const pool = new ParticlePool(1)
    expect(() => pool.spawn({ position: [NaN, 0, 0] })).toThrow(InvalidParticleError)
    const a = pool.spawn({ position: [0, 1, 0], radius: 0.2, color: [1, 0, 0, 0.5] })
    expect(a).toBe(1)
    expect(() => pool.spawn({ position: [0, 0, 0] })).toThrow(InvalidParticleError)
    expect(() => pool.setPosition(a, [Infinity, 0, 0])).toThrow(InvalidParticleError)
    expect(pool.read(a).position).toEqual([0, 1, 0])
    pool.release(a)
    const b = pool.spawn({ position: [2, 0, 0] })
    expect(b).toBe(2)
    expect(pool.read(b).color).toEqual([1, 1, 1, 1])
    expect(pool.read(b).radius).toBeCloseTo(0.05)
    pool.dispose()
  })
  it('重复读取/绘制不会推进物理，时间由调用方显式发布且允许回放', () => {
    const pool = new ParticlePool(1)
    const id = pool.spawn({ position: [0, 1, 0] })
    pool.publish(5)
    pool.read(id)
    pool.read(id)
    expect(pool.source.copySnapshot().timeSeconds).toBe(5)
    expect(pool.source.revision).toBe(1)
    pool.publish(2)
    expect(pool.source.copySnapshot().timeSeconds).toBe(2)
    pool.dispose()
    expect(() => pool.spawn({ position: [0, 0, 0] })).toThrow(ResourceDisposedError)
  })
})
