import { loadGLTF } from '@/loaders/loadGLTF'
import type { GLTFMeshData } from '@/loaders/types/GLTFMeshData'
import { hw3GbufferPassLight as sun } from '@/lights/directionalLight/_presets/hw3Lights'
import { isPowerOf2 } from '@/math/isPowerOf2'
import {
  createGBufferShaderModule,
  createGBufferMaterial
} from '@/rendering/gbuffer/createGBufferMaterial'
import { GBufferPass } from '@/rendering/passes/GBufferPass'
import type { RenderPass } from '@/rendering/passes/RenderPass'
import { ScreenSpaceDiffuseLightingPass } from '@/rendering/passes/ScreenSpaceDiffuseLightingPass'
import { ShadowMapPass } from '@/rendering/passes/ShadowMapPass'
import { Geometry } from '@/rendering/resources/Geometry'
import {
  DataTexture2D,
  ImageTexture2D,
  type TextureImageSource,
  type Texture2D
} from '@/rendering/resources/Texture2D'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { Mesh } from '@/rendering/scene/Mesh'
import { Scene } from '@/rendering/scene/Scene'
import { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'
import { DirectionalLight } from '@/rendering/scene/lights/DirectionalLight'
import { createPackedDepthShaderModule } from '@/rendering/shadows/createPackedDepthShaderModule'
import { DirectionalLightShadow } from '@/rendering/shadows/DirectionalLightShadow'
import { CAVE_SCENE_CONFIG_GBUFFER } from './_config/caveSceneConfig'

const storage = { format: 'rgba', type: 'uint8' } as const

function caveTexture(image: TextureImageSource, label: string): Texture2D {
  const pot = isPowerOf2(image.width) && isPowerOf2(image.height)
  const options = {
    label,
    storage,
    colorSpace: 'data' as const,
    ...(pot
      ? ({
          mipmapPolicy: 'generate',
          sampler: {
            wrapS: 'repeat',
            wrapT: 'repeat',
            minFilter: 'nearest-mipmap-linear'
          }
        } as const)
      : {})
  }
  // WebGL ignores UNPACK_FLIP_Y_WEBGL for ImageBitmap. The HTML image fallback
  // of the old loader did use that flag; preserve its row order on that path.
  if (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) {
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Cave image conversion requires a 2D canvas')
    ctx.setTransform(1, 0, 0, -1, 0, canvas.height)
    ctx.drawImage(image, 0, 0)
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height)
    return new DataTexture2D({
      ...options,
      source: {
        width: pixels.width,
        height: pixels.height,
        data: new Uint8Array(pixels.data.buffer)
      }
    })
  }
  return new ImageTexture2D({ ...options, source: image })
}

function addCave(
  scene: Scene,
  parts: GLTFMeshData[],
  shader: ReturnType<typeof createGBufferShaderModule>
) {
  const images = new Map<TextureImageSource, Texture2D>()
  function texture(image: TextureImageSource | null, label: string, fallback: number[]) {
    if (!image)
      return scene.retain(
        new DataTexture2D({
          label,
          storage,
          colorSpace: 'data',
          source: { width: 1, height: 1, data: new Uint8Array([...fallback, 255]) }
        })
      )
    let result = images.get(image)
    if (!result) {
      result = scene.retain(caveTexture(image, label))
      images.set(image, result)
    }
    return result
  }
  for (const part of parts) {
    if (!part.normals || !part.uvs)
      throw new Error('Cave part requires normals and UVs: ' + part.name)
    const count = part.positions.length / 3
    const geometry = scene.retain(
      new Geometry({
        attributes: {
          position: new VertexAttribute({ data: part.positions, itemSize: 3 }),
          normal: new VertexAttribute({ data: part.normals, itemSize: 3 }),
          uv: new VertexAttribute({ data: part.uvs, itemSize: 2 }),
          tangent: new VertexAttribute({
            data: part.tangents ?? new Float32Array(count * 4),
            itemSize: 4
          })
        },
        indices: count <= 65536 ? new Uint16Array(part.indices) : new Uint32Array(part.indices)
      })
    )
    const diffuse = texture(
      part.diffuseImage,
      'Cave/albedo',
      part.diffuseColor.map((c) => 255 * Math.pow(c, 1 / 2.2))
    )
    const normal = texture(part.normalImage, 'Cave/normal', [127, 127, 255])
    const mesh = new Mesh(geometry, scene.retain(createGBufferMaterial(shader, diffuse, normal)))
    mesh.name = part.name
    mesh.castShadow = true
    mesh.transform.setPosition(part.transform.translation)
    mesh.transform.setRotation(part.transform.rotation)
    mesh.transform.setScale(part.transform.scale)
    scene.add(mesh)
  }
}

export async function createHW3Scene(signal: AbortSignal) {
  signal.throwIfAborted()
  const { cameraConfig, modelConfigs } = CAVE_SCENE_CONFIG_GBUFFER
  const model = modelConfigs[0]!
  const parts = await loadGLTF(model.path, model.name)
  signal.throwIfAborted()
  if (!parts.length) throw new Error('Cave has no mesh parts')
  const scene = new Scene()
  scene.name = 'HW3 / Cave'
  const passes: RenderPass[] = []
  try {
    const shader = scene.retain(createGBufferShaderModule('hw3-normal-map'))
    addCave(scene, parts, shader)
    const camera = new PerspectiveCamera({
      fovY: (50 * Math.PI) / 180,
      aspect: 1,
      near: 0.1,
      far: 2000
    })
    const [x, y, z] = cameraConfig.position
    const [tx, ty, tz] = cameraConfig.target
    camera.transform.setPosition([x, y, z])
    camera.transform.setRotation([
      Math.atan2(ty - y, Math.hypot(x - tx, z - tz)),
      Math.atan2(x - tx, z - tz),
      0
    ])
    const shadow = scene.retain(
      new DirectionalLightShadow({
        label: 'HW3/Cave/shadow',
        mapSize: sun.shadowResolution,
        halfExtent: sun.shadowConfig.orthoSize,
        near: sun.shadowConfig.near,
        far: sun.shadowConfig.far,
        bias: 0.001
      })
    )
    const intensity = Math.max(...sun.radiance)
    const [r, g, b] = sun.radiance
    const light = new DirectionalLight({
      targetWorld: sun.target,
      colorLinear: intensity ? [r / intensity, g / intensity, b / intensity] : [1, 1, 1],
      intensity,
      shadow,
      // The original Cave shadow target was never bound for drawing. Its visible surfaces
      // all received light. Keep that initial appearance; the GUI can enable real shadows.
      castShadow: false
    })
    light.transform.setPosition(sun.position)
    scene.add(camera, light)
    passes.push(
      new ShadowMapPass({
        depthShader: scene.retain(createPackedDepthShaderModule()),
        cullMode: 'none'
      })
    )
    const producer = new GBufferPass({ shaderModule: shader, label: 'HW3/Cave/GBuffer' })
    passes.push(producer)
    passes.push(new ScreenSpaceDiffuseLightingPass(producer))
    return { scene, camera, light, passes }
  } catch (error) {
    const errors = [error]
    for (const pass of passes) {
      try {
        pass.dispose()
      } catch (cause) {
        errors.push(cause)
      }
    }
    try {
      scene.dispose()
    } catch (cause) {
      errors.push(cause)
    }
    if (errors.length > 1) throw new AggregateError(errors, 'Cave build rollback failed')
    throw error
  }
}
