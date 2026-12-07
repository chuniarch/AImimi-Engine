import { Resource } from '@/rendering/core/Resource'
import { CleanupFailureError, RenderTargetUnavailableError } from '@/rendering/core/errors'
import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import type { Mat4Tuple } from '@/rendering/core/math/tuples'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { Material } from '@/rendering/resources/Material'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import { planStockhamIFFT2D } from './planStockhamIFFT2D'
import { readGPUComplexTexture, type GPUComplexTexture } from './GPUComplexTexture'
import vertexSource from '@/shaders/water/fftOcean/compute/stockhamIFFT/vertex.vert?raw'
import phaseRotation from '@/shaders/water/fftOcean/compute/phaseRotation.glsl?raw'
import fragmentTemplate from '@/shaders/water/fftOcean/compute/stockhamIFFT/fragment.frag?raw'

const fragmentSource = fragmentTemplate.replace('// INCLUDE phaseRotation.glsl', phaseRotation)

export interface StockhamIFFT2DOptions {
  readonly size: number
  readonly label?: string
}
const IDENTITY: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const SAMPLER = {
  minFilter: 'nearest',
  magFilter: 'nearest',
  wrapS: 'clamp-to-edge',
  wrapT: 'clamp-to-edge'
} as const
type Slot = 'ping' | 'pong' | 'output'

/** 单复数信号的同步 GPU IFFT；结果借用至下一次执行或设备代次变化。 */
export class StockhamIFFT2D extends Resource {
  protected readonly resourceType = 'StockhamIFFT2D'
  public readonly size: number
  public readonly label: string
  private readonly stages: ReturnType<typeof planStockhamIFFT2D>
  private readonly textures: Partial<Record<Slot, RenderTexture>> = {}
  private readonly targets: Partial<Record<Slot, RenderTarget>> = {}
  private geometry?: Geometry
  private shader?: ShaderModule
  private material?: Material
  private running = false
  private completed: { backend: RenderBackend; epoch: object } | null = null

  constructor(options: StockhamIFFT2DOptions) {
    super()
    if (!options || typeof options !== 'object' || Array.isArray(options))
      throw new TypeError('options must be an object')
    if (Reflect.ownKeys(options).some((k) => k !== 'size' && k !== 'label'))
      throw new TypeError('unknown options field')
    const { size, label } = options
    if (!Number.isInteger(size) || size < 2 || size > 512)
      throw new RangeError('size must be a power of two in [2,512]')
    if (label !== undefined && (typeof label !== 'string' || !label.trim()))
      throw new TypeError('label must be nonblank')
    this.stages = planStockhamIFFT2D(size)
    this.size = size
    this.label = label ?? 'ocean/ifft2d'
  }
  private prepare(): void {
    for (const slot of ['ping', 'pong', 'output'] as const) {
      this.textures[slot] ??= new RenderTexture({
        label: this.label + '/' + slot,
        production: 'manual',
        defaultSampler: SAMPLER,
        descriptor: {
          dimension: '2d',
          width: this.size,
          height: this.size,
          mipLevelCount: 1,
          storage: { format: 'rgba', type: 'float32' },
          colorSpace: 'data'
        }
      })
      this.textures[slot].assertUsable()
      this.targets[slot] ??= new RenderTarget(
        { colors: [{ kind: '2d', mipLevel: 0, texture: this.textures[slot] }] },
        { label: this.label + '/' + slot }
      )
    }
    this.geometry ??= new Geometry({
      attributes: {
        position: new VertexAttribute({
          data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]),
          itemSize: 3
        })
      }
    })
    this.shader ??= new ShaderModule({
      name: this.label,
      language: 'glsl-es-100',
      vertexSource,
      fragmentSource
    })
    this.material ??= new Material({
      shaderModule: this.shader,
      state: { depthTest: false, depthWrite: false, cullMode: 'none', dither: false }
    })
  }
  execute(backend: RenderBackend, input: DataTexture2D | GPUComplexTexture): void {
    this.assertUsable()
    if (this.running) throw new RenderTargetUnavailableError(this.label, 'execute is running')
    this.running = true
    this.completed = null
    try {
      const texture = input instanceof DataTexture2D ? input : readGPUComplexTexture(backend, input)
      texture.assertUsable()
      const d = texture.descriptor
      for (const [field, actual, expected] of [
        ['dimension', d.dimension, '2d'],
        ['width', d.width, this.size],
        ['height', d.height, this.size],
        ['storage.format', d.storage.format, 'rgba'],
        ['storage.type', d.storage.type, 'float32'],
        ['colorSpace', d.colorSpace, 'data'],
        ['mipLevelCount', d.mipLevelCount, 1]
      ] as const) {
        if (actual !== expected) throw new RangeError('input ' + field + ' mismatch')
      }
      for (const k of Object.keys(SAMPLER) as (keyof typeof SAMPLER)[])
        if (texture.defaultSampler[k] !== SAMPLER[k])
          throw new RangeError('input defaultSampler.' + k)
      if (input instanceof DataTexture2D) {
        if (input.mipmapPolicy !== 'none') throw new RangeError('input mipmapPolicy mismatch')
        for (const value of input.copySource().data)
          if (!Number.isFinite(value)) throw new RangeError('input RGBA must be finite')
      }
      const epoch = backend.resourceEpoch
      const current = () => {
        this.assertUsable()
        texture.assertUsable()
        if (!(input instanceof DataTexture2D)) readGPUComplexTexture(backend, input)
        if (!backend.ready || epoch === null || backend.resourceEpoch !== epoch)
          throw new RenderTargetUnavailableError(this.label, 'backend epoch unavailable')
      }
      current()
      if (Object.values(this.textures).some((owned) => owned === texture))
        throw new RenderTargetUnavailableError(this.label, 'input aliases IFFT-owned storage')
      this.prepare()
      for (const [index, stage] of this.stages.entries()) {
        current()
        const read = stage.read === 'input' ? texture : this.textures[stage.read]!
        const material = this.material!
        material.setParameter('uInputTexture', {
          type: 'texture2D',
          value: createTextureSamplingBinding(read)
        })
        material.setParameter('uTransformSize', { type: 'int', value: this.size })
        material.setParameter('uSubtransformSize', { type: 'int', value: stage.subtransformSize })
        material.setParameter('uDirection', {
          type: 'int',
          value: stage.direction === 'horizontal' ? 0 : 1
        })
        backend.withRenderSurface(
          { surface: { kind: 'render-target', target: this.targets[stage.write]! } },
          () => {
            current()
            backend.draw({
              item: {
                geometry: this.geometry!,
                material,
                worldMatrix: IDENTITY,
                castShadow: false
              },
              view: {
                viewMatrix: IDENTITY,
                projectionMatrix: IDENTITY,
                cameraWorldPosition: [0, 0, 0]
              },
              errorLabel:
                this.label + '/' + index + '/' + stage.direction + '/' + stage.subtransformSize
            })
          }
        )
        current()
      }
      current()
      this.completed = { backend, epoch: epoch! }
    } finally {
      this.running = false
    }
  }
  getResult(backend: RenderBackend): RenderTexture {
    this.assertUsable()
    if (
      this.running ||
      this.completed?.backend !== backend ||
      !backend.ready ||
      backend.resourceEpoch === null ||
      this.completed.epoch !== backend.resourceEpoch ||
      !this.textures.output ||
      this.textures.output.disposed
    )
      throw new RenderTargetUnavailableError(this.label, 'result is not current')
    return this.textures.output
  }
  protected disposeCPUData(): void {
    this.completed = null
    if (this.running)
      throw new RenderTargetUnavailableError(this.label, 'cleanup deferred while running')
    for (const child of [
      ...Object.values(this.targets),
      this.material,
      this.geometry,
      this.shader,
      ...Object.values(this.textures)
    ]) {
      if (child && !child.tryDispose())
        throw new CleanupFailureError(this.label, [
          { phase: 'owner-child', label: this.label, cause: new Error('child cleanup pending') }
        ])
    }
  }
}
