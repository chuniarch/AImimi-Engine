import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import { Resource } from '@/rendering/core/Resource'
import { RenderTargetUnavailableError } from '@/rendering/core/errors'
import type { Mat4Tuple } from '@/rendering/core/math/tuples'
import { Geometry } from '@/rendering/resources/Geometry'
import { Material } from '@/rendering/resources/Material'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import type { FFTOceanLayerRuntimeConfig } from '../fft/types/FFTOceanLayerRuntimeConfig'
import { readFFTOceanIFFTFrame, type FFTOceanIFFTFrame } from './FFTOceanIFFTStage'
import vertexSource from '@/shaders/water/fftOcean/compute/realtimeSpectrumBackend/vertex.vert?raw'
import assemblySource from '@/shaders/water/fftOcean/compute/assemblyBackend/fragment.frag?raw'
import resetSource from '@/shaders/water/fftOcean/compute/assemblyBackend/reset.frag?raw'

export interface FFTOceanAssemblyTextures {
  readonly displacement: RenderTexture
  readonly gradient: RenderTexture
  readonly derivatives: RenderTexture
}
type Slot = {
  textures: FFTOceanAssemblyTextures
  attachments: readonly RenderTexture[]
  target: RenderTarget
}
type History = { backend: RenderBackend; epoch: object; slot: Slot }
const label = 'ocean/assembly'
const identity: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const baseSampler = { minFilter: 'nearest', magFilter: 'nearest' } as const

/** One owner per ocean layer. Each successful assemble advances foam by one simulation step. */
export class FFTOceanAssemblyStage extends Resource {
  private readonly size: number
  protected readonly resourceType = 'FFTOceanAssemblyStage'
  private readonly children: Resource[] = []
  private readonly slots: readonly [Slot, Slot]
  private readonly geometry: Geometry
  private readonly assembleMaterial: Material
  private readonly resetMaterial: Material
  private readonly zero: DataTexture2D
  private history?: History
  private busy = false

  constructor(size: number, derivativeLayout: 'corrected' | 'raw' = 'corrected') {
    super()
    this.size = size

    if (!Number.isInteger(Math.log2(size)) || size < 2 || size > 512)
      throw new RangeError('Assembly resolution must be a power of two in [2,512]')
    this.slots = [this.createSlot(0), this.createSlot(1)]
    this.zero = this.own(
      new DataTexture2D({
        label: label + '/zero-history',
        storage: { format: 'rgba', type: 'uint8' },
        colorSpace: 'data',
        source: { width: 1, height: 1, data: new Uint8Array(4) }
      })
    )
    this.geometry = this.own(
      new Geometry({
        attributes: {
          position: new VertexAttribute({
            itemSize: 3,
            data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0])
          })
        }
      })
    )
    this.assembleMaterial = this.createMaterial('assemble', assemblySource)
    this.assembleMaterial.setParameter('uRawDerivatives', {
      type: 'int',
      value: derivativeLayout === 'raw' ? 1 : 0
    })
    this.resetMaterial = this.createMaterial('reset', resetSource)
  }
  private own<T extends Resource>(resource: T): T {
    this.children.push(resource)
    return resource
  }
  private createSlot(index: number): Slot {
    const create = (name: string) =>
      this.own(
        new RenderTexture({
          label: label + '/' + index + '/' + name,
          production: 'generated-from-base',
          descriptor: {
            dimension: '2d',
            width: this.size,
            height: this.size,
            mipLevelCount: 1 + Math.log2(this.size),
            storage: { format: 'rgba', type: 'float32' },
            colorSpace: 'data'
          },
          defaultSampler: {
            minFilter: 'linear-mipmap-linear',
            magFilter: 'linear',
            wrapS: 'repeat',
            wrapT: 'repeat'
          }
        })
      )
    const textures = Object.freeze({
      displacement: create('displacement'),
      gradient: create('gradient'),
      derivatives: create('derivatives')
    })
    const attachments = [textures.displacement, textures.gradient, textures.derivatives]
    const target = this.own(
      new RenderTarget(
        {
          colors: attachments.map((texture) => ({ kind: '2d', mipLevel: 0, texture }))
        },
        { label: label + '/' + index }
      )
    )
    return { textures, attachments, target }
  }
  private createMaterial(name: string, fragmentSource: string): Material {
    const shaderModule = this.own(
      new ShaderModule({
        name: label + '/' + name,
        language: 'glsl-es-100',
        vertexSource,
        fragmentSource
      })
    )
    return this.own(
      new Material({
        shaderModule,
        state: { depthTest: false, depthWrite: false, cullMode: 'none', dither: false }
      })
    )
  }
  private current(backend: RenderBackend): History | undefined {
    const h = this.history
    return h?.backend === backend && h.epoch === backend.resourceEpoch && backend.ready
      ? h
      : undefined
  }
  /** Borrow until the next assemble/reset/dispose or context loss. */
  getResult(backend: RenderBackend): FFTOceanAssemblyTextures {
    this.assertUsable()
    const h = this.current(backend)
    if (!h || this.busy) throw new RenderTargetUnavailableError(label, 'no current result')
    for (const texture of h.slot.attachments) texture.assertUsable()
    return h.slot.textures
  }
  assemble(
    backend: RenderBackend,
    frame: FFTOceanIFFTFrame,
    config: FFTOceanLayerRuntimeConfig
  ): FFTOceanAssemblyTextures {
    return this.write(
      backend,
      this.assembleMaterial,
      (previous) => {
        const inputs = readFFTOceanIFFTFrame(backend, frame)
        if (inputs[0].descriptor.width !== this.size)
          throw new RangeError('IFFT and Assembly resolutions differ')
        inputs.forEach((texture, i) => this.bind(this.assembleMaterial, 'uPacked' + i, texture))
        this.bind(
          this.assembleMaterial,
          'uPrevDisplacement',
          previous?.textures.displacement ?? this.zero
        )
        const { choppiness, foamDecayRate, foamAdd, foamBias, foamPower } = config
        const [x, z] = choppiness
        if (
          ![x, z, foamDecayRate, foamAdd, foamBias, foamPower].every((v) =>
            Number.isFinite(Math.fround(v))
          )
        )
          throw new RangeError('Assembly uniforms must be finite Float32 values')
        this.assembleMaterial.setParameter('uChoppiness', { type: 'vec2', value: [x, z] })
        for (const [name, value] of Object.entries({
          uFoamDecayRate: foamDecayRate,
          uFoamAdd: foamAdd,
          uFoamBias: foamBias,
          uFoamPower: foamPower
        }))
          this.assembleMaterial.setParameter(name, { type: 'float', value })
      },
      frame
    )
  }
  /** Each layer writes its other slot once. Keep the old slots current if a later
   * layer or the material handoff fails, so retry advances every history once. */
  static updateSurfaceLayers(
    backend: RenderBackend,
    updates: readonly {
      assembly: FFTOceanAssemblyStage
      input?: { frame: FFTOceanIFFTFrame; config: FFTOceanLayerRuntimeConfig }
    }[],
    bindSurface: () => void
  ): void {
    const previous = new Map<FFTOceanAssemblyStage, History | undefined>()
    for (const { assembly } of updates) {
      assembly.assertIdle()
      if (previous.has(assembly)) throw new Error('duplicate assembly layer')
      previous.set(assembly, assembly.history)
    }
    try {
      for (const { assembly, input } of updates) {
        if (input) assembly.assemble(backend, input.frame, input.config)
        else assembly.resetFoamHistory(backend)
      }
      bindSurface()
    } catch (error) {
      for (const [assembly, history] of previous) assembly.history = history
      throw error
    }
  }

  /** Publish the same spatial fields with zero foam, including their regenerated mip chains. */
  resetFoamHistory(backend: RenderBackend): void {
    this.assertIdle()
    if (!this.current(backend)) return
    this.write(backend, this.resetMaterial, (previous) => {
      const { displacement, gradient, derivatives } = previous!.textures
      this.bind(this.resetMaterial, 'uDisplacement', displacement)
      this.bind(this.resetMaterial, 'uGradient', gradient)
      this.bind(this.resetMaterial, 'uDerivatives', derivatives)
    })
  }
  private bind(material: Material, name: string, texture: RenderTexture | DataTexture2D): void {
    material.setParameter(name, {
      type: 'texture2D',
      value: createTextureSamplingBinding(texture, baseSampler)
    })
  }
  private assertIdle(): void {
    this.assertUsable()
    if (this.busy) throw new RenderTargetUnavailableError(label, 'production is running')
  }
  private write(
    backend: RenderBackend,
    material: Material,
    prepare: (previous?: Slot) => void,
    frame?: FFTOceanIFFTFrame
  ): FFTOceanAssemblyTextures {
    this.assertIdle()
    this.busy = true
    try {
      const epoch = backend.resourceEpoch
      if (!epoch) throw new RenderTargetUnavailableError(label, 'device unavailable')
      const validate = () => {
        this.assertUsable()
        if (!backend.ready || backend.resourceEpoch !== epoch)
          throw new RenderTargetUnavailableError(label, 'device epoch changed')
        if (frame) readFFTOceanIFFTFrame(backend, frame)
      }
      validate()
      const previous = this.current(backend)?.slot
      const next = previous === this.slots[0] ? this.slots[1] : this.slots[0]
      prepare(previous)
      backend.withRenderSurface({ surface: { kind: 'render-target', target: next.target } }, () => {
        validate()
        backend.draw({
          item: { geometry: this.geometry, material, worldMatrix: identity, castShadow: false },
          view: {
            viewMatrix: identity,
            projectionMatrix: identity,
            cameraWorldPosition: [0, 0, 0]
          },
          errorLabel: label
        })
      })
      // History is committed only after the draw, scope exit and all three mip chains succeed.
      for (const texture of next.attachments) {
        validate()
        backend.generateMipmaps(texture)
      }
      validate()
      for (const texture of next.attachments) texture.assertUsable()
      this.history = { backend, epoch, slot: next }
      return next.textures
    } finally {
      this.busy = false
    }
  }
  protected disposeCPUData(): void {
    if (this.busy) throw new RenderTargetUnavailableError(label, 'cleanup deferred while producing')
    this.history = undefined
    while (this.children.length) {
      if (!this.children[this.children.length - 1]!.tryDispose())
        throw new RenderTargetUnavailableError(label, 'child cleanup pending')
      this.children.pop()
    }
  }
}
