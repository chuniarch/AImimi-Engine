import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSeededRandom } from '@/math/createSeededRandom'
import { InitialSpectrum } from '@/simulation/ocean/fft/InitialSpectrum'

afterEach(() => vi.restoreAllMocks())

/**
 * @remarks
 * [DESIGN-WEIGHT:3][fft-seeded-random-stream]
 * 不只比较两次运行是否相同，还固定由 unsigned BigInt 运算独立算出的向量。
 * 改错混合常量、移位符或状态回绕，都会改变这组公开序列。
 */
describe('createSeededRandom', () => {
  it.each([
    [0, [1684164658, 3653269916, 2939563536, 2141751570]],
    [1, [1580013426, 350525680, 3524174333, 3011703609]],
    [2026, [3815079242, 1246246266, 950489186, 2653816385]],
    [4294967295, [3950124170, 4293442868, 1302505678, 2762329221]]
  ] as const)('seed %s 保持明确序列', (seed, words) => {
    const random = createSeededRandom(seed)
    expect(Array.from({ length: words.length }, () => random())).toEqual(
      words.map((word) => word / 4294967296)
    )
  })

  it('相同 seed 的不同闭包互不推进对方状态', () => {
    // Given 两条相同起点的流；When 只推进 a；Then b 仍从首项开始。
    const a = createSeededRandom(2026)
    const b = createSeededRandom(2026)
    const first = a()
    const second = a()
    expect(b()).toBe(first)
    expect(b()).toBe(second)
  })

  /**
   * seed 必须完全决定序列，不能偷偷混入全局随机源。
   * 除了检查依赖隔离，也用独立的固定向量验证实际返回值。
   */
  it('创建和取样都不消耗 Math.random', () => {
    const globalRandom = vi.spyOn(Math, 'random').mockReturnValue(0.25)
    const random = createSeededRandom(2026)

    expect(random()).toBe(3815079242 / 4294967296)
    expect(random()).toBe(1246246266 / 4294967296)
    expect(globalRandom).not.toHaveBeenCalled()
  })

  it.each([0, 2026, 4294967295])('seed %s 的样本均落在 [0,1)', (seed) => {
    const random = createSeededRandom(seed)
    for (let i = 0; i < 4096; i++) {
      const value = random()
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
      expect(Number.isFinite(value)).toBe(true)
    }
  })

  it.each([-1, 0.5, NaN, Infinity, -Infinity, 4294967296, '1', null, undefined, true])(
    '拒绝非法 seed %s',
    (seed) => {
      expect(() => createSeededRandom(seed as number)).toThrow(RangeError)
    }
  )

  it('同 seed 重建 h0 和共轭，不同 seed 改变非 DC 内容', () => {
    const make = (seed: number): InitialSpectrum =>
      new InitialSpectrum(
        { size: 64, fftResolution: 4 },
        {},
        { size: 64, gravity: 9.81 },
        { calculateH0Magnitude: () => 1 },
        createSeededRandom(seed)
      )
    const a = make(2026)
    const b = make(2026)
    const c = make(2027)
    expect(a.getH0().real).toEqual(b.getH0().real)
    expect(a.getH0().imag).toEqual(b.getH0().imag)
    expect(a.getH0Conj().real).toEqual(b.getH0Conj().real)
    expect(a.getH0Conj().imag).toEqual(b.getH0Conj().imag)
    expect(c.getH0().real).not.toEqual(a.getH0().real)
  })
})
