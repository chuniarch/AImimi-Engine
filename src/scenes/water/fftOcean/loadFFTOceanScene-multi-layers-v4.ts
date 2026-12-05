import { createSeededRandom } from '@/math/createSeededRandom'
import type { SceneContext } from '@/scenes/types/SceneContext'
import { UniformType } from '@/materials/types/Material'
import {
  createOceanDaylightEnvironment,
  createOceanDaylightCubemap,
  sampleOceanDaylightRadiance,
  OCEAN_DAYLIGHT_SUN_DIRECTION
} from './createOceanDaylightEnvironment'

import type { FFTOceanConfig } from './types/FFTOceanConfig-MultiLayers'
import { DEFAULT_FFT_OCEAN_CONFIG } from './_config/fftOceanSceneConfig-MultiLayers'
import { createFFTOceanRenderer } from '@/renderers/factories/water/fftOcean/createFFTOceanRenderer-MultiLayers'
import { OceanSurfaceComputePass } from '@/renderers/passes/fft/OceanSurfaceComputePass'
import { ForwardRenderPass } from '@/renderers/passes/forward/ForwardRenderPass'
import { LightSystem } from '@/lights/LightSystem'
import { DirectionalLight } from '@/lights/directionalLight/DirectionalLight-refactor'
import { createSpectrum } from '@/simulation/ocean/spectrums/SpectrumFactory'
import { prepareFFTOceanLayer } from '@/simulation/ocean/fft/prepareFFTOceanLayer'
import { createFFTOceanLayerBuildInputs } from './createFFTOceanLayerBuildInputs'
import { SpectrumAnalyzer } from '@/simulation/ocean/analysis/SpectrumAnalyzer'
import { prefilterEnvironment } from '@/textures/cubemap/IBL/prefilterEnvironment'
import { generateBRDFLUT } from '@/textures/cubemap/IBL/generateBRDFLUT'
import { Texture } from '@/textures/Texture'
import { loadImageAsync } from '@/loaders/loadImage'
import { TexturePaths } from '@/textures/_config/texturePaths'
import { setupFFTOceanGUI } from '@/gui/fftOcean/v4/setup'
import { mountPane, unmountPane } from '@/gui/_shared/mountGUI'
import { takeFFTOceanSnapshot, applyFFTOceanSnapshot } from '@/gui/fftOcean/v4/persistenceSnapshot'
import { OceanAppearancePlayback } from './OceanAppearancePlayback'
import { addOceanSunControls } from './addOceanSunControls'
import {
  OCEAN_WEATHER_PRESETS,
  OVERCAST_APPEARANCE_CANDIDATE,
  type OceanWeatherId
} from './_config/oceanWeatherPresets'
import type { FrameContext } from '@/renderers/types/FrameContext'

export async function loadFFTOceanScene(ctx: SceneContext) {
  const { gl, renderer, camera, controls } = ctx
  // controls 由 Engine 借给 Scene；固定视图只能临时禁用，退出时必须归还原状态。
  const previousControlsEnabled = controls.enabled

  // 相机
  camera.position.set(30, 8, -30)
  // camera.position.set(60, 5, 80)
  camera.far = 3000
  camera.updateProjectionMatrix()
  controls.target.set(0, 0, 0)
  controls.maxDistance = 3000

  const lightId = 'noonSun'
  /**
   * 本海面独立持有方向光，不修改其他场景共享的 noonSun 预设。
   * [DESIGN-WEIGHT:3][water-sun-environment-alignment]
   * 日光天空不包含另一个高能太阳圆盘；此方向光统一提供直射高光和太阳散射。
   * radiance 沿用旧引擎的相对光照单位，这里是外观起点，不是太阳的物理测量值。
   */
  const light = new DirectionalLight({
    position: [
      OCEAN_DAYLIGHT_SUN_DIRECTION[0] * 1000,
      OCEAN_DAYLIGHT_SUN_DIRECTION[1] * 1000,
      OCEAN_DAYLIGHT_SUN_DIRECTION[2] * 1000
    ],
    target: [0, 0, 0],
    radiance: [...OCEAN_WEATHER_PRESETS.daylight.sunRadiance],
    up: [0, 1, 0],
    worldSize: 10
  })
  const lightSystem = new LightSystem(gl)
  const overlay = renderer.getOverlayRenderPass()

  // 加载 FFT Ocean 配置
  const fftOceanConfig: FFTOceanConfig = {
    ...DEFAULT_FFT_OCEAN_CONFIG,
    ...takeFFTOceanSnapshot(DEFAULT_FFT_OCEAN_CONFIG)
  }
  fftOceanConfig.materialConfig.fogColor = [...sampleOceanDaylightRadiance([1, 0, 0])]
  // 在 GUI 恢复旧 localStorage 前保存完整日光配置，重置时连波浪频带和方向一起恢复。
  const daylightPreset = takeFFTOceanSnapshot(fftOceanConfig)
  const { layers } = fftOceanConfig

  // 天空显示和水面反射共用同一份线性日光 cubemap；不重复解码或单独染反射颜色。
  const { renderer: skyboxRenderer, cubemap } = await createOceanDaylightEnvironment(gl)

  // ---------- IBL：split-sum specular ----------
  // 把 linearized envmap 用 GGX 卷积成"按 roughness 分 mip"的 prefiltered cubemap
  // 比如，当 numMips = 5 时，mip 0..4 对应 roughness 0/0.25/0.5/0.75/1.0
  const numMips = 7
  // 两套环境在开始模拟前准备完毕；同帧 A/B 只换句柄，不烘焙、不重置 H0/泡沫。
  // Scene 拥有四张纹理；天空/海面材质只借用，退出时统一释放。
  const ownedEnvironmentTextures: WebGLTexture[] = [cubemap]
  let prefilteredEnvMap: WebGLTexture
  let overcastCubemap: WebGLTexture
  let overcastPrefilteredMap: WebGLTexture
  const bakeOptions = { baseResolution: 256, numMips, sampleCount: 1024, fireflyClamp: 40 }
  try {
    prefilteredEnvMap = await prefilterEnvironment(gl, cubemap, bakeOptions)
    ownedEnvironmentTextures.push(prefilteredEnvMap)
    overcastCubemap = createOceanDaylightCubemap(gl, 256, OCEAN_WEATHER_PRESETS.overcast.sky)
    ownedEnvironmentTextures.push(overcastCubemap)
    overcastPrefilteredMap = await prefilterEnvironment(gl, overcastCubemap, bakeOptions)
    ownedEnvironmentTextures.push(overcastPrefilteredMap)
  } catch (error) {
    for (const texture of ownedEnvironmentTextures) gl.deleteTexture(texture)
    skyboxRenderer.dispose()
    throw error
  }
  const weatherMaps = {
    daylight: { source: cubemap, reflection: prefilteredEnvMap },
    overcast: { source: overcastCubemap, reflection: overcastPrefilteredMap }
  }
  // 直到 Pass 注册成功，新增环境仍由初始化过程负责；后续下载/创建失败也要释放。
  let registeredLight = false
  let pendingComputePass: OceanSurfaceComputePass | undefined
  try {
    // 生成与 envmap、材质都无关的 BRDF LUT（2D 纹理）
    // horizontal: NdotV ∈ [0, 1]，vertical: roughness ∈ [0, 1]
    // 输出 RG = (scale, bias)，配合 F₀ 还原镜面反射
    const brdfLUT = await generateBRDFLUT(gl, {
      resolution: 256,
      sampleCount: 1024
    })

    // ---------- Foam 颗粒贴图 ----------
    // 读真正的覆盖率图，使纹理空洞露出水面；颜色由泡沫受光单独决定。
    const foamImg = await loadImageAsync(TexturePaths.FOAM001_OPACITY_1K_PNG)
    const foamTexture = new Texture(gl)
    foamTexture.createFromImage(foamImg)

    const fftOceanRenderer = await createFFTOceanRenderer(gl, fftOceanConfig)
    // debug
    // fftOceanRenderer.updateMaterialUniforms({
    //   uEnvironmentMap: {
    //     type: UniformType.TEXTURE_CUBE,
    //     value: linearCubemap
    //   }
    // })
    // 把两张纹理 + max mip 传给 ocean material
    fftOceanRenderer.updateMaterialUniforms({
      uPrefilteredEnvMap: { type: UniformType.TEXTURE_CUBE, value: prefilteredEnvMap },
      uBRDFLUT: { type: UniformType.TEXTURE_2D, value: brdfLUT },
      uMaxReflectionLod: { type: UniformType.ONE_F, value: numMips - 1 } // = numMips - 1
    })
    fftOceanRenderer.updateMaterialUniforms({
      uFoamMap: { type: UniformType.TEXTURE_2D, value: foamTexture.glTextureOrThrow }
    })

    // const spectrum = new JONSWAPSpectrum()
    // const spectrumAnalyzer = new SpectrumAnalyzer(spectrum)
    // for (const oceanParam of oceanParamsCascade) {
    //   const report = spectrumAnalyzer.analyze(oceanParam)
    //   spectrumAnalyzer.printReport(report, oceanParam)
    //   // spectrumAnalyzer.drawLogLogSpectrum(report, gl.canvas as HTMLCanvasElement)
    // }
    // const computePass = await FFTOceanComputePass.create(gl, oceanParamsCascade, spectrum)
    // const spectrumFactory = createSpectrumFactory({ model: 'jonswap' })

    // const preparedLayers = oceanParamsCascade.map((oceanParam) => {
    //   // 每一层拥有自己的 Spectrum。
    //   const spectrum = spectrumFactory(oceanParam)

    //   const spectrumAnalyzer = new SpectrumAnalyzer(spectrum)
    //   const report = spectrumAnalyzer.analyze(oceanParam)
    //   spectrumAnalyzer.printReport(report, oceanParam)

    //   spectrumAnalyzer.drawLogLogSpectrum(report, gl.canvas as HTMLCanvasElement)

    //   // InitialSpectrum 在 ComputePass 外部创建。
    //   return prepareFFTOceanLayer(oceanParam, spectrum)
    // })

    const seedText = new URLSearchParams(window.location.search).get('seed')
    const random = seedText === null ? undefined : createSeededRandom(Number(seedText))
    const preparedLayers = layers.map((layer) => {
      const { modelConfig, preparationInput } = createFFTOceanLayerBuildInputs(layer)
      const spectrum = createSpectrum(modelConfig)

      const spectrumAnalyzer = new SpectrumAnalyzer(spectrum)
      const report = spectrumAnalyzer.analyze(
        preparationInput.evolutionConfig,
        preparationInput.context
      )
      spectrumAnalyzer.printReport(report, preparationInput.evolutionConfig)

      return prepareFFTOceanLayer(preparationInput, spectrum, random)
    })

    // 保留最初的 H0，重放基准和重置外观时不重新调用随机源。
    const baselinePreparedLayers = preparedLayers.slice()
    const computePass = new OceanSurfaceComputePass(gl, preparedLayers, fftOceanRenderer)

    pendingComputePass = computePass
    const forwardRenderPass = new ForwardRenderPass(lightSystem)
    forwardRenderPass.addTargetRenderer(skyboxRenderer)
    forwardRenderPass.addTargetRenderer(fftOceanRenderer)

    /**
     * 在旧 GUI 恢复持久化值之前保存全部非纹理 uniform，避免重置时手写名单遗漏 IOR 等项。
     * [DESIGN-WEIGHT:3][ocean-appearance-reset-snapshot]
     * WebGLTexture 不能 structuredClone，也不属于参数重置；ComputePass/IBL 继续持有原 handle。
     * 每次恢复也复制一次，防止后续 GUI 编辑向量时改坏这份基准。
     */
    const baselineMaterialUniforms = structuredClone(
      Object.fromEntries(
        Object.entries(fftOceanRenderer.material.uniforms).filter(
          ([, entry]) =>
            entry.type !== UniformType.TEXTURE_2D && entry.type !== UniformType.TEXTURE_CUBE
        )
      )
    )

    const pane = mountPane()
    const stageFolder = pane.addFolder({ title: 'Ocean — 5 stages', expanded: true })
    const weatherFolder = pane.addFolder({ title: 'Weather & sun', expanded: true })
    let activeWeather: Extract<OceanWeatherId, 'daylight' | 'overcast'> = 'daylight'
    const weather = {
      weatherPreset: 'daylight' as Extract<OceanWeatherId, 'daylight' | 'overcast'>,
      sunIntensity: 1,
      sunAzimuth: 0,
      sunElevation: 45
    }
    const pushSun = (): void => {
      const azimuth = (weather.sunAzimuth * Math.PI) / 180
      const elevation = (weather.sunElevation * Math.PI) / 180
      light.position = [
        1000 * Math.cos(elevation) * Math.sin(azimuth),
        1000 * Math.sin(elevation),
        1000 * Math.cos(elevation) * Math.cos(azimuth)
      ]
      const radiance = OCEAN_WEATHER_PRESETS[activeWeather].sunRadiance
      light.radiance = [
        radiance[0] * weather.sunIntensity,
        radiance[1] * weather.sunIntensity,
        radiance[2] * weather.sunIntensity
      ]
    }
    weatherFolder.addBinding(weather, 'weatherPreset', {
      label: 'sky preset',
      options: { 'Daylight baseline': 'daylight', 'Overcast candidate': 'overcast' }
    })
    weatherFolder.addButton({ title: 'Apply weather' }).on('click', () => applyWeather())
    addOceanSunControls(weatherFolder, weather, pushSun)

    const playback = new OceanAppearancePlayback()
    const requestedStage = Number(new URLSearchParams(window.location.search).get('stage') ?? 5)
    const study = {
      stage:
        Number.isInteger(requestedStage) && requestedStage >= 1 && requestedStage <= 5
          ? requestedStage
          : 5,
      baselineTime: 5,
      pinCamera: false
    }
    const playbackStatus = { state: 'live', time: 0 }
    const stateBinding = stageFolder.addBinding(playbackStatus, 'state', { readonly: true })
    const timeBinding = stageFolder.addBinding(playbackStatus, 'time', {
      readonly: true,
      format: (value) => value.toFixed(2)
    })
    const rebuildLayerSpectrum = (layerIndex: number): void => {
      const layer = layers[layerIndex]

      if (!layer) {
        console.warn(`[loadFFTOceanScene] 找不到第 ${layerIndex} 层，跳过频谱重建`)
        return
      }

      const { modelConfig, preparationInput } = createFFTOceanLayerBuildInputs(layer)
      const spectrum = createSpectrum(modelConfig)
      const preparedLayer = prepareFFTOceanLayer(preparationInput, spectrum)

      preparedLayers[layerIndex] = preparedLayer
      computePass.rebuildLayerFromPreparedInput(layerIndex, preparedLayer)
      if (playback.state !== 'live') playback.freezeAt(study.baselineTime)
    }
    let restoringAppearance = false
    setupFFTOceanGUI(pane, {
      isRestoringAppearance: () => restoringAppearance,
      config: fftOceanConfig,
      setMaterialParameters(parameters) {
        for (const [name, parameter] of Object.entries(parameters)) {
          if (parameter.type === 'float')
            fftOceanRenderer.updateMaterialUniforms({
              [name]: { type: UniformType.ONE_F, value: parameter.value }
            })
          else
            fftOceanRenderer.updateMaterialUniforms({
              [name]: { type: UniformType.THREE_FV, value: [...parameter.value] }
            })
        }
      },
      computePass,
      // spectrum
      rebuildLayerSpectrum
    })

    /**
     * 深浅水光学实验参数；长度单位为米，颜色均为线性 RGB。
     *
     * @remarks
     * [DESIGN-WEIGHT:2][water-optics-prototype-controls]
     * 在旧 GUI 恢复持久化参数之后设置，默认完整合成并开启泡沫，关闭测试棋盘和空气雾。
     * 不修改 FFT 的频谱 depth，不重建频谱，也不重置泡沫历史。
     * 这里的底面是 shader 解析平面，不是实际水下几何。
     */
    const optics = {
      bottomY: -50,
      checkerSize: 2,
      showChecker: false,
      extinction: { x: 0.35, y: 0.1, z: 0.045 },
      ambientScatterRadiance: { x: 0.002, y: 0.045, z: 0.055 },
      sunScatter: true,
      scatteringAlbedo: { x: 0.15, y: 0.55, z: 0.65 },
      phaseG: 0.5,
      bulkLightDepth: 4,
      crestLightDepth: 0.35,
      crestHeight: 1.5,
      debugMode: 0,
      // 实验默认关闭：完整补偿能扩散高光，但本场景同帧对照尚未达到参考图的外观目标。
      slopeVarianceStrength: 0,
      // 从挂载前的场景基线读取，避免 GUI 把选定的 0.25/0.5 覆盖成 1。
      shortWaveGeometryStrength: daylightPreset.materialConfig.shortWaveGeometryStrength ?? 1,
      shortWaveNormalStrength: daylightPreset.materialConfig.shortWaveNormalStrength ?? 1,
      showFoam: true,
      foamThreshold: 0.025,
      foamSoftness: 0.08,
      foamStrength: 1.2,
      showFog: true
    }
    const baselineOptics = structuredClone(optics)

    /**
     * 仅推送材质参数，不额外重建频谱或烘焙 IBL。
     * 正常播放期间 FFT/IFFT 仍按原流程逐帧执行。
     */
    const pushOpticsUniforms = (): void => {
      fftOceanRenderer.updateMaterialUniforms({
        uOpticsBottomY: { type: UniformType.ONE_F, value: optics.bottomY },
        uOpticsExtinction: {
          type: UniformType.THREE_FV,
          value: [optics.extinction.x, optics.extinction.y, optics.extinction.z]
        },
        uOpticsDeepScatterRadiance: {
          type: UniformType.THREE_FV,
          value: [
            optics.ambientScatterRadiance.x,
            optics.ambientScatterRadiance.y,
            optics.ambientScatterRadiance.z
          ]
        },
        uOpticsUseSunScatter: { type: UniformType.ONE_I, value: Number(optics.sunScatter) },
        uOpticsScatteringAlbedo: {
          type: UniformType.THREE_FV,
          value: [optics.scatteringAlbedo.x, optics.scatteringAlbedo.y, optics.scatteringAlbedo.z]
        },
        uOpticsPhaseG: { type: UniformType.ONE_F, value: optics.phaseG },
        uOpticsBulkLightDepth: { type: UniformType.ONE_F, value: optics.bulkLightDepth },
        uOpticsCrestLightDepth: { type: UniformType.ONE_F, value: optics.crestLightDepth },
        uOpticsCrestHeight: { type: UniformType.ONE_F, value: optics.crestHeight },
        uOpticsCheckerSize: { type: UniformType.ONE_F, value: optics.checkerSize },
        uOpticsUseChecker: { type: UniformType.ONE_I, value: Number(optics.showChecker) },
        uOpticsBottomRadianceA: { type: UniformType.THREE_FV, value: [0.55, 0.45, 0.3] },
        uOpticsBottomRadianceB: { type: UniformType.THREE_FV, value: [0.06, 0.07, 0.08] },
        uOpticsDebugMode: { type: UniformType.ONE_I, value: optics.debugMode },
        uSlopeVarianceStrength: { type: UniformType.ONE_F, value: optics.slopeVarianceStrength },
        uShortWaveGeometryStrength: {
          type: UniformType.ONE_F,
          value: optics.shortWaveGeometryStrength
        },
        uShortWaveNormalStrength: {
          type: UniformType.ONE_F,
          value: optics.shortWaveNormalStrength
        },
        uUseFoam: { type: UniformType.ONE_I, value: Number(optics.showFoam) },
        uFoamCoverageThreshold: { type: UniformType.ONE_F, value: optics.foamThreshold },
        uFoamCoverageSoftness: { type: UniformType.ONE_F, value: optics.foamSoftness },
        uFoamCoverageStrength: { type: UniformType.ONE_F, value: optics.foamStrength },
        uUseFog: { type: UniformType.ONE_I, value: Number(optics.showFog) }
      })
    }

    pushOpticsUniforms()

    const opticsFolder = pane.addFolder({ title: '🔬 Water Optics Prototype', expanded: true })
    opticsFolder.addBinding(optics, 'debugMode', {
      label: 'optics view',
      options: {
        '0 Composite': 0,
        '1 Path length': 1,
        '2 Transmittance': 2,
        '3 Bottom': 3,
        '4 Underwater': 4,
        '5 Reflection': 5,
        '6 Fresnel': 6,
        '7 Environment': 7,
        '8 Sun': 8,
        '9 Transmitted bottom': 9,
        '10 Water scatter': 10,
        '11 Sun scatter': 11,
        '12 Crest mask': 12,
        '13 Sun light path': 13,
        '14 Foam coverage': 14,
        '15 Slope variance': 15,
        '16 Effective roughness': 16,
        '17 Water to camera': 17,
        '18 Local crest lighting': 18,
        '19 Foam history': 19,
        '20 Foam lighting': 20
      }
    })
    opticsFolder.addBinding(optics, 'bottomY', {
      label: 'bottom Y (m)',
      min: -100,
      max: -1,
      step: 0.5
    })
    opticsFolder.addBinding(optics, 'showChecker', { label: 'test checker' })
    opticsFolder.addBinding(optics, 'checkerSize', {
      label: 'cell size (m)',
      min: 0.25,
      max: 10,
      step: 0.25
    })
    opticsFolder.addBinding(optics, 'extinction', {
      label: 'extinction RGB',
      x: { min: 0, max: 1, step: 0.005 },
      y: { min: 0, max: 1, step: 0.005 },
      z: { min: 0, max: 1, step: 0.005 }
    })
    opticsFolder.addBinding(optics, 'showFoam', { label: 'show foam' })
    opticsFolder.addBinding(optics, 'showFog', { label: 'show air fog' })

    /**
     * 太阳散射控制只更新照明参数；米制有效厚度与实际海底深度分别保存。
     * @remarks
     * [DESIGN-WEIGHT:3][water-optics-sun-controls]
     * 默认值是本场景的起点，不是测得的水质参数。
     * 正 g 偏前向散射；浅色波峰还取决于太阳方向和有效入水路径。
     */
    const scatteringFolder = opticsFolder.addFolder({ title: 'Sun scattering', expanded: false })
    scatteringFolder.addBinding(optics, 'sunScatter', { label: 'sun scatter' })
    scatteringFolder.addBinding(optics, 'scatteringAlbedo', {
      label: 'scatter fraction RGB',
      x: { min: 0, max: 1, step: 0.01 },
      y: { min: 0, max: 1, step: 0.01 },
      z: { min: 0, max: 1, step: 0.01 }
    })
    scatteringFolder.addBinding(optics, 'phaseG', {
      label: 'phase g',
      min: -0.9,
      max: 0.9,
      step: 0.01
    })
    scatteringFolder.addBinding(optics, 'bulkLightDepth', {
      label: 'bulk light depth (m)',
      min: 0,
      max: 20,
      step: 0.05
    })
    scatteringFolder.addBinding(optics, 'crestLightDepth', {
      label: 'crest light depth (m)',
      min: 0,
      max: 20,
      step: 0.05
    })
    scatteringFolder.addBinding(optics, 'crestHeight', {
      label: 'crest height (m)',
      min: 0.1,
      max: 10,
      step: 0.1
    })
    scatteringFolder.addBinding(optics, 'ambientScatterRadiance', {
      label: 'ambient scatter RGB',
      x: { min: 0, max: 0.3, step: 0.001 },
      y: { min: 0, max: 0.3, step: 0.001 },
      z: { min: 0, max: 0.3, step: 0.001 }
    })
    opticsFolder.on('change', pushOpticsUniforms)
    /** 独立缩放第三、第四层 XYZ 位移；不重建频谱、不改着色增益。 */
    opticsFolder.addBinding(optics, 'shortWaveGeometryStrength', {
      label: 'short-wave geometry strength',
      min: 0,
      max: 3,
      step: 0.05
    })
    /** 仅缩放短波着色斜率；1 保留原细节，2 为阴云候选，不改变位移。 */
    opticsFolder.addBinding(optics, 'shortWaveNormalStrength', {
      label: 'short-wave normal strength',
      min: 0,
      max: 3,
      step: 0.1
    })
    /** 仅改变斜率变化对镜面宽度的贡献；0 和 1 用于同一帧的直接对照。 */
    opticsFolder.addBinding(optics, 'slopeVarianceStrength', {
      label: 'slope variance AA',
      min: 0,
      max: 1,
      step: 0.05
    })
    const foamFolder = opticsFolder.addFolder({ title: 'Foam appearance', expanded: false })
    foamFolder.addBinding(optics, 'foamThreshold', {
      label: 'history threshold',
      min: 0,
      max: 0.3,
      step: 0.005
    })
    foamFolder.addBinding(optics, 'foamSoftness', {
      label: 'history softness',
      min: 0.005,
      max: 0.3,
      step: 0.005
    })
    foamFolder.addBinding(optics, 'foamStrength', {
      label: 'coverage strength',
      min: 0,
      max: 2,
      step: 0.05
    })

    /**
     * 显式恢复本轮海面外观起点，供已有 localStorage 参数的浏览器使用。
     * @remarks
     * 不删除用户保存的配置；显式恢复日光参数并重建四层频谱，因此会重启泡沫历史。
     * 普通材质滑块仍只修改 uniform；只有主动按此按钮才执行整套外观恢复。
     */
    const restoreDaylightBaseline = (): void => {
      applyFFTOceanSnapshot(daylightPreset, fftOceanConfig)
      fftOceanRenderer.updateMaterialUniforms(structuredClone(baselineMaterialUniforms))
      for (const [index, layer] of fftOceanConfig.layers.entries()) {
        preparedLayers[index] = baselinePreparedLayers[index]!
        computePass.rebuildLayerFromPreparedInput(index, preparedLayers[index])
        fftOceanRenderer.updateMaterialUniforms({
          ['uLayerContribute' + index]: {
            type: UniformType.ONE_F,
            value: layer.blend.layerContribute ?? 1
          }
        })
      }
      computePass.resetFoamHistory()
      // 复制标量并原位恢复 RGB 对象，保留 Tweakpane 已经绑定的对象身份。
      Object.assign(optics, baselineOptics, {
        extinction: Object.assign(optics.extinction, baselineOptics.extinction),
        ambientScatterRadiance: Object.assign(
          optics.ambientScatterRadiance,
          baselineOptics.ambientScatterRadiance
        ),
        scatteringAlbedo: Object.assign(optics.scatteringAlbedo, baselineOptics.scatteringAlbedo)
      })
      weather.weatherPreset = 'daylight'
      applyWeather()
      display.exposure = 0.8
      display.toneMapping = 1
      study.stage = 5
      pushDisplayUniforms()
      pushOpticsUniforms()
      if (playback.state !== 'live') playback.freezeAt(study.baselineTime)
      pane.refresh()
    }
    opticsFolder.addButton({ title: 'Reset ocean appearance' }).on('click', () => {
      // refresh 同步通知 Tweakpane 绑定；重复分发频谱控件会用随机 H0 覆盖刚恢复的基准。
      restoringAppearance = true
      try {
        restoreDaylightBaseline()
      } finally {
        restoringAppearance = false
      }
    })

    /**
     * 最后一步只处理显示。天空与所有水体辐亮度视图共用曝光和映射；
     * 雾在线性水体/泡沫合成后应用，原始比例诊断不受显示参数影响。
     * [DESIGN-WEIGHT:3][ocean-display-linear-order]
     */
    const display = { exposure: 0.8, toneMapping: 1 }
    const pushDisplayUniforms = (): void => {
      const material = fftOceanConfig.materialConfig
      fftOceanRenderer.updateMaterialUniforms({
        uDisplayExposure: { type: UniformType.ONE_F, value: display.exposure },
        uDisplayToneMapping: { type: UniformType.ONE_I, value: display.toneMapping },
        uFogDensity: { type: UniformType.ONE_F, value: material.fogDensity ?? 0.004 },
        uFogPower: { type: UniformType.ONE_F, value: material.fogPower ?? 2 },
        uFogColor: { type: UniformType.THREE_FV, value: material.fogColor ?? [0.2, 0.5, 0.68] }
      })
      skyboxRenderer.updateMaterialUniforms({
        uExposure: { type: UniformType.ONE_F, value: display.exposure },
        uDisplayToneMapping: { type: UniformType.ONE_I, value: display.toneMapping }
      })
    }
    const displayFolder = pane.addFolder({ title: '5 · Display & air fog', expanded: false })
    displayFolder.addBinding(display, 'exposure', { min: 0, max: 2, step: 0.05 })
    displayFolder.addBinding(display, 'toneMapping', { options: { ACES: 1, 'Linear clamp': 2 } })
    displayFolder.addBinding(fftOceanConfig.materialConfig, 'fogDensity', {
      min: 0,
      max: 0.015,
      step: 0.0005
    })
    displayFolder.addBinding(fftOceanConfig.materialConfig, 'fogPower', {
      min: 0.5,
      max: 4,
      step: 0.1
    })
    displayFolder.addBinding(optics, 'showFog', { label: 'air fog' })
    displayFolder.on('change', () => {
      pushDisplayUniforms()
      pushOpticsUniforms()
    })

    /** 只替换光照输入。太阳高光/散射/泡沫由同一个方向光驱动。 */
    function applyWeather(): void {
      activeWeather = weather.weatherPreset
      const preset = OCEAN_WEATHER_PRESETS[activeWeather]
      const maps = weatherMaps[activeWeather]
      skyboxRenderer.updateMaterialUniforms({
        uSkyboxMap: { type: UniformType.TEXTURE_CUBE, value: maps.source }
      })
      fftOceanRenderer.updateMaterialUniforms({
        uPrefilteredEnvMap: { type: UniformType.TEXTURE_CUBE, value: maps.reflection }
      })
      fftOceanConfig.materialConfig.fogColor = [
        ...sampleOceanDaylightRadiance([1, 0, 0], preset.sky)
      ]
      const [x, y, z] = preset.sunDirection
      weather.sunIntensity = 1
      weather.sunAzimuth = (Math.atan2(x, z) * 180) / Math.PI
      weather.sunElevation = (Math.atan2(y, Math.hypot(x, z)) * 180) / Math.PI
      pushSun()
      pushDisplayUniforms()
      pane.refresh()
    }

    if (new URLSearchParams(window.location.search).get('weather') === 'overcast') {
      weather.weatherPreset = 'overcast'
    }
    applyWeather()

    // 应用已验证的水色、曝光和短波着色细节，不重置波形、IOR 或泡沫参数。
    weatherFolder.addButton({ title: 'Apply overcast look' }).on('click', () => {
      weather.weatherPreset = 'overcast'
      applyWeather()
      const [x, y, z] = OVERCAST_APPEARANCE_CANDIDATE.ambientScatterRadiance
      Object.assign(optics.ambientScatterRadiance, { x, y, z })
      optics.shortWaveNormalStrength = OVERCAST_APPEARANCE_CANDIDATE.shortWaveNormalStrength
      study.stage = 5
      optics.debugMode = 0
      optics.showChecker = false
      optics.showFoam = true
      optics.showFog = true
      display.exposure = OVERCAST_APPEARANCE_CANDIDATE.exposure
      display.toneMapping = 1
      pushOpticsUniforms()
      pushDisplayUniforms()
      pane.refresh()
    })

    const pinCamera = (): void => {
      controls.enabled = !study.pinCamera
      if (study.pinCamera) {
        // 清掉拖拽残留的阻尼速度，避免“固定相机”后仍被下一次 controls.update 推动。
        const damping = controls.enableDamping
        controls.enableDamping = false
        controls.update()
        camera.position.set(30, 8, -30)
        controls.target.set(0, 0, 0)
        controls.update()
        camera.lookAt(0, 0, 0)
        camera.updateMatrixWorld(true)
        controls.enableDamping = damping
      }
    }
    const freezeBaseline = (): void => {
      study.pinCamera = true
      pinCamera()
      playback.freezeAt(study.baselineTime)
      pane.refresh()
    }
    stageFolder
      .addBinding(study, 'stage', {
        options: {
          '1 · 建立基准': 1,
          '2 · 单看反射': 2,
          '3 · 单看水体颜色': 3,
          '4 · 加回泡沫': 4,
          '5 · 最后调显示': 5
        }
      })
      .on('change', () => applyStage())
    stageFolder.addBinding(study, 'baselineTime', {
      label: 'baseline time (s)',
      min: 2,
      max: 60,
      step: 0.1
    })
    stageFolder.addBinding(study, 'pinCamera', { label: 'pin camera' }).on('change', pinCamera)
    stageFolder.addButton({ title: 'Freeze baseline' }).on('click', freezeBaseline)
    stageFolder.addButton({ title: 'Resume simulation' }).on('click', () => {
      playback.resume()
      study.pinCamera = false
      pinCamera()
      pane.refresh()
    })

    /** 切换阶段只切换观察分量，不重建波浪或推进已冻结的泡沫历史。 */
    function applyStage(): void {
      optics.debugMode = study.stage === 2 ? 5 : study.stage === 3 ? 4 : 0
      optics.showFoam = study.stage >= 4
      optics.showFog = study.stage === 5
      optics.showChecker = false
      if (study.stage <= 4 && playback.state === 'live') freezeBaseline()
      if (study.stage < 5) {
        display.exposure = 0.8
        display.toneMapping = 1
      }
      pushDisplayUniforms()
      pushOpticsUniforms()
      pane.refresh()
    }
    applyStage()

    /**
     * Scene 内部统一给计算和绘制传同一个时间快照；不修改 Engine 的帧上下文。
     * 固定历史结束后只重新绘制，让 Reflection/Underwater/Composite 的逐像素比较成立。
     * [DESIGN-WEIGHT:3][ocean-appearance-fixed-history]
     */
    const visualizer = await lightSystem.addLight(lightId, light)
    overlay.addLightVisualizer(lightId, visualizer)
    registeredLight = true
    renderer.addRenderPass({
      name: 'OceanAppearancePass',
      execute(context, activeCamera, renderTargets) {
        if (playback.consumeReset()) {
          computePass.resetFoamHistory()
        }
        for (const step of playback.advance(context.deltaTime)) {
          const simulationFrame: FrameContext = {
            ...context,
            elapsedTime: step.time,
            deltaTime: step.delta,
            frame: step.frame,
            textureUnitCounter: 0
          }
          computePass.execute(simulationFrame)
        }
        const renderFrame: FrameContext = {
          ...context,
          elapsedTime: playback.time,
          deltaTime: 0,
          frame: playback.frame,
          textureUnitCounter: 0
        }
        forwardRenderPass.execute(renderFrame, activeCamera, renderTargets)
        playbackStatus.state = playback.state
        playbackStatus.time = playback.time
        stateBinding.refresh()
        timeBinding.refresh()
      },
      dispose() {
        controls.enabled = previousControlsEnabled
        computePass.dispose()
        forwardRenderPass.dispose()
        unmountPane(pane)
        overlay.removeLightVisualizer(lightId)
        lightSystem.dispose()
        for (const texture of ownedEnvironmentTextures) gl.deleteTexture(texture)
        gl.deleteTexture(brdfLUT)
        foamTexture.dispose()
      }
    })
    pendingComputePass = undefined
  } catch (error) {
    if (registeredLight) overlay.removeLightVisualizer(lightId)
    lightSystem.dispose()
    pendingComputePass?.dispose()
    controls.enabled = previousControlsEnabled
    for (const texture of ownedEnvironmentTextures) gl.deleteTexture(texture)
    skyboxRenderer.dispose()
    throw error
  }
}
