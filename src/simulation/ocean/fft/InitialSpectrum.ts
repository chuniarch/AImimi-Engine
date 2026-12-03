import { Spectrum } from '../spectrums/Spectrum'
import type { SpectrumEvaluationContext } from '../spectrums/types/SpectrumEvaluationContext'
import { ComplexBuffer } from './ComplexBuffer'
import type { FFTGridConfig } from './types/FFTGridConfig'
import type { InitialSpectrumConfig } from './types/InitialSpectrumConfig'

/**
 * 初始频谱 h₀(k) 和 h₀*(-k) 生成器
 *
 * 对比 Complex[][] 版本的改进：连续内存布局，缓存友好
 *
 */
export class InitialSpectrum {
  private h0: ComplexBuffer
  private h0Conj: ComplexBuffer
  private readonly L: number
  private readonly random: () => number = Math.random

  constructor(
    // params: OceanParams,
    // spectrum: Spectrum
    grid: FFTGridConfig,
    config: InitialSpectrumConfig,
    context: SpectrumEvaluationContext,
    spectrum: Spectrum,
    random: () => number = Math.random
  ) {
    if (typeof random !== 'function') throw new TypeError('random must be a function')
    this.random = random
    // this.N = params.fftResolution
    // this.L = params.size
    this.L = grid.size

    this.h0 = new ComplexBuffer(grid.fftResolution)
    this.h0Conj = new ComplexBuffer(grid.fftResolution)

    // this.generate(params, spectrum)
    this.generate(config, context, spectrum)
    this.buildConjugate()
  }

  // private generate(params: OceanParams, spectrum: Spectrum): void {
  //   const N = this.N
  //   const half = N / 2
  //   // 全局 amplitude，作为最终缩放作用在每层的 h0 上
  //   const globalScale = params.amplitude ?? 1.0

  //   for (let n = 0; n < N; n++) {
  //     for (let m = 0; m < N; m++) {
  //       // DC 分量 = 0（ComplexBuffer 构造时已全零，直接跳过）
  //       if (n === 0 && m === 0) continue

  //       // kx 对应 Texture Y 轴，kz 对应 Texture X 轴（详见 Debug-Claude.md）
  //       // const kx = this.waveNumber(n)
  //       // const kz = this.waveNumber(m)

  //       // kx 对应 Texture X 轴，kz 对应 Texture Y 轴（详见 Debug-Claude.md）
  //       const kx = this.waveNumber(m)
  //       const kz = this.waveNumber(n)
  //       const h0Mag = spectrum.calculateH0Magnitude(kx, kz, params) * globalScale

  //       const factor = h0Mag / Math.sqrt(2)

  //       const xi_r = InitialSpectrum.gaussianRandom()
  //       const xi_i = InitialSpectrum.gaussianRandom()

  //       const isNyquist =
  //         (n === 0 && m === half) || (n === half && m === 0) || (n === half && m === half)

  //       this.h0.set(n, m, factor * xi_r, isNyquist ? 0 : factor * xi_i)
  //     }
  //   }
  // }

  private generate(
    config: InitialSpectrumConfig,
    context: SpectrumEvaluationContext,
    spectrum: Spectrum
  ): void {
    const N = this.h0.N
    const half = N / 2
    const globalScale = config.amplitude ?? 1.0

    for (let n = 0; n < N; n++) {
      for (let m = 0; m < N; m++) {
        if (n === 0 && m === 0) continue

        const kx = this.waveNumber(m)
        const kz = this.waveNumber(n)

        const h0Mag = spectrum.calculateH0Magnitude(kx, kz, context) * globalScale

        const factor = h0Mag / Math.sqrt(2)

        const xi_r = this.gaussianRandom()
        const xi_i = this.gaussianRandom()

        const isNyquist =
          (n === 0 && m === half) || (n === half && m === 0) || (n === half && m === half)

        this.h0.set(n, m, factor * xi_r, isNyquist ? 0 : factor * xi_i)
      }
    }
  }

  private buildConjugate(): void {
    const N = this.h0.N
    for (let n = 0; n < N; n++) {
      for (let m = 0; m < N; m++) {
        if (n === 0 && m === 0) continue
        const nc = n === 0 ? 0 : N - n
        const mc = m === 0 ? 0 : N - m
        this.h0Conj.set(n, m, this.h0.getReal(nc, mc), -this.h0.getImag(nc, mc))
      }
    }
  }

  /**
   *
   * 波数分量 k_x 的定义：
   * k_x = (2π * n) / L，其中整数 n 的取值范围是 {-N/2, -N/2 + 1, ..., N/2 - 1}
   * k_x = (2 * math.pi * n) / L
   *
   * 波数分量 k_z 的定义：
   * k_z = (2π * m) / L，其中整数 m 的取值范围是 {-N/2, -N/2 + 1, ..., N/2 - 1}
   * k_z = (2 * math.pi * m) / L
   *
   * @param index 采样点索引
   * @returns 波频率索引
   */
  private waveNumber(index: number): number {
    const N = this.h0.N
    const n = index < N / 2 ? index : index - N
    return (2 * Math.PI * n) / this.L
  }

  /** 每个 Box–Muller 输入都有独立预算，保留旧路径对零的重试顺序。 */
  private positiveUniform(): number {
    const random = this.random
    for (let attempt = 0; attempt < 128; attempt++) {
      const value = random()
      if (!Number.isFinite(value) || value < 0 || value >= 1) {
        throw new RangeError('random must return a finite number in [0, 1)')
      }
      if (value > 0) return value
    }
    throw new RangeError('random returned zero on 128 consecutive attempts')
  }

  private gaussianRandom(): number {
    const u1 = this.positiveUniform()
    const u2 = this.positiveUniform()
    return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2)
  }

  /** 在上传前降低网格分辨率。保留相同物理波数的复系数，既有浪头的相位和振幅得以延续。 */
  truncateToResolution(resolution: number): void {
    const spectrum = this.atResolution(resolution)
    this.h0 = spectrum.getH0()
    this.h0Conj = spectrum.getH0Conj()
  }

  /** 降档只取可表示的波数；保留原谱，升回原档时可取回全部复系数。 */
  atResolution(resolution: number): Pick<InitialSpectrum, 'getH0' | 'getH0Conj'> {
    const sourceSize = this.h0.N
    if (resolution === sourceSize) return this
    if (resolution < 2 || resolution > sourceSize || !Number.isInteger(Math.log2(resolution))) {
      throw new RangeError('Ocean spectrum truncation requires a smaller power of two, at least 2')
    }
    const h0 = new ComplexBuffer(resolution)
    const conjugate = new ComplexBuffer(resolution)
    const half = resolution / 2
    // 正负 Nyquist 在小网格上会落入同一格。略去这两条边界，避免合并不同方向的行波。
    for (let z = 1 - half; z < half; z++) {
      const sourceRow = ((z + sourceSize) % sourceSize) * sourceSize
      const row = ((z + resolution) % resolution) * resolution
      for (let x = 1 - half; x < half; x++) {
        const from = sourceRow + ((x + sourceSize) % sourceSize)
        const to = row + ((x + resolution) % resolution)
        h0.real[to] = this.h0.real[from]!
        h0.imag[to] = this.h0.imag[from]!
        conjugate.real[to] = this.h0Conj.real[from]!
        conjugate.imag[to] = this.h0Conj.imag[from]!
      }
    }
    return { getH0: () => h0, getH0Conj: () => conjugate }
  }

  getH0(): ComplexBuffer {
    return this.h0
  }
  getH0Conj(): ComplexBuffer {
    return this.h0Conj
  }
}
