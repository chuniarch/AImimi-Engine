import { createOceanEnvironmentBlock } from '@/scenes/water/fftOcean/rendering/OceanEnvironmentBlock'
import {
  createOceanLightBlock,
  OceanLightingPass
} from '@/scenes/water/fftOcean/rendering/OceanLightingPass'
import { DirectionalLight } from '@/rendering/scene/lights/DirectionalLight'
import { expect, it, onTestFinished } from 'vitest'
import { Renderer } from '@/rendering/Renderer'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { RenderPipeline } from '@/rendering/passes/RenderPipeline'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import { ForwardPass } from '@/rendering/passes/ForwardPass'
import { Scene } from '@/rendering/scene/Scene'
import { Mesh } from '@/rendering/scene/Mesh'
import { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'
import { CubeTexture } from '@/rendering/resources/CubeTexture'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { createOceanSurfaceGeometry } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceGeometry'
import { createOceanSurfaceShader } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceShader'
import { createOceanSurfaceMaterial } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceMaterial'

/** Actual ocean GLSL + new ForwardPass: four distinct alpha signals must reach the right sampler. */
it('draws the full ocean shader with 15 logical textures and independently readable layers', () => {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'ocean surface resources', {
    antialias: false,
    preserveDrawingBuffer: true
  })
  const gl = canvas.getContext('webgl')!
  const scene = new Scene()
  const lighting = scene.retain(createOceanLightBlock())
  const sun = new DirectionalLight({ targetWorld: [0, 0, 0] })
  sun.transform.setPosition([0, 10, 0])
  scene.add(sun)
  const pipeline = new RenderPipeline()
  pipeline.addPass(new OceanLightingPass(sun.uuid, lighting))
  pipeline.addPass(new ForwardPass())
  const renderer = new Renderer(backend, pipeline, new RenderListBuilder())
  onTestFinished(() => {
    try {
      scene.dispose()
    } finally {
      renderer.dispose()
      canvas.remove()
    }
  })
  const data = (rgba: number[]) =>
    scene.retain(
      new DataTexture2D({
        label: 'ocean/gpu/data',
        storage: { format: 'rgba', type: 'uint8' },
        colorSpace: 'data',
        source: { width: 1, height: 1, data: new Uint8Array(rgba) }
      })
    )
  const layers = [32, 64, 96, 128].map((alpha) => ({
    displacement: data([0, 0, 0, alpha]),
    gradient: data([0, 0, 0, 0]),
    derivatives: data([0, 0, 0, 255]),
    size: 256,
    contribute: 0
  }))
  const face = { width: 1, height: 1, data: new Uint8Array([80, 120, 160, 255]) }
  const environment = scene.retain(
    new CubeTexture({
      label: 'ocean/gpu/cube',
      storage: { format: 'rgba', type: 'uint8' },
      colorSpace: 'linear',
      source: { kind: 'data', faces: [face, face, face, face, face, face] }
    })
  )
  const shader = scene.retain(createOceanSurfaceShader())
  const material = scene.retain(
    createOceanSurfaceMaterial(shader, {
      layers,
      lighting,
      environment: scene.retain(
        createOceanEnvironmentBlock({
          skybox: environment,
          prefilteredEnvironment: environment,
          brdfLUT: data([255, 0, 0, 255]),
          maxReflectionLod: 0
        })
      ),
      foam: data([255, 255, 255, 255])
    })
  )
  const mesh = new Mesh(scene.retain(createOceanSurfaceGeometry(20, 16)), material)
  const camera = new PerspectiveCamera({ fovY: Math.PI / 3, aspect: 1, near: 0.1, far: 100 })
  camera.transform.setPosition([0, 6, 8])
  camera.transform.setRotation([-Math.atan2(6, 8), 0, 0])
  scene.add(mesh, camera)
  backend.resizeDrawingBuffer(128, 128, 1)
  let frameNumber = 0
  const draw = () => {
    renderer.render({
      scene,
      camera,
      frame: {
        frameNumber: ++frameNumber,
        timeSeconds: 0,
        deltaSeconds: 0,
        drawingBufferWidth: 128,
        drawingBufferHeight: 128,
        pixelRatio: 1
      }
    })
    const pixel = new Uint8Array(4)
    gl.readPixels(64, 64, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    expect(gl.getError()).toBe(gl.NO_ERROR)
    expect(pixel[3]).toBe(255)
    return pixel
  }
  material.setParameter('uOpticsDebugMode', { type: 'int', value: 19 })
  for (let selected = 0; selected < 4; selected++) {
    for (let i = 0; i < 4; i++)
      material.setParameter('uLayerContribute' + i, {
        type: 'float',
        value: Number(i === selected)
      })
    const pixel = draw()
    for (const channel of pixel.slice(0, 3))
      expect(Math.abs(channel - (selected + 1) * 32)).toBeLessThanOrEqual(1)
  }
  material.setParameter('uOpticsDebugMode', { type: 'int', value: 0 })
  const composite = draw()
  expect(composite.slice(0, 3).some((channel) => channel > 0)).toBe(true)
  material.blocks[1]!.set('uDisplayExposure', { type: 'float', value: 0 })
  expect(Array.from(draw().slice(0, 3))).toEqual([0, 0, 0])
})
