import { describe, expect, it } from 'vitest'
import { FFTOceanMaterial } from '@/materials/water/FFTOceanMaterial-MultiLayers'
import type { FFTOceanLayerBlendConfig } from '@/materials/water/types/FFTOceanLayerBlendConfig'

describe('FFTOceanMaterial', () => {
  /** 新 shader 的曝光不能依赖某个 Scene 事后注入，否则独立使用材质会得到全黑输出。 */
  it('独立材质提供非零曝光和 ACES 显示默认值', () => {
    const material = new FFTOceanMaterial('standalone-ocean', [])

    expect(material.getUniformValue('uDisplayExposure')).toBe(0.8)
    expect(material.getUniformValue('uDisplayToneMapping')).toBe(1)
  })

  it('独立材质默认保留短波斜率，不能依赖场景事后注入', () => {
    const material = new FFTOceanMaterial('standalone-short-waves', [])
    expect(material.getUniformValue('uShortWaveNormalStrength')).toBe(1)
    expect(material.getUniformValue('uShortWaveGeometryStrength')).toBe(1)
  })

  it('将短波几何与着色独立传给共享 shader，不改每层权重', () => {
    const material = new FFTOceanMaterial('split-short-waves', [{ layerContribute: 0.65 }], {
      shortWaveGeometryStrength: 0.25,
      shortWaveNormalStrength: 0.5
    })
    expect(material.getUniformValue('uShortWaveGeometryStrength')).toBe(0.25)
    expect(material.getUniformValue('uShortWaveNormalStrength')).toBe(0.5)
    expect(material.getUniformValue('uLayerContribute0')).toBe(0.65)
  })

  it('将每层混合权重写入对应的 uLayerContribute uniform', () => {
    const layerBlendConfigs: readonly FFTOceanLayerBlendConfig[] = [{ layerContribute: 0.75 }, {}]

    const material = new FFTOceanMaterial('test-ocean', layerBlendConfigs)

    expect(material.getUniformValue('uLayerContribute0')).toBe(0.75)
    expect(material.getUniformValue('uLayerContribute1')).toBe(1)
  })

  it('只为传入的层创建 FFT 纹理与几何 uniform 占位', () => {
    const layerBlendConfigs: readonly FFTOceanLayerBlendConfig[] = [
      { layerContribute: 0.9 },
      { layerContribute: 0.4 }
    ]

    const material = new FFTOceanMaterial('test-ocean', layerBlendConfigs)

    expect(material.hasUniform('uDisplacementMap0')).toBe(true)
    expect(material.hasUniform('uGradientMap0')).toBe(true)
    expect(material.hasUniform('uDispDerivativeMap0')).toBe(true)
    expect(material.hasUniform('uLayerSize0')).toBe(true)

    expect(material.hasUniform('uDisplacementMap1')).toBe(true)
    expect(material.hasUniform('uGradientMap1')).toBe(true)
    expect(material.hasUniform('uDispDerivativeMap1')).toBe(true)
    expect(material.hasUniform('uLayerSize1')).toBe(true)

    expect(material.hasUniform('uDisplacementMap2')).toBe(false)
    expect(material.hasUniform('uLayerContribute2')).toBe(false)
    expect(material.hasUniform('uLayerSize2')).toBe(false)
  })
})
