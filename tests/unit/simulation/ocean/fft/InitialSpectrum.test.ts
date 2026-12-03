import { afterEach, describe, expect, it, vi } from 'vitest'
import { InitialSpectrum } from '@/simulation/ocean/fft/InitialSpectrum'
import type { Spectrum } from '@/simulation/ocean/spectrums/Spectrum'

const grid = { size: 2 * Math.PI, fftResolution: 4 }
const context = { size: 2 * Math.PI, gravity: 9.81 }
const constantSpectrum: Spectrum = { calculateH0Magnitude: () => 1 }

/**
 * 提供可以手算的均匀随机序列，而不是调用生产随机生成器推导期望值。
 *
 * 每两个样本依次为 exp(-0.5)、0.5；Box–Muller 的余弦分支得到 -1。
 * 每次调用本工厂都获得独立游标，避免测试之间共享消费位置。
 */
function createUnitGaussianSource(): () => number {
  let calls = 0
  return () => (calls++ % 2 === 0 ? Math.exp(-0.5) : 0.5)
}

afterEach(() => vi.restoreAllMocks())

/**
 * @remarks
 * [DESIGN-WEIGHT:3][fft-spectrum-random-injection]
 * 用可手算的高斯输入证明注入、幅度、轴和共轭，不把生产输出反过来当期望值。
 */
describe('InitialSpectrum deterministic inputs', () => {
  it('只消耗注入源，DC 不取样，Nyquist 仍保留旧的取样顺序', () => {
    const globalRandom = vi.spyOn(Math, 'random').mockReturnValue(0.25)
    const random = vi.fn(createUnitGaussianSource())
    const result = new InitialSpectrum(grid, { amplitude: 2 }, context, constantSpectrum, random)
    expect(globalRandom).not.toHaveBeenCalled()
    expect(random).toHaveBeenCalledTimes(15 * 4)
    expect(result.getH0().getReal(0, 0)).toBe(0)
    expect(result.getH0().getImag(0, 0)).toBe(0)
    expect(result.getH0().getReal(1, 1)).toBeCloseTo(-Math.SQRT2, 6)
    expect(result.getH0().getImag(1, 1)).toBeCloseTo(-Math.SQRT2, 6)
    for (const [n, m] of [
      [0, 2],
      [2, 0],
      [2, 2]
    ]) {
      expect(result.getH0().getImag(n!, m!)).toBe(0)
    }
  })

  it('8 降到 4 保留正负波数的复系数与共轭，只截去超出通带的模式', () => {
    const random = vi.fn(createUnitGaussianSource())
    const result = new InitialSpectrum(
      { ...grid, fftResolution: 8 },
      {},
      context,
      {
        calculateH0Magnitude: (kx, kz) => 100 + kx + 8 * kz
      },
      random
    )
    const before = [result.getH0(), result.getH0Conj()]
    const calls = random.mock.calls.length
    result.truncateToResolution(4)
    result.truncateToResolution(4)
    expect(random).toHaveBeenCalledTimes(calls)
    for (const [index, after] of [result.getH0(), result.getH0Conj()].entries()) {
      const source = before[index]!
      expect(after.N).toBe(4)
      for (let z = 0; z < 4; z++) {
        for (let x = 0; x < 4; x++) {
          const sourceZ = z === 3 ? 7 : z
          const sourceX = x === 3 ? 7 : x
          const nyquist = z === 2 || x === 2
          expect(after.getReal(z, x)).toBe(nyquist ? 0 : source.getReal(sourceZ, sourceX))
          expect(after.getImag(z, x)).toBe(nyquist ? 0 : source.getImag(sourceZ, sourceX))
        }
      }
    }
    expect(() => result.truncateToResolution(8)).toThrow(RangeError)
  })

  it('省略回调时仍使用 Math.random，旧调用方无需改动', () => {
    const random = vi.spyOn(Math, 'random').mockImplementation(createUnitGaussianSource())
    const result = new InitialSpectrum(grid, {}, context, constantSpectrum)
    expect(random).toHaveBeenCalledTimes(60)
    expect(result.getH0().getReal(1, 1)).toBeCloseTo(-Math.SQRT1_2, 6)
  })

  it('X 对应列 m，Z 对应行 n，第二半段使用负波数', () => {
    const calculateH0Magnitude = vi.fn(() => 1)
    new InitialSpectrum(grid, {}, context, { calculateH0Magnitude }, createUnitGaussianSource())
    expect(calculateH0Magnitude).toHaveBeenNthCalledWith(1, 1, 0, context)
    expect(calculateH0Magnitude).toHaveBeenNthCalledWith(2, -2, 0, context)
    expect(calculateH0Magnitude).toHaveBeenNthCalledWith(4, 0, 1, context)
    expect(calculateH0Magnitude).toHaveBeenNthCalledWith(15, -1, -1, context)
  })

  it('h0Conj 是负波数位置的共轭，不是当前位置的共轭', () => {
    const spectrum: Spectrum = { calculateH0Magnitude: (kx, kz) => 10 + kx + 2 * kz }
    const result = new InitialSpectrum(grid, {}, context, spectrum, createUnitGaussianSource())
    // (-kx,-kz)=(-1,-1) 时幅值为 7；当前 (1,1) 则为 13。
    expect(result.getH0Conj().getReal(1, 1)).toBeCloseTo(-7 / Math.sqrt(2), 6)
    expect(result.getH0Conj().getImag(1, 1)).toBeCloseTo(7 / Math.sqrt(2), 6)
    expect(result.getH0Conj().getReal(0, 0)).toBe(0)
  })

  it('零样本被跳过，而不是传入 log(0)', () => {
    let count = 0
    const rest = createUnitGaussianSource()
    const random = () => (count++ === 0 ? 0 : rest())
    const result = new InitialSpectrum(grid, {}, context, constantSpectrum, random)
    expect(result.getH0().getReal(1, 1)).toBeCloseTo(-Math.SQRT1_2, 6)
  })

  /**
   * 旧实现对 Box–Muller 的第二个样本也拒绝零。
   * 即使数学上角度零合法，这次重构也不能改变后续随机样本的消费位置。
   */
  it('第二个均匀样本为零时也重试，保持旧序列消费语义', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.25)
    const prefix = [Math.exp(-0.5), 0, 0.5]
    const rest = createUnitGaussianSource()
    let index = 0
    const random = vi.fn(() => (index < prefix.length ? prefix[index++]! : rest()))

    const result = new InitialSpectrum(grid, {}, context, constantSpectrum, random)

    expect(result.getH0().getReal(0, 1)).toBeCloseTo(-Math.SQRT1_2, 6)
    expect(result.getH0().getImag(0, 1)).toBeCloseTo(-Math.SQRT1_2, 6)
    expect(random).toHaveBeenCalledTimes(61)
  })

  /**
   * 第 128 次才获得正数仍然有效，并且下一个均匀样本重新获得完整预算。
   * 防止把限制误写成整个构造函数共用的计数，或提前一次拒绝合法样本。
   */
  it('每个均匀样本可以在第 128 次尝试成功', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.25)
    let calls = 0
    const rest = createUnitGaussianSource()
    const random = vi.fn(() => {
      calls += 1
      if (calls < 128) return 0
      if (calls === 128) return Math.exp(-0.5)
      if (calls < 256) return 0
      if (calls === 256) return 0.5
      return rest()
    })

    const result = new InitialSpectrum(grid, {}, context, constantSpectrum, random)

    expect(result.getH0().getReal(0, 1)).toBeCloseTo(-Math.SQRT1_2, 6)
    expect(result.getH0().getImag(0, 1)).toBeCloseTo(-Math.SQRT1_2, 6)
    expect(random).toHaveBeenCalledTimes(314)
  })

  it.each([NaN, Infinity, -Infinity, -0.1, 1, '0.5', undefined])('拒绝非法随机输出 %s', (value) => {
    expect(
      () => new InitialSpectrum(grid, {}, context, constantSpectrum, () => value as number)
    ).toThrow(RangeError)
  })

  it('连续零不会使线程陷入无限循环', () => {
    const random = vi.fn(() => 0)
    expect(() => new InitialSpectrum(grid, {}, context, constantSpectrum, random)).toThrow(
      RangeError
    )
    expect(random).toHaveBeenCalledTimes(128)
  })

  it('非函数回调立即报错，回调自身错误原样传播', () => {
    expect(
      () =>
        new InitialSpectrum(grid, {}, context, constantSpectrum, null as unknown as () => number)
    ).toThrow(TypeError)
    const error = new Error('random source unavailable')
    expect(
      () =>
        new InitialSpectrum(grid, {}, context, constantSpectrum, () => {
          throw error
        })
    ).toThrow(error)
  })
})
