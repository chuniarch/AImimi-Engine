import { OceanEnvironment } from '@/scenes/water/fftOcean/rendering/OceanEnvironment'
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
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { createOceanSurfaceGeometry } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceGeometry'
import { createOceanSurfaceShader } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceShader'
import { createOceanSurfaceMaterial } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceMaterial'

import { vi } from 'vitest'
import { OceanSimulationPass } from '@/scenes/water/fftOcean/rendering/OceanSimulationPass'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import type { TextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import { spectrumInput } from '../../../../helpers/simulation/ocean/referencePackedSpectrum'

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
it('runs FFT and the ocean draw on one backend, restores frozen history and releases GPU output', async () => {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'ocean surface resources', {
    antialias: false,
    preserveDrawingBuffer: true
  })
  const gl = canvas.getContext('webgl')!
  const scene = new Scene()
  const environmentOwner = new OceanEnvironment({
    skyboxFaceSize: 4,
    prefilter: { faceSize: 4, sampleCount: 8 },
    brdfLut: { resolution: 4, sampleCount: 8 }
  })
  scene.add(environmentOwner.sky)
  const lighting = scene.retain(createOceanLightBlock())
  const sun = new DirectionalLight({ targetWorld: [0, 0, 0] })
  sun.transform.setPosition([0, 10, 0])
  scene.add(sun)
  const pipeline = new RenderPipeline()
  const renderer = new Renderer(backend, pipeline, new RenderListBuilder())
  onTestFinished(async () => {
    await environmentOwner.whenIdle()
    vi.restoreAllMocks()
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
    contribute: 0.25
  }))
  const shader = scene.retain(createOceanSurfaceShader())
  const material = scene.retain(
    createOceanSurfaceMaterial(shader, {
      layers,
      lighting,
      environment: environmentOwner.block,
      foam: data([255, 255, 255, 255])
    })
  )
  const mesh = new Mesh(scene.retain(createOceanSurfaceGeometry(20, 16)), material)
  const camera = new PerspectiveCamera({ fovY: Math.PI / 3, aspect: 1, near: 0.1, far: 100 })
  camera.transform.setPosition([0, 6, 8])
  camera.transform.setRotation([-Math.atan2(6, 8), 0, 0])
  scene.add(mesh, camera)
  backend.resizeDrawingBuffer(128, 128, 1)
  const prepared = Array.from({ length: 4 }, () => ({
    evolutionConfig: { size: 256, fftResolution: 4, gravity: 9.81 },
    initialSpectrum: spectrumInput(4),
    runtimeConfig: {
      choppiness: [1.5, 0.8] as [number, number],
      foamBias: 1.2,
      foamAdd: 0.4,
      foamDecayRate: 0.3,
      foamPower: 1.5
    }
  }))
  const simulation = new OceanSimulationPass(prepared, material)
  pipeline.addPass(environmentOwner)
  pipeline.addPass(simulation)
  pipeline.addPass(new OceanLightingPass(sun.uuid, lighting))
  pipeline.addPass(new ForwardPass())
  const borrowed = vi.spyOn(backend, 'borrowSurfaceTexture')
  const legacy = vi.spyOn(backend, 'beginLegacyCompute')
  const drawCalls = vi.spyOn(backend, 'draw')
  let frameNumber = 0
  const draw = (delta = 0.1) => {
    renderer.render({
      scene,
      camera,
      frame: {
        frameNumber: ++frameNumber,
        timeSeconds: frameNumber * delta,
        deltaSeconds: delta,
        drawingBufferWidth: 128,
        drawingBufferHeight: 128,
        pixelRatio: 1
      }
    })
    expect(gl.getError()).toBe(gl.NO_ERROR)
  }
  const map = (name: string, layer = 0): RenderTexture => {
    const texture = (material.getParameter(name + layer)?.value as TextureSamplingBinding).texture
    expect(texture).toBeInstanceOf(RenderTexture)
    return texture as RenderTexture
  }
  const read = (texture: RenderTexture) => {
    const target = new RenderTarget(
      { colors: [{ kind: '2d', mipLevel: 0, texture }] },
      { label: 'ocean/read' }
    )
    const pixels = new Float32Array(4 * 4 * 4)
    let handle: WebGLTexture | null = null
    try {
      backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
        handle = gl.getFramebufferAttachmentParameter(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME
        ) as WebGLTexture
        gl.readPixels(0, 0, 4, 4, gl.RGBA, gl.FLOAT, pixels)
        expect(gl.getError()).toBe(gl.NO_ERROR)
      })
    } finally {
      target.dispose()
    }
    return { pixels, handle }
  }
  const screen = () => {
    const pixel = new Uint8Array(4)
    gl.readPixels(64, 64, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    expect(gl.getError()).toBe(gl.NO_ERROR)
    expect(pixel[3]).toBe(255)
    return pixel
  }
  const warm = async () => {
    for (let i = 0; i < 32 && simulation.state !== 'frozen'; i++) {
      draw()
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }
    expect(simulation.state).toBe('frozen')
  }
  draw()
  const first = read(map('uDisplacementMap')).pixels
  expect(first.some((v, i) => i % 4 !== 3 && Math.abs(v) > 1e-6)).toBe(true)
  expect(
    screen()
      .slice(0, 3)
      .some((v) => v > 0)
  ).toBe(true)
  const all = () =>
    Array.from({ length: 4 }, (_, i) =>
      ['uDisplacementMap', 'uGradientMap', 'uDispDerivativeMap'].map((name) => map(name, i))
    ).flat()
  expect(new Set(all()).size).toBe(12)
  simulation.freezeAt(2)
  await warm()
  expect(environmentOwner.ready).toBe(true)
  expect(environmentOwner.lastBakeError).toBeNull()
  const frozenMaps = all(),
    frozen = frozenMaps.map((t) => read(t).pixels)
  const pixel = screen(),
    before = drawCalls.mock.calls.length
  draw(9)
  draw(9)
  expect(drawCalls.mock.calls.length - before).toBe(4) // Two frames: sky + ocean, no compute.
  expect(all()).toEqual(frozenMaps)
  expect(screen()).toEqual(pixel)
  expect(simulation.time).toBe(2)
  expect(environmentOwner.ready).toBe(true)
  expect(environmentOwner.lastBakeError).toBeNull()
  const previousEpoch = backend.resourceEpoch
  const loss = gl.getExtension('WEBGL_lose_context')!
  expect(loss).not.toBeNull()
  await event(canvas, 'webglcontextlost', () => loss.loseContext())
  expect(backend.ready).toBe(false)
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  await event(canvas, 'webglcontextrestored', () => loss.restoreContext())
  expect(backend.resourceEpoch).not.toBe(previousEpoch)
  draw()
  expect(simulation.state).toBe('warming')
  await warm()
  expect(environmentOwner.ready).toBe(true)
  expect(environmentOwner.lastBakeError).toBeNull()
  expect(all().map((t) => read(t).pixels)).toEqual(frozen)
  expect(screen()).toEqual(pixel)
  simulation.resetFoamHistory()
  draw()
  all().forEach((t, i) =>
    read(t).pixels.forEach((v, c) => expect(v).toBe(i % 3 === 0 && c % 4 === 3 ? 0 : frozen[i]![c]))
  )
  expect(simulation.time).toBe(2)
  simulation.resume()
  draw(0.25)
  expect(simulation.time).toBe(2.25)
  expect(read(map('uDisplacementMap')).pixels).not.toEqual(frozen[0])
  expect(borrowed).not.toHaveBeenCalled()
  expect(legacy).not.toHaveBeenCalled()
  const textures = all(),
    handles = textures.map((t) => read(t).handle)
  expect(handles.every((h) => gl.isTexture(h))).toBe(true)
  simulation.dispose()
  expect(textures.every((t) => t.disposed)).toBe(true)
  expect(handles.every((h) => !gl.isTexture(h))).toBe(true)
  expect(material.disposed).toBe(false)
  expect(backend.ready).toBe(true)
}, 120000)
