import { createFFTOceanLayerBuildInputs } from '../createFFTOceanLayerBuildInputs'
import { prepareFFTOceanLayer } from '@/simulation/ocean/fft/prepareFFTOceanLayer'
import type { FFTOceanConfig } from '@/scenes/water/fftOcean/types/FFTOceanConfig-MultiLayers'
import { createSeededRandom } from '@/math/createSeededRandom'
import {
  createPhillipsSpectrum,
  createSpectrum
} from '@/simulation/ocean/spectrums/SpectrumFactory'
import { InitialSpectrum } from '@/simulation/ocean/fft/InitialSpectrum'

export const swellSeaSeed = 120126
export const swellSeaMesh = {
  centralSize: 160,
  patchSize: 48,
  patchResolution: 384,
  blendStart: 19,
  horizonGrowth: 1.03
} as const

const gravity = 9.81
const tau = 2 * Math.PI
// Horizontal spacing of detail crests relative to the original FFT field.
// A fixed FFT phase and height sample is drawn at spacing * its original XZ.
export const defaultCrestSpacing = 1.1
// Horizontal distance from the camera, measured on the undeformed surface (metres).
export const crestHeightBand = { nearMetres: 18, farMetres: 31, farGain: 0.75 } as const
export const waveLoopSeconds = 180
// Travel bearing from +X towards +Z. The native h0(k) evolves with +ωt,
// so its dominant positive-frequency coefficient travels along -k.
const heading = (-55 * Math.PI) / 180
const coefficientDirection = { x: -Math.cos(heading), y: -Math.sin(heading) }

export const waveSystems = [
  {
    name: 'Swell',
    period: 300,
    fft: 128,
    wind: 8.3,
    heightRms: 0.44,
    chop: 0.64,
    clockRate: 0.5,
    opposingEnergy: 0.07,
    extraAlignmentPower: 2,
    cutoffLength: 6,
    passLength: 13
  },
  {
    name: 'Detail',
    period: 100,
    fft: 512,
    wind: 3,
    heightRms: 0.119,
    chop: 1.5,
    clockRate: 1,
    opposingEnergy: 0.22,
    extraAlignmentPower: 0,
    cutoffLength: 1.0,
    passLength: 2.35
  }
] as const

// Only the evolution stage uses the slower swell clock. Its initial wind
// spectrum still sees 9.81 m/s², so slowing the motion preserves the shape.
function evolutionGravity(index: number) {
  const rate = waveSystems[index]?.clockRate ?? 1
  return gravity * rate * rate
}

export function configureSwellSea(config: FFTOceanConfig) {
  config.surfaceSize = swellSeaMesh.centralSize
  config.surfaceMeshResolution = 480
  config.materialConfig.longWaveHeightStrength = 1
  config.materialConfig.shortWaveGeometryStrength = 1
  config.materialConfig.shortWaveNormalStrength = 1

  config.layers.forEach((layer, index) => {
    const system = waveSystems[index]
    layer.grid.size = system?.period ?? 16
    // The engine requires four FFT slots. The unused two carry zero power.
    layer.grid.fftResolution = system?.fft ?? 8
    layer.evaluation = { gravity, depth: 200 }
    layer.spectrum = {
      model: 'phillips',
      windSpeed: system?.wind ?? 3,
      windDirection: { ...coefficientDirection },
      opposingWaveDamping: system?.opposingEnergy ?? 0,
      amplitude: 1
    }
    layer.initialSpectrum.amplitude = system ? 1 : 0
    const chop = system?.chop ?? 0
    layer.runtime.choppiness = [chop, chop]
    layer.blend.layerContribute = system ? 1 : 0
  })
}

// Reweight the project's seeded Phillips coefficients in place. A smooth
// high-frequency rolloff leaves the long shoulders open. The detail layer
// keeps considerably more oblique modes and sharpens through horizontal motion.
type System = (typeof waveSystems)[number]
function shapeHeightBand(spectrum: InitialSpectrum, system: System) {
  const h = spectrum.getH0()
  const n = h.N
  const step = tau / system.period
  let heightEnergy = 0
  for (let iz = 0; iz < n; iz++) {
    const kz = step * (iz < n / 2 ? iz : iz - n)
    for (let ix = 0; ix < n; ix++) {
      const kx = step * (ix < n / 2 ? ix : ix - n)
      const k = Math.hypot(kx, kz)
      const i = iz * n + ix
      if (k === 0 || ix === n / 2 || iz === n / 2) {
        h.real[i] = 0
        h.imag[i] = 0
        continue
      }
      const wavelength = tau / k
      const t = Math.max(
        0,
        Math.min(1, (wavelength - system.cutoffLength) / (system.passLength - system.cutoffLength))
      )
      const rolloff = t * t * (3 - 2 * t)
      const alignment = Math.abs(kx * coefficientDirection.x + kz * coefficientDirection.y) / k
      const gain = rolloff * alignment ** system.extraAlignmentPower
      h.real[i] = h.real[i]! * gain
      h.imag[i] = h.imag[i]! * gain
      heightEnergy += 2 * (h.real[i] ** 2 + h.imag[i] ** 2)
    }
  }
  if (!(heightEnergy > 0)) throw Error('No spectral energy in ' + system.name)
  const gain = system.heightRms / Math.sqrt(heightEnergy)
  for (let i = 0; i < n * n; i++) {
    h.real[i] = h.real[i]! * gain
    h.imag[i] = h.imag[i]! * gain
  }
}

// Keep the metre-scale waves phase-locked when extending the 256 spectrum to
// 512. The scene's shared seeded stream supplies four positive uniform draws
// per non-DC mode for the swell before it starts the detail layer.
function layerRandom(seed: number, index: number) {
  const random = createSeededRandom(seed)
  for (let previous = 0; previous < index; previous++) {
    const n = waveSystems[previous]?.fft ?? 8
    const draws = 4 * (n * n - 1)
    for (let i = 0; i < draws; i++) {
      while (random() === 0) {
        /* Same zero rejection as InitialSpectrum. */
      }
    }
  }
  return random
}

function metreScaleDetail(seed: number) {
  const random = layerRandom(seed, 1)
  const system = waveSystems[1]
  const initial = new InitialSpectrum(
    { size: system.period, fftResolution: 256 },
    { amplitude: 1 },
    { size: system.period, gravity, depth: 200 },
    createPhillipsSpectrum({
      windSpeed: system.wind,
      windDirection: coefficientDirection,
      opposingWaveDamping: system.opposingEnergy,
      amplitude: 1
    }),
    random
  )
  shapeHeightBand(initial, system)
  return initial.getH0()
}

const windRippleSlopeRms = 0.107
function smoothRamp(low: number, high: number, value: number) {
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)))
  return t * t * (3 - 2 * t)
}

function extendDetail(spectrum: InitialSpectrum, seed: number) {
  const old = metreScaleDetail(seed)
  const h = spectrum.getH0()
  const n = h.N
  const step = tau / waveSystems[1].period
  let slopeEnergy = 0
  for (let iz = 0; iz < n; iz++) {
    const kz = step * (iz < n / 2 ? iz : iz - n)
    for (let ix = 0; ix < n; ix++) {
      const kx = step * (ix < n / 2 ? ix : ix - n)
      const k = Math.hypot(kx, kz)
      const i = iz * n + ix
      const length = k > 0 ? tau / k : Infinity
      const weight = smoothRamp(0.43, 0.62, length) * (1 - smoothRamp(1, 1.45, length))
      h.real[i] = h.real[i]! * weight
      h.imag[i] = h.imag[i]! * weight
      slopeEnergy += 2 * k * k * (h.real[i] ** 2 + h.imag[i] ** 2)
    }
  }
  if (!(slopeEnergy > 0)) throw Error('No short wind waves in the detail spectrum')
  const gain = windRippleSlopeRms / Math.sqrt(slopeEnergy)
  for (let iz = 0; iz < n; iz++) {
    const z = iz < n / 2 ? iz : iz - n
    for (let ix = 0; ix < n; ix++) {
      const x = ix < n / 2 ? ix : ix - n
      const i = iz * n + ix
      h.real[i] = h.real[i]! * gain
      h.imag[i] = h.imag[i]! * gain
      if (Math.abs(x) < old.N / 2 && Math.abs(z) < old.N / 2) {
        const j = ((z + old.N) % old.N) * old.N + ((x + old.N) % old.N)
        h.real[i] = h.real[i] + old.real[j]!
        h.imag[i] = h.imag[i] + old.imag[j]!
      }
    }
  }
}

function shapeSwellSeaSpectrum(spectrum: InitialSpectrum, index: number, seed: number) {
  const system = waveSystems[index]
  if (!system) return
  if (index === 1) extendDetail(spectrum, seed)
  else shapeHeightBand(spectrum, system)
  const h = spectrum.getH0()
  const mirror = spectrum.getH0Conj()
  const n = h.N
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const i = iz * n + ix
      const opposite = ((n - iz) % n) * n + ((n - ix) % n)
      mirror.real[opposite] = h.real[i]!
      mirror.imag[opposite] = -h.imag[i]!
    }
  }
}

// Rebuilds restart this layer at its place in the original seeded ocean.
// Both the initial scene and a rebuilt layer therefore give the same frame.
export function prepareSwellSeaLayer(
  layer: FFTOceanConfig['layers'][number],
  index: number,
  seed: number
) {
  const { modelConfig, preparationInput } = createFFTOceanLayerBuildInputs(layer)
  const prepared = prepareFFTOceanLayer(
    preparationInput,
    createSpectrum(modelConfig),
    layerRandom(seed, index)
  )
  shapeSwellSeaSpectrum(prepared.initialSpectrum, index, seed)
  return {
    ...prepared,
    evolutionConfig: {
      ...prepared.evolutionConfig,
      gravity: evolutionGravity(index),
      loopSeconds: waveLoopSeconds
    }
  }
}
