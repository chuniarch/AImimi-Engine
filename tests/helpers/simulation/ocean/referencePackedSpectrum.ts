import { InitialSpectrum } from '@/simulation/ocean/fft/InitialSpectrum'
import type { FFTSpectrumEvolutionConfig } from '@/simulation/ocean/fft/types/FFTSpectrumEvolutionConfig'
import type { ReferenceComplexGrid } from './computeReferenceIDFT2D'

/** 精确二进制分数、非对称频率；共轭配对在测试中独立构建。 */
export function spectrumInput(N: number, sparse = false): InitialSpectrum {
  const initial = new InitialSpectrum(
    { size: 256, fftResolution: N },
    {},
    { size: 256, gravity: 9.81 },
    { calculateH0Magnitude: () => 0 },
    () => 0.5
  )
  const h = initial.getH0(),
    conjugate = initial.getH0Conj()
  for (let z = 0; z < N; z++)
    for (let x = 0; x < N; x++) {
      if (!sparse || (x === 3 && z === 5) || (x === N - 3 && z === N - 5))
        h.set(z, x, (((x * 3 + z * 5) % 17) - 8) / 128, (((x * 7 + z) % 13) - 6) / 128)
    }
  for (let z = 0; z < N; z++)
    for (let x = 0; x < N; x++) {
      const opposite = ((N - z) % N) * N + ((N - x) % N)
      conjugate.set(z, x, h.real[opposite]!, -h.imag[opposite]!)
    }
  return initial
}
type Complex = readonly [number, number]
const add = (a: Complex, b: Complex): Complex => [a[0] + b[0], a[1] + b[1]]
const mul = (a: Complex, b: Complex): Complex => [
  a[0] * b[0] - a[1] * b[1],
  a[0] * b[1] + a[1] * b[0]
]

/** 独立 Float64 复数运算；不调用 shader、生产打包、FFT 或 planner。 */
export function referencePackedSpectrum(
  config: FFTSpectrumEvolutionConfig,
  initial: InitialSpectrum,
  time: number,
  gains = { geometry: 1, normal: 1 }
): ReferenceComplexGrid[] {
  const N = config.fftResolution,
    L = Math.fround(config.size),
    g = Math.fround(config.gravity),
    t = Math.fround(time)
  const h0 = initial.getH0(),
    conjugate = initial.getH0Conj()
  const fields = Array.from({ length: 4 }, () => ({
    N,
    real: new Float64Array(N * N),
    imag: new Float64Array(N * N)
  }))
  for (let z = 0; z < N; z++)
    for (let x = 0; x < N; x++) {
      const i = z * N + x,
        kx = (2 * Math.PI * (x < N / 2 ? x : x - N)) / L,
        kz = (2 * Math.PI * (z < N / 2 ? z : z - N)) / L
      const length = Math.hypot(kx, kz),
        phase = Math.sqrt(g * length) * t
      const h = add(
        mul([h0.real[i]!, h0.imag[i]!], [Math.cos(phase), Math.sin(phase)]),
        mul([conjugate.real[i]!, conjugate.imag[i]!], [Math.cos(phase), -Math.sin(phase)])
      )
      let dx: Complex = [0, 0],
        dz: Complex = [0, 0],
        sx: Complex = [0, 0],
        sz: Complex = [0, 0]
      if (length > 0.0001 && length < 10000) {
        dx = mul([0, kx / length], h)
        dz = mul([0, kz / length], h)
        sx = mul([0, kx], h)
        sz = mul([0, kz], h)
      }
      // Independent CPU oracle: separate smooth radial windows for height/displacement
      // and all derivative fields, before forming the two-real-field complex packs.
      const r = Math.max(0, Math.min(1, (length - 2.1) / 2.1))
      const windowWeight = r * r * (3 - 2 * r)
      const geom: Complex = [1 + (gains.geometry - 1) * windowWeight, 0]
      const shade: Complex = [1 + (gains.normal - 1) * windowWeight, 0]
      const packed = [
        add(mul(geom, h), mul(shade, mul([0, 1], mul([0, kx], dz)))),
        mul(geom, add(dx, mul([0, 1], dz))),
        mul(shade, add(sx, mul([0, 1], sz))),
        mul(shade, add(mul([0, kx], dx), mul([0, 1], mul([0, kz], dz))))
      ]
      for (let p = 0; p < 4; p++) {
        fields[p]!.real[i] = packed[p]![0]
        fields[p]!.imag[i] = packed[p]![1]
      }
    }
  return fields
}
