import { takeFFTOceanSnapshot } from '@/gui/fftOcean/v4/persistenceSnapshot'
import { Transform } from '@/objects/utils/Transform'
import { DEFAULT_FFT_OCEAN_CONFIG } from '@/scenes/water/fftOcean/_config/fftOceanSceneConfig-MultiLayers'
import type { FFTOceanConfig } from '@/scenes/water/fftOcean/types/FFTOceanConfig-MultiLayers'

const TARGET_AMPLITUDE = 1.6553157459462655
const SHORT_WAVES_FADE = 0.01

/** 创建第二组无泡沫外观的独立可编辑配置。 */
export function createSecondOceanConfig(): FFTOceanConfig {
  const baseline = DEFAULT_FFT_OCEAN_CONFIG
  const { materialConfig, layers } = takeFFTOceanSnapshot(baseline)
  const target = layers[0]?.spectrum
  if (target?.model !== 'jonswap' || target.secondary === undefined) {
    throw new Error('Second ocean appearance requires the baseline dual JONSWAP spectrum')
  }

  for (const layer of layers) {
    layer.spectrum = {
      model: 'jonswap',
      primary: { ...target.primary, shortWavesFade: SHORT_WAVES_FADE },
      secondary: { ...target.secondary, shortWavesFade: SHORT_WAVES_FADE }
    }
    // 保留材质混合权重。初始 h₀ 用其倒数补偿，还原共同目标振幅。
    layer.initialSpectrum.amplitude = TARGET_AMPLITUDE / (layer.blend.layerContribute ?? 1)
    layer.runtime.choppiness = [0.5, 0.5]
  }

  const { translation, rotation, scale } = baseline.transform
  return {
    ...baseline,
    transform: new Transform([...translation], [...rotation], [...scale]),
    materialConfig: {
      ...materialConfig,
      useFoam: 0,
      longWaveHeightStrength: 0.75,
      localEmeraldStrength: 1,
      shortWaveGeometryStrength: 0.25,
      shortWaveNormalStrength: 0.5,
      fogColor: [0.32, 0.5, 0.58]
    },
    layers
  }
}
