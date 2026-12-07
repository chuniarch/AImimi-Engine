import {
  OPEN_WATER_CAMERA_POSITION,
  OPEN_WATER_CAMERA_ROTATION
} from './appearance/createOpenWaterConfig'
import { mountOpenSeaControls } from './openSea/mountControls'
import { openSeaView } from './openSea/settings'
import type { FFTOceanScene } from './createFFTOceanScene'
import { mountOrbitCameraInput } from '@/rendering/controls/mountOrbitCameraInput'
import { setupFFTOceanGUI } from '@/gui/fftOcean/v4/setup'
import { mountPane, unmountPane } from '@/gui/_shared/mountGUI'
import { takeFFTOceanSnapshot, applyFFTOceanSnapshot } from '@/gui/fftOcean/v4/persistenceSnapshot'
import { addOceanSunControls } from './addOceanSunControls'
import { sampleOceanDaylightRadiance } from './oceanSky'
import {
  OCEAN_WEATHER_PRESETS,
  OVERCAST_APPEARANCE_CANDIDATE,
  type OceanWeatherId
} from './_config/oceanWeatherPresets'

export interface FFTOceanSceneGUI {
  refreshStatus(): void
  dispose(): void
}

/** 完整观察面板只修改新场景接口，不拥有 GPU 资源，不创建第二条帧循环。 */
export function mountFFTOceanSceneGUI(
  setup: FFTOceanScene,
  canvas: HTMLCanvasElement
): FFTOceanSceneGUI {
  if (setup.appearance === 'open-sea') return mountOpenSeaControls(setup, canvas, openSeaView)
  const { config: fftOceanConfig, material, sun, environment, simulation, camera } = setup
  const openWater = setup.appearance === 'open-water'
  const filtered = setup.appearance !== 'legacy'
  const initialWeather = environment.weather
  const initialExposure = filtered ? 0.9 : 0.8
  const computePass = simulation
  const baselinePreparedLayers = setup.baselineLayers
  const preparedLayers = [...baselinePreparedLayers]
  const daylightPreset = takeFFTOceanSnapshot(fftOceanConfig)
  const baselineMaterialUniforms = structuredClone(
    Object.fromEntries(
      material
        .getParameterEntries()
        .filter(([, p]) => p.type !== 'texture2D' && p.type !== 'cubeTexture')
    )
  )
  const pane = mountPane('FFT Ocean')
  let closed = false
  let disposed = false
  let stopOrbit: (() => void) | null = null
  const cleanupTasks: (() => void)[] = []
  function dispose(): void {
    if (disposed) return
    closed = true
    stopOrbit?.()
    stopOrbit = null
    for (const cleanup of cleanupTasks) cleanup()
    cleanupTasks.length = 0
    unmountPane(pane)
    disposed = true
  }
  try {
    const stageFolder = pane.addFolder({ title: 'Ocean — 5 stages', expanded: true })
    const weatherFolder = pane.addFolder({ title: 'Weather & sun', expanded: true })
    let activeWeather: OceanWeatherId = initialWeather
    const weather = {
      weatherPreset: initialWeather,
      sunIntensity: 1,
      sunAzimuth: 0,
      sunElevation: 45
    }
    const pushSun = (): void => {
      if (closed) return
      const azimuth = (weather.sunAzimuth * Math.PI) / 180
      const elevation = (weather.sunElevation * Math.PI) / 180
      sun.transform.setPosition([
        1000 * Math.cos(elevation) * Math.sin(azimuth),
        1000 * Math.sin(elevation),
        1000 * Math.cos(elevation) * Math.cos(azimuth)
      ])
      const radiance = OCEAN_WEATHER_PRESETS[activeWeather].sunRadiance
      sun.setColorLinear([
        radiance[0] * weather.sunIntensity,
        radiance[1] * weather.sunIntensity,
        radiance[2] * weather.sunIntensity
      ])
    }
    weatherFolder.addBinding(weather, 'weatherPreset', {
      label: 'sky preset',
      options: {
        '开阔海面 · 海上云层': 'open-water',
        'Kloofendal 阴云 HDRI': 'kloofendal-overcast',
        第二组均匀阴云: 'uniform-overcast',
        'Daylight baseline': 'daylight',
        'Overcast candidate': 'overcast'
      }
    })
    weatherFolder.addButton({ title: 'Apply weather' }).on('click', () => applyWeather())
    addOceanSunControls(weatherFolder, weather, pushSun)

    const playback = simulation
    const requestedStage = Number(new URLSearchParams(window.location.search).get('stage') ?? 5)
    const study = {
      stage:
        Number.isInteger(requestedStage) && requestedStage >= 1 && requestedStage <= 5
          ? requestedStage
          : 5,
      baselineTime: 5,
      pinCamera: false
    }
    const playbackStatus = { state: 'live', time: 0, environment: 'preparing' }
    const environmentBinding = stageFolder.addBinding(playbackStatus, 'environment', {
      readonly: true
    })
    const stateBinding = stageFolder.addBinding(playbackStatus, 'state', { readonly: true })
    const timeBinding = stageFolder.addBinding(playbackStatus, 'time', {
      readonly: true,
      format: (value) => value.toFixed(2)
    })
    const rebuildLayerSpectrum = (index: number): void => setup.rebuildLayer(index)
    let restoringAppearance = false
    function refreshControls(): void {
      const wasRestoring = restoringAppearance
      restoringAppearance = true
      try {
        pane.refresh()
      } finally {
        restoringAppearance = wasRestoring
      }
    }
    let scheduleAppearanceSave = (): void => {}
    let saveDaylightBaseline = (): void => {}
    const gainConfig = fftOceanConfig.materialConfig
    const pushGains = (): void => {
      gainConfig.longWaveHeightStrength ??= filtered ? 0.75 : 1
      gainConfig.localEmeraldStrength ??= filtered ? 1 : 0
      gainConfig.shortWaveGeometryStrength ??= 1
      gainConfig.shortWaveNormalStrength ??= 1
      material.setParameters({
        uLongWaveHeightStrength: { type: 'float', value: gainConfig.longWaveHeightStrength },
        uLocalEmeraldStrength: { type: 'float', value: gainConfig.localEmeraldStrength },
        uShortWaveGeometryStrength: { type: 'float', value: gainConfig.shortWaveGeometryStrength },
        uShortWaveNormalStrength: { type: 'float', value: gainConfig.shortWaveNormalStrength }
      })
    }
    setupFFTOceanGUI(
      pane,
      {
        isRestoringAppearance: () => closed || restoringAppearance,
        config: fftOceanConfig,
        setMaterialParameters: (parameters) => material.setParameters(parameters),
        registerCleanup: (cleanup) => cleanupTasks.push(cleanup),
        computePass,
        // spectrum
        rebuildLayerSpectrum
      },
      openWater
        ? 'fftOcean.gui.open-water.v1.snapshot'
        : filtered
          ? 'fftOcean.gui.second-group.v2.snapshot'
          : undefined,
      (markDirty, saveSnapshot) => {
        scheduleAppearanceSave = markDirty
        saveDaylightBaseline = () => saveSnapshot(daylightPreset)
      },
      pushGains
    )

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
      ambientScatterRadiance: filtered
        ? { x: 0.003, y: 0.06, z: 0.07 }
        : { x: 0.002, y: 0.045, z: 0.055 },
      sunScatter: true,
      scatteringAlbedo: { x: 0.15, y: 0.55, z: 0.65 },
      phaseG: 0.5,
      bulkLightDepth: 4,
      crestLightDepth: 0.35,
      crestHeight: 1.5,
      debugMode: 0,
      // 实验默认关闭：完整补偿能扩散高光，但本场景同帧对照尚未达到参考图的外观目标。
      slopeVarianceStrength: openWater ? 0.1 : 0,
      showFoam: !filtered,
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
      if (closed) return
      pushGains()
      material.setParameters({
        uOpticsBottomY: { type: 'float', value: optics.bottomY },
        uOpticsExtinction: {
          type: 'vec3',
          value: [optics.extinction.x, optics.extinction.y, optics.extinction.z]
        },
        uOpticsDeepScatterRadiance: {
          type: 'vec3',
          value: [
            optics.ambientScatterRadiance.x,
            optics.ambientScatterRadiance.y,
            optics.ambientScatterRadiance.z
          ]
        },
        uOpticsUseSunScatter: { type: 'int', value: Number(optics.sunScatter) },
        uOpticsScatteringAlbedo: {
          type: 'vec3',
          value: [optics.scatteringAlbedo.x, optics.scatteringAlbedo.y, optics.scatteringAlbedo.z]
        },
        uOpticsPhaseG: { type: 'float', value: optics.phaseG },
        uOpticsBulkLightDepth: { type: 'float', value: optics.bulkLightDepth },
        uOpticsCrestLightDepth: { type: 'float', value: optics.crestLightDepth },
        uOpticsCrestHeight: { type: 'float', value: optics.crestHeight },
        uOpticsCheckerSize: { type: 'float', value: optics.checkerSize },
        uOpticsUseChecker: { type: 'int', value: Number(optics.showChecker) },
        uOpticsBottomRadianceA: { type: 'vec3', value: [0.55, 0.45, 0.3] },
        uOpticsBottomRadianceB: { type: 'vec3', value: [0.06, 0.07, 0.08] },
        uOpticsDebugMode: { type: 'int', value: optics.debugMode },
        uSlopeVarianceStrength: { type: 'float', value: optics.slopeVarianceStrength },
        uUseFoam: { type: 'int', value: Number(optics.showFoam) },
        uFoamCoverageThreshold: { type: 'float', value: optics.foamThreshold },
        uFoamCoverageSoftness: { type: 'float', value: optics.foamSoftness },
        uFoamCoverageStrength: { type: 'float', value: optics.foamStrength },
        uUseFog: { type: 'int', value: Number(optics.showFog) }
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
        ...(!openWater && { '14 Foam coverage': 14 }),
        '15 Slope variance': 15,
        '16 Effective roughness': 16,
        '17 Water to camera': 17,
        '18 Local crest lighting': 18,
        ...(!openWater && { '19 Foam history': 19, '20 Foam lighting': 20 })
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
    if (!openWater) opticsFolder.addBinding(optics, 'showFoam', { label: 'show foam' })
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
    /** 第二组在 IFFT 前应用 2.1~4.2 rad/m 平滑窗；旧路径保留整层增益。 */
    const geometryGainBinding = opticsFolder.addBinding(gainConfig, 'shortWaveGeometryStrength', {
      label: 'short-wave geometry strength',
      min: 0,
      max: 3,
      step: openWater ? 0.01 : 0.05
    })
    /** 着色幅度独立于几何；冻结时重算同一时间的场，不重新抽取随机相位。 */
    const normalGainBinding = opticsFolder.addBinding(gainConfig, 'shortWaveNormalStrength', {
      label: 'short-wave normal strength',
      min: 0,
      max: 3,
      step: 0.1
    })
    const reliefBinding = opticsFolder.addBinding(gainConfig, 'longWaveHeightStrength', {
      label: '大中波起伏增益',
      min: 0,
      max: 1.5,
      step: 0.05
    })
    const emeraldBinding = opticsFolder.addBinding(gainConfig, 'localEmeraldStrength', {
      label: openWater ? '浪体光程透亮' : '波谷与弱波峰透亮',
      min: 0,
      max: 2,
      step: 0.05
    })
    for (const binding of [geometryGainBinding, normalGainBinding, reliefBinding, emeraldBinding])
      binding.on('change', () => {
        if (closed || restoringAppearance) return
        pushGains()
        scheduleAppearanceSave()
      })
    /** 仅改变斜率变化对镜面宽度的贡献；0 和 1 用于同一帧的直接对照。 */
    opticsFolder.addBinding(optics, 'slopeVarianceStrength', {
      label: 'slope variance AA',
      min: 0,
      max: 1,
      step: 0.05
    })
    if (!openWater) {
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
    }

    /**
     * 显式恢复本轮海面外观起点，供已有 localStorage 参数的浏览器使用。
     * @remarks
     * 恢复日光参数并重建四层频谱，重启泡沫历史，并将恢复后的参数保存到当前场景存档。
     * 普通材质滑块仍只修改 uniform；只有主动按此按钮才执行整套外观恢复。
     */
    const restoreDaylightBaseline = (): void => {
      if (closed) return
      applyFFTOceanSnapshot(daylightPreset, fftOceanConfig)
      material.setParameters(structuredClone(baselineMaterialUniforms))
      for (const [index, layer] of fftOceanConfig.layers.entries()) {
        preparedLayers[index] = baselinePreparedLayers[index]!
        computePass.rebuildLayerFromPreparedInput(index, preparedLayers[index])
        material.setParameters({
          ['uLayerContribute' + index]: {
            type: 'float',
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
      weather.weatherPreset = initialWeather
      applyWeather()
      display.exposure = initialExposure
      display.toneMapping = 1
      study.stage = 5
      pushDisplayUniforms()
      pushOpticsUniforms()
      if (playback.state !== 'live') playback.freezeAt(study.baselineTime)
      refreshControls()
      saveDaylightBaseline()
    }
    opticsFolder.addButton({ title: 'Reset ocean appearance' }).on('click', () => {
      if (closed) return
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
    const display = { exposure: initialExposure, toneMapping: 1 }
    const pushDisplayUniforms = (): void => {
      if (closed) return
      const appearance = fftOceanConfig.materialConfig
      material.setParameters({
        uFogDensity: { type: 'float', value: appearance.fogDensity ?? 0.004 },
        uFogPower: { type: 'float', value: appearance.fogPower ?? 2 },
        uFogColor: { type: 'vec3', value: appearance.fogColor ?? [0.2, 0.5, 0.68] }
      })
      environment.setDisplay(display.exposure, display.toneMapping as 1 | 2)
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
      if (closed) return
      activeWeather = weather.weatherPreset
      const preset = OCEAN_WEATHER_PRESETS[activeWeather]
      environment.setWeather(activeWeather)
      fftOceanConfig.materialConfig.fogColor = [
        ...(preset.fogColor ?? sampleOceanDaylightRadiance([1, 0, 0], preset.sky))
      ]
      const [x, y, z] = preset.sunDirection
      weather.sunIntensity = 1
      weather.sunAzimuth = (Math.atan2(x, z) * 180) / Math.PI
      weather.sunElevation = (Math.atan2(y, Math.hypot(x, z)) * 180) / Math.PI
      pushSun()
      pushDisplayUniforms()
      refreshControls()
    }

    const requestedWeather = new URLSearchParams(window.location.search).get('weather')
    if (
      requestedWeather &&
      Object.prototype.hasOwnProperty.call(OCEAN_WEATHER_PRESETS, requestedWeather)
    ) {
      weather.weatherPreset = requestedWeather as OceanWeatherId
    }
    applyWeather()

    // 应用已验证的水色、曝光和短波着色细节，不重置波形、IOR 或泡沫参数。
    weatherFolder.addButton({ title: 'Apply overcast look' }).on('click', () => {
      if (closed) return
      weather.weatherPreset = 'overcast'
      applyWeather()
      const [x, y, z] = OVERCAST_APPEARANCE_CANDIDATE.ambientScatterRadiance
      Object.assign(optics.ambientScatterRadiance, { x, y, z })
      gainConfig.shortWaveNormalStrength = OVERCAST_APPEARANCE_CANDIDATE.shortWaveNormalStrength
      study.stage = 5
      optics.debugMode = 0
      optics.showChecker = false
      optics.showFoam = !openWater
      optics.showFog = true
      display.exposure = OVERCAST_APPEARANCE_CANDIDATE.exposure
      display.toneMapping = 1
      pushOpticsUniforms()
      pushDisplayUniforms()
      refreshControls()
    })

    const pinCamera = (): void => {
      if (closed) return
      stopOrbit?.()
      stopOrbit = null
      if (study.pinCamera && openWater) {
        camera.transform.setPosition([...OPEN_WATER_CAMERA_POSITION])
        camera.transform.setRotation([...OPEN_WATER_CAMERA_ROTATION])
      } else if (study.pinCamera) {
        const [x, y, z] = filtered ? [8, 6, -12] : [30, 8, -30]
        camera.transform.setPosition([x, y, z])
        camera.transform.setRotation([-Math.atan2(y, Math.hypot(x, z)), Math.atan2(x, z), 0])
      } else {
        stopOrbit = mountOrbitCameraInput(canvas, () => (closed ? null : camera), {
          target: openWater
            ? [
                OPEN_WATER_CAMERA_POSITION[0] -
                  (Math.sin(OPEN_WATER_CAMERA_ROTATION[1]) * OPEN_WATER_CAMERA_POSITION[1]) /
                    Math.tan(-OPEN_WATER_CAMERA_ROTATION[0]),
                0,
                OPEN_WATER_CAMERA_POSITION[2] -
                  (Math.cos(OPEN_WATER_CAMERA_ROTATION[1]) * OPEN_WATER_CAMERA_POSITION[1]) /
                    Math.tan(-OPEN_WATER_CAMERA_ROTATION[0])
              ]
            : [0, 0, 0],
          maxDistance: 3000,
          minDistance: 0.1
        })
      }
    }
    const freezeBaseline = (): void => {
      if (closed) return
      study.pinCamera = true
      pinCamera()
      playback.freezeAt(study.baselineTime)
      refreshControls()
    }
    stageFolder
      .addBinding(study, 'stage', {
        options: {
          '1 · 建立基准': 1,
          '2 · 单看反射': 2,
          '3 · 单看水体颜色': 3,
          [openWater ? '4 · 水面合成' : '4 · 加回泡沫']: 4,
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
      if (closed) return
      playback.resume()
      study.pinCamera = false
      pinCamera()
      refreshControls()
    })

    /** 切换阶段只切换观察分量，不重建波浪或推进已冻结的泡沫历史。 */
    function applyStage(): void {
      if (closed) return
      optics.debugMode = study.stage === 2 ? 5 : study.stage === 3 ? 4 : 0
      optics.showFoam = !filtered && study.stage >= 4
      optics.showFog = study.stage === 5
      optics.showChecker = false
      if (study.stage <= 4 && playback.state === 'live') freezeBaseline()
      if (study.stage < 5) {
        display.exposure = initialExposure
        display.toneMapping = 1
      }
      pushDisplayUniforms()
      pushOpticsUniforms()
      refreshControls()
    }
    applyStage()
    pinCamera()
    return {
      refreshStatus() {
        if (closed) return
        playbackStatus.state = simulation.state
        playbackStatus.time = simulation.time
        playbackStatus.environment = environment.lastBakeError
          ? String(environment.lastBakeError)
          : environment.ready
            ? 'ready'
            : 'preparing'
        stateBinding.refresh()
        timeBinding.refresh()
        environmentBinding.refresh()
      },
      dispose
    }
  } catch (error) {
    try {
      dispose()
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Ocean GUI mount failed')
    }
    throw error
  }
}
