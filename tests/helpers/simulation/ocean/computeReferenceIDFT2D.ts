/** 测试层复数输入；行 n 对应 Z，列 m 对应 X。 */
export interface ReferenceComplexGrid {
  readonly N: number
  readonly real: ArrayLike<number>
  readonly imag: ArrayLike<number>
}

/** 测试参照保持 binary64 精度，不复用生产 Float32 缓冲。 */
export interface ReferenceIDFTResult {
  readonly N: number
  readonly real: Float64Array
  readonly imag: Float64Array
}

/**
 * 用直接求和计算二维逆离散傅里叶变换，仅供小网格测试使用。
 *
 * @param input N=1..16 的行优先复数场。
 * @throws RangeError 网格、长度或分量无效。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][fft-idft-independent-oracle]
 *
 * 对每个 (x,z)，遍历全部 (kx,kz)：
 * sum H(kx,kz) * exp(+i*2π*(kx*x+kz*z)/N)。
 *
 * 特意不用 FFT、蝶形或生产 planner：参照必须独立于被测算法。
 * O(N^4) 很慢，故硬性限制 N<=16。输出 Float64 以减少参照自身误差。
 * 沿用现有海面约定，不再乘 1/N²；这不是通用库的默认 IDFT 归一化定义。
 * 不改写输入，后续 GPU readback 可按相同索引比较。
 */
export function computeReferenceIDFT2D(input: ReferenceComplexGrid): ReferenceIDFTResult {
  const { N } = input
  if (!Number.isInteger(N) || N < 1 || N > 16) {
    throw new RangeError('reference IDFT size must be an integer in [1,16]')
  }
  const count = N * N
  if (input.real.length !== count || input.imag.length !== count) {
    throw new RangeError('reference IDFT components must contain N*N values')
  }
  for (let i = 0; i < count; i++) {
    if (!Number.isFinite(input.real[i]) || !Number.isFinite(input.imag[i])) {
      throw new RangeError('reference IDFT components must be finite numbers')
    }
  }

  const real = new Float64Array(count)
  const imag = new Float64Array(count)
  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      let sumReal = 0
      let sumImag = 0
      for (let kz = 0; kz < N; kz++) {
        for (let kx = 0; kx < N; kx++) {
          const index = kz * N + kx
          // 上面的完整校验确保这些索引存在并且为有限数。
          const a = input.real[index]!
          const b = input.imag[index]!
          const angle = (2 * Math.PI * (kx * x + kz * z)) / N
          const cosine = Math.cos(angle)
          const sine = Math.sin(angle)
          sumReal += a * cosine - b * sine
          sumImag += a * sine + b * cosine
        }
      }
      real[z * N + x] = sumReal
      imag[z * N + x] = sumImag
    }
  }
  return { N, real, imag }
}
