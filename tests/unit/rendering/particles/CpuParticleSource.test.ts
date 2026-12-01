import { describe, expect, it } from 'vitest'
import { CpuParticleSource } from '@/rendering/particles/CpuParticleSource'
import { InvalidParticleError } from '@/rendering/core/errors/InvalidParticleError'
import { ResourceDisposedError } from '@/rendering/core/errors'

/** 稀疏槽位的 count=2 不意味着位置在 0/1；生产者拥有槽位规则。 */
function frame() {
  return {
    positions: new Float32Array(15),
    active: { kind: 'slots' as const, slots: [1, 4] },
    timeSeconds: 0
  }
}

describe('CpuParticleSource published snapshot', () => {
  it('复制完整状态，保留稀疏寻址，读取副本不能反写内部', () => {
    const source = new CpuParticleSource(5, 'world')
    const input = frame()
    input.positions[3] = 2
    input.positions[12] = 8
    source.publish(input)
    input.positions[3] = 99
    input.active.slots[0] = 0
    const result = source.copySnapshot()
    expect(result.slots).toEqual([1, 4])
    expect(result.positions[3]).toBe(2)
    expect(result.positions[12]).toBe(8)
    expect(result.radii[1]).toBeCloseTo(0.05)
    expect(Array.from(result.colors.slice(4, 8))).toEqual([1, 1, 1, 1])
    result.positions[3] = 77
    expect(source.copySnapshot().positions[3]).toBe(2)
    expect(source.revision).toBe(1)
    expect(source.space).toBe('world')
    source.dispose()
  })
  it('连续范围可从槽 1 开始；零活跃和满容量均合法', () => {
    const source = new CpuParticleSource(2)
    const positions = new Float32Array(6)
    for (const [first, count] of [
      [1, 1],
      [2, 0],
      [0, 2]
    ]) {
      source.publish({
        positions,
        active: { kind: 'range', first: first!, count: count! },
        timeSeconds: 2
      })
      expect(source.copySnapshot().slots).toEqual(
        Array.from({ length: count! }, (_, i) => first! + i)
      )
    }
    source.dispose()
  })
  it.each([
    { positions: new Float32Array(3) },
    { positions: new Float32Array(15).fill(NaN) },
    { active: { kind: 'slots', slots: [1, 1] } },
    { active: { kind: 'slots', slots: [-1] } },
    { active: { kind: 'slots', slots: [5] } },
    { active: { kind: 'range', first: 1, count: 5 } },
    { active: { kind: 'range', first: 1.5, count: 1 } },
    { active: { kind: 'unknown' } },
    { timeSeconds: Infinity },
    { radii: new Float32Array(5).fill(-1) },
    { colors: new Float32Array(20).fill(2) },
    { ids: [1, 1, 2, 3, 1] }
  ])('失败发布不修改位置、版本或时间：%j', (change) => {
    const source = new CpuParticleSource(5)
    source.publish(frame())
    const before = source.copySnapshot()
    expect(() =>
      source.publish({ ...frame(), ...change } as Parameters<typeof source.publish>[0])
    ).toThrow(InvalidParticleError)
    expect(source.copySnapshot()).toEqual(before)
    source.dispose()
  })
  it('未活跃槽位不要求伪造有效位置；变为活跃时才必须验证', () => {
    const source = new CpuParticleSource(2)
    const positions = new Float32Array([0, 0, 0, NaN, NaN, NaN])
    source.publish({ positions, active: { kind: 'slots', slots: [0] }, timeSeconds: 0 })
    expect(source.copySnapshot().slots).toEqual([0])
    expect(() =>
      source.publish({ positions, active: { kind: 'slots', slots: [0, 1] }, timeSeconds: 1 })
    ).toThrow(InvalidParticleError)
    expect(source.revision).toBe(1)
    source.dispose()
  })
  it('关闭使用后拒绝发布和读取；不能用旧 snapshot 冒充有效 source', () => {
    const source = new CpuParticleSource(1)
    source.dispose()
    expect(() => source.copySnapshot()).toThrow(ResourceDisposedError)
    expect(() =>
      source.publish({
        positions: new Float32Array(3),
        active: { kind: 'range', first: 0, count: 0 },
        timeSeconds: 0
      })
    ).toThrow(ResourceDisposedError)
  })
  it.each([0, -1, 1.2, Infinity])('拒绝非法固定容量 %s', (capacity) => {
    expect(() => new CpuParticleSource(capacity)).toThrow(InvalidParticleError)
  })
})
