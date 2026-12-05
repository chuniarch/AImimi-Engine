import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import { Resource } from '@/rendering/core/Resource'
import { RenderTargetUnavailableError } from '@/rendering/core/errors'
import {
  EnvironmentBakePipeline,
  type EnvironmentBakeLease,
  type EnvironmentBakePipelineOptions
} from '@/rendering/environment/EnvironmentBakePipeline'
import type { RenderPass } from '@/rendering/passes/RenderPass'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import { CubeTexture } from '@/rendering/resources/CubeTexture'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { Material } from '@/rendering/resources/Material'
import { ParameterBlock } from '@/rendering/resources/ParameterBlock'
import { Geometry } from '@/rendering/resources/Geometry'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { Mesh } from '@/rendering/scene/Mesh'
import {
  OCEAN_WEATHER_PRESETS,
  type OceanWeatherId,
  type OceanWeatherPreset
} from '../_config/oceanWeatherPresets'
import { createOceanSkyFaces } from '../oceanSky'
import { createOceanEnvironmentBlock, oceanEnvironmentBindings } from './OceanEnvironmentBlock'
import skyVertex from '@/shaders/environment/preview/sky.vert?raw'
import skyFragment from '@/shaders/water/fftOcean/sky.frag?raw'

export interface OceanEnvironmentOptions extends EnvironmentBakePipelineOptions {
  readonly weather?: OceanWeatherId
}
interface Attempt {
  backend: RenderBackend
  epoch: object
  revision: number
  abort: AbortController
}

/**
 * 海面环境生产者与帧发布 Pass。拥有天空 Mesh 的资源、共享参数块及烘焙管线。
 * Scene 只添加 sky 节点，Material 只借用 block；Pipeline 负责本 Pass 的退出。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][ocean-environment-lease-publication]
 * 异步完成只保存候选租约，execute 才整组发布并归还旧租约。
 * 烘焙失败保持旧组；设备代次失效先切到 CPU 天空和初始 LUT，再重烘焙。
 * 清理失败独立于发布，可重试；退出时取消请求，等待 whenIdle 后再重试 dispose。
 */
export class OceanEnvironment extends Resource implements RenderPass {
  public readonly name = 'OceanEnvironment'
  protected readonly resourceType = 'OceanEnvironment'
  public readonly block: ParameterBlock
  public readonly sky: Mesh
  private readonly pipeline: EnvironmentBakePipeline
  private readonly lut: DataTexture2D
  private readonly children: Resource[] = []
  private readonly sources = new Map<OceanWeatherId, CubeTexture>()
  private readonly faceSize: number
  private weatherValue: OceanWeatherId
  private revision = 0
  private attempt: Attempt | null = null
  private readonly jobs = new Set<Promise<void>>()
  private busy = false
  private leaseBackend: RenderBackend | null = null
  private candidateBackend: RenderBackend | null = null
  private lease: EnvironmentBakeLease | null = null
  private candidate: EnvironmentBakeLease | null = null
  private bakeError: unknown = null
  private cleanupError: unknown = null

  constructor(options: OceanEnvironmentOptions = {}) {
    super()
    this.faceSize = options.skyboxFaceSize ?? 256
    this.weatherValue = options.weather ?? 'daylight'
    try {
      const source = this.source(this.weatherValue)
      this.lut = this.own(
        new DataTexture2D({
          label: 'ocean/environment/initial-lut',
          storage: { format: 'rgba', type: 'float32' },
          colorSpace: 'data',
          source: { width: 1, height: 1, data: new Float32Array([1, 0, 0, 1]) }
        })
      )
      this.block = this.own(createOceanEnvironmentBlock(this.fallback()))
      const shader = this.own(
        new ShaderModule({
          name: 'ocean/sky',
          language: 'glsl-es-100',
          vertexSource: skyVertex,
          fragmentSource: skyFragment,
          builtInUniforms: { viewMatrix: 'uView', projectionMatrix: 'uProjection' }
        })
      )
      const geometry = this.own(
        new Geometry({
          attributes: {
            position: new VertexAttribute({
              itemSize: 3,
              data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0])
            })
          }
        })
      )
      const material = this.own(
        new Material({
          shaderModule: shader,
          blocks: [this.block],
          queue: 'background',
          state: { depthTest: false, depthWrite: false, cullMode: 'none', dither: false }
        })
      )
      this.sky = new Mesh(geometry, material)
      this.sky.name = 'Ocean sky'
      this.pipeline = this.own(
        new EnvironmentBakePipeline({
          skyboxFaceSize: source.descriptor.width,
          prefilter: {
            faceSize: this.faceSize,
            fireflyClamp: 40,
            sourceMipmaps: false,
            ...options.prefilter
          },
          brdfLut: options.brdfLut
        })
      )
    } catch (error) {
      try {
        this.dispose()
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'ocean environment construction failed')
      }
      throw error
    }
  }
  private own<T extends Resource>(resource: T): T {
    this.children.push(resource)
    return resource
  }
  private source(weather: OceanWeatherId): CubeTexture {
    if (!Object.prototype.hasOwnProperty.call(OCEAN_WEATHER_PRESETS, weather))
      throw new RangeError('Unknown ocean weather')
    let source = this.sources.get(weather)
    if (!source) {
      source = this.own(
        new CubeTexture({
          label: 'ocean/sky/' + weather,
          storage: { format: 'rgba', type: 'float32' },
          colorSpace: 'linear',
          sampler: { minFilter: 'linear', magFilter: 'linear' },
          source: {
            kind: 'data',
            faces: createOceanSkyFaces(this.faceSize, OCEAN_WEATHER_PRESETS[weather].sky)
          }
        })
      )
      this.sources.set(weather, source)
    }
    return source
  }
  private bakeInput(weather: OceanWeatherId) {
    const preset: OceanWeatherPreset = OCEAN_WEATHER_PRESETS[weather]
    return preset.source ?? this.source(weather)
  }
  private fallback() {
    const source = this.source(this.weatherValue)
    return {
      skybox: source,
      prefilteredEnvironment: source,
      brdfLUT: this.lut,
      maxReflectionLod: 0
    }
  }
  get weather(): OceanWeatherId {
    this.assertUsable()
    return this.weatherValue
  }
  get lastBakeError(): unknown {
    return this.bakeError
  }
  get lastCleanupError(): unknown {
    return this.cleanupError
  }
  get ready(): boolean {
    return !this.disposed && this.lease?.getResult() != null
  }
  /** 天气只更换环境；太阳节点/水体外观由后续 Scene controller 同步管理。 */
  setWeather(weather: OceanWeatherId): void {
    this.assertIdle()
    this.source(weather)
    if (weather === this.weatherValue) return
    this.weatherValue = weather
    this.retry()
  }
  retry(): void {
    this.assertIdle()
    this.revision++
    this.attempt?.abort.abort()
    this.candidate?.release()
    this.candidate = null
    this.bakeError = null
  }
  setDisplay(exposure: number, toneMapping: 1 | 2): void {
    this.assertIdle()
    if (
      !Number.isFinite(exposure) ||
      !Number.isFinite(Math.fround(exposure)) ||
      exposure < 0 ||
      (toneMapping !== 1 && toneMapping !== 2)
    )
      throw new RangeError('Invalid ocean display parameters')
    this.block.setMany({
      uDisplayExposure: { type: 'float', value: exposure },
      uDisplayToneMapping: { type: 'int', value: toneMapping }
    })
  }
  private assertIdle(): void {
    this.assertUsable()
    if (this.busy) throw new RenderTargetUnavailableError(this.name, 'operation running')
  }
  execute(context: RenderPassContext): undefined {
    this.assertIdle()
    const backend = context.backend,
      epoch = backend.resourceEpoch
    if (!backend.ready || !epoch)
      throw new RenderTargetUnavailableError(this.name, 'backend not ready')
    this.busy = true
    try {
      if (this.lease && (this.leaseBackend !== backend || !this.lease.getResult())) {
        this.block.setMany(oceanEnvironmentBindings(this.fallback()))
        this.lease.release()
        this.lease = null
      }
      if (this.candidate) {
        const next = this.candidateBackend === backend ? this.candidate.getResult() : null
        if (next) {
          // setter 校验失败时仍保留两份租约，下一次 execute 可安全重试。
          this.block.setMany(oceanEnvironmentBindings(next))
          this.lease?.release()
          this.lease = this.candidate
          this.leaseBackend = backend
        } else this.candidate.release()
        this.candidate = null
      }
      const previous = this.attempt
      if (
        previous?.backend !== backend ||
        previous.epoch !== epoch ||
        previous.revision !== this.revision
      ) {
        previous?.abort.abort()
        const attempt: Attempt = {
          backend,
          epoch,
          revision: this.revision,
          abort: new AbortController()
        }
        this.attempt = attempt
        this.bakeError = null
        const job = this.pipeline
          .bake(backend, this.bakeInput(this.weatherValue), attempt.abort.signal)
          .then(() => {
            if (this.disposed || this.attempt !== attempt || this.revision !== attempt.revision)
              return
            this.candidate?.release()
            this.candidate = this.pipeline.acquireResult(backend)
            this.candidateBackend = backend
          })
          .catch((error) => {
            if (!this.disposed && this.attempt === attempt && this.revision === attempt.revision)
              this.bakeError = error
          })
          .finally(() => this.jobs.delete(job))
        this.jobs.add(job)
      }
      try {
        this.pipeline.collectRetired()
        this.cleanupError = null
      } catch (error) {
        this.cleanupError = error
      }
      return undefined
    } finally {
      this.busy = false
    }
  }
  /** 仅等待已安排任务结束；失败保存在 lastBakeError，不在动画循环制造未处理 rejection。 */
  async whenIdle(): Promise<void> {
    while (this.jobs.size > 0) await Promise.all([...this.jobs])
  }
  protected override disposeCPUData(): void {
    this.attempt?.abort.abort()
    if (this.busy) throw new RenderTargetUnavailableError(this.name, 'operation running')
    this.candidate?.release()
    this.candidate = null
    this.lease?.release()
    this.lease = null
    if (this.jobs.size > 0)
      throw new RenderTargetUnavailableError(this.name, 'bake cancellation pending')
    while (this.children.length > 0) {
      if (!this.children[this.children.length - 1]!.tryDispose())
        throw new RenderTargetUnavailableError(this.name, 'child cleanup pending')
      this.children.pop()
    }
    this.sources.clear()
  }
}
