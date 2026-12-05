import { describe, expect, it } from 'vitest'

import { createFFTOceanLayerBuildInputs } from '@/scenes/water/fftOcean/createFFTOceanLayerBuildInputs'
import { DEFAULT_FFT_OCEAN_CONFIG } from '@/scenes/water/fftOcean/_config/fftOceanSceneConfig-MultiLayers'
import type { FFTOceanLayerAuthoringConfig } from '@/scenes/water/fftOcean/types/FFTOceanLayerAuthoringConfig'

interface LayerAuthoringConfigView {
  readonly layers: FFTOceanLayerAuthoringConfig[]
}

describe('DEFAULT_FFT_OCEAN_CONFIG layer authoring contract', () => {
  it('四个默认 cascade 都能转换为有效的 JONSWAP 构建输入', () => {
    const config = DEFAULT_FFT_OCEAN_CONFIG as unknown as LayerAuthoringConfigView

    const buildInputs = config.layers.map(createFFTOceanLayerBuildInputs)

    expect(buildInputs).toHaveLength(4)
    expect(buildInputs.map(({ modelConfig }) => modelConfig.model)).toStrictEqual([
      'jonswap',
      'jonswap',
      'jonswap',
      'jonswap'
    ])
    expect(
      buildInputs.map(({ preparationInput }) => preparationInput.evolutionConfig.size)
    ).toStrictEqual([256, 64, 16, 4])
    // 混合权重属于可编辑的外观输入。适配器必须保留调用方的值，不能写死旧预设。
    expect(buildInputs.map(({ blendConfig }) => blendConfig.layerContribute)).toStrictEqual(
      config.layers.map((layer) => layer.blend.layerContribute)
    )
    // 本日光预设按频带分工；重叠会重复叠加大波，空带会丢失中小尺度结构。
    for (let index = 1; index < config.layers.length; index++) {
      expect(config.layers[index]!.evaluation.kMin).toBe(config.layers[index - 1]!.evaluation.kMax)
    }
  })
})
