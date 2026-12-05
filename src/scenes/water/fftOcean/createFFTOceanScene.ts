import type { SceneSetup } from '@/engine/SceneSetup'
import { Scene } from '@/rendering/scene/Scene'
import { Mesh } from '@/rendering/scene/Mesh'
import { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'
import { DirectionalLight } from '@/rendering/scene/lights/DirectionalLight'
import {
  DataTexture2D,
  ImageTexture2D,
  type TextureImageSource
} from '@/rendering/resources/Texture2D'
import type { Material } from '@/rendering/resources/Material'
import { ForwardPass } from '@/rendering/passes/ForwardPass'
import type { RenderPass } from '@/rendering/passes/RenderPass'
import { createSeededRandom } from '@/math/createSeededRandom'
import { TexturePaths } from '@/textures/_config/texturePaths'
import { takeFFTOceanSnapshot } from '@/gui/fftOcean/v4/persistenceSnapshot'
import { DEFAULT_FFT_OCEAN_CONFIG } from './_config/fftOceanSceneConfig-MultiLayers'
import type { FFTOceanConfig } from './types/FFTOceanConfig-MultiLayers'
import { createFFTOceanLayerBuildInputs } from './createFFTOceanLayerBuildInputs'
import { createSpectrum } from '@/simulation/ocean/spectrums/SpectrumFactory'
import { prepareFFTOceanLayer } from '@/simulation/ocean/fft/prepareFFTOceanLayer'
import type { PreparedFFTOceanLayer } from '@/simulation/ocean/fft/types/PreparedFFTOceanLayer'
import { OceanEnvironment, type OceanEnvironmentOptions } from './rendering/OceanEnvironment'
import {
  createOceanPresentation,
  type ReportOceanPreparation
} from './rendering/createOceanPresentation'
import { OceanSimulationPass } from './rendering/OceanSimulationPass'
import { createOceanLightBlock, OceanLightingPass } from './rendering/OceanLightingPass'
import { createOceanSurfaceGeometry } from './rendering/createOceanSurfaceGeometry'
import { createOceanSurfaceShader } from './rendering/createOceanSurfaceShader'
import { createOceanSurfaceMaterial } from './rendering/createOceanSurfaceMaterial'
import { OCEAN_WEATHER_PRESETS } from './_config/oceanWeatherPresets'
import { sampleOceanDaylightRadiance } from './oceanSky'
import { createSecondOceanConfig } from './appearance/createSecondOceanConfig'
import { OceanLocalAppearancePass } from './rendering/OceanLocalAppearancePass'
import { createStitchedOceanGeometry } from './rendering/createStitchedOceanGeometry'

import {
  createOpenWaterConfig,
  OPEN_WATER_SEED,
  OPEN_WATER_CAMERA_POSITION,
  OPEN_WATER_CAMERA_ROTATION
} from './appearance/createOpenWaterConfig'
import { addOpenWaterWaves } from './appearance/openWaterWind'
import { createOceanHorizonGeometry } from './rendering/createOceanHorizonGeometry'

import { openSeaView } from './openSea/settings'
import { createOpenSeaConfig, shapeOpenSeaWaves } from './openSea/waves'
import { OpenSeaPlayback, type OpenSeaSettings } from './openSea/playback'
import { createWhitecapHistoryPass as createOpenSeaWhitecapHistory } from './openSea/whitecapHistory'
import { bindOpenSeaSurfaceParameters, createOpenSeaSurfaceShader } from './openSea/surfaceShader'

import { configureCrossing, prepareCrossing, waveLoopSeconds } from './referenceWaterline/geometry'
import referenceWater from './referenceWaterline/water.frag?raw'
import { createFoam } from './referenceWaterline/foam'

import {
  configureSwellSea,
  prepareSwellSeaLayer,
  swellSeaMesh,
  swellSeaSeed
} from './swellSea/waves'
import { swellSeaView } from './swellSea/settings'
import {
  bindSwellSeaSurfaceParameters,
  createSwellSeaSurfaceShader
} from './swellSea/surfaceShader'
import { createWhitecapHistoryPass as createSwellSeaWhitecapHistory } from './swellSea/whitecapHistory'
import { SwellSeaPlayback } from './swellSea/playback'
import { OceanWavePlayback, type OceanWavePlaybackSettings } from './OceanWavePlayback'

import {
  configureNavySea,
  navySeaMesh,
  navySeaSeed,
  prepareNavySeaLayer,
  type NavySeaPreset
} from './navySea/waves'
import { navySeaStartTime, navySeaView } from './navySea/settings'
import { navySeaAppearance } from './navySea/appearance'
import { bindNavySeaSurfaceParameters, createNavySeaSurfaceShader } from './navySea/surfaceShader'
import { NavySeaPlayback } from './navySea/playback'

type OceanAppearance =
  | 'navy-sea'
  | 'swell-sea'
  | 'reference-waterline'
  | 'open-sea'
  | 'open-water'
  | 'second-group'
  | 'legacy'
export const maxFFTResolutionLevel = 2
export interface FFTOceanSceneOptions {
  /** 默认使用开阔海面。显式传入 config 时沿用原装配约定。 */
  readonly appearance?: OceanAppearance
  readonly onPreparationChange?: ReportOceanPreparation
  readonly navySea?: OceanWavePlaybackSettings & { readonly preset: NavySeaPreset }
  readonly openSea?: OpenSeaSettings
  readonly swellSeaPlayback?: OceanWavePlaybackSettings
  /** GPU 每层 FFT 的边长上限，较小的原始层维持原尺寸。 */
  readonly fftResolutionLimit?: 256 | 512
  readonly config?: FFTOceanConfig
  readonly seed?: number
  readonly environment?: OceanEnvironmentOptions
  readonly loadFoam?: (signal: AbortSignal) => Promise<TextureImageSource>
}
export interface FFTOceanScene extends SceneSetup {
  readonly appearance: OceanAppearance
  readonly navySeaPlayback?: NavySeaPlayback
  readonly openSeaPlayback?: OpenSeaPlayback
  readonly swellSeaPlayback?: SwellSeaPlayback
  readonly camera: PerspectiveCamera
  readonly config: FFTOceanConfig
  readonly material: Material
  readonly sun: DirectionalLight
  readonly environment: OceanEnvironment
  readonly simulation: OceanSimulationPass
  readonly baselineLayers: readonly PreparedFFTOceanLayer[]
  readonly fftResolutionLevel: number
  setFFTResolutionLevel(level: number): void
  rebuildLayer(index: number): void
}
/** 可取消图片请求；没有裸 GPU handle，退出后迟到的 onload 不再发布。 */
async function loadFoam(signal: AbortSignal): Promise<HTMLImageElement> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const image = new Image()
    const clear = () => {
      image.onload = null
      image.onerror = null
      signal.removeEventListener('abort', abort)
    }
    const abort = () => {
      clear()
      image.src = ''
      reject(signal.reason)
    }
    image.onload = () => {
      clear()
      resolve(image)
    }
    image.onerror = () => {
      clear()
      reject(new Error('Could not load ocean foam texture'))
    }
    signal.addEventListener('abort', abort, { once: true })
    image.src = TexturePaths.FOAM001_OPACITY_1K_PNG
  })
}
/** 构建尚未安装的 CPU 场景；Scene 与 Pass 成功交给 Engine 后不再由工厂释放。 */
export async function createFFTOceanScene(
  signal: AbortSignal,
  options: FFTOceanSceneOptions = {}
): Promise<FFTOceanScene> {
  signal.throwIfAborted()
  const scene = new Scene(),
    passes: RenderPass[] = []
  scene.name = 'FFT Ocean / RenderBackend'
  try {
    const appearance = options.appearance ?? (options.config ? 'legacy' : 'open-sea')
    const isOpenSea = appearance === 'open-sea'
    const waterline = appearance === 'reference-waterline'
    const swellSea = appearance === 'swell-sea'
    const navySea = appearance === 'navy-sea'
    const seaMesh = navySea ? navySeaMesh : swellSea ? swellSeaMesh : undefined
    const seaView = navySea ? navySeaView : swellSea ? swellSeaView : undefined
    const openWater = navySea || swellSea || waterline || isOpenSea || appearance === 'open-water'
    const filtered = appearance !== 'legacy'
    const image =
      swellSea || appearance === 'open-water'
        ? undefined
        : await (options.loadFoam ?? loadFoam)(signal)
    signal.throwIfAborted()
    const original =
      options.config ??
      (isOpenSea
        ? createOpenSeaConfig()
        : openWater
          ? createOpenWaterConfig()
          : filtered
            ? createSecondOceanConfig()
            : DEFAULT_FFT_OCEAN_CONFIG)
    const config: FFTOceanConfig = { ...original, ...takeFFTOceanSnapshot(original) }
    if (navySea) configureNavySea(config, options.navySea?.preset)
    if (swellSea) configureSwellSea(config)
    if (waterline) configureCrossing(config)
    if (!filtered) config.materialConfig.fogColor = [...sampleOceanDaylightRadiance([1, 0, 0])]
    const seed =
      options.seed ??
      (navySea
        ? navySeaSeed
        : swellSea
          ? swellSeaSeed
          : waterline
            ? 291187
            : isOpenSea
              ? 3607
              : openWater
                ? OPEN_WATER_SEED
                : undefined)
    const random = seed === undefined || navySea || swellSea ? undefined : createSeededRandom(seed)
    const sourceResolutions = config.layers.map((layer) => layer.grid.fftResolution)
    if (options.fftResolutionLimit !== undefined) {
      for (const { grid } of config.layers) {
        grid.fftResolution = Math.min(grid.fftResolution, options.fftResolutionLimit)
      }
    }
    const prepareSpectrum = (layer: FFTOceanConfig['layers'][number], index: number) => {
      if (navySea) return prepareNavySeaLayer(layer, index, seed!)
      if (swellSea) return prepareSwellSeaLayer(layer, index, seed!)
      const { modelConfig, preparationInput } = createFFTOceanLayerBuildInputs(layer)
      const prepared = prepareFFTOceanLayer(preparationInput, createSpectrum(modelConfig), random)
      if (waterline) {
        prepareCrossing(prepared.initialSpectrum, index, seed!)
        return {
          ...prepared,
          evolutionConfig: { ...prepared.evolutionConfig, loopSeconds: waveLoopSeconds }
        }
      }
      if (openWater) addOpenWaterWaves(prepared.initialSpectrum, index, layer.grid.size, seed!)
      if (isOpenSea) shapeOpenSeaWaves(prepared.initialSpectrum, index, layer.grid.size, seed!)
      return prepared
    }
    const prepare = (index: number, topResolution?: number) => {
      const layer = config.layers[index]
      if (!layer) throw new RangeError('Unknown ocean layer')
      const resolution = topResolution ?? layer.grid.fftResolution
      const sourceResolution =
        options.fftResolutionLimit === undefined ? resolution : sourceResolutions[index]!
      const grid = { ...layer.grid, fftResolution: sourceResolution }
      const prepared = prepareSpectrum({ ...layer, grid }, index)
      if (resolution === sourceResolution) return prepared
      prepared.initialSpectrum.truncateToResolution(resolution)
      return {
        ...prepared,
        evolutionConfig: { ...prepared.evolutionConfig, fftResolution: resolution }
      }
    }
    const baselineLayers = config.layers.map((_, i) => prepare(i))
    const topSpectra = baselineLayers.map((layer) => layer.initialSpectrum)
    let fftResolutionLevel = 0
    signal.throwIfAborted()
    const weather =
      options.environment?.weather ??
      (navySea || swellSea
        ? appearance
        : waterline
          ? 'reference-waterline'
          : isOpenSea
            ? 'open-sea'
            : openWater
              ? 'open-water'
              : filtered
                ? 'kloofendal-overcast'
                : 'daylight')
    if (filtered) {
      const preset = OCEAN_WEATHER_PRESETS[weather]
      config.materialConfig.fogColor = [
        ...(preset.fogColor ?? sampleOceanDaylightRadiance([1, 0, 0], preset.sky))
      ]
    }
    const environment = new OceanEnvironment({ ...options.environment, weather })
    environment.setDisplay(filtered ? 0.9 : 0.8, 1)
    passes.push(environment)
    const lighting = scene.retain(createOceanLightBlock())
    const blank = scene.retain(
      new DataTexture2D({
        label: 'ocean/initial-wave',
        storage: { format: 'rgba', type: 'float32' },
        colorSpace: 'data',
        source: { width: 1, height: 1, data: new Float32Array([0, 0, 0, 0]) }
      })
    )
    const foam = image
      ? scene.retain(
          new ImageTexture2D({
            label: 'ocean/foam',
            storage: { format: 'rgba', type: 'uint8' },
            colorSpace: 'data',
            mipmapPolicy: 'generate',
            sampler: {
              minFilter:
                navySea || isOpenSea || waterline
                  ? 'linear-mipmap-linear'
                  : 'nearest-mipmap-linear',
              magFilter: 'linear',
              wrapS: 'repeat',
              wrapT: 'repeat'
            },
            source: image
          })
        )
      : blank
    const shader = scene.retain(
      navySea
        ? createNavySeaSurfaceShader()
        : swellSea
          ? createSwellSeaSurfaceShader()
          : isOpenSea
            ? createOpenSeaSurfaceShader()
            : createOceanSurfaceShader(filtered, openWater, waterline ? referenceWater : undefined)
    )
    const material = scene.retain(
      createOceanSurfaceMaterial(
        shader,
        {
          environment: environment.block,
          lighting,
          foam,
          layers: config.layers.map((l) => ({
            displacement: blank,
            gradient: blank,
            derivatives: blank,
            size: l.grid.size,
            contribute: l.blend.layerContribute ?? 1
          }))
        },
        config.materialConfig
      )
    )
    if (navySea) bindNavySeaSurfaceParameters(material, foam)
    if (swellSea) bindSwellSeaSurfaceParameters(material, blank, config.layers[1]!.grid.size)
    if (waterline)
      material.setParameters({
        uPores: { type: 'texture2D', value: foam },
        uRippleTime: { type: 'float', value: 0 },
        uFineNormal: { type: 'float', value: 1 },
        uViewMode: { type: 'int', value: 0 },
        uDetailResolution: { type: 'float', value: config.layers[3]!.grid.fftResolution }
      })
    if (isOpenSea) bindOpenSeaSurfaceParameters(material, foam)
    if (filtered)
      material.setParameters({
        uUseCompleteDerivatives: { type: 'int', value: 1 },
        uSunShortWaveNormalScale: { type: 'float', value: 0.5 },
        uOpticsDeepScatterRadiance: { type: 'vec3', value: [0.003, 0.06, 0.07] },
        uGeometrySpacing: {
          type: 'float',
          value: config.surfaceSize / config.surfaceMeshResolution
        },
        uGeometryPatchRadius: { type: 'float', value: (seaMesh?.patchSize ?? 16) / 2 },
        uGeometryBlendStart: { type: 'float', value: seaMesh?.blendStart ?? 5 }
      })
    if (openWater) material.setParameter('uSlopeVarianceStrength', { type: 'float', value: 0.1 })
    const mesh = new Mesh(
      scene.retain(
        filtered
          ? createStitchedOceanGeometry(
              config.surfaceSize,
              config.surfaceMeshResolution,
              seaMesh?.patchSize ?? 16,
              seaMesh?.patchResolution ?? (openWater ? 256 : 1024)
            )
          : createOceanSurfaceGeometry(config.surfaceSize, config.surfaceMeshResolution)
      ),
      material
    )
    mesh.name = 'FFT ocean surface'
    if (openWater) {
      const horizon = new Mesh(
        scene.retain(
          createOceanHorizonGeometry(
            config.surfaceSize,
            config.surfaceMeshResolution,
            seaMesh?.horizonGrowth
          )
        ),
        material
      )
      horizon.name = 'Ocean horizon'
      mesh.add(horizon)
    }
    mesh.transform.setPosition([...config.transform.translation])
    mesh.transform.setRotation([...config.transform.rotation])
    mesh.transform.setScale([...config.transform.scale])
    const camera = new PerspectiveCamera({
      fovY: ((seaView?.fov ?? (isOpenSea ? openSeaView.fov : 50)) * Math.PI) / 180,
      aspect: 1,
      near: seaView ? 0.08 : 0.1,
      far: seaView ? 3200 : 3000
    })
    if (seaView) {
      camera.transform.setPosition([seaView.x, seaView.height, seaView.z])
      camera.transform.setRotation([seaView.pitch, seaView.yaw, 0])
    } else if (isOpenSea) {
      camera.transform.setPosition([openSeaView.x, openSeaView.height, openSeaView.z])
      camera.transform.setRotation([openSeaView.pitch, openSeaView.yaw, 0])
    } else if (openWater) {
      camera.transform.setPosition([...OPEN_WATER_CAMERA_POSITION])
      camera.transform.setRotation([...OPEN_WATER_CAMERA_ROTATION])
    } else {
      const [cx, cy, cz] = filtered ? [8, 6, -12] : [30, 8, -30]
      camera.transform.setPosition([cx, cy, cz])
      camera.transform.setRotation([-Math.atan2(cy, Math.hypot(cx, cz)), Math.atan2(cx, cz), 0])
    }
    const sun = new DirectionalLight({
      targetWorld: [0, 0, 0],
      colorLinear: OCEAN_WEATHER_PRESETS[weather].sunRadiance
    })
    const d = OCEAN_WEATHER_PRESETS[weather].sunDirection
    sun.transform.setPosition([d[0] * 1000, d[1] * 1000, d[2] * 1000])
    sun.name = 'Ocean sun'
    scene.add(mesh, camera, sun, environment.sky)
    const simulation = new OceanSimulationPass(
      baselineLayers,
      material,
      filtered
        ? {
            frameTime: waterline || swellSea || navySea || isOpenSea,
            completeDerivatives: true,
            spectralShortWaves: true,
            geometrySpacing: config.surfaceSize / config.surfaceMeshResolution
          }
        : {}
    )
    const openSeaPlayback = isOpenSea ? new OpenSeaPlayback(simulation, options.openSea) : undefined
    const simulationIndex = passes.length
    passes.push(openSeaPlayback ?? simulation)
    const navySeaPlayback = navySea
      ? new NavySeaPlayback(
          new OceanWavePlayback(
            simulation,
            options.navySea ?? { startTime: navySeaStartTime, paused: false },
            {
              publishTime: (time) =>
                material.setParameter('uWaveTime', {
                  type: 'float',
                  value: time % navySeaAppearance.scatteringLoopSeconds
                })
            }
          ),
          createOpenSeaWhitecapHistory(
            scene,
            material,
            simulation,
            navySeaAppearance.localRiseMeters,
            navySeaAppearance
          )
        )
      : undefined
    if (navySeaPlayback) passes[simulationIndex] = navySeaPlayback
    passes.push(new OceanLightingPass(sun.uuid, lighting))
    const swellFoam = swellSea ? createSwellSeaWhitecapHistory(scene, material) : undefined
    const openFoam = openSeaPlayback
      ? createOpenSeaWhitecapHistory(scene, material, simulation, openSeaPlayback.riseMeters)
      : undefined
    const swellSeaPlayback =
      swellFoam && options.swellSeaPlayback
        ? new SwellSeaPlayback(simulation, swellFoam, options.swellSeaPlayback)
        : undefined
    if (swellSeaPlayback) passes[simulationIndex] = swellSeaPlayback
    else if (swellFoam) passes.push(swellFoam)
    else if (openFoam) passes.push(openFoam)
    else if (waterline) passes.push(createFoam(scene, material))
    else if (filtered && !navySea)
      passes.push(
        new OceanLocalAppearancePass(
          material,
          simulation,
          config.layers[0]!.grid.size,
          openWater ? { environment: environment.block, lighting } : undefined
        )
      )
    if (openSeaPlayback || navySeaPlayback || swellSeaPlayback) {
      const presentation = createOceanPresentation(
        passes[simulationIndex]!,
        environment,
        openSeaPlayback ?? navySeaPlayback,
        options.onPreparationChange
      )
      passes[simulationIndex] = presentation.waves
      passes.push(presentation.surface)
    } else {
      passes.push(new ForwardPass())
    }
    signal.throwIfAborted()
    return {
      appearance,
      navySeaPlayback,
      openSeaPlayback,
      swellSeaPlayback,
      scene,
      camera,
      passes: Object.freeze(passes),
      config,
      material,
      sun,
      environment,
      simulation,
      baselineLayers,
      get fftResolutionLevel() {
        return fftResolutionLevel
      },
      setFFTResolutionLevel(level) {
        if (!Number.isInteger(level) || level < 0 || level > maxFFTResolutionLevel)
          throw new RangeError('FFT resolution level must be 0, 1 or 2')
        if (level === fftResolutionLevel) return
        const spectra = topSpectra.map((top) => top.atResolution(top.getH0().N / 2 ** level))
        simulation.resizeLayers(spectra)
        config.layers.forEach(({ grid }, index) => {
          grid.fftResolution = spectra[index]!.getH0().N
        })
        fftResolutionLevel = level
        openFoam?.reset()
        openSeaPlayback?.replayHistory()
        const playback = swellSeaPlayback ?? navySeaPlayback
        playback?.seek(playback.time)
      },
      rebuildLayer(index) {
        const top = prepare(index, fftResolutionLevel ? topSpectra[index]?.getH0().N : undefined)
        const resolution = config.layers[index]!.grid.fftResolution
        simulation.rebuildLayerFromPreparedInput(index, {
          ...top,
          initialSpectrum: top.initialSpectrum.atResolution(resolution),
          evolutionConfig: { ...top.evolutionConfig, fftResolution: resolution }
        })
        topSpectra[index] = top.initialSpectrum
        if (index === 1) swellFoam?.reset()
        if (navySeaPlayback) navySeaPlayback.seek(navySeaPlayback.time)
        if (swellSeaPlayback) swellSeaPlayback.seek(swellSeaPlayback.time)
      }
    }
  } catch (error) {
    const errors: unknown[] = [error]
    for (const pass of passes)
      try {
        pass.dispose()
      } catch (e) {
        errors.push(e)
      }
    try {
      scene.dispose()
    } catch (e) {
      errors.push(e)
    }
    if (errors.length > 1) throw new AggregateError(errors, 'Ocean construction cleanup failed')
    throw error
  }
}
