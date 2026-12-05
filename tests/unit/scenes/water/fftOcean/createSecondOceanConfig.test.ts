import { describe, expect, it } from 'vitest'
import { DEFAULT_FFT_OCEAN_CONFIG } from '@/scenes/water/fftOcean/_config/fftOceanSceneConfig-MultiLayers'
import { createSecondOceanConfig } from '@/scenes/water/fftOcean/appearance/createSecondOceanConfig'
import { createSpectrum } from '@/simulation/ocean/spectrums/SpectrumFactory'

describe('createSecondOceanConfig', () => {
  it('preserves cascade layout and applies the foam-free material and choppiness', () => {
    const config = createSecondOceanConfig()
    const baseline = DEFAULT_FFT_OCEAN_CONFIG.materialConfig
    const { layers, materialConfig } = config

    expect(config.surfaceSize).toBe(256)
    expect(config.surfaceMeshResolution).toBe(1024)
    expect(layers.map(({ grid }) => grid.size)).toEqual([256, 64, 16, 4])
    expect(layers.map(({ grid }) => grid.fftResolution)).toEqual([512, 512, 512, 512])
    expect(layers.map(({ evaluation }) => [evaluation.kMin, evaluation.kMax])).toEqual([
      [0.025, 0.25],
      [0.25, 2.1],
      [2.1, 12.5],
      [12.5, 80]
    ])
    expect(layers.map(({ blend }) => blend.layerContribute)).toEqual([0.95, 1, 0.65, 0.3])
    expect(layers.map(({ runtime }) => runtime.choppiness)).toEqual(Array(4).fill([0.5, 0.5]))
    expect(materialConfig).toMatchObject({
      useFoam: 0,
      longWaveHeightStrength: 0.75,
      localEmeraldStrength: 1,
      shortWaveGeometryStrength: 0.25,
      shortWaveNormalStrength: 0.5,
      roughness: 0.055,
      normalStrength: 1,
      envirLightStrength: 0.65,
      varMaskRange: 1,
      varMaskPower: 1.5,
      varMaskTexScale: 2,
      displaceDepthAttenuation: 1,
      fogDensity: 0.004,
      fogPower: 3,
      fogColor: [0.32, 0.5, 0.58],
      scatterColor: baseline.scatterColor,
      scatterPeakColor: baseline.scatterPeakColor,
      scatterStrength: baseline.scatterStrength,
      scatterShadowStrength: baseline.scatterShadowStrength,
      wavePeakScatterStrength: baseline.wavePeakScatterStrength,
      ambientDensity: baseline.ambientDensity
    })
  })

  it('returns independent editable transforms, material vectors and cascade settings', () => {
    const config = createSecondOceanConfig()
    const fresh = createSecondOceanConfig()
    const baseline = DEFAULT_FFT_OCEAN_CONFIG
    const firstLayer = config.layers[0]!
    const secondLayer = config.layers[1]!
    const freshLayer = fresh.layers[0]!

    if (firstLayer.spectrum.model !== 'jonswap' || secondLayer.spectrum.model !== 'jonswap') {
      throw new Error('Expected both layers to use the JONSWAP target')
    }

    expect(config.transform.translation).toEqual(baseline.transform.translation)
    expect(config.transform.rotation).toEqual(baseline.transform.rotation)
    expect(config.transform.scale).toEqual(baseline.transform.scale)
    config.transform.setTranslation([20, 4, -3])
    config.transform.rotation[1] = 1
    config.transform.scale[2] = 2
    config.materialConfig.scatterColor![0] = 0.99
    config.materialConfig.fogColor![1] = 0.99
    firstLayer.grid.size = 128
    firstLayer.evaluation.kMin = 0.04
    firstLayer.initialSpectrum.amplitude = 9
    firstLayer.runtime.choppiness[0] = 0.7
    firstLayer.blend.layerContribute = 1
    firstLayer.spectrum.primary.windSpeed = 21
    firstLayer.spectrum.secondary!.shortWavesFade = 0.2

    expect(fresh.transform.translation).toEqual([0, 0, 0])
    expect(baseline.transform.translation).toEqual([0, 0, 0])
    expect(baseline.transform.rotation).toEqual([0, 0, 0])
    expect(baseline.transform.scale).toEqual([1, 1, 1])
    expect(fresh.materialConfig.fogColor).toEqual([0.32, 0.5, 0.58])
    expect(fresh.materialConfig.scatterColor).toEqual([0.02, 0.06, 0.14])
    expect(baseline.materialConfig.scatterColor).toEqual([0.02, 0.06, 0.14])
    expect(freshLayer.grid.size).toBe(256)
    expect(baseline.layers[0]!.grid.size).toBe(256)
    expect(freshLayer.evaluation.kMin).toBe(0.025)
    expect(freshLayer.initialSpectrum.amplitude).toBeCloseTo(1.6553157459462655 / 0.95, 12)
    expect(freshLayer.runtime.choppiness).toEqual([0.5, 0.5])
    expect(freshLayer.blend.layerContribute).toBe(0.95)
    expect(freshLayer.spectrum).toMatchObject({
      primary: { windSpeed: 10, shortWavesFade: 0.01 },
      secondary: { shortWavesFade: 0.01 }
    })
    expect(baseline.layers[0]!.spectrum).toMatchObject({
      primary: { windSpeed: 10, shortWavesFade: 0.5 },
      secondary: { shortWavesFade: 0.5 }
    })
    expect(secondLayer.spectrum.primary.windSpeed).toBe(10)
    expect(secondLayer.spectrum.secondary!.shortWavesFade).toBe(0.01)
  })

  it.each([
    [0, 1, 0.25],
    [1, 2, 2.1],
    [2, 3, 12.5]
  ])('matches one target density in layers %i and %i at k=%f', (lowerIndex, upperIndex, k) => {
    const { layers } = createSecondOceanConfig()
    const lower = layers[lowerIndex]!
    const upper = layers[upperIndex]!
    const baseline = DEFAULT_FFT_OCEAN_CONFIG.layers[0]!.spectrum
    if (baseline.model !== 'jonswap' || baseline.secondary === undefined) {
      throw new Error('Expected the baseline JONSWAP primary and secondary spectra')
    }

    const target = createSpectrum({
      model: 'jonswap',
      primary: { ...baseline.primary, shortWavesFade: 0.01 },
      secondary: { ...baseline.secondary, shortWavesFade: 0.01 }
    })
    const targetContext = { size: 256, gravity: 9.81, depth: 1000, kMin: 0.025, kMax: 80 }
    const targetAmplitude = 1.6553157459462655
    const targetBinWidth = (2 * Math.PI) / targetContext.size

    for (const direction of [-1, 1]) {
      const targetMagnitude = target.calculateH0Magnitude(direction * k, 0, targetContext)
      const expectedDensity = ((targetMagnitude * targetAmplitude) / targetBinWidth) ** 2
      expect(expectedDensity).toBeGreaterThan(0)

      for (const layer of [lower, upper]) {
        const spectrum = createSpectrum(layer.spectrum)
        const context = { ...layer.evaluation, size: layer.grid.size }
        const binWidth = (2 * Math.PI) / context.size
        const magnitude = spectrum.calculateH0Magnitude(direction * k, 0, context)
        const blended = magnitude * layer.initialSpectrum.amplitude! * layer.blend.layerContribute!
        expect((blended / binWidth) ** 2 / expectedDensity).toBeCloseTo(1, 10)
      }
    }

    expect(
      createSpectrum(lower.spectrum).calculateH0Magnitude(k * 1.0001, 0, {
        ...lower.evaluation,
        size: lower.grid.size
      })
    ).toBe(0)
    expect(
      createSpectrum(upper.spectrum).calculateH0Magnitude(k * 0.9999, 0, {
        ...upper.evaluation,
        size: upper.grid.size
      })
    ).toBe(0)
  })
})
