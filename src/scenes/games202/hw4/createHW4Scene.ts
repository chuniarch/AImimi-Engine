import { BoxGeometry } from 'three'
import type { SceneSetup } from '@/engine/SceneSetup'
import { hw4Light } from '@/lights/directionalLight/_presets/hw4Lights'
import { ForwardPass } from '@/rendering/passes/ForwardPass'
import { CubeTexture } from '@/rendering/resources/CubeTexture'
import { Geometry } from '@/rendering/resources/Geometry'
import { Material } from '@/rendering/resources/Material'
import { ParameterBlock } from '@/rendering/resources/ParameterBlock'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { Mesh } from '@/rendering/scene/Mesh'
import { Scene } from '@/rendering/scene/Scene'
import { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'
import { DirectionalLight } from '@/rendering/scene/lights/DirectionalLight'
import backgroundVertex from '@/shaders/environment/cubemapBackground/vertex.vert?raw'
import backgroundFragment from '@/shaders/environment/cubemapBackground/fragment.frag?raw'
import ballVertex from '@/shaders/lighting/pbr/hw4/ball.vert?raw'
import cookFragment from '@/shaders/lighting/pbr/Cook-Torrance/fragment.frag?raw'
import kullaFragment from '@/shaders/lighting/pbr/Kulla-Conty/fragment.frag?raw'
import { BALL_SCENE_CONFIG, ROUGHNESS_LEVELS } from './_config/ballSceneConfig'
import { loadHW4Assets } from './internal/loadHW4Assets'

const matrices = {
  modelMatrix: 'uModelMatrix',
  viewMatrix: 'uViewMatrix',
  projectionMatrix: 'uProjectionMatrix'
}
type Assets = Awaited<ReturnType<typeof loadHW4Assets>>

function addCornellBox(scene: Scene, faces: Assets['faces']): void {
  const box = new BoxGeometry(2, 2, 2)
  const geometry = scene.retain(
    new Geometry({
      attributes: {
        position: new VertexAttribute({
          data: new Float32Array(box.getAttribute('position').array),
          itemSize: 3
        })
      },
      indices: new Uint16Array(box.index!.array)
    })
  )
  const texture = scene.retain(
    new CubeTexture({
      label: 'HW4/CornellBox',
      source: { kind: 'images', faces },
      storage: { format: 'rgba', type: 'uint8' },
      colorSpace: 'data',
      sampler: { minFilter: 'linear', magFilter: 'linear' }
    })
  )
  const shader = scene.retain(
    new ShaderModule({
      name: 'HW4/background',
      language: 'glsl-es-100',
      vertexSource: backgroundVertex,
      fragmentSource: backgroundFragment,
      builtInUniforms: matrices
    })
  )
  const material = scene.retain(
    new Material({
      shaderModule: shader,
      queue: 'background',
      // A finite box can also occlude the balls when the camera moves outside it.
      state: { cullMode: 'none', depthWrite: true },
      parameters: { uSkyboxMap: { type: 'cubeTexture', value: texture } }
    })
  )
  const background = new Mesh(geometry, material)
  background.name = 'HW4/CornellBox'
  background.transform.setPosition([25, 0, 35])
  background.transform.setScale([50, 50, 50])
  scene.add(background)
}

function addBalls(scene: Scene, assets: Assets, lighting: ParameterBlock): void {
  const parts = assets.parts.map(({ name, positions, normals, uvs, indices }) => {
    if (!normals || !uvs) throw new Error('HW4 ball part requires normals and UVs: ' + name)
    const geometry = scene.retain(
      new Geometry({
        attributes: {
          position: new VertexAttribute({ data: positions, itemSize: 3 }),
          normal: new VertexAttribute({ data: normals, itemSize: 3 }),
          uv: new VertexAttribute({ data: uvs, itemSize: 2 })
        },
        indices: positions.length / 3 <= 65536 ? new Uint16Array(indices) : new Uint32Array(indices)
      })
    )
    return { name, geometry }
  })
  const storage = { format: 'rgba', type: 'uint8' } as const
  const copper = scene.retain(
    new DataTexture2D({
      label: 'HW4/copper',
      storage,
      colorSpace: 'data',
      sampler: { minFilter: 'nearest', magFilter: 'nearest' },
      source: { width: 1, height: 1, data: new Uint8Array([232, 133, 65, 255]) }
    })
  )
  function table(label: string, source: Assets['energy']) {
    return scene.retain(
      new DataTexture2D({
        label,
        source,
        storage,
        colorSpace: 'data',
        mipmapPolicy: 'generate',
        sampler: {
          wrapS: 'repeat',
          wrapT: 'repeat',
          minFilter: 'nearest-mipmap-linear',
          magFilter: 'linear'
        }
      })
    )
  }
  const energy = table('HW4/GGX_E', assets.energy)
  const average = table('HW4/GGX_Eavg', assets.average)
  const rows = [
    { name: 'Cook-Torrance', fragment: cookFragment, multipleScattering: false },
    { name: 'Kulla-Conty', fragment: kullaFragment, multipleScattering: true }
  ]
  for (const [row, preset] of rows.entries()) {
    const shader = scene.retain(
      new ShaderModule({
        name: preset.name,
        language: 'glsl-es-100',
        vertexSource: ballVertex,
        fragmentSource: preset.fragment,
        builtInUniforms: { ...matrices, cameraPosition: 'uCameraPos' }
      })
    )
    for (const [col, roughness] of ROUGHNESS_LEVELS.entries()) {
      const placement = BALL_SCENE_CONFIG.modelConfigs[row]?.transforms?.[col]
      if (!placement) throw new Error('Missing HW4 ball placement for ' + preset.name + '/' + col)
      const material = scene.retain(
        new Material({
          shaderModule: shader,
          state: { cullMode: 'none' },
          blocks: [lighting],
          parameters: {
            uAlbedoMap: { type: 'texture2D', value: copper },
            uMetallic: { type: 'float', value: 1 },
            uRoughness: { type: 'float', value: roughness },
            ...(preset.multipleScattering
              ? {
                  uBRDFLut: { type: 'texture2D', value: energy },
                  uEavgLut: { type: 'texture2D', value: average }
                }
              : {})
          }
        })
      )
      for (const part of parts) {
        const mesh = new Mesh(part.geometry, material)
        mesh.name = preset.name + '/' + col + '/' + part.name
        mesh.transform.setPosition(placement.translation)
        // The legacy Mesh consumes the preset's numeric rotation in radians.
        mesh.transform.setRotation(placement.rotation)
        mesh.transform.setScale(placement.scale)
        scene.add(mesh)
      }
    }
  }
}

export async function createHW4Scene(
  signal: AbortSignal
): Promise<SceneSetup & { camera: PerspectiveCamera }> {
  const assets = await loadHW4Assets(signal)
  signal.throwIfAborted()
  const scene = new Scene()
  scene.name = 'HW4 / Cook-Torrance + Kulla-Conty'
  try {
    const camera = new PerspectiveCamera({
      fovY: (50 * Math.PI) / 180,
      aspect: 1,
      near: 0.1,
      far: 2000
    })
    camera.transform.setPosition(BALL_SCENE_CONFIG.cameraConfig.position)
    const light = new DirectionalLight({
      targetWorld: hw4Light.target,
      colorLinear: hw4Light.radiance
    })
    light.transform.setPosition(hw4Light.position)
    scene.add(camera, light)
    const lighting = scene.retain(
      new ParameterBlock({
        label: 'HW4/directional light',
        entries: {
          uLightDir: { type: 'vec3', value: [0, 0, 1] },
          uLightPos: { type: 'vec3', value: hw4Light.position },
          uLightRadiance: { type: 'vec3', value: [0, 0, 0] }
        }
      })
    )
    addBalls(scene, assets, lighting)
    addCornellBox(scene, assets.faces)
    const pass = new ForwardPass(({ lights }) => {
      const sun = lights.find((entry) => entry.uuid === light.uuid)
      if (sun) {
        lighting.set('uLightDir', { type: 'vec3', value: sun.directionToLightWorld })
        lighting.set('uLightPos', { type: 'vec3', value: sun.positionWorld })
      }
      lighting.set('uLightRadiance', { type: 'vec3', value: sun?.radiance ?? [0, 0, 0] })
    })
    return { scene, camera, passes: [pass] }
  } catch (error) {
    scene.dispose()
    throw error
  }
}
