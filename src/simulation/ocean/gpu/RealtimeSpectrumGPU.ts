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
import { ComplexBuffer } from '../fft/ComplexBuffer'
import type { InitialSpectrum } from '../fft/InitialSpectrum'
import type { FFTSpectrumEvolutionConfig } from '../fft/types/FFTSpectrumEvolutionConfig'
import { planStockhamIFFT2D } from './planStockhamIFFT2D'
import {
  invalidateGPUComplexTextures,
  produceGPUComplexTextures,
  type GPUComplexTexture
} from './GPUComplexTexture'
import vertexSource from '@/shaders/water/fftOcean/compute/realtimeSpectrumBackend/vertex.vert?raw'
import phaseRotation from '@/shaders/water/fftOcean/compute/phaseRotation.glsl?raw'
import fragmentTemplate from '@/shaders/water/fftOcean/compute/realtimeSpectrumBackend/fragment.frag?raw'

const fragmentSource = fragmentTemplate.replace('// INCLUDE phaseRotation.glsl', phaseRotation)

export type InitialSpectrumInput = Pick<InitialSpectrum, 'getH0' | 'getH0Conj'>

/** 可解析几何与着色使用同相位、不同幅度窗；不改变谱的随机相位。 */
export interface OceanSpectrumGains {
  readonly geometry: number
  readonly normal: number
}

export type PackedSpectrumTextures = readonly [
  GPUComplexTexture,
  GPUComplexTexture,
  GPUComplexTexture,
  GPUComplexTexture
]
const IDENTITY: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const SAMPLER = {
  minFilter: 'nearest',
  magFilter: 'nearest',
  wrapS: 'clamp-to-edge',
  wrapT: 'clamp-to-edge'
} as const

/** 复制并验证两份初始输入；构造/rebuild 不分配 GPU 或借用可变数组。 */
function snapshot(
  initial: InitialSpectrumInput,
  size: number
): readonly [Float32Array, Float32Array] {
  const buffers = [initial.getH0(), initial.getH0Conj()]
  const copy = (buffer: ComplexBuffer | undefined) => {
    if (
      !(buffer instanceof ComplexBuffer) ||
      buffer.N !== size ||
      buffer.real.length !== size * size ||
      buffer.imag.length !== size * size
    )
      throw new RangeError('initial spectrum dimensions mismatch')
    const data = new Float32Array(size * size * 4)
    for (let i = 0; i < size * size; i++) {
      const real = buffer.real[i]!,
        imag = buffer.imag[i]!
      if (!Number.isFinite(real) || !Number.isFinite(imag))
        throw new RangeError('initial spectrum must be finite')
      data[4 * i] = real
      data[4 * i + 1] = imag
    }
    return data
  }
  return [copy(buffers[0]), copy(buffers[1])]
}

/** 单层频谱生产者：私有资源、一次四 MRT draw、成功后整批发布。 */
export class RealtimeSpectrumGPU extends Resource {
  protected readonly resourceType = 'RealtimeSpectrumGPU'
  private readonly config: FFTSpectrumEvolutionConfig
  private data: readonly [Float32Array, Float32Array]
  private readonly sources: DataTexture2D[] = []
  private readonly retired: DataTexture2D[] = []
  private readonly outputs: RenderTexture[] = []
  private target?: RenderTarget
  private geometry?: Geometry
  private shader?: ShaderModule
  private material?: Material
  private running = false

  constructor(config: FFTSpectrumEvolutionConfig, initialSpectrum: InitialSpectrumInput) {
    super()
    const { size, fftResolution, gravity } = config
    if (!Number.isInteger(fftResolution) || fftResolution < 2 || fftResolution > 512)
      throw new RangeError('fftResolution must be a power of two in [2,512]')
    planStockhamIFFT2D(fftResolution)
    for (const value of [size, gravity])
      if (
        !Number.isFinite(value) ||
        !Number.isFinite(Math.fround(value)) ||
        Math.fround(value) <= 0
      )
        throw new RangeError('size and gravity must be positive finite Float32 values')
    const loopSeconds = config.loopSeconds
    if (
      loopSeconds !== undefined &&
      (!Number.isFinite(Math.fround(loopSeconds)) || Math.fround(loopSeconds) <= 0)
    )
      throw new RangeError('loopSeconds must be a positive finite Float32 value')
    this.config = Object.freeze({ size, fftResolution, gravity, loopSeconds })
    this.data = snapshot(initialSpectrum, fftResolution)
    // Resource closes the owner before listeners; revoke before any external listener
    // can read outputs or fail and postpone disposeCPUData. Running production already
    // retired old receipts and assertUsable prevents its incomplete batch publishing.
    this.onDispose(() => invalidateGPUComplexTextures(this.outputs))
  }

  private release(child: Resource): void {
    if (!child.tryDispose())
      throw new CleanupFailureError('ocean/spectrum', [
        { phase: 'owner-child', label: 'ocean/spectrum', cause: new Error('child cleanup pending') }
      ])
  }

  private prepare(): void {
    while (this.retired.length) {
      this.release(this.retired[0]!)
      this.retired.shift()
    }
    const N = this.config.fftResolution
    while (this.sources.length < 2) {
      const i = this.sources.length
      this.sources.push(
        new DataTexture2D({
          label: 'ocean/spectrum/h0-' + i,
          storage: { format: 'rgba', type: 'float32' },
          colorSpace: 'data',
          sampler: SAMPLER,
          source: { width: N, height: N, data: this.data[i]! }
        })
      )
    }
    while (this.outputs.length < 4)
      this.outputs.push(
        new RenderTexture({
          label: 'ocean/spectrum/packed-' + this.outputs.length,
          production: 'manual',
          defaultSampler: SAMPLER,
          descriptor: {
            dimension: '2d',
            width: N,
            height: N,
            mipLevelCount: 1,
            storage: { format: 'rgba', type: 'float32' },
            colorSpace: 'data'
          }
        })
      )
    this.target ??= new RenderTarget(
      { colors: this.outputs.map((texture) => ({ kind: '2d', mipLevel: 0, texture })) },
      { label: 'ocean/spectrum/MRT' }
    )
    this.geometry ??= new Geometry({
      attributes: {
        position: new VertexAttribute({
          data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]),
          itemSize: 3
        })
      }
    })
    this.shader ??= new ShaderModule({
      name: 'ocean/spectrum',
      language: 'glsl-es-100',
      vertexSource,
      fragmentSource
    })
    this.material ??= new Material({
      shaderModule: this.shader,
      state: { depthTest: false, depthWrite: false, cullMode: 'none', dither: false }
    })
  }

  generateAtTime(
    backend: RenderBackend,
    time: number,
    gains?: OceanSpectrumGains
  ): PackedSpectrumTextures {
    this.assertUsable()
    if (this.running)
      throw new RenderTargetUnavailableError('ocean/spectrum', 'production is running')
    this.running = true
    try {
      invalidateGPUComplexTextures(this.outputs)
      if (!Number.isFinite(time) || !Number.isFinite(Math.fround(time)))
        throw new RangeError('time must be finite Float32')
      const gainValues: [number, number] = [gains?.geometry ?? 1, gains?.normal ?? 1]
      if (
        gainValues.some(
          (value) => !Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || value < 0
        )
      )
        throw new RangeError('Ocean spectral gains must be nonnegative finite Float32 values')
      const epoch = backend.resourceEpoch
      const current = () => {
        this.assertUsable()
        if (!backend.ready || epoch === null || backend.resourceEpoch !== epoch)
          throw new RenderTargetUnavailableError('ocean/spectrum', 'backend epoch unavailable')
      }
      current()
      this.prepare()
      current()
      const material = this.material!
      material.setParameter('uShortWaveSpectrumGains', { type: 'vec2', value: gainValues })
      material.setParameter('uH0', {
        type: 'texture2D',
        value: createTextureSamplingBinding(this.sources[0]!)
      })
      material.setParameter('uH0Conj', {
        type: 'texture2D',
        value: createTextureSamplingBinding(this.sources[1]!)
      })
      for (const [name, value] of Object.entries({
        uN: this.config.fftResolution,
        uHalfN: this.config.fftResolution / 2,
        uL: this.config.size,
        uGravity: this.config.gravity,
        uLoopSeconds: this.config.loopSeconds ?? 0,
        uTime: time
      }))
        material.setParameter(name, { type: 'float', value })
      const result = produceGPUComplexTextures(backend, this.outputs, () => {
        backend.withRenderSurface(
          { surface: { kind: 'render-target', target: this.target! } },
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
              errorLabel: 'ocean/spectrum'
            })
            current()
          }
        )
        current()
      })
      return Object.freeze([result[0]!, result[1]!, result[2]!, result[3]!] as const)
    } finally {
      this.running = false
    }
  }

  /** 原子替换 CPU 快照；旧 source 最迟在下次 generate 或 dispose 时释放。 */
  rebuildFromInitialSpectrum(initialSpectrum: InitialSpectrumInput): void {
    this.assertUsable()
    if (this.running)
      throw new RenderTargetUnavailableError('ocean/spectrum', 'production is running')
    const next = snapshot(initialSpectrum, this.config.fftResolution)
    invalidateGPUComplexTextures(this.outputs)
    this.retired.push(...this.sources.splice(0))
    this.data = next
  }

  protected disposeCPUData(): void {
    if (this.running)
      throw new RenderTargetUnavailableError('ocean/spectrum', 'cleanup deferred while running')
    invalidateGPUComplexTextures(this.outputs)
    for (const child of [
      this.target,
      this.material,
      this.geometry,
      this.shader,
      ...this.sources,
      ...this.retired,
      ...this.outputs
    ])
      if (child) this.release(child)
    this.data = [new Float32Array(0), new Float32Array(0)]
  }
}
