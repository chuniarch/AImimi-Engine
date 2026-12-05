import { createOpenWaterConfig } from '../appearance/createOpenWaterConfig'
import { createSeededRandom } from '@/math/createSeededRandom'
import type { FFTOceanConfig } from '@/scenes/water/fftOcean/types/FFTOceanConfig-MultiLayers'
import type { InitialSpectrum } from '@/simulation/ocean/fft/InitialSpectrum'

const tau = 2 * Math.PI
const periods = [336, 89, 25.7, 7.3] as const
const resolutions = [256, 256, 256, 128] as const
const choppiness = [0.77, 0.82, 0.64, 0.3] as const
const shortNormalGain = 0.72
const rippleLayerWeight = 0.3

export function createOpenSeaConfig(): FFTOceanConfig {
  const config = createOpenWaterConfig()
  config.surfaceMeshResolution = 768
  config.materialConfig.longWaveHeightStrength = 1
  config.materialConfig.shortWaveGeometryStrength = 0.73
  config.materialConfig.shortWaveNormalStrength = shortNormalGain
  config.layers.forEach((layer, i) => {
    layer.grid.size = periods[i]!
    layer.grid.fftResolution = resolutions[i]!
    layer.runtime.choppiness = [choppiness[i]!, choppiness[i]!]
    if (i === 3) layer.blend.layerContribute = rippleLayerWeight
  })
  return config
}

// Random travelling wind ripples in the shading spectrum. Their wavelengths
// lie below the surface mesh's Nyquist limit, so the geometry pass rejects them.
function addWindRipples(spectrum: InitialSpectrum, period: number, seed: number) {
  const random = createSeededRandom(seed ^ 0x41c386df)
  const h = spectrum.getH0(),
    n = h.N,
    dk = tau / period
  const wind = (68 * Math.PI) / 180
  const dx = Math.cos(wind),
    dz = Math.sin(wind)
  const added = new Float64Array(2 * n * n)
  let slopePower = 0
  for (let z = 0; z < n; z++) {
    const kz = dk * (z < n / 2 ? z : z - n)
    for (let x = 0; x < n; x++) {
      const kx = dk * (x < n / 2 ? x : x - n)
      const k = Math.hypot(kx, kz),
        length = tau / k
      if (length <= 0.13 || length >= 0.6) continue
      const taper = smoothStep(0.13, 0.15, length) * (1 - smoothStep(0.52, 0.6, length))
      const directional = 0.1 + 0.9 * Math.exp(2.8 * ((kx * dx + kz * dz) / k - 1))
      const logLength = Math.log(length / 0.222) / 0.35
      // A log-frequency annulus has a mode count proportional to k². Dividing
      // height amplitude by k² gives this envelope to slope energy per octave.
      const rayleigh = Math.sqrt(-2 * Math.log(Math.max(1e-12, random())))
      const magnitude =
        (taper * Math.exp(-0.25 * logLength * logLength) * Math.sqrt(directional) * rayleigh) /
        (k * k)
      const phase = tau * random(),
        i = 2 * (z * n + x)
      added[i] = magnitude * Math.cos(phase)
      added[i + 1] = magnitude * Math.sin(phase)
      slopePower += 2 * (k * magnitude) ** 2
    }
  }
  // Compute-shader shadingGain is fully active here (all k > 4.2 rad/m).
  // Set the RMS before screen footprint filtering and face-dependent modulation.
  const gain = 0.165 / (rippleLayerWeight * shortNormalGain * Math.sqrt(slopePower))
  for (let i = 0; i < n * n; i++) {
    h.real[i] = h.real[i]! + gain * added[2 * i]!
    h.imag[i] = h.imag[i]! + gain * added[2 * i + 1]!
  }
}

function smoothStep(lo: number, hi: number, x: number): number {
  const u = Math.max(0, Math.min(1, (x - lo) / (hi - lo)))
  return u * u * (3 - 2 * u)
}

// A finite 2D wave packet has bandwidth both along and across its heading.
// At the focal time the constituent modes line up over a short piece of the
// crest. Away from that piece their differing phases cancel.
function addWaveTrains(spectrum: InitialSpectrum, period: number, seed: number, short: boolean) {
  const random = createSeededRandom(seed ^ (short ? 0x7f15237b : 0x518bc973))
  const h = spectrum.getH0()
  const dk = tau / period
  const limit = h.N / 2 - 1
  const count = short ? 36 : 64
  for (let group = 0; group < count; group++) {
    const length = short ? 1.05 + 2.0 * random() : 4.2 + 5.7 * random()
    const kCenter = tau / length
    const along = length * (0.5 + 0.28 * random())
    const across = length * (0.68 + 0.54 * random())
    const side = random() < 0.23
    const heading = (((side ? 106 : 50) + 68 * (random() - 0.5)) * Math.PI) / 180
    const dx = Math.cos(heading),
      dz = Math.sin(heading)
    const focusX = period * random(),
      focusZ = period * random()
    const focusTime = (random() - 0.16) * (short ? 33 : 56)
    const phase = tau * random()
    const height = length * (0.03 + 0.039 * random() ** 2) * (side ? 0.7 : 1)
    const radius = 3.3 / Math.min(along, across)
    const minX = Math.max(-limit, Math.floor((kCenter * dx - radius) / dk))
    const maxX = Math.min(limit, Math.ceil((kCenter * dx + radius) / dk))
    const minZ = Math.max(-limit, Math.floor((kCenter * dz - radius) / dk))
    const maxZ = Math.min(limit, Math.ceil((kCenter * dz + radius) / dk))
    const modes: { key: number; weight: number; theta: number }[] = []
    let total = 0
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        const kx = x * dk,
          kz = z * dk,
          k = Math.hypot(kx, kz)
        if (k < (short ? 1.65 : 0.32) || k > (short ? 6.8 : 1.85)) continue
        const u = along * (kx * dx + kz * dz - kCenter)
        const v = across * (kz * dx - kx * dz)
        const weight = Math.exp(-0.5 * (u * u + v * v))
        if (weight < 0.006) continue
        const key = ((z + h.N) % h.N) * h.N + ((x + h.N) % h.N)
        const theta = phase - kx * focusX - kz * focusZ - Math.sqrt(9.81 * k) * focusTime
        modes.push({ key, weight, theta })
        total += weight
      }
    }
    for (const { key, weight, theta } of modes) {
      const amplitude = (0.5 * height * weight) / total
      h.real[key] = h.real[key]! + amplitude * Math.cos(theta)
      h.imag[key] = h.imag[key]! + amplitude * Math.sin(theta)
    }
  }
}

export function shapeOpenSeaWaves(
  spectrum: InitialSpectrum,
  index: number,
  period: number,
  seed: number
) {
  const h = spectrum.getH0(),
    conjugate = spectrum.getH0Conj()
  const n = h.N,
    dk = tau / period
  for (let z = 0; z < n; z++) {
    const kz = dk * (z < n / 2 ? z : z - n)
    for (let x = 0; x < n; x++) {
      const kx = dk * (x < n / 2 ? x : x - n)
      const k = Math.hypot(kx, kz)
      const key = z * n + x
      // Preserve the broad sea state. Move some of the steep short shoulders
      // out of the 336 m grid, where their spacing would be only 1.31 m.
      let gain = 1
      if (index === 0) gain = 0.93 - 0.46 * smoothStep(0.55, 1.6, k)
      if (index === 1) gain = 0.94
      if (index === 2) gain = 0.86 - 0.12 * smoothStep(7, 17, k)
      if (index === 3) gain = 0.8
      h.real[key] = h.real[key]! * gain
      h.imag[key] = h.imag[key]! * gain
    }
  }
  if (index === 1 || index === 2) addWaveTrains(spectrum, period, seed, index === 2)
  if (index === 3) addWindRipples(spectrum, period, seed)
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const source = z * n + x,
        reflected = ((n - z) % n) * n + ((n - x) % n)
      conjugate.real[reflected] = h.real[source]!
      conjugate.imag[reflected] = -h.imag[source]!
    }
  }
}
