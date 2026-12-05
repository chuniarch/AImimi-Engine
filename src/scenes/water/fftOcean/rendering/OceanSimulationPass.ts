import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import { Resource } from '@/rendering/core/Resource'
import { RenderTargetUnavailableError } from '@/rendering/core/errors'
import type { RenderPass } from '@/rendering/passes/RenderPass'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import type { Material, MaterialParameter } from '@/rendering/resources/Material'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import { filterOceanInitialSpectrum } from '@/simulation/ocean/fft/filterOceanInitialSpectrum'
import type { InitialSpectrumInput } from '@/simulation/ocean/gpu/RealtimeSpectrumGPU'
import type { PreparedFFTOceanLayer } from '@/simulation/ocean/fft/types/PreparedFFTOceanLayer'
import type {
  FFTOceanLayerRuntimeConfig,
  FFTOceanFoamParameterKey
} from '@/simulation/ocean/fft/types/FFTOceanLayerRuntimeConfig'
import { FFTOceanIFFTStage } from '@/simulation/ocean/gpu/FFTOceanIFFTStage'
import { FFTOceanAssemblyStage } from '@/simulation/ocean/gpu/FFTOceanAssemblyStage'
import { OceanAppearancePlayback, type OceanAppearanceStep } from '../OceanAppearancePlayback'

const foamKeys = ['foamDecayRate', 'foamAdd', 'foamBias', 'foamPower'] as const
function finite(value: number): boolean {
  return Number.isFinite(value) && Number.isFinite(Math.fround(value))
}
function copyRuntime(config: FFTOceanLayerRuntimeConfig): FFTOceanLayerRuntimeConfig {
  if (
    config.choppiness.length !== 2 ||
    !config.choppiness.every(finite) ||
    !foamKeys.every((key) => finite(config[key]))
  ) {
    throw new RangeError('Ocean runtime parameters must be finite Float32 values')
  }
  return {
    choppiness: [...config.choppiness],
    foamDecayRate: config.foamDecayRate,
    foamAdd: config.foamAdd,
    foamBias: config.foamBias,
    foamPower: config.foamPower
  }
}
interface Producer {
  readonly ifft: FFTOceanIFFTStage
  readonly assembly: FFTOceanAssemblyStage
}
type SimulationLayerInput = Omit<PreparedFFTOceanLayer, 'initialSpectrum'> & {
  readonly initialSpectrum: InitialSpectrumInput
}
interface Layer extends Producer {
  readonly config: PreparedFFTOceanLayer['evolutionConfig']
  runtime: FFTOceanLayerRuntimeConfig
  filtered?: Producer
}
interface PublishedLayer {
  readonly config: Layer['config']
  readonly choppiness: FFTOceanLayerRuntimeConfig['choppiness']
  readonly assembly: FFTOceanAssemblyStage
  readonly geometryAssembly?: FFTOceanAssemblyStage
}
interface OceanSimulationOptions {
  /** Caller supplies absolute simulation time, including backward seeks. */
  readonly frameTime?: boolean
  readonly completeDerivatives?: boolean
  readonly geometrySpacing?: number
  readonly spectralShortWaves?: boolean
}

/**
 * 使用当前绘制会话的 Backend 计算海面，再把逻辑纹理直接发布给新 Material。
 * Pass 拥有生产者和播放时钟；Material、Backend 均为借用，不在 dispose 中释放。
 * 安装顺序为 [OceanSimulationPass, ...灯光/环境准备, ForwardPass]。
 */
export class OceanSimulationPass extends Resource implements RenderPass {
  private readonly material: Material
  public readonly name = 'OceanSimulationPass'
  protected readonly resourceType = 'OceanSimulationPass'
  private layers: Layer[] = []
  private readonly children = new Set<Resource>()
  private readonly retired = new Set<Resource>()
  private readonly derivativeLayout: 'raw' | 'corrected'
  private readonly spectralShortWaves: boolean
  private publishedGains = ''
  private readonly geometrySpacing?: number
  private readonly frameTime: boolean
  private readonly playback = new OceanAppearancePlayback()
  private pending: OceanAppearanceStep[] = []
  private baselineTime = 5
  private timeValue = 0
  private frameValue = 0
  private busy = false
  private resetRequested = false
  private publishedLayers: readonly PublishedLayer[] | null = null
  private backend: RenderBackend | null = null
  private epoch: object | null = null

  constructor(
    prepared: readonly PreparedFFTOceanLayer[],
    material: Material,
    options: OceanSimulationOptions = {}
  ) {
    super()
    this.material = material

    material.assertUsable()
    const { completeDerivatives = false, geometrySpacing } = options
    if (typeof completeDerivatives !== 'boolean')
      throw new TypeError('completeDerivatives must be boolean')
    if (
      geometrySpacing !== undefined &&
      (!finite(geometrySpacing) || Math.fround(geometrySpacing) <= 0)
    )
      throw new RangeError('Geometry spacing must be a positive finite Float32 value')
    this.derivativeLayout = completeDerivatives ? 'raw' : 'corrected'
    this.frameTime = options.frameTime ?? false
    this.geometrySpacing = geometrySpacing
    this.spectralShortWaves = options.spectralShortWaves ?? false
    if (this.spectralShortWaves && !completeDerivatives)
      throw new RangeError('Spectral short waves require raw complete derivatives')
    if (prepared.length !== 4) throw new RangeError('Ocean simulation requires exactly four layers')
    const inputs = prepared.map((input) => ({
      ...input,
      runtimeConfig: copyRuntime(input.runtimeConfig)
    }))
    try {
      this.layers = inputs.map((input) =>
        this.createLayer({ ...input.evolutionConfig }, input.initialSpectrum, input.runtimeConfig)
      )
    } catch (error) {
      try {
        this.dispose()
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          'Ocean simulation construction cleanup failed'
        )
      }
      throw error
    }
  }

  private own<T extends Resource>(child: T): T {
    this.children.add(child)
    return child
  }
  private createProducer(
    config: Layer['config'],
    initial: InitialSpectrumInput,
    reuseAssembly?: FFTOceanAssemblyStage
  ): Producer {
    const ifft = this.own(new FFTOceanIFFTStage(config, initial))
    try {
      const assembly =
        reuseAssembly ??
        this.own(new FFTOceanAssemblyStage(config.fftResolution, this.derivativeLayout))
      return { ifft, assembly }
    } catch (error) {
      this.retired.add(ifft)
      throw error
    }
  }
  private getFilteredSpectrum(
    config: Layer['config'],
    initial: InitialSpectrumInput
  ): InitialSpectrumInput | undefined {
    if (this.geometrySpacing === undefined) return
    const filtered = filterOceanInitialSpectrum(initial, config.size, this.geometrySpacing)
    if (filtered.changed) return filtered
  }
  private createLayer(
    config: Layer['config'],
    initial: InitialSpectrumInput,
    runtime: FFTOceanLayerRuntimeConfig
  ): Layer {
    const full = this.createProducer(config, initial)
    const filtered = this.getFilteredSpectrum(config, initial)
    return { ...full, config, runtime, filtered: filtered && this.createProducer(config, filtered) }
  }
  private disposeChild(child: Resource): void {
    if (!child.tryDispose())
      throw new RenderTargetUnavailableError(this.name, 'child cleanup pending')
    this.children.delete(child)
    this.retired.delete(child)
  }
  private disposeRetiredChildren(): void {
    for (const child of this.retired) {
      // Surface and geometry maps remain valid until the next complete four-layer publication.
      if (!this.publishedLayers?.some((l) => l.assembly === child || l.geometryAssembly === child))
        this.disposeChild(child)
    }
  }

  get state(): 'live' | 'warming' | 'frozen' {
    this.assertUsable()
    return this.pending.length > 0 && this.playback.state === 'frozen'
      ? 'warming'
      : this.playback.state
  }
  /** 最近整组成功发布的模拟时间/帧，而不是预先安排的批次末尾。 */
  get time(): number {
    this.assertUsable()
    return this.timeValue
  }
  get frame(): number {
    this.assertUsable()
    return this.frameValue
  }
  /** Sizes of the four grids last published to the surface, including during a pending resize. */
  get publishedResolutions(): readonly number[] | undefined {
    return this.publishedLayers?.map((layer) => layer.config.fftResolution)
  }

  execute(context: RenderPassContext): undefined {
    this.assertIdle()
    this.material.assertUsable()
    const gains = this.spectralShortWaves
      ? {
          geometry: this.readGain('uShortWaveGeometryStrength'),
          normal: this.readGain('uShortWaveNormalStrength')
        }
      : undefined
    const gainKey = gains ? `${gains.geometry}/${gains.normal}` : ''
    if (gainKey !== this.publishedGains) this.invalidateFrozen()
    const delta = context.frame.deltaSeconds
    if (!Number.isFinite(delta) || delta < 0)
      throw new RangeError('Delta must be finite and nonnegative')
    const backend = context.backend,
      epoch = backend.resourceEpoch
    if (!backend.ready || epoch === null)
      throw new RenderTargetUnavailableError(this.name, 'backend is not ready')
    this.busy = true
    try {
      if (backend !== this.backend || epoch !== this.epoch) {
        this.backend = backend
        this.epoch = epoch
        this.publishedLayers = null
        // 冻结/暖机状态必须重新生产整个固定历史；实时状态继续时钟，从空泡沫开始。
        if (this.playback.state !== 'live') {
          this.playback.freezeAt(this.baselineTime)
          this.pending = []
        }
      }
      this.disposeRetiredChildren()
      this.assertCurrent(backend, epoch)
      if (this.playback.consumeReset()) this.resetRequested = true
      if (this.resetRequested) {
        const published = this.publishedLayers
        if (published) {
          const reset = published.flatMap(({ assembly, geometryAssembly }) =>
            geometryAssembly ? [{ assembly }, { assembly: geometryAssembly }] : [{ assembly }]
          )
          FFTOceanAssemblyStage.updateSurfaceLayers(backend, reset, () =>
            this.publish(backend, epoch, published)
          )
        }
        this.resetRequested = false
      }
      if (this.pending.length === 0) {
        this.pending =
          this.frameTime && this.playback.state === 'live'
            ? [{ time: context.frame.timeSeconds, delta, frame: context.frame.frameNumber }]
            : [...this.playback.advance(delta)]
      }
      // 失败步骤不移出队列。成功的前序步骤不会在重试时重复累计泡沫。
      while (this.pending.length > 0) {
        const step = this.pending[0]!
        const updates = this.layers.flatMap((layer) => {
          const produce = ({ assembly, ifft }: Producer) => {
            this.assertCurrent(backend, epoch)
            return {
              assembly,
              input: {
                frame: ifft.generateAtTime(backend, step.time, gains),
                config: layer.runtime
              }
            }
          }
          const full = produce(layer)
          return layer.filtered ? [full, produce(layer.filtered)] : [full]
        })
        const publication = this.layers.map((layer) => ({
          config: layer.config,
          choppiness: layer.runtime.choppiness,
          assembly: layer.assembly,
          geometryAssembly: layer.filtered?.assembly
        }))
        FFTOceanAssemblyStage.updateSurfaceLayers(backend, updates, () =>
          this.publish(backend, epoch, publication)
        )
        this.publishedLayers = publication
        this.publishedGains = gainKey
        this.timeValue = step.time
        this.frameValue = step.frame
        this.pending.shift()
      }
      this.disposeRetiredChildren()
      return undefined
    } finally {
      this.busy = false
    }
  }

  /** 整组历史提交时，同时换绑着色与几何使用的纹理。 */
  private publish(backend: RenderBackend, epoch: object, layers: readonly PublishedLayer[]): void {
    this.assertCurrent(backend, epoch)
    const parameters: Record<string, MaterialParameter> = {
      uShortWaveGainsInSpectrum: { type: 'int', value: Number(this.spectralShortWaves) }
    }
    layers.forEach((layer, index) => {
      const maps = layer.assembly.getResult(backend)
      for (const [name, texture] of [
        ['uDisplacementMap', maps.displacement],
        ['uGradientMap', maps.gradient],
        ['uDispDerivativeMap', maps.derivatives]
      ] as const)
        parameters[name + index] = {
          type: 'texture2D',
          value: createTextureSamplingBinding(texture)
        }
      parameters['uLayerSize' + index] = { type: 'float', value: layer.config.size }
      if (this.derivativeLayout === 'raw')
        parameters['uLayerChoppiness' + index] = { type: 'vec2', value: layer.choppiness }
      if (this.geometrySpacing !== undefined) {
        const geometry = layer.geometryAssembly?.getResult(backend) ?? maps
        parameters['uGeometryDisplacementMap' + index] = {
          type: 'texture2D',
          value: createTextureSamplingBinding(geometry.displacement)
        }
      }
    })
    if (this.derivativeLayout === 'raw') {
      parameters.uLayerResolution = {
        type: 'vec4',
        value: [
          layers[0]!.config.fftResolution,
          layers[1]!.config.fftResolution,
          layers[2]!.config.fftResolution,
          layers[3]!.config.fftResolution
        ]
      }
    }
    this.assertCurrent(backend, epoch)
    this.material.setParameters(parameters)
  }
  private readGain(name: string): number {
    const parameter = this.material.getParameter(name)
    const value = parameter?.value ?? 1
    if (typeof value !== 'number' || !finite(value) || value < 0)
      throw new RangeError('Ocean spectral gains must be nonnegative finite Float32 values')
    return value
  }
  private assertCurrent(backend: RenderBackend, epoch: object): void {
    this.assertUsable()
    if (!backend.ready || backend.resourceEpoch !== epoch) {
      throw new RenderTargetUnavailableError(this.name, 'backend epoch changed')
    }
  }
  private assertIdle(): void {
    this.assertUsable()
    if (this.busy) throw new RenderTargetUnavailableError(this.name, 'operation is running')
  }
  private layer(index: number): Layer {
    this.assertIdle()
    if (!Number.isInteger(index) || index < 0 || index >= this.layers.length) {
      throw new RangeError('Ocean layer index must be in [0,3]')
    }
    return this.layers[index]!
  }
  freezeAt(time: number): void {
    this.assertIdle()
    this.playback.freezeAt(time)
    this.baselineTime = time
    this.pending = []
  }
  resume(): void {
    this.assertIdle()
    this.playback.resumeFrom(this.timeValue, this.frameValue)
    this.pending = []
  }
  /** 下一次 execute 清空泡沫；冻结状态不额外推进时间，也不改变已有位移 RGB。 */
  resetFoamHistory(): void {
    this.assertIdle()
    this.resetRequested = true
  }

  private invalidateFrozen(): void {
    if (this.playback.state !== 'live') this.freezeAt(this.baselineTime)
  }
  setLayerChoppiness(index: number, choppiness: [number, number]): void {
    const layer = this.layer(index)
    layer.runtime = copyRuntime({ ...layer.runtime, choppiness })
    this.invalidateFrozen()
  }
  setLayerFoamParameter(index: number, key: FFTOceanFoamParameterKey, value: number): void {
    const layer = this.layer(index)
    if (!foamKeys.includes(key) || !finite(value)) throw new RangeError('Invalid foam parameter')
    layer.runtime = { ...layer.runtime, [key]: value }
    this.invalidateFrozen()
  }
  /** Stage all grids before changing any live layer. Keep time and per-layer runtime settings. */
  resizeLayers(spectra: readonly InitialSpectrumInput[]): void {
    this.assertIdle()
    if (spectra.length !== this.layers.length) throw new RangeError('Expected all four FFT layers')
    const scale = spectra[0]!.getH0().N / this.layers[0]!.config.fftResolution
    if (
      this.layers.some((layer, i) => spectra[i]!.getH0().N !== layer.config.fftResolution * scale)
    )
      throw new RangeError('All four FFT layers must resize by the same factor')
    const previousChildren = new Set(this.children)
    this.busy = true
    try {
      this.disposeRetiredChildren()
      const next = spectra.map((spectrum, index) => {
        const { config, runtime } = this.layers[index]!
        return this.createLayer({ ...config, fftResolution: spectrum.getH0().N }, spectrum, runtime)
      })
      for (const layer of this.layers) {
        this.retired.add(layer.ifft)
        this.retired.add(layer.assembly)
        if (layer.filtered) {
          this.retired.add(layer.filtered.ifft)
          this.retired.add(layer.filtered.assembly)
        }
      }
      this.layers = next
    } catch (error) {
      for (const child of this.children) if (!previousChildren.has(child)) this.retired.add(child)
      try {
        this.disposeRetiredChildren()
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'FFT resize cleanup failed')
      }
      throw error
    } finally {
      this.busy = false
    }
    this.pending = []
    this.invalidateFrozen()
  }

  rebuildLayerFromPreparedInput(index: number, prepared: SimulationLayerInput): void {
    const layer = this.layer(index),
      config = prepared.evolutionConfig
    if (
      config.size !== layer.config.size ||
      config.gravity !== layer.config.gravity ||
      config.loopSeconds !== layer.config.loopSeconds ||
      config.fftResolution !== layer.config.fftResolution
    ) {
      throw new RangeError('Structural change requires a new ocean simulation pass')
    }
    const runtime = copyRuntime(prepared.runtimeConfig)
    this.busy = true
    try {
      const filtered = this.getFilteredSpectrum(config, prepared.initialSpectrum)
      const previous = layer.filtered
      // Stage the new filtered IFFT before mutating the full producer. Keep the assembly
      // if filtering remains active, preserving its current slot and foam history.
      const next = filtered && this.createProducer(config, filtered, previous?.assembly)
      try {
        layer.ifft.rebuildFromInitialSpectrum(prepared.initialSpectrum)
        this.assertUsable()
      } catch (error) {
        if (next) {
          this.retired.add(next.ifft)
          if (next.assembly !== previous?.assembly) this.retired.add(next.assembly)
        }
        throw error
      }
      if (previous) {
        this.retired.add(previous.ifft)
        if (!next) this.retired.add(previous.assembly)
      }
      layer.filtered = next
      layer.runtime = runtime
    } finally {
      this.busy = false
    }
    this.invalidateFrozen()
  }
  protected disposeCPUData(): void {
    if (this.busy)
      throw new RenderTargetUnavailableError(this.name, 'cleanup deferred while running')
    this.publishedLayers = null
    this.pending = []
    for (const child of [...this.children].reverse()) this.disposeChild(child)
    this.layers.length = 0
    this.backend = null
    this.epoch = null
  }
}
