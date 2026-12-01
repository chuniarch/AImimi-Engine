import { ComplexBuffer } from '@/simulation/ocean/fft/ComplexBuffer'
import type { InitialSpectrum } from '@/simulation/ocean/fft/InitialSpectrum'

type InitialSpectrumBuffers = Pick<InitialSpectrum, 'getH0' | 'getH0Conj'>

/** 用网格两轴中较大的波数分量确定几何通带与 Nyquist 截止。 */
export function geometryFrequencyWeight(kx: number, kz: number, spacing: number): number {
  if (!Number.isFinite(spacing) || spacing <= 0) {
    throw new RangeError('Geometry spacing must be finite and positive')
  }

  const nyquistRatio = (Math.max(Math.abs(kx), Math.abs(kz)) / Math.PI) * spacing
  if (nyquistRatio <= 0.5) return 1
  if (nyquistRatio >= 1) return 0

  const t = 2 * nyquistRatio - 1
  return 1 - t * t * (3 - 2 * t)
}

/**
 * 在逐帧合成前过滤 h₀，使几何的 Dx、H、Dz 共用一个频率窗口。
 * 返回独立的频谱缓冲区。changed 表示至少一个 h₀ 样本的值发生了变化。
 */
export function filterOceanInitialSpectrum(
  initial: InitialSpectrumBuffers,
  size: number,
  spacing: number
): InitialSpectrumBuffers & { readonly changed: boolean } {
  if (!Number.isFinite(size) || size <= 0) {
    throw new RangeError('Ocean spectrum size must be finite and positive')
  }

  const source = initial.getH0()
  const sourceConj = initial.getH0Conj()
  const { N } = source
  if (!Number.isSafeInteger(N) || N <= 0 || sourceConj.N !== N) {
    throw new RangeError('Ocean initial spectrum buffers must have matching positive dimensions')
  }

  // W(max(|kx|, |kz|)) = min(W(|kx|), W(|kz|))，每轴可预先求值。
  const axisWeights = new Float64Array(N)
  for (let index = 0; index < N; index++) {
    const signedIndex = index < N / 2 ? index : index - N
    const waveNumber = (2 * Math.PI * signedIndex) / size
    axisWeights[index] = geometryFrequencyWeight(waveNumber, 0, spacing)
  }

  const h0 = new ComplexBuffer(N)
  const h0Conj = new ComplexBuffer(N)
  let changed = false
  for (let n = 0; n < N; n++) {
    const oppositeN = (N - n) % N
    for (let m = 0; m < N; m++) {
      const weight = Math.min(axisWeights[n]!, axisWeights[m]!)
      const sourceReal = source.getReal(n, m)
      const sourceImag = source.getImag(n, m)
      const real = Math.fround(sourceReal * weight)
      const imag = Math.fround(sourceImag * weight)
      if (real !== sourceReal || imag !== sourceImag) changed = true

      const oppositeM = (N - m) % N
      h0.set(n, m, real, imag)
      h0Conj.set(oppositeN, oppositeM, real, -imag)
    }
  }

  return { getH0: () => h0, getH0Conj: () => h0Conj, changed }
}
