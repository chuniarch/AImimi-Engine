import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Vector3 } from 'three'

import { FFTOceanMaterial } from '@/materials/water/FFTOceanMaterial-MultiLayers'
import { UniformType, type Uniforms } from '@/materials/types/Material'
import type { RenderPass } from '@/renderers/passes/types/RenderPass'
import type { SceneContext } from '@/scenes/types/SceneContext'
import { DEFAULT_FFT_OCEAN_CONFIG } from '@/scenes/water/fftOcean/_config/fftOceanSceneConfig-MultiLayers'
import { applyFFTOceanSnapshot, takeFFTOceanSnapshot } from '@/gui/fftOcean/v4/persistenceSnapshot'
import { DirectionalLight } from '@/lights/directionalLight/DirectionalLight-refactor'
import { loadFFTOceanScene } from '@/scenes/water/fftOcean/loadFFTOceanScene-multi-layers-v4'

/**
 * 这里只替换昂贵的 GPU 创建、资源下载和 GUI 挂载；执行真实 Scene 的注册、重置和释放。
 * 波浪/着色结果由浏览器 GPU 测试承担。本文件专门捕获参数遗漏和共享控件状态泄漏。
 */
const fixture = vi.hoisted(() => ({
  pass: null as RenderPass | null,
  uniforms: {} as Uniforms,
  buttons: new Map<string, () => void>(),
  bindings: new Map<string, Record<string, unknown>>(),
  changes: new Map<string, () => void>(),
  skyUniforms: {} as Uniforms,
  light: null as DirectionalLight | null,
  dayCube: {},
  cloudCube: {},
  prefilter: vi.fn(async (_gl: unknown, source: unknown) => ({ source })),
  deleteTexture: vi.fn(),
  disposeSky: vi.fn(),
  removeLight: vi.fn(),
  releaseLight: vi.fn(),
  unmountPane: vi.fn(),
  loadImage: vi.fn(async () => ({})),
  resetFoam: vi.fn(),
  rebuild: vi.fn(),
  prepare: vi.fn(() => ({}))
}))

vi.mock('@/gui/_shared/mountGUI', () => ({
  unmountPane: fixture.unmountPane,
  mountPane: () => {
    const pane = {
      addFolder: () => pane,
      addBinding(target: Record<string, unknown>, key: string) {
        fixture.bindings.set(key, target)
        return {
          on(_event: string, listener: () => void) {
            fixture.changes.set(key, listener)
            return this
          },
          refresh() {}
        }
      },
      addButton({ title }: { title: string }) {
        return {
          on(_event: string, listener: () => void) {
            fixture.buttons.set(title, listener)
          }
        }
      },
      on: () => pane,
      refresh() {},
      dispose() {}
    }
    return pane
  }
}))
vi.mock('@/gui/fftOcean/v4/setup', () => ({ setupFFTOceanGUI() {} }))
vi.mock('@/scenes/water/fftOcean/createOceanDaylightEnvironment', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/scenes/water/fftOcean/createOceanDaylightEnvironment')
  >()),
  createOceanDaylightCubemap: () => fixture.cloudCube,
  createOceanDaylightEnvironment: async () => ({
    cubemap: fixture.dayCube,
    renderer: {
      updateMaterialUniforms(uniforms: Uniforms) {
        Object.assign(fixture.skyUniforms, uniforms)
      },
      dispose: fixture.disposeSky
    }
  })
}))
vi.mock('@/textures/cubemap/IBL/prefilterEnvironment', () => ({
  prefilterEnvironment: (...args: [unknown, unknown]) => fixture.prefilter(...args)
}))
vi.mock('@/textures/cubemap/IBL/generateBRDFLUT', () => ({ generateBRDFLUT: async () => ({}) }))
vi.mock('@/loaders/loadImage', () => ({ loadImageAsync: () => fixture.loadImage() }))
vi.mock('@/textures/Texture', () => ({
  Texture: class {
    public glTextureOrThrow = {}
    createFromImage() {}
    dispose() {}
  }
}))
vi.mock('@/lights/LightSystem', () => ({
  LightSystem: class {
    public dispose = fixture.releaseLight
    async addLight(_id: string, light: DirectionalLight) {
      fixture.light = light
      return {}
    }
  }
}))
vi.mock('@/simulation/ocean/spectrums/SpectrumFactory', () => ({ createSpectrum: () => ({}) }))
vi.mock('@/simulation/ocean/fft/prepareFFTOceanLayer', () => ({
  prepareFFTOceanLayer: () => fixture.prepare()
}))
vi.mock('@/simulation/ocean/analysis/SpectrumAnalyzer', () => ({
  SpectrumAnalyzer: class {
    analyze() {}
    printReport() {}
  }
}))
vi.mock('@/renderers/passes/fft/OceanSurfaceComputePass', () => ({
  OceanSurfaceComputePass: class {
    public rebuildLayerFromPreparedInput = fixture.rebuild
    public resetFoamHistory = fixture.resetFoam
    dispose() {}
  }
}))
vi.mock('@/renderers/passes/forward/ForwardRenderPass', () => ({
  ForwardRenderPass: class {
    addTargetRenderer() {}
    dispose() {}
  }
}))
vi.mock('@/renderers/factories/water/fftOcean/createFFTOceanRenderer-MultiLayers', () => ({
  createFFTOceanRenderer: async () => ({
    material: {
      get uniforms() {
        return fixture.uniforms
      }
    },
    updateMaterialUniforms(uniforms: Uniforms) {
      for (const [name, entry] of Object.entries(uniforms)) {
        const current = fixture.uniforms[name]
        if (current) current.value = entry.value
        else fixture.uniforms[name] = entry
      }
    }
  })
}))

const initialConfig = takeFFTOceanSnapshot(DEFAULT_FFT_OCEAN_CONFIG)

/** 保留真实 three.js 相机数学，只替换本测试不执行的 GPU/Engine 边界。 */
async function mountAppearanceScene(enabled = true) {
  const controls = {
    enabled,
    enableDamping: true,
    target: new Vector3(),
    maxDistance: 0,
    update() {}
  }
  await loadFFTOceanScene({
    gl: { deleteTexture: fixture.deleteTexture },
    camera: new PerspectiveCamera(),
    controls,
    renderer: {
      getOverlayRenderPass: () => ({
        addLightVisualizer() {},
        removeLightVisualizer: fixture.removeLight
      }),
      addRenderPass(pass: RenderPass) {
        fixture.pass = pass
      }
    }
  } as unknown as SceneContext)
  return controls
}

beforeEach(() => {
  applyFFTOceanSnapshot(initialConfig, DEFAULT_FFT_OCEAN_CONFIG)
  fixture.pass = null
  fixture.changes.clear()
  fixture.skyUniforms = {}
  fixture.light = null
  vi.clearAllMocks()
  fixture.loadImage.mockReset().mockResolvedValue({})
  fixture.prefilter
    .mockReset()
    .mockImplementation(async (_gl: unknown, source: unknown) => ({ source }))
  fixture.buttons.clear()
  fixture.bindings.clear()
  fixture.uniforms = new FFTOceanMaterial(
    'appearance-reset',
    DEFAULT_FFT_OCEAN_CONFIG.layers.map((layer) => layer.blend),
    DEFAULT_FFT_OCEAN_CONFIG.materialConfig
  ).uniforms
  vi.stubGlobal('window', { location: { search: '?scene=ocean&stage=1' } })
})

afterEach(() => {
  applyFFTOceanSnapshot(initialConfig, DEFAULT_FFT_OCEAN_CONFIG)
  vi.unstubAllGlobals()
})

describe('Ocean appearance Scene boundaries', () => {
  it('切换天气同时更换天空、反射、太阳与雾，且不重建波浪或泡沫历史', async () => {
    await mountAppearanceScene()
    const weather = fixture.bindings.get('weatherPreset')
    expect(weather).toBeDefined()
    const before = {
      prepare: fixture.prepare.mock.calls.length,
      reset: fixture.resetFoam.mock.calls.length,
      rebuild: fixture.rebuild.mock.calls.length
    }
    const oldReflection = fixture.uniforms.uPrefilteredEnvMap!.value
    const oldFog = fixture.uniforms.uFogColor!.value
    weather!.weatherPreset = 'overcast'
    fixture.buttons.get('Apply weather')!()
    expect(fixture.skyUniforms.uSkyboxMap!.value).toBe(fixture.cloudCube)
    expect(fixture.uniforms.uPrefilteredEnvMap!.value).not.toBe(oldReflection)
    expect(fixture.uniforms.uFogColor!.value).not.toEqual(oldFog)
    expect(fixture.light!.radiance).not.toEqual([2.8, 2.65, 2.4])
    expect(fixture.prepare).toHaveBeenCalledTimes(before.prepare)
    expect(fixture.resetFoam).toHaveBeenCalledTimes(before.reset)
    expect(fixture.rebuild).toHaveBeenCalledTimes(before.rebuild)
    weather!.weatherPreset = 'daylight'
    fixture.buttons.get('Apply weather')!()
    expect(fixture.skyUniforms.uSkyboxMap!.value).toBe(fixture.dayCube)
    expect(fixture.uniforms.uPrefilteredEnvMap!.value).toBe(oldReflection)
    expect(fixture.uniforms.uFogColor!.value).toEqual(oldFog)
    expect(fixture.light!.radiance).toEqual([2.8, 2.65, 2.4])
    fixture.pass!.dispose()
  })

  it('太阳控件更新同一方向光，Reset 恢复默认天气及绑定对象', async () => {
    await mountAppearanceScene()
    const weather = fixture.bindings.get('weatherPreset')
    expect(weather).toBeDefined()
    weather!.weatherPreset = 'overcast'
    fixture.buttons.get('Apply weather')!()
    weather!.sunIntensity = 0
    fixture.changes.get('sunIntensity')!()
    expect(fixture.light!.radiance).toEqual([0, 0, 0])
    weather!.sunAzimuth = 90
    weather!.sunElevation = 30
    fixture.changes.get('sunElevation')!()
    expect(fixture.light!.shadingDirection[0]).toBeCloseTo(Math.sqrt(3) / 2, 6)
    expect(fixture.light!.shadingDirection[1]).toBeCloseTo(0.5, 6)
    expect(fixture.light!.shadingDirection[2]).toBeCloseTo(0, 6)
    fixture.buttons.get('Reset ocean appearance')!()
    expect(fixture.bindings.get('weatherPreset')).toBe(weather)
    expect(weather!.weatherPreset).toBe('daylight')
    expect(weather!.sunIntensity).toBe(1)
    expect(fixture.light!.radiance).toEqual([2.8, 2.65, 2.4])
    fixture.pass!.dispose()
    expect(
      fixture.deleteTexture.mock.calls.filter(([texture]) => texture === fixture.cloudCube)
    ).toHaveLength(1)
  })

  it('阴云外观候选应用已验证的水色和曝光，保留当前 H0/历史及未涉及的材质输入', async () => {
    await mountAppearanceScene()
    const applyLook = fixture.buttons.get('Apply overcast look')
    expect(applyLook).toBeDefined()
    const before = {
      prepare: fixture.prepare.mock.calls.length,
      reset: fixture.resetFoam.mock.calls.length
    }
    fixture.uniforms.uRefractiveIndex!.value = 1.4
    applyLook!()
    expect(fixture.uniforms.uOpticsDeepScatterRadiance!.value).toEqual([0.003, 0.06, 0.07])
    expect(fixture.uniforms.uDisplayExposure!.value).toBe(0.9)
    expect(fixture.uniforms.uShortWaveNormalStrength?.value).toBe(2)
    expect(fixture.bindings.get('stage')!.stage).toBe(5)
    expect(fixture.uniforms.uRefractiveIndex!.value).toBe(1.4)
    expect(fixture.prepare).toHaveBeenCalledTimes(before.prepare)
    expect(fixture.resetFoam).toHaveBeenCalledTimes(before.reset)
    fixture.buttons.get('Reset ocean appearance')!()
    expect(fixture.uniforms.uOpticsDeepScatterRadiance!.value).toEqual([0.002, 0.045, 0.055])
    expect(fixture.uniforms.uShortWaveGeometryStrength?.value).toBe(0.25)
    expect(fixture.uniforms.uShortWaveNormalStrength?.value).toBe(0.5)
    expect(fixture.uniforms.uDisplayExposure!.value).toBe(0.8)
    fixture.pass!.dispose()
  })

  it('第二套环境烘焙失败时释放本轮已创建的环境资源', async () => {
    fixture.prefilter
      .mockResolvedValueOnce({ source: fixture.dayCube })
      .mockRejectedValueOnce(new Error('bake failed'))
    await expect(mountAppearanceScene()).rejects.toThrow('bake failed')
    expect(fixture.deleteTexture).toHaveBeenCalledWith(fixture.dayCube)
    expect(fixture.deleteTexture).toHaveBeenCalledWith(fixture.cloudCube)
    expect(fixture.deleteTexture).toHaveBeenCalledWith({ source: fixture.dayCube })
    expect(fixture.disposeSky).toHaveBeenCalledOnce()
  })

  it('天空烘焙成功后其他场景资源加载失败，仍释放两套环境并拒绝注册 Pass', async () => {
    fixture.loadImage.mockRejectedValueOnce(new Error('foam download failed'))
    await expect(mountAppearanceScene()).rejects.toThrow('foam download failed')
    expect(fixture.deleteTexture).toHaveBeenCalledWith(fixture.dayCube)
    expect(fixture.deleteTexture).toHaveBeenCalledWith(fixture.cloudCube)
    for (const result of fixture.prefilter.mock.results) {
      expect(fixture.deleteTexture).toHaveBeenCalledWith(await result.value)
    }
    expect(fixture.disposeSky).toHaveBeenCalledOnce()
    expect(fixture.pass).toBeNull()
  })

  /** 忘记恢复 IOR、泡沫颜色或任一远近法线参数，会在此处失败。 */
  it('恢复全部材质输入并保留借用的纹理 handle', async () => {
    await mountAppearanceScene()
    const initial = structuredClone(fixture.uniforms)
    const borrowedTexture = {}
    fixture.uniforms.uFoamMap = { type: UniformType.TEXTURE_2D, value: borrowedTexture }
    fixture.uniforms.uRefractiveIndex!.value = 1
    fixture.uniforms.uFoamColor!.value = [0, 0, 0]
    fixture.uniforms.uVarMaskRange!.value = 123

    fixture.buttons.get('Reset ocean appearance')!()

    expect(fixture.uniforms.uRefractiveIndex).toEqual(initial.uRefractiveIndex)
    expect(fixture.uniforms.uFoamColor).toEqual(initial.uFoamColor)
    expect(fixture.uniforms.uVarMaskRange).toEqual(initial.uVarMaskRange)
    expect(fixture.uniforms.uFoamMap.value).toBe(borrowedTexture)
    fixture.pass!.dispose()
  })

  /** 嵌套对象必须原位恢复，否则 Tweakpane 仍绑定旧 RGB 对象。 */
  it('恢复太阳散射及嵌套光学输入，且第二次重置仍使用原始值', async () => {
    await mountAppearanceScene()
    const optics = fixture.bindings.get('sunScatter')!
    const extinction = optics.extinction as { x: number; y: number; z: number }
    optics.sunScatter = false
    extinction.x = 0.9
    optics.phaseG = -0.5
    fixture.buttons.get('Reset ocean appearance')!()

    expect(optics.sunScatter).toBe(true)
    expect(optics.extinction).toBe(extinction)
    expect(extinction.x).toBe(0.35)
    expect(optics.phaseG).toBe(0.5)
    extinction.x = 0.8
    fixture.buttons.get('Reset ocean appearance')!()
    expect(extinction.x).toBe(0.35)
    fixture.pass!.dispose()
  })

  it.each([true, false])('释放已固定的场景后恢复原 controls.enabled=%s', async (enabled) => {
    const controls = await mountAppearanceScene(enabled)
    expect(controls.enabled).toBe(false)
    fixture.pass!.dispose()
    expect(controls.enabled).toBe(enabled)
    expect(fixture.removeLight).toHaveBeenCalledWith('noonSun')
    expect(fixture.releaseLight).toHaveBeenCalledOnce()
    expect(fixture.unmountPane).toHaveBeenCalledOnce()
  })
})
