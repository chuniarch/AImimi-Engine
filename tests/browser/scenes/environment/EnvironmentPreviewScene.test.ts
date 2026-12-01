import { expect, it, onTestFinished } from 'vitest'
import { commands } from 'vitest/browser'
import { Renderer } from '@/rendering/Renderer'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { CleanupFailureError } from '@/rendering/core/errors'
import { requireNonNull } from '@/rendering/core/requireNonNull'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import { RenderPipeline } from '@/rendering/passes/RenderPipeline'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import type { RenderTexture } from '@/rendering/resources/RenderTexture'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import type { TextureWriteView } from '@/rendering/resources/TextureWriteView'
import { Mesh } from '@/rendering/scene/Mesh'
import { createEnvironmentPreviewScene } from '@/scenes/environment/preview/createEnvironmentPreviewScene'

function fixture() {
  const setup = createEnvironmentPreviewScene({
    skyboxFaceSize: 32,
    prefilter: { faceSize: 16, maxReflectionLod: 3, sampleCount: 128 },
    brdfLut: { resolution: 16, sampleCount: 128 }
  })
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'test/environment-preview', {
    antialias: false,
    preserveDrawingBuffer: true
  })
  const gl = requireNonNull(canvas.getContext('webgl'), () => new Error('WebGL1 required'))
  const pipeline = new RenderPipeline()
  for (const pass of setup.passes) pipeline.addPass(pass)
  const renderer = new Renderer(backend, pipeline, new RenderListBuilder())
  const inputs: DataTexture2D[] = []
  onTestFinished(() => {
    try {
      setup.scene.dispose()
    } finally {
      try {
        renderer.dispose()
      } finally {
        for (const input of inputs) input.dispose()
        if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext()
        canvas.remove()
      }
    }
  })
  function resize(width: number, height: number): void {
    canvas.style.width = width + 'px'
    canvas.style.height = height + 'px'
    backend.resizeDrawingBuffer(width, height, 1)
    const { fovY, near, far } = setup.camera
    setup.camera.setPerspective({
      fovY,
      near,
      far,
      aspect: gl.drawingBufferWidth / gl.drawingBufferHeight
    })
  }
  resize(481, 241)
  let frameNumber = 0
  function render(): void {
    frameNumber++
    renderer.render({
      scene: setup.scene,
      camera: setup.camera,
      frame: {
        frameNumber,
        timeSeconds: frameNumber / 60,
        deltaSeconds: 1 / 60,
        drawingBufferWidth: gl.drawingBufferWidth,
        drawingBufferHeight: gl.drawingBufferHeight,
        pixelRatio: 1
      }
    })
    expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBeNull()
    expect(gl.getError()).toBe(gl.NO_ERROR)
  }
  function source(width: number, height: number, pixels: Float32Array): DataTexture2D {
    const input = new DataTexture2D({
      label: 'test/environment-preview/source',
      storage: { format: 'rgba', type: 'float32' },
      colorSpace: 'linear',
      source: { width, height, data: pixels }
    })
    inputs.push(input)
    return input
  }
  function pixel(x = (canvas.width - 1) / 2, y = (canvas.height - 1) / 2): number[] {
    const rgba = new Uint8Array(4)
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
    expect(gl.getError()).toBe(gl.NO_ERROR)
    return Array.from(rgba)
  }
  function current() {
    const lease = requireNonNull(
      setup.environment.acquireResult(backend),
      () => new Error('environment unavailable')
    )
    try {
      return requireNonNull(lease.getResult(), () => new Error('environment lease unavailable'))
    } finally {
      lease.release()
    }
  }
  return { ...setup, setup, canvas, gl, backend, renderer, render, resize, source, pixel, current }
}

type Fixture = ReturnType<typeof fixture>

function display(value: number): number {
  const positive = Math.max(0, value)
  return Math.round(255 * (positive / (1 + positive)) ** (1 / 2.2))
}

function expectRgb(actual: readonly number[], expected: readonly number[], tolerance = 2): void {
  for (const [i, value] of expected.entries()) {
    expect(
      Math.abs(actual[i]! - value),
      `channel ${i}, got ${actual[i]}, expected ${value}`
    ).toBeLessThanOrEqual(tolerance)
  }
}

function averageTexels(
  f: Fixture,
  view: TextureWriteView,
  x: number,
  y: number,
  width: number,
  height: number
): number[] {
  const target = new RenderTarget({ colors: [view] }, { label: 'test/environment-preview/oracle' })
  const rgba = new Float32Array(width * height * 4)
  try {
    f.backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
      f.gl.readPixels(x, y, width, height, f.gl.RGBA, f.gl.FLOAT, rgba)
      expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
    })
  } finally {
    target.dispose()
  }
  const sum = [0, 0, 0, 0]
  for (const [i, value] of rgba.entries()) sum[i % 4]! += value / (width * height)
  return sum
}

function faceCenter(f: Fixture, texture: RenderTexture, mipLevel: number): number[] {
  const size = texture.descriptor.width >> mipLevel
  const span = Math.min(2, size)
  const start = (size - span) / 2
  return averageTexels(
    f,
    { kind: 'cube-face', face: 'positive-z', mipLevel, texture },
    start,
    start,
    span,
    span
  )
}

function hotspot(f: Fixture): DataTexture2D {
  const width = 128
  const height = 64
  const pixels = new Float32Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const latitude = ((y + 0.5) / height - 0.5) * Math.PI
    for (let x = 0; x < width; x++) {
      const longitude = ((x + 0.5) / width - 0.5) * 2 * Math.PI
      const z = Math.cos(latitude) * Math.sin(longitude)
      pixels.set(
        z > 0.9 ? [8, 1.4, 0.15, 1] : [0.06, 0.12, z < -0.7 ? 0.6 : 0.12, 1],
        (y * width + x) * 4
      )
    }
  }
  return f.source(width, height, pixels)
}

it('aligns sky directions and renders each sphere with the GGX roughness LOD', async () => {
  const f = fixture()
  await f.environment.bake(f.backend, hotspot(f))
  const { prefilteredEnvironment, brdfLUT, maxReflectionLod } = f.current()
  const spheres = f.scene.children.filter(
    (child): child is Mesh => child instanceof Mesh && child.name.startsWith('Roughness ')
  )
  expect(spheres.map((sphere) => sphere.material.getParameter('uRoughness')?.value)).toEqual([
    0, 0.5, 1
  ])
  const middle = spheres[1]!.material
  f.render()
  expectRgb(f.pixel(240, 229), [0.06, 0.12, 0.6].map(display))
  f.camera.transform.setRotation([0, Math.PI, 0])
  f.render()
  expectRgb(f.pixel(), [8, 1.4, 0.15].map(display))
  f.camera.transform.setRotation([0, 0, 0])

  const lutSize = brdfLUT.descriptor.width
  const sampledRed: number[] = []
  for (const roughness of [0, 0.5, 1]) {
    // 中球像素沿中心视线，V、N、R 均为 +Z。通过 FBO 读回相邻层，再在 CPU 上插值。
    const lod = roughness * maxReflectionLod
    const low = faceCenter(f, prefilteredEnvironment, Math.floor(lod))
    const high = faceCenter(f, prefilteredEnvironment, Math.ceil(lod))
    const fraction = lod - Math.floor(lod)
    const radiance = low.map((value, i) => value * (1 - fraction) + high[i]! * fraction)
    const row = Math.max(0, Math.min(lutSize - 1, roughness * lutSize - 0.5))
    const [a, b] = averageTexels(
      f,
      { kind: '2d', mipLevel: 0, texture: brdfLUT },
      lutSize - 1,
      Math.floor(row),
      1,
      Number.isInteger(row) ? 1 : 2
    )
    middle.setParameter('uRoughness', { type: 'float', value: roughness })
    f.render()
    const color = f.pixel()
    expectRgb(
      color,
      radiance.slice(0, 3).map((value) => display(value * (0.9 * a! + b!)))
    )
    sampledRed.push(color[0]!)
  }
  expect(sampledRed[0]! - sampledRed[1]!).toBeGreaterThan(8)
  expect(sampledRed[1]! - sampledRed[2]!).toBeGreaterThan(8)
  console.info('environment preview sphere center', {
    roughness: [0, 0.5, 1],
    lod: [0, 0.5 * maxReflectionLod, maxReflectionLod],
    red: sampledRed
  })
  middle.setParameter('uRoughness', { type: 'float', value: 0.5 })
  f.render()
  const evidenceDirectory: unknown = import.meta.env.VITE_ENVIRONMENT_EVIDENCE_DIR
  if (typeof evidenceDirectory === 'string' && evidenceDirectory.startsWith('/')) {
    const png = f.canvas.toDataURL('image/png').slice('data:image/png;base64,'.length)
    await commands.writeFile(evidenceDirectory + '/environment-preview.png', png, 'base64')
  }
})

function contextEvent(canvas: HTMLCanvasElement, name: string, trigger: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout)
      canvas.removeEventListener(name, listener)
    }
    const listener = () => {
      cleanup()
      resolve()
    }
    const timeout = window.setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for ' + name))
    }, 5000)
    canvas.addEventListener(name, listener, { once: true })
    try {
      trigger()
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}

it('switches complete bindings at frame prepare, preserves resize, recovers with fallback, and exits', async () => {
  const f = fixture()
  f.render()
  const background = () => f.pixel((f.canvas.width - 1) / 2, f.canvas.height - 12)
  const fallback = background()
  expectRgb(fallback, [12 / 255, 22 / 255, 36 / 255].map(display))
  const fallbackSphere = f.pixel()
  expectRgb(
    fallbackSphere,
    [12 / 255, 22 / 255, 36 / 255].map((value) => display(value * 0.9))
  )
  const red = f.source(1, 1, new Float32Array([4, 0.12, 0.2, 1]))
  const green = f.source(1, 1, new Float32Array([0.2, 3, 0.12, 1]))
  await f.environment.bake(f.backend, red)
  f.render()
  const previous = f.current()
  const oldPixel = background()
  expectRgb(oldPixel, [4, 0.12, 0.2].map(display))
  let cleanupAttempts = 0
  previous.brdfLUT.onDispose(() => {
    if (++cleanupAttempts === 1) throw new Error('injected retirement failure')
  })
  const switching = f.environment.bake(f.backend, green)
  f.render()
  expect(background()).toEqual(oldPixel)
  await switching
  f.environment.collectRetired()
  expect(previous.brdfLUT.disposed).toBe(false)
  f.render()
  const greenPixel = background()
  expectRgb(greenPixel, [0.2, 3, 0.12].map(display))
  expect(f.setup.lastCleanupError).toBeInstanceOf(CleanupFailureError)
  f.render()
  expect(f.setup.lastCleanupError).toBeNull()
  expect(previous.brdfLUT.cleanupState).toBe('complete')
  expect(previous.skybox.cleanupState).toBe('complete')

  const greenGroup = f.current()
  await f.environment.bake(f.backend, red)
  f.render()
  expect(background()).toEqual(oldPixel)
  expect(greenGroup.skybox.cleanupState).toBe('complete')
  const group = f.current()
  const epoch = f.backend.resourceEpoch
  f.resize(641, 301)
  f.render()
  expect(background()).toEqual(oldPixel)
  expect(f.backend.resourceEpoch).toBe(epoch)
  expect(f.current()).toBe(group)

  const loss = requireNonNull(
    f.gl.getExtension('WEBGL_lose_context'),
    () => new Error('WEBGL_lose_context required')
  )
  await contextEvent(f.canvas, 'webglcontextlost', () => loss.loseContext())
  expect(f.environment.acquireResult(f.backend)).toBeNull()
  await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
  await contextEvent(f.canvas, 'webglcontextrestored', () => loss.restoreContext())
  f.render()
  expect(background()).toEqual(fallback)
  expect(f.pixel()).toEqual(fallbackSphere)
  await f.environment.bake(f.backend, green)
  f.render()
  expect(background()).toEqual(greenPixel)
  const rebuilt = f.current()
  expect(rebuilt).not.toBe(group)
  expect(group.skybox.cleanupState).toBe('complete')

  // Engine 的切换顺序先退出旧 Scene，再释放其 Pipeline。在途工作保留到下一次清理。
  const pending = f.environment.bake(f.backend, red)
  const cancelled = expect(pending).rejects.toThrow(/pipeline disposed/)
  expect(() => f.scene.dispose()).toThrow(CleanupFailureError)
  await cancelled
  f.scene.dispose()
  expect(f.environment.cleanupState).toBe('complete')
  expect(
    [rebuilt.skybox, rebuilt.prefilteredEnvironment, rebuilt.brdfLUT].map((t) => t.cleanupState)
  ).toEqual(['complete', 'complete', 'complete'])
  f.renderer.dispose()
}, 15000)
