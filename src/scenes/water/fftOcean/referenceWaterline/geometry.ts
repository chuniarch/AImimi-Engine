import { createSeededRandom } from '@/math/createSeededRandom'
import type { InitialSpectrum } from '@/simulation/ocean/fft/InitialSpectrum'
import type { FFTOceanConfig } from '@/scenes/water/fftOcean/types/FFTOceanConfig-MultiLayers'

export const heroTime = 18
const tau = 2 * Math.PI
export const waveLoopSeconds = 64
const clockStep = tau / waveLoopSeconds
function periodicOmega(k: number) {
  return Math.round(Math.sqrt(9.81 * k) / clockStep) * clockStep
}
const periods = [242, 173, 139, 27]
const chop = [0.55, 0.41, 0.44, 0.33]
export function configureCrossing(config: FFTOceanConfig) {
  config.surfaceMeshResolution = 768
  config.materialConfig.longWaveHeightStrength = 1
  config.materialConfig.shortWaveGeometryStrength = 0.76
  config.materialConfig.shortWaveNormalStrength = 1.0
  config.layers.forEach((layer, index) => {
    layer.grid.size = periods[index]!
    layer.grid.fftResolution = 256
    layer.blend.layerContribute = 1
    layer.runtime.choppiness = [chop[index]!, chop[index]!]
    layer.evaluation.kMin = 0.015
    layer.evaluation.kMax = 66
  })
}

interface Band {
  wavelength: number
  width: number // log wavenumber standard deviation
  heading: number // world travel direction, degrees from +X towards +Z
  spread: number
  rms: number // height in metres, or dimensionless slope RMS for the optical band
  optical?: boolean
}
const background: Band[][] = [
  [
    { wavelength: 32, width: 0.34, heading: 57, spread: 5.1, rms: 0.24 },
    { wavelength: 21, width: 0.28, heading: 128, spread: 6.4, rms: 0.1 }
  ],
  [
    { wavelength: 14.6, width: 0.31, heading: 12, spread: 8.2, rms: 0.117 },
    { wavelength: 7.6, width: 0.31, heading: 39, spread: 5.2, rms: 0.077 }
  ],
  [
    { wavelength: 10.8, width: 0.35, heading: 160, spread: 7.6, rms: 0.099 },
    { wavelength: 4.1, width: 0.29, heading: 128, spread: 5.6, rms: 0.053 }
  ],
  [
    { wavelength: 1.95, width: 0.29, heading: 36, spread: 8.2, rms: 0.033 },
    { wavelength: 0.84, width: 0.22, heading: 152, spread: 6.0, rms: 0.012 },
    { wavelength: 0.34, width: 0.36, heading: 73, spread: 6.6, rms: 0.113, optical: true }
  ]
]

// h0(k) evolves with +omega*t and the inverse transform also uses +k.x.
// A positive-frequency coefficient therefore propagates along -k.
function waveVector(heading: number) {
  const angle = (heading * Math.PI) / 180
  return { x: -Math.cos(angle), z: -Math.sin(angle) }
}

function addBackground(spectrum: InitialSpectrum, period: number, band: Band, seed: number) {
  const h = spectrum.getH0(),
    n = h.N,
    dk = tau / period
  const direction = waveVector(band.heading),
    random = createSeededRandom(seed >>> 0)
  const values = new Float64Array(n * n * 2)
  let power = 0
  for (let iz = 0; iz < n; iz++) {
    const kz = (iz < n / 2 ? iz : iz - n) * dk
    for (let ix = 0; ix < n; ix++) {
      const kx = (ix < n / 2 ? ix : ix - n) * dk
      const k = Math.hypot(kx, kz)
      if (!k || ix === n / 2 || iz === n / 2) continue
      const radial = Math.log((k * band.wavelength) / tau) / band.width
      if (Math.abs(radial) > 4.5) continue
      const alignment = (kx * direction.x + kz * direction.z) / k
      const density =
        Math.exp(-0.5 * radial * radial) * (0.015 + 0.985 * Math.exp(band.spread * (alignment - 1)))
      const radius =
        Math.sqrt(density * -2 * Math.log(Math.max(1e-12, random()))) / (band.optical ? k * k : k)
      const phase = tau * random(),
        i = 2 * (iz * n + ix)
      values[i] = radius * Math.cos(phase)
      values[i + 1] = radius * Math.sin(phase)
      power += 2 * radius * radius * (band.optical ? k * k : 1)
    }
  }
  const scale = band.rms / Math.sqrt(power)
  for (let i = 0; i < n * n; i++) {
    h.real[i] = h.real[i]! + scale * values[2 * i]!
    h.imag[i] = h.imag[i]! + scale * values[2 * i + 1]!
  }
}

interface Packet {
  x: number
  z: number
  t: number
  heading: number
  wavelength: number
  height: number
  length: number
  width: number
}

function addPacket(spectrum: InitialSpectrum, period: number, packet: Packet) {
  const h = spectrum.getH0(),
    n = h.N,
    dk = tau / period
  const { wavelength, height, length, width } = packet
  const direction = waveVector(packet.heading)
  const k0 = tau / wavelength
  const modes: { i: number; weight: number; phase: number }[] = []
  let weightSum = 0
  const radius = 3.6 / Math.min(length, width)
  const minX = Math.max(1 - n / 2, Math.floor((k0 * direction.x - radius) / dk))
  const maxX = Math.min(n / 2 - 1, Math.ceil((k0 * direction.x + radius) / dk))
  const minZ = Math.max(1 - n / 2, Math.floor((k0 * direction.z - radius) / dk))
  const maxZ = Math.min(n / 2 - 1, Math.ceil((k0 * direction.z + radius) / dk))
  for (let iz = minZ; iz <= maxZ; iz++) {
    for (let ix = minX; ix <= maxX; ix++) {
      const kx = ix * dk,
        kz = iz * dk,
        k = Math.hypot(kx, kz)
      const along = kx * direction.x + kz * direction.z
      if (along < 0.12 || k < 0.16) continue
      const u = length * (along - k0)
      const v = width * (kz * direction.x - kx * direction.z)
      const weight = Math.exp(-0.5 * (u * u + v * v))
      if (weight < 0.003) continue
      const i = ((iz + n) % n) * n + ((ix + n) % n)
      const phase = -kx * packet.x - kz * packet.z - periodicOmega(k) * packet.t
      modes.push({ i, weight, phase })
      weightSum += weight
    }
  }
  for (const { i, weight, phase } of modes) {
    const amplitude = (0.5 * height * weight) / weightSum
    h.real[i] = h.real[i]! + amplitude * Math.cos(phase)
    h.imag[i] = h.imag[i]! + amplitude * Math.sin(phase)
  }
}

// Each train is given a phase focus in world space. Its longer lateral
// extent keeps a shoulder attached to the near face as the two trains cross.
// Their group and phase speeds still differ, so the crest travels through
// that shoulder and subsides. No profile follows the camera or changes at a cut.
interface Encounter {
  t: number
  x: number
  z: number
  height: number
  heading: number
}

const encounters: Encounter[] = [
  { t: 1.7, x: -2.8, z: -19.4, height: 1.65, heading: -12 },
  { t: heroTime, x: 4.2, z: -16.2, height: 1.87, heading: -17 },
  { t: 33.4, x: 0.3, z: -19.2, height: 1.72, heading: 6 },
  { t: 49.6, x: -3.6, z: -13.7, height: 1.69, heading: -4 }
]

function addEncounter(
  spectrum: InitialSpectrum,
  period: number,
  event: Encounter,
  primary: boolean
) {
  const angle = (event.heading * Math.PI) / 180
  const tangentX = -Math.sin(angle)
  const tangentZ = Math.cos(angle)
  const packet = {
    ...event,
    x: event.x + (primary ? 2.1 : -1.2) * tangentX,
    z: event.z + (primary ? 2.1 : -1.2) * tangentZ,
    heading: primary ? event.heading : 158 - event.heading * 0.33,
    wavelength: primary ? 17.5 : 11.4,
    height: event.height * (primary ? 0.67 : 0.415),
    length: primary ? 5.5 : 4.0,
    width: primary ? 10.2 : 5.1
  }
  addPacket(spectrum, period, packet)
  addPacket(spectrum, period, {
    ...packet,
    wavelength: packet.wavelength * 0.5,
    length: packet.length * 0.81,
    width: packet.width * 0.91,
    height: packet.height * (primary ? 0.12 : 0.1)
  })
  // A nearer, shorter crest catches the same primary shoulder, with a
  // half-metre phase offset and a different orientation at either end.
  // The space between its tip and the far crest stays on the same rising face.
  const alongCrest = primary ? 9.8 : -5.2
  addPacket(spectrum, period, {
    ...packet,
    x: event.x + tangentX * alongCrest + (primary ? 0.6 : -1.0),
    z: event.z + tangentZ * alongCrest,
    heading: packet.heading + (primary ? -32 : 25),
    wavelength: primary ? 8.8 : 7.4,
    length: primary ? 3.1 : 2.9,
    width: primary ? 4.1 : 3.7,
    height: event.height * (primary ? 0.42 : 0.16)
  })
}

export function prepareCrossing(spectrum: InitialSpectrum, index: number, seed: number) {
  const h = spectrum.getH0(),
    mirror = spectrum.getH0Conj(),
    period = periods[index]!
  h.real.fill(0)
  h.imag.fill(0)
  background[index]!.forEach((band, i) =>
    addBackground(spectrum, period, band, seed ^ (0x325765 + 83271 * index + 950543 * i))
  )
  if (index === 1 || index === 2) {
    for (const encounter of encounters) addEncounter(spectrum, period, encounter, index === 1)
  }
  for (let iz = 0; iz < h.N; iz++) {
    for (let ix = 0; ix < h.N; ix++) {
      const i = iz * h.N + ix
      const reflected = ((h.N - iz) % h.N) * h.N + ((h.N - ix) % h.N)
      mirror.real[reflected] = h.real[i]!
      mirror.imag[reflected] = -h.imag[i]!
    }
  }
}
