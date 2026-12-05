import { createSeededRandom } from '@/math/createSeededRandom'
import { prepareFFTOceanLayer } from '@/simulation/ocean/fft/prepareFFTOceanLayer'
import { createSpectrum } from '@/simulation/ocean/spectrums/SpectrumFactory'
import { createFFTOceanLayerBuildInputs } from '../createFFTOceanLayerBuildInputs'
import type { FFTOceanConfig } from '../types/FFTOceanConfig-MultiLayers'

export type NavySeaPreset = 'june' | 'storm'

export const navySeaSeed = 20260605
export const navySeaMesh = {
  centralSize: 160,
  patchSize: 48,
  patchResolution: 384,
  blendStart: 19,
  horizonGrowth: 1.03
} as const

/** The June 5 spectrum uses two JONSWAP lobes per cascade. The storm variant
 * concentrates more height in the swell and lengthens the crossing wind waves. */
export function configureNavySea(config: FFTOceanConfig, preset: NavySeaPreset = 'june'): void {
  const storm = preset === 'storm'
  config.surfaceSize = navySeaMesh.centralSize
  config.surfaceMeshResolution = 480
  config.materialConfig.longWaveHeightStrength = 1
  config.materialConfig.shortWaveGeometryStrength = 1
  config.materialConfig.shortWaveNormalStrength = 1
  config.materialConfig.useFoam = 0
  config.layers = [
    // Swell, 256 m tile.
    {
      grid: { size: 256, fftResolution: 512 },
      evaluation: { gravity: 9.81, depth: 1000, kMin: 0.025, kMax: 0.25 },
      spectrum: {
        model: 'jonswap',
        primary: {
          scale: 0.75,
          windSpeed: 10,
          windDirection: 0,
          fetch: 150000,
          spreadBlend: 0.15,
          swell: 0.3,
          peakEnhancement: 3.3,
          shortWavesFade: 0.5
        },
        secondary: {
          scale: 0.75,
          windSpeed: 10,
          windDirection: 90,
          fetch: 100000,
          spreadBlend: 0.15,
          swell: 0.3,
          peakEnhancement: 3.3,
          shortWavesFade: 0.5
        }
      },
      initialSpectrum: { amplitude: storm ? 1.63 : 1.3 },
      runtime: {
        choppiness: [1.2, 1.2],
        foamBias: 0.15,
        foamAdd: 0.07,
        foamDecayRate: 0.07,
        foamPower: 1.5
      },
      blend: { layerContribute: 0.95 }
    },
    // Wind sea, 64 m tile.
    {
      grid: { size: 64, fftResolution: 512 },
      evaluation: { gravity: 9.81, depth: 1000, kMin: 0.001, kMax: storm ? 1.3 : 2.1 },
      spectrum: {
        model: 'jonswap',
        primary: {
          scale: 0.65,
          windSpeed: storm ? 8 : 7,
          windDirection: 270,
          fetch: 50000,
          spreadBlend: 0.15,
          swell: 0,
          peakEnhancement: 3.3,
          shortWavesFade: 0.05
        },
        secondary: {
          scale: 0.65,
          windSpeed: storm ? 7 : 6,
          windDirection: storm ? 120 : 180,
          fetch: 60000,
          spreadBlend: 0.15,
          swell: 0,
          peakEnhancement: 3.3,
          shortWavesFade: 0.05
        }
      },
      initialSpectrum: { amplitude: storm ? 1.24 : 1.1 },
      runtime: {
        choppiness: [1.9, 1.9],
        foamBias: 0.08,
        foamAdd: 0.08,
        foamDecayRate: 0.08,
        foamPower: 1.5
      },
      blend: { layerContribute: 0.75 }
    },
    // Short wind waves, 16 m tile.
    {
      grid: { size: 16, fftResolution: 512 },
      evaluation: { gravity: 9.81, depth: 1000, kMin: 0.025, kMax: storm ? 3.4 : 9.0 },
      spectrum: {
        model: 'jonswap',
        primary: {
          scale: 0.6,
          windSpeed: storm ? 5.3 : 4.5,
          windDirection: storm ? 270 : 90,
          fetch: storm ? 3600 : 2200,
          spreadBlend: storm ? 0.2 : 0.1,
          swell: 0.1,
          peakEnhancement: 3.3,
          shortWavesFade: 0.03
        },
        secondary: {
          scale: 0.3,
          windSpeed: storm ? 4.6 : 4.0,
          windDirection: storm ? 120 : 180,
          fetch: storm ? 2400 : 1500,
          spreadBlend: storm ? 0.2 : 0.1,
          swell: 0.15,
          peakEnhancement: 3.3,
          shortWavesFade: 0.03
        }
      },
      initialSpectrum: { amplitude: storm ? 0.9 : 0.8 },
      runtime: {
        choppiness: [2.3, 2.3],
        foamBias: 0.07,
        foamAdd: 0.03,
        foamDecayRate: 0.08,
        foamPower: 1.5
      },
      blend: { layerContribute: 0.6 }
    },
    // Ripples, 4 m tile.
    {
      grid: { size: 4, fftResolution: 512 },
      evaluation: { gravity: 9.81, depth: 1000, kMin: 12.5, kMax: 45 },
      spectrum: {
        model: 'jonswap',
        primary: {
          scale: 0.45,
          windSpeed: 3.0,
          windDirection: 135,
          fetch: 320,
          spreadBlend: 0.5,
          swell: 0.1,
          peakEnhancement: 3.3,
          shortWavesFade: 0.001
        },
        secondary: {
          scale: 0.15,
          windSpeed: 2.5,
          windDirection: 225,
          fetch: 220,
          spreadBlend: 0.5,
          swell: 0.08,
          peakEnhancement: 3.3,
          shortWavesFade: 0.001
        }
      },
      initialSpectrum: { amplitude: 0.7 },
      runtime: {
        choppiness: [2.8, 2.8],
        foamBias: 0.1,
        foamAdd: 0.0,
        foamDecayRate: 0.05,
        foamPower: 1.5
      },
      blend: { layerContribute: 0.35 }
    }
  ]
}

/** Independent sub-seeds reproduce the same Fourier coefficients on a layer rebuild. */
export function prepareNavySeaLayer(
  layer: FFTOceanConfig['layers'][number],
  index: number,
  seed: number
) {
  const { modelConfig, preparationInput } = createFFTOceanLayerBuildInputs(layer)
  const subSeeds = createSeededRandom(seed)
  for (let i = 0; i < index; i++) subSeeds()
  const random = createSeededRandom(Math.floor(subSeeds() * 2 ** 32))
  return prepareFFTOceanLayer(preparationInput, createSpectrum(modelConfig), random)
}
