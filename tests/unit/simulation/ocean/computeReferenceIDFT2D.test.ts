import { describe, expect, it } from 'vitest'
import { computeReferenceIDFT2D } from '../../../helpers/simulation/ocean/computeReferenceIDFT2D'

/** 只创建输入，不实现任何 FFT/IDFT；避免生成期望值的逻辑复制生产算法。 */
function input(N: number) {
  return { N, real: new Float64Array(N * N), imag: new Float64Array(N * N) }
}

/**
 * @remarks
 * [DESIGN-WEIGHT:3][fft-idft-independent-oracle]
 * DC → 常数；全频率1 → 原点脉冲；X/Z单频 → 分别沿列/行旋转。
 * 四个解析结果共同约束指数符号、轴布局和不额外除 N² 的约定。
 */
describe('computeReferenceIDFT2D', () => {
  it.each([1, 2, 3, 8, 16])('N=%s 的 DC 保持常数，不除 N²', (N) => {
    const source = input(N)
    source.real[0] = 2
    source.imag[0] = -3
    const result = computeReferenceIDFT2D(source)
    expect(Array.from(result.real)).toEqual(Array(N * N).fill(2))
    expect(Array.from(result.imag)).toEqual(Array(N * N).fill(-3))
  })

  it('所有频率均为1时，空间原点为 N²，其余近似零', () => {
    const source = input(4)
    source.real.fill(1)
    const result = computeReferenceIDFT2D(source)
    expect(result.real[0]).toBe(16)
    for (let i = 1; i < 16; i++) expect(result.real[i]).toBeCloseTo(0, 10)
    for (const value of result.imag) expect(value).toBeCloseTo(0, 10)
  })

  it.each(['x', 'z'] as const)('%s 单频沿正确轴按正指数旋转', (axis) => {
    const source = input(4)
    source.real[axis === 'x' ? 1 : 4] = 1
    const result = computeReferenceIDFT2D(source)
    const real = [1, 0, -1, 0]
    const imag = [0, 1, 0, -1]
    for (let z = 0; z < 4; z++) {
      for (let x = 0; x < 4; x++) {
        const phase = axis === 'x' ? x : z
        expect(result.real[z * 4 + x]).toBeCloseTo(real[phase]!, 10)
        expect(result.imag[z * 4 + x]).toBeCloseTo(imag[phase]!, 10)
      }
    }
  })

  it('复数输入执行完整复乘，不忽略虚部，也不修改或借用输入', () => {
    const source = input(4)
    source.real[1] = 2
    source.imag[1] = 3
    const beforeReal = source.real.slice()
    const beforeImag = source.imag.slice()
    const result = computeReferenceIDFT2D(source)
    expect(result.N).toBe(4)
    expect(result.real).toBeInstanceOf(Float64Array)
    expect(result.imag).toBeInstanceOf(Float64Array)
    expect(result.real).not.toBe(source.real)
    expect(result.imag).not.toBe(source.imag)
    for (let i = 0; i < 4; i++) {
      expect(result.real[i]).toBeCloseTo([2, -3, -2, 3][i]!, 10)
      expect(result.imag[i]).toBeCloseTo([3, 2, -3, -2][i]!, 10)
    }
    expect(source.real).toEqual(beforeReal)
    expect(source.imag).toEqual(beforeImag)
  })

  it.each([0, -1, 1.5, 17, NaN, Infinity])('拒绝非法或过大 N=%s', (N) => {
    expect(() => computeReferenceIDFT2D({ N, real: [], imag: [] })).toThrow(RangeError)
  })

  it('拒绝长度错误和非有限分量，不让参照静默产生 NaN', () => {
    expect(() => computeReferenceIDFT2D({ N: 2, real: [0], imag: [0] })).toThrow(RangeError)
    const source = input(2)
    source.imag[1] = NaN
    expect(() => computeReferenceIDFT2D(source)).toThrow(RangeError)
  })
})
