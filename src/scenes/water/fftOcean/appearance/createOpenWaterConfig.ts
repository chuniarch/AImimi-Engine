import { takeFFTOceanSnapshot } from '@/gui/fftOcean/v4/persistenceSnapshot'
import { Transform } from '@/objects/utils/Transform'
import { DEFAULT_FFT_OCEAN_CONFIG } from '../_config/fftOceanSceneConfig-MultiLayers'
import type { FFTOceanConfig } from '../types/FFTOceanConfig-MultiLayers'

/** Four independent JONSWAP wind systems, each with a secondary swell. Periods are metres. */
const layers: FFTOceanConfig['layers'] = [
  {
    grid: {
      size: 336,
      fftResolution: 512
    },
    evaluation: {
      gravity: 9.81,
      depth: 1000,
      kMin: 0.024,
      kMax: 0.26
    },
    spectrum: {
      model: 'jonswap',
      primary: {
        scale: 0.94,
        windSpeed: 9,
        windDirection: 46,
        fetch: 97000,
        spreadBlend: 0.91,
        swell: 0.34,
        peakEnhancement: 1.65,
        shortWavesFade: 0.32
      },
      secondary: {
        scale: 0.38,
        windSpeed: 7,
        windDirection: 121,
        fetch: 39000,
        spreadBlend: 0.8,
        swell: 0.18,
        peakEnhancement: 1.45,
        shortWavesFade: 0.25
      }
    },
    initialSpectrum: {
      amplitude: 1.467168
    },
    runtime: {
      choppiness: [0.86, 0.86],
      foamBias: 0.55,
      foamAdd: 0.07,
      foamDecayRate: 0.07,
      foamPower: 1.5
    },
    blend: {
      layerContribute: 0.95
    }
  },
  {
    grid: {
      size: 84,
      fftResolution: 512
    },
    evaluation: {
      gravity: 9.81,
      depth: 1000,
      kMin: 0.26,
      kMax: 1.8
    },
    spectrum: {
      model: 'jonswap',
      primary: {
        scale: 0.79,
        windSpeed: 6.6,
        windDirection: 113,
        fetch: 22000,
        spreadBlend: 0.8,
        swell: 0.15,
        peakEnhancement: 1.55,
        shortWavesFade: 0.11
      },
      secondary: {
        scale: 0.24,
        windSpeed: 4.4,
        windDirection: 22,
        fetch: 8600,
        spreadBlend: 0.64,
        swell: 0.08,
        peakEnhancement: 1.35,
        shortWavesFade: 0.09
      }
    },
    initialSpectrum: {
      amplitude: 0.7493471999999999
    },
    runtime: {
      choppiness: [0.88, 0.88],
      foamBias: 0.5,
      foamAdd: 0.08,
      foamDecayRate: 0.08,
      foamPower: 1.5
    },
    blend: {
      layerContribute: 1
    }
  },
  {
    grid: {
      size: 24,
      fftResolution: 512
    },
    evaluation: {
      gravity: 9.81,
      depth: 1000,
      kMin: 1.35,
      kMax: 12
    },
    spectrum: {
      model: 'jonswap',
      primary: {
        scale: 0.67,
        windSpeed: 4.7,
        windDirection: 67,
        fetch: 3600,
        spreadBlend: 0.82,
        swell: 0.1,
        peakEnhancement: 1.45,
        shortWavesFade: 0.026
      },
      secondary: {
        scale: 0.27,
        windSpeed: 3.1,
        windDirection: 139,
        fetch: 820,
        spreadBlend: 0.5,
        swell: 0.04,
        peakEnhancement: 1.24,
        shortWavesFade: 0.038
      }
    },
    initialSpectrum: {
      amplitude: 2.59284
    },
    runtime: {
      choppiness: [0.71, 0.71],
      foamBias: 0.2,
      foamAdd: 0.03,
      foamDecayRate: 0.08,
      foamPower: 1.5
    },
    blend: {
      layerContribute: 0.65
    }
  },
  {
    grid: {
      size: 7,
      fftResolution: 512
    },
    evaluation: {
      gravity: 9.81,
      depth: 1000,
      kMin: 10.5,
      kMax: 42
    },
    spectrum: {
      model: 'jonswap',
      primary: {
        scale: 0.42,
        windSpeed: 3,
        windDirection: 102,
        fetch: 420,
        spreadBlend: 0.76,
        swell: 0.04,
        peakEnhancement: 1.22,
        shortWavesFade: 0.012
      },
      secondary: {
        scale: 0.15,
        windSpeed: 2.2,
        windDirection: 142,
        fetch: 180,
        spreadBlend: 0.48,
        swell: 0.02,
        peakEnhancement: 1.12,
        shortWavesFade: 0.018
      }
    },
    initialSpectrum: {
      amplitude: 1.863
    },
    runtime: {
      choppiness: [0.35, 0.35],
      foamBias: 0.1,
      foamAdd: 0,
      foamDecayRate: 0.05,
      foamPower: 1.5
    },
    blend: {
      layerContribute: 0.3
    }
  }
]

export const OPEN_WATER_SEED = 1234
export const OPEN_WATER_CAMERA_POSITION = [
  -2.9988518471239924, 4.912196, -14.257895065821405
] as const
export const OPEN_WATER_CAMERA_ROTATION = [-0.12, -2.1454626455987422, 0] as const

export function createOpenWaterConfig(): FFTOceanConfig {
  const base = DEFAULT_FFT_OCEAN_CONFIG
  const { translation, rotation, scale } = base.transform
  return {
    ...base,
    transform: new Transform([...translation], [...rotation], [...scale]),
    surfaceMeshResolution: 512,
    surfaceSize: 256,
    layers: structuredClone(layers),
    materialConfig: {
      ...takeFFTOceanSnapshot(base).materialConfig,
      useFoam: 0,
      useFog: 1,
      roughness: 0.055,
      longWaveHeightStrength: 1,
      shortWaveGeometryStrength: 0.56,
      shortWaveNormalStrength: 0.5,
      localEmeraldStrength: 1,
      fogColor: [0.215, 0.47, 0.54],
      fogDensity: 0.004,
      fogPower: 3
    }
  }
}
