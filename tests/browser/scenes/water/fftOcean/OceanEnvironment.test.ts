import { OceanEnvironment } from '@/scenes/water/fftOcean/rendering/OceanEnvironment'
import { EnvironmentBakePipeline } from '@/rendering/environment/EnvironmentBakePipeline'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import type { RenderTexture } from '@/rendering/resources/RenderTexture'
import type { CubeFace } from '@/rendering/resources/textureTypes'
import type { TextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import type { CubeFaces } from '@/rendering/resources/CubeTexture'
import type { TexturePixelSource2D } from '@/rendering/resources/texturePixelSnapshot'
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

const faces: readonly CubeFace[] = [
  'positive-x',
  'negative-x',
  'positive-y',
  'negative-y',
  'positive-z',
  'negative-z'
]
function read(
  backend: WebGL1Backend,
  gl: WebGLRenderingContext,
  texture: RenderTexture,
  face: CubeFace = 'positive-x',
  mipLevel = 0
) {
  const size = Math.max(1, texture.descriptor.width >> mipLevel)
  const target = new RenderTarget(
    {
      colors: [
        texture.descriptor.dimension === 'cube'
          ? { kind: 'cube-face', face, mipLevel, texture }
          : { kind: '2d', mipLevel, texture }
      ]
    },
    { label: 'ocean/environment/read' }
  )
  const pixels = new Float32Array(size * size * 4)
  let handle: WebGLTexture | null = null
  try {
    backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
      handle = gl.getFramebufferAttachmentParameter(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME
      ) as WebGLTexture
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.FLOAT, pixels)
      expect(gl.getError()).toBe(gl.NO_ERROR)
    })
  } finally {
    target.dispose()
  }
  return { pixels, handle }
}
function event(canvas: HTMLCanvasElement, name: string, trigger: () => void) {
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      canvas.removeEventListener(name, done)
      reject(Error(name + ' timeout'))
    }, 5000)
    canvas.addEventListener(name, done, { once: true })
    trigger()
  })
}
it('copies HDR cubemap faces without reprojection or display conversion and produces a distinct roughness chain', async () => {
  const canvas = document.createElement('canvas'),
    backend = new WebGL1Backend(canvas, 'cube input'),
    gl = canvas.getContext('webgl')!
  const input = Array.from({ length: 6 }, (_, f) => ({
    width: 4,
    height: 4,
    data: Float32Array.from({ length: 64 }, (_, i) =>
      i % 4 === 0
        ? f + 2
        : i % 4 === 1
          ? Math.floor(i / 16) / 4
          : i % 4 === 2
            ? (Math.floor(i / 4) % 4) / 4
            : 1
    )
  })) as unknown as CubeFaces<TexturePixelSource2D>
  const source = new CubeTexture({
    label: 'HDR cube',
    storage: { format: 'rgba', type: 'float32' },
    colorSpace: 'linear',
    source: { kind: 'data', faces: input }
  })
  const pipeline = new EnvironmentBakePipeline({
    skyboxFaceSize: 4,
    prefilter: { faceSize: 4, sampleCount: 32, sourceMipmaps: false },
    brdfLut: { resolution: 4, sampleCount: 32 }
  })
  try {
    await pipeline.bake(backend, source)
    const lease = pipeline.acquireResult(backend)!
    try {
      const result = lease.getResult()!
      faces.forEach((face, i) => {
        const base = read(backend, gl, result.skybox, face).pixels,
          mirror = read(backend, gl, result.prefilteredEnvironment, face).pixels
        base.forEach((v, k) => expect(v).toBeCloseTo(input[i]!.data[k]!, 5))
        mirror.forEach((v, k) => expect(v).toBeCloseTo(base[k]!, 5))
        for (let mip = 1; mip <= 2; mip++)
          expect(
            Array.from(read(backend, gl, result.prefilteredEnvironment, face, mip).pixels).every(
              Number.isFinite
            )
          ).toBe(true)
      })
      expect(
        read(backend, gl, result.prefilteredEnvironment, 'positive-x', 2).pixels[0]
      ).toBeGreaterThan(2.05)
      const lut = read(backend, gl, result.brdfLUT).pixels
      expect(lut.some((v, i) => i % 4 === 0 && v > 0 && v < 1)).toBe(true)
      const handle = read(backend, gl, result.prefilteredEnvironment).handle
      lease.release()
      pipeline.dispose()
      expect(gl.isTexture(handle)).toBe(false)
      expect(source.disposed).toBe(false)
    } finally {
      lease.release()
    }
  } finally {
    pipeline.dispose()
    source.dispose()
    backend.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
})
it('shares sky and ocean environment, swaps weather, restores the context, and applies exposure once', async () => {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'ocean surface resources', {
    antialias: false,
    preserveDrawingBuffer: true
  })
  const gl = canvas.getContext('webgl')!
  const scene = new Scene()
  const owner = new OceanEnvironment({
    skyboxFaceSize: 8,
    prefilter: { faceSize: 8, sampleCount: 16 },
    brdfLut: { resolution: 8, sampleCount: 32 }
  })
  scene.add(owner.sky)
  const lighting = scene.retain(createOceanLightBlock())
  const sun = new DirectionalLight({ targetWorld: [0, 0, 0] })
  sun.transform.setPosition([0, 10, 0])
  scene.add(sun)
  const pipeline = new RenderPipeline()
  pipeline.addPass(owner)
  pipeline.addPass(new OceanLightingPass(sun.uuid, lighting))
  pipeline.addPass(new ForwardPass())
  const renderer = new Renderer(backend, pipeline, new RenderListBuilder())
  onTestFinished(async () => {
    await owner.whenIdle()
    try {
      scene.dispose()
    } finally {
      renderer.dispose()
      gl.getExtension('WEBGL_lose_context')?.loseContext()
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
  const shader = scene.retain(createOceanSurfaceShader())
  const material = scene.retain(
    createOceanSurfaceMaterial(shader, {
      layers,
      lighting,
      environment: owner.block,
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
  const group = () =>
    ['uSkybox', 'uPrefilteredEnvMap', 'uBRDFLUT'].map(
      (name) => (owner.block.get(name)!.value as TextureSamplingBinding).texture as RenderTexture
    )
  draw()
  await owner.whenIdle()
  draw()
  expect(owner.lastBakeError).toBeNull()
  expect(owner.ready).toBe(true)
  expect(material.blocks[1]).toBe(owner.block)
  expect(owner.sky.material.blocks[0]).toBe(owner.block)
  const first = group(),
    day = read(backend, gl, first[0]!).pixels
  owner.setWeather('overcast')
  draw()
  expect(group()).toEqual(first)
  await owner.whenIdle()
  draw()
  expect(first.every((t) => t.disposed)).toBe(true)
  const cloudy = group(),
    values = cloudy.map((t) => read(backend, gl, t).pixels),
    pixel = draw()
  expect(values[0]).not.toEqual(day)
  const loss = gl.getExtension('WEBGL_lose_context')!
  await event(canvas, 'webglcontextlost', () => loss.loseContext())
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  await event(canvas, 'webglcontextrestored', () => loss.restoreContext())
  draw()
  expect(owner.ready).toBe(false)
  await owner.whenIdle()
  draw()
  expect(owner.lastBakeError).toBeNull()
  expect(owner.ready).toBe(true)
  group().forEach((t, i) => expect(read(backend, gl, t).pixels).toEqual(values[i]))
  expect(draw()).toEqual(pixel)
  // A constant linear HDR sky lets us detect accidental double tone mapping/gamma.
  const face = { width: 1, height: 1, data: new Float32Array([4, 2, 0.5, 1]) }
  const constant = scene.retain(
    new CubeTexture({
      label: 'display probe',
      storage: { format: 'rgba', type: 'float32' },
      colorSpace: 'linear',
      source: { kind: 'data', faces: [face, face, face, face, face, face] }
    })
  )
  mesh.visible = false
  owner.block.set('uSkybox', { type: 'cubeTexture', value: constant })
  owner.setDisplay(0.8, 1)
  const aces = draw()
  ;[4, 2, 0.5].forEach((v, i) => {
    const x = v * 0.8
    const mapped = Math.min(
      1,
      Math.max(0, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14))
    )
    expect(Math.abs(aces[i]! - Math.round(255 * Math.pow(mapped, 1 / 2.2)))).toBeLessThanOrEqual(1)
  })
  owner.setDisplay(0.1, 2)
  const linear = draw()
  ;[4, 2, 0.5].forEach((v, i) =>
    expect(Math.abs(linear[i]! - Math.round(255 * Math.pow(v * 0.1, 1 / 2.2)))).toBeLessThanOrEqual(
      1
    )
  )
  mesh.visible = true
  owner.setDisplay(0, 1)
  expect(Array.from(draw().slice(0, 3))).toEqual([0, 0, 0])
  const outputs = group().slice(1),
    handles = outputs.map((t) => read(backend, gl, t).handle)
  owner.dispose()
  expect(outputs.every((t) => t.disposed)).toBe(true)
  expect(handles.every((h) => !gl.isTexture(h))).toBe(true)
  expect(material.disposed).toBe(false)
  expect(backend.ready).toBe(true)
}, 30000)
