import { Resource } from '@/rendering/core/Resource'
import { CleanupFailureError, RenderTargetUnavailableError } from '@/rendering/core/errors'
import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import type { Mat4Tuple } from '@/rendering/core/math/tuples'
import { Geometry } from '@/rendering/resources/Geometry'
import { Material } from '@/rendering/resources/Material'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import type { RenderTexture } from '@/rendering/resources/RenderTexture'
import type { TextureWriteView } from '@/rendering/resources/TextureWriteView'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'

const IDENTITY: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** 环境烘焙单输出 pass 共用的绘制、发布和释放流程。 */
export abstract class EnvironmentTextureBake extends Resource {
  protected readonly texture: RenderTexture
  protected readonly target: RenderTarget
  private readonly geometry: Geometry
  private readonly shader: ShaderModule
  protected readonly material: Material
  private running = false
  private completed: { backend: RenderBackend; epoch: object } | null = null

  protected constructor(
    initialView: TextureWriteView,
    vertexSource: string,
    fragmentSource: string
  ) {
    super()
    this.texture = initialView.texture
    const { label } = this.texture
    this.target = new RenderTarget({ colors: [initialView] }, { label })
    this.geometry = new Geometry({
      attributes: {
        position: new VertexAttribute({
          data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]),
          itemSize: 3
        })
      }
    })
    this.shader = new ShaderModule({
      name: label,
      language: 'glsl-es-100',
      vertexSource,
      fragmentSource
    })
    this.material = new Material({
      shaderModule: this.shader,
      state: { depthTest: false, depthWrite: false, cullMode: 'none', dither: false }
    })
  }

  protected drawSurface(
    backend: RenderBackend,
    assertCurrent: () => void,
    errorLabel: string
  ): void {
    backend.withRenderSurface({ surface: { kind: 'render-target', target: this.target } }, () => {
      assertCurrent()
      backend.draw({
        item: {
          geometry: this.geometry,
          material: this.material,
          worldMatrix: IDENTITY,
          castShadow: false
        },
        view: {
          viewMatrix: IDENTITY,
          projectionMatrix: IDENTITY,
          cameraWorldPosition: [0, 0, 0]
        },
        errorLabel
      })
    })
  }

  protected abstract bake(backend: RenderBackend, assertCurrent: () => void): void

  execute(backend: RenderBackend, signal?: AbortSignal): void {
    this.assertUsable()
    signal?.throwIfAborted()
    if (this.running) throw new RenderTargetUnavailableError(this.resourceType, 'bake is running')
    const epoch = backend.resourceEpoch
    if (!backend.ready || epoch === null) {
      throw new RenderTargetUnavailableError(this.resourceType, 'backend is not ready')
    }
    const assertCurrent = () => {
      this.assertUsable()
      signal?.throwIfAborted()
      if (!backend.ready || backend.resourceEpoch !== epoch) {
        throw new RenderTargetUnavailableError(
          this.resourceType,
          'backend epoch changed during bake'
        )
      }
    }

    this.completed = null
    this.running = true
    try {
      this.bake(backend, assertCurrent)
      assertCurrent()
      this.completed = { backend, epoch }
    } finally {
      this.running = false
    }
  }

  /** 返回当前设备代次可用的借用纹理，释放仍由 owner 负责。 */
  getResult(backend: RenderBackend): RenderTexture {
    this.assertUsable()
    const completed = this.completed
    if (
      completed?.backend !== backend ||
      !backend.ready ||
      completed.epoch !== backend.resourceEpoch
    ) {
      throw new RenderTargetUnavailableError(
        this.resourceType,
        'environment texture is not current'
      )
    }
    this.texture.assertUsable()
    return this.texture
  }

  protected override disposeCPUData(): void {
    this.completed = null
    if (this.running) throw new RenderTargetUnavailableError(this.resourceType, 'bake is running')
    for (const [label, child] of [
      ['target', this.target],
      ['material', this.material],
      ['geometry', this.geometry],
      ['shader', this.shader],
      ['texture', this.texture]
    ] as const) {
      if (!child.tryDispose()) {
        throw new CleanupFailureError(this.resourceType, [
          { phase: 'owner-child', label, cause: new Error('child cleanup is pending') }
        ])
      }
    }
  }
}
