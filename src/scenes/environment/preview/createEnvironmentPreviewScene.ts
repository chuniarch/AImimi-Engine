import { SphereGeometry } from 'three'
import type { SceneSetup } from '@/engine/SceneSetup'
import { ResourceDisposedError } from '@/rendering/core/errors'
import {
  EnvironmentBakePipeline,
  type EnvironmentBakeLease,
  type EnvironmentBakePipelineOptions,
  type EnvironmentBakeResult
} from '@/rendering/environment/EnvironmentBakePipeline'
import { ForwardPass } from '@/rendering/passes/ForwardPass'
import type { RenderPass } from '@/rendering/passes/RenderPass'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import { CubeTexture } from '@/rendering/resources/CubeTexture'
import { Geometry } from '@/rendering/resources/Geometry'
import { Material } from '@/rendering/resources/Material'
import type { MaterialParameter } from '@/rendering/resources/materialParameters'
import { ParameterBlock } from '@/rendering/resources/ParameterBlock'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import type { TextureResource } from '@/rendering/resources/TextureResource'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { Mesh } from '@/rendering/scene/Mesh'
import { Scene } from '@/rendering/scene/Scene'
import { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'
import skyVertex from '@/shaders/environment/preview/sky.vert?raw'
import skyFragment from '@/shaders/environment/preview/sky.frag?raw'
import sphereVertex from '@/shaders/environment/preview/sphere.vert?raw'
import sphereFragment from '@/shaders/environment/preview/sphere.frag?raw'

export interface EnvironmentPreviewScene extends SceneSetup {
  readonly camera: PerspectiveCamera
  /** 借用的场景 owner。通过当前渲染会话的 Backend 发起新烘焙。 */
  readonly environment: EnvironmentBakePipeline
  /** 退役资源回收独立于本帧换绑，下一帧会重试。 */
  readonly lastCleanupError: unknown
}

interface PreviewTextures {
  readonly skybox: TextureResource
  readonly prefilteredEnvironment: TextureResource
  readonly brdfLUT: TextureResource
  readonly maxReflectionLod: number
}

function bindings(environment: PreviewTextures): Record<string, MaterialParameter> {
  return {
    uSkybox: { type: 'cubeTexture', value: createTextureSamplingBinding(environment.skybox) },
    uPrefiltered: {
      type: 'cubeTexture',
      value: createTextureSamplingBinding(environment.prefilteredEnvironment)
    },
    uBrdfLUT: { type: 'texture2D', value: createTextureSamplingBinding(environment.brdfLUT) },
    uMaxReflectionLod: { type: 'float', value: environment.maxReflectionLod }
  }
}

class EnvironmentPreviewPass implements RenderPass {
  private readonly environment: EnvironmentBakePipeline
  private readonly block: ParameterBlock
  private readonly fallback: PreviewTextures
  public readonly name = 'EnvironmentPreviewPrepare'
  public lastCleanupError: unknown = null
  private lease: EnvironmentBakeLease | null = null
  private bound: EnvironmentBakeResult | null = null
  private disposed = false
  private readonly detach: () => void

  constructor(
    environment: EnvironmentBakePipeline,
    block: ParameterBlock,
    fallback: PreviewTextures
  ) {
    this.environment = environment
    this.block = block
    this.fallback = fallback
    // Engine 先退出旧 Scene，再释放旧 RenderPipeline。
    this.detach = environment.onDispose(() => this.releaseLease())
  }

  execute(context: RenderPassContext): undefined {
    if (this.disposed) throw new ResourceDisposedError(this.name)

    let next = this.environment.acquireResult(context.backend)
    const result = next?.getResult() ?? null
    if (result === null) {
      next?.release()
      next = null
    }
    if (result === this.bound) {
      next?.release()
    } else {
      try {
        for (const [name, value] of Object.entries(bindings(result ?? this.fallback))) {
          this.block.set(name, value)
        }
      } catch (error) {
        next?.release()
        throw error
      }
      this.releaseLease()
      this.lease = next
      this.bound = result
    }

    // 换绑已完成，回收失败也允许 ForwardPass 使用新组；保留诊断供下一帧重试。
    try {
      this.environment.collectRetired()
      this.lastCleanupError = null
    } catch (error) {
      this.lastCleanupError = error
    }
    return undefined
  }

  private releaseLease(): void {
    this.lease?.release()
    this.lease = null
  }

  dispose(): void {
    this.disposed = true
    this.detach()
    this.releaseLease()
    this.bound = null
  }
}

function createFallback(scene: Scene): PreviewTextures {
  const face = { width: 1, height: 1, data: new Uint8Array([12, 22, 36, 255]) }
  const cube = scene.retain(
    new CubeTexture({
      label: 'environment/preview/fallback-cube',
      storage: { format: 'rgba', type: 'uint8' },
      colorSpace: 'linear',
      source: { kind: 'data', faces: [face, face, face, face, face, face] }
    })
  )
  const lut = scene.retain(
    new DataTexture2D({
      label: 'environment/preview/fallback-lut',
      storage: { format: 'rgba', type: 'uint8' },
      colorSpace: 'data',
      source: { width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) }
    })
  )
  return { skybox: cube, prefilteredEnvironment: cube, brdfLUT: lut, maxReflectionLod: 0 }
}

/** 可交给 Renderer 或 Engine 的独立天空盒和粗糙度球场景。 */
export function createEnvironmentPreviewScene(
  options: EnvironmentBakePipelineOptions = {}
): EnvironmentPreviewScene {
  const scene = new Scene()
  scene.name = 'Environment / Skybox and Roughness'
  try {
    const fallback = createFallback(scene)
    const block = scene.retain(
      new ParameterBlock({ label: 'environment/preview/bindings', entries: bindings(fallback) })
    )
    const skyShader = scene.retain(
      new ShaderModule({
        name: 'environment/preview/sky',
        language: 'glsl-es-100',
        vertexSource: skyVertex,
        fragmentSource: skyFragment,
        builtInUniforms: { viewMatrix: 'uView', projectionMatrix: 'uProjection' }
      })
    )
    const skyGeometry = scene.retain(
      new Geometry({
        attributes: {
          position: new VertexAttribute({
            itemSize: 3,
            data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0])
          })
        }
      })
    )
    const sky = new Mesh(
      skyGeometry,
      scene.retain(
        new Material({
          shaderModule: skyShader,
          queue: 'background',
          state: { depthTest: false, depthWrite: false, cullMode: 'none', dither: false },
          blocks: [block]
        })
      )
    )
    sky.name = 'Environment skybox'
    scene.add(sky)

    const sphere = new SphereGeometry(1, 32, 32)
    const geometry = scene.retain(
      new Geometry({
        attributes: {
          position: new VertexAttribute({
            itemSize: 3,
            data: new Float32Array(sphere.getAttribute('position').array)
          })
        },
        indices: new Uint16Array(sphere.index!.array)
      })
    )
    const shader = scene.retain(
      new ShaderModule({
        name: 'environment/preview/specular',
        language: 'glsl-es-100',
        requiresShaderTextureLod: true,
        vertexSource: sphereVertex,
        fragmentSource: sphereFragment,
        builtInUniforms: {
          modelMatrix: 'uModel',
          viewMatrix: 'uView',
          projectionMatrix: 'uProjection',
          cameraPosition: 'uCameraPosition'
        }
      })
    )
    for (const [index, roughness] of [0, 0.5, 1].entries()) {
      const material = scene.retain(
        new Material({
          shaderModule: shader,
          blocks: [block],
          parameters: { uRoughness: { type: 'float', value: roughness } },
          state: { dither: false }
        })
      )
      const mesh = new Mesh(geometry, material)
      mesh.name = 'Roughness ' + roughness
      mesh.transform.setPosition([(index - 1) * 1.6, 0, 0])
      mesh.transform.setScale([0.72, 0.72, 0.72])
      scene.add(mesh)
    }

    const camera = new PerspectiveCamera({ fovY: Math.PI / 4, aspect: 2, near: 0.1, far: 50 })
    camera.transform.setPosition([0, 0, 5.3])
    scene.add(camera)
    const environment = scene.retain(
      new EnvironmentBakePipeline({
        skyboxFaceSize: options.skyboxFaceSize ?? 64,
        prefilter: { faceSize: 32, sampleCount: 128, ...options.prefilter },
        brdfLut: { resolution: 32, sampleCount: 256, ...options.brdfLut }
      })
    )
    const prepare = new EnvironmentPreviewPass(environment, block, fallback)
    return {
      scene,
      camera,
      environment,
      passes: [prepare, new ForwardPass()],
      get lastCleanupError() {
        return prepare.lastCleanupError
      }
    }
  } catch (error) {
    try {
      scene.dispose()
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'environment preview build and cleanup failed'
      )
    }
    throw error
  }
}
