import { OceanSimulationPass } from '@/scenes/water/fftOcean/rendering/OceanSimulationPass'
import { expect, it, vi, onTestFinished } from 'vitest'
import { Engine } from '@/engine'
import { loadNavySeaScene } from '@/scenes/water/fftOcean/navySea/loadScene'
import { mountRootSceneToggle, readRootScene } from '@/ui/mountRootSceneToggle'
import { openFFTOceanScene } from '@/scenes/water/fftOcean/loadFFTOceanScene'
import { createFFTOceanScene } from '@/scenes/water/fftOcean/createFFTOceanScene'
import { mountFFTOceanSceneGUI } from '@/scenes/water/fftOcean/mountFFTOceanSceneGUI'
import { DEFAULT_FFT_OCEAN_CONFIG } from '@/scenes/water/fftOcean/_config/fftOceanSceneConfig-MultiLayers'
import { takeFFTOceanSnapshot } from '@/gui/fftOcean/v4/persistenceSnapshot'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import type { TextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import type { FFTOceanSceneOptions } from '@/scenes/water/fftOcean/createFFTOceanScene'

const small = (): FFTOceanSceneOptions => ({
  seed: 1234,
  config: {
    ...DEFAULT_FFT_OCEAN_CONFIG,
    ...takeFFTOceanSnapshot(DEFAULT_FFT_OCEAN_CONFIG),
    surfaceMeshResolution: 16,
    layers: DEFAULT_FFT_OCEAN_CONFIG.layers.map((l) => ({
      ...structuredClone(l),
      grid: { ...l.grid, fftResolution: 8 }
    }))
  },
  environment: {
    skyboxFaceSize: 8,
    prefilter: { faceSize: 8, sampleCount: 16 },
    brdfLut: { resolution: 8, sampleCount: 16 }
  }
})
function canvasFixture() {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const stack = document.createElement('div')
  stack.id = 'gui-stack'
  document.body.append(stack)
  const keys = [
    'fftOcean.gui.open-water.v1.snapshot',
    'fftOcean.gui.second-group.v2.snapshot',
    'fftOcean.gui.v5.snapshot'
  ]
  const previous = keys.map((key) => localStorage.getItem(key))
  for (const key of keys) localStorage.removeItem(key)
  onTestFinished(() => {
    canvas.remove()
    stack.remove()
    keys.forEach((key, i) => {
      const value = previous[i]
      if (value == null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    })
  })
  return { canvas, stack }
}
function contextEvent(canvas: HTMLCanvasElement, name: string, trigger: () => void) {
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
const tick = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
function click(stack: HTMLElement, text: string) {
  const button = Array.from(stack.querySelectorAll('button')).find((b) => b.textContent === text)
  expect(button, text).toBeDefined()
  button!.click()
}
function input(stack: HTMLElement, label: string, value: string) {
  const row = Array.from(stack.querySelectorAll('.tp-lblv')).find(
    (r) => r.querySelector('.tp-lblv_l')?.textContent === label
  )
  expect(row, label).toBeDefined()
  const field = row!.querySelector('input')!
  expect(field).not.toBeNull()
  field.value = value
  field.dispatchEvent(new Event('change', { bubbles: true }))
}
it('cancels a late foam download without opening or installing a scene', async () => {
  const { canvas } = canvasFixture()
  let resolve!: (image: HTMLImageElement) => void
  const host = {
    enterRenderMode: vi.fn(),
    setScene: vi.fn(),
    clearScene: vi.fn(),
    currentSceneBinding: null
  }
  const session = openFFTOceanScene(host, canvas, {
    ...small(),
    loadFoam: () =>
      new Promise((r) => {
        resolve = r
      })
  })
  const closing = session.dispose()
  resolve(new Image())
  await expect(session.ready).rejects.toMatchObject({ name: 'AbortError' })
  await closing
  expect(host.enterRenderMode).not.toHaveBeenCalled()
  expect(host.setScene).not.toHaveBeenCalled()
  expect(session.closed).toBe(true)
})
it('rolls back GUI, scene and passes if installation is rejected', async () => {
  const { canvas, stack } = canvasFixture()
  let captured: Awaited<ReturnType<typeof createFFTOceanScene>> | undefined
  const host = {
    enterRenderMode: vi.fn(async () => {}),
    setScene: vi.fn(() => {
      throw Error('install rejected')
    }),
    clearScene: vi.fn(),
    currentSceneBinding: null
  }
  const session = openFFTOceanScene(host, canvas, {
    ...small(),
    mountGUI(setup, c) {
      captured = setup
      return mountFFTOceanSceneGUI(setup, c)
    }
  })
  await expect(session.ready).rejects.toThrow('install rejected')
  expect(captured!.scene.disposed).toBe(true)
  expect(captured!.material.disposed).toBe(true)
  expect(captured!.environment.disposed).toBe(true)
  expect(stack.children.length).toBe(0)
  expect(host.clearScene).toHaveBeenCalledOnce()
  await session.dispose()
})
it('closes a render session when cancellation arrives during enterRenderMode', async () => {
  const { canvas } = canvasFixture()
  let release!: () => void
  const host = {
    enterRenderMode: vi.fn(
      () =>
        new Promise<void>((r) => {
          release = r
        })
    ),
    setScene: vi.fn(),
    clearScene: vi.fn(),
    currentSceneBinding: null
  }
  const session = openFFTOceanScene(host, canvas, small())
  await vi.waitFor(() => expect(host.enterRenderMode).toHaveBeenCalledOnce())
  const closing = session.dispose()
  release()
  await closing
  await expect(session.ready).rejects.toMatchObject({ name: 'AbortError' })
  expect(host.setScene).not.toHaveBeenCalled()
  expect(host.clearScene).toHaveBeenCalledOnce()
})
it('runs the full GUI on Engine, freezes, edits, resumes, exits during baking, and reenters', async () => {
  const { canvas, stack } = canvasFixture(),
    engine = Engine.create(canvas),
    gl = canvas.getContext('webgl')!
  const textures = vi.spyOn(gl, 'createTexture'),
    buffers = vi.spyOn(gl, 'createBuffer'),
    programs = vi.spyOn(gl, 'createProgram'),
    fbos = vi.spyOn(gl, 'createFramebuffer'),
    rbos = vi.spyOn(gl, 'createRenderbuffer'),
    shaders = vi.spyOn(gl, 'createShader')
  onTestFinished(() => {
    vi.restoreAllMocks()
  })
  let session = openFFTOceanScene(engine, canvas, small())
  onTestFinished(async () => {
    await session.dispose()
    engine.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  })
  const setup = await session.ready
  expect(setup.material.getParameter('uShortWaveGeometryStrength')!.value).toBe(0.25)
  expect(setup.material.getParameter('uShortWaveNormalStrength')!.value).toBe(0.5)
  let frame = 0
  const draw = (delta = 1 / 60) => {
    engine.render({
      frameNumber: ++frame,
      timeSeconds: frame / 60,
      deltaSeconds: delta,
      drawingBufferWidth: canvas.width,
      drawingBufferHeight: canvas.height,
      pixelRatio: 1
    })
    expect(gl.getError()).toBe(gl.NO_ERROR)
  }
  const maps = () =>
    Array.from({ length: 4 }, (_, i) =>
      ['uDisplacementMap', 'uGradientMap', 'uDispDerivativeMap'].map(
        (n) =>
          (setup.material.getParameter(n + i)!.value as TextureSamplingBinding)
            .texture as RenderTexture
      )
    ).flat()
  draw()
  await setup.environment.whenIdle()
  draw()
  expect(setup.environment.ready).toBe(true)
  for (let i = 0; i < 4; i++) draw()
  expect(setup.simulation.time).toBeGreaterThan(0)
  const initial = maps()
  expect(new Set(initial).size).toBe(12)
  click(stack, 'Freeze baseline')
  for (let i = 0; i < 32 && setup.simulation.state !== 'frozen'; i++) {
    draw()
    await tick()
  }
  expect(setup.simulation.state).toBe('frozen')
  expect(setup.simulation.time).toBe(5)
  const frozen = maps()
  draw(4)
  expect(maps()).toEqual(frozen)
  expect(setup.simulation.time).toBe(5)
  const loss = gl.getExtension('WEBGL_lose_context')!
  await contextEvent(canvas, 'webglcontextlost', () => loss.loseContext())
  await tick()
  await contextEvent(canvas, 'webglcontextrestored', () => loss.restoreContext())
  for (let i = 0; i < 33; i++) {
    draw()
    await tick()
  }
  await setup.environment.whenIdle()
  draw()
  expect(setup.simulation.state).toBe('frozen')
  expect(setup.environment.ready).toBe(true)
  expect(setup.simulation.time).toBe(5)
  const beforeGainEdit = maps()
  input(stack, 'short-wave geometry strength', '0.75')
  expect(setup.material.getParameter('uShortWaveGeometryStrength')!.value).toBeCloseTo(0.75)
  expect(setup.material.getParameter('uShortWaveNormalStrength')!.value).toBe(0.5)
  input(stack, 'short-wave normal strength', '0.3')
  expect(setup.material.getParameter('uShortWaveNormalStrength')!.value).toBeCloseTo(0.3)
  expect(setup.material.getParameter('uShortWaveGeometryStrength')!.value).toBeCloseTo(0.75)
  expect(setup.simulation.state).toBe('frozen')
  expect(maps()).toEqual(beforeGainEdit)
  input(stack, 'roughness ⭐', '0.2')
  expect(setup.material.getParameter('uRoughness')!.value).toBeCloseTo(0.2)
  // Runtime GUI input changes the simulation and rewarms a frozen history.
  input(stack, 'foamBias', '0.4')
  draw()
  expect(setup.config.layers[0]!.runtime.foamBias).toBeCloseTo(0.4)
  expect(setup.simulation.state).toBe('warming')
  click(stack, 'Resume simulation')
  draw(0.25)
  expect(setup.simulation.state).toBe('live')
  click(stack, 'Apply overcast look')
  draw()
  await setup.environment.whenIdle()
  draw()
  expect(setup.environment.weather).toBe('overcast')
  expect(setup.environment.ready).toBe(true)
  expect(setup.environment.block.get('uDisplayExposure')!.value).toBe(0.9)
  expect(setup.material.getParameter('uShortWaveNormalStrength')!.value).toBe(2)
  click(stack, 'Reset ocean appearance')
  draw()
  expect(setup.material.getParameter('uShortWaveGeometryStrength')!.value).toBe(0.25)
  expect(setup.material.getParameter('uShortWaveNormalStrength')!.value).toBe(0.5)
  expect(setup.config.layers[0]!.runtime.foamBias).toBe(0.55)
  expect(setup.environment.weather).toBe('daylight')
  const output = maps()
  await session.dispose()
  expect(engine.currentSceneBinding).toBeNull()
  expect(stack.children.length).toBe(0)
  expect(output.every((t) => t.disposed)).toBe(true)
  expect(setup.material.disposed).toBe(true)
  session = openFFTOceanScene(engine, canvas, small())
  const next = await session.ready
  draw()
  await next.environment.whenIdle()
  draw()
  expect(next.material.getParameter('uShortWaveGeometryStrength')!.value).toBe(0.25)
  expect(next.material.getParameter('uShortWaveNormalStrength')!.value).toBe(0.5)
  expect(next.scene).not.toBe(setup.scene)
  expect(next.simulation.time).toBeGreaterThan(0)
  expect(stack.children.length).toBe(1)
  expect(next.environment.lastBakeError).toBeNull()
  await session.dispose()
  expect(textures.mock.results.every((r) => !gl.isTexture(r.value))).toBe(true)
  expect(buffers.mock.results.every((r) => !gl.isBuffer(r.value))).toBe(true)
  expect(programs.mock.results.every((r) => !gl.isProgram(r.value))).toBe(true)
  expect(fbos.mock.results.every((r) => !gl.isFramebuffer(r.value))).toBe(true)
  expect(rbos.mock.results.every((r) => !gl.isRenderbuffer(r.value))).toBe(true)
  expect(shaders.mock.results.every((r) => !gl.isShader(r.value))).toBe(true)
}, 120000)
const fullResolutionScene =
  'renders the explicit foam-free reference with four 512 layers and full IBL settings'
it(fullResolutionScene, { tags: ['full-resolution'], timeout: 600_000 }, async () => {
  const { canvas, stack } = canvasFixture(),
    engine = Engine.create(canvas),
    gl = canvas.getContext('webgl')!
  const old = takeFFTOceanSnapshot(DEFAULT_FFT_OCEAN_CONFIG)
  old.materialConfig.roughness = 0.9
  localStorage.setItem('fftOcean.gui.v5.snapshot', JSON.stringify(old))
  const rebuild = vi.spyOn(OceanSimulationPass.prototype, 'rebuildLayerFromPreparedInput')
  onTestFinished(() => {
    rebuild.mockRestore()
  })
  const loadFoam = vi.fn(async () => {
    throw new Error('The open-water preset should not load foam assets')
  })
  const session = openFFTOceanScene(engine, canvas, {
    appearance: 'open-water',
    seed: 1234,
    loadFoam
  })
  onTestFinished(async () => {
    await session.dispose()
    engine.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  })
  const setup = await session.ready
  expect(setup.baselineLayers.map((l) => l.evolutionConfig.fftResolution)).toEqual([
    512, 512, 512, 512
  ])
  expect(loadFoam).not.toHaveBeenCalled()
  expect(rebuild).not.toHaveBeenCalled() // Refreshing the GUI must preserve the initial FFT phases.
  expect(setup.config.surfaceMeshResolution).toBe(512)
  expect(setup.config.layers.map((layer) => layer.grid.size)).toEqual([336, 84, 24, 7])
  expect(setup.material.getParameter('uSlopeVarianceStrength')!.value).toBe(0.1)
  expect(setup.appearance).toBe('open-water')
  expect(setup.environment.weather).toBe('open-water')
  expect(setup.material.getParameter('uRoughness')!.value).toBe(0.055)
  expect(setup.material.getParameter('uUseFoam')!.value).toBe(0)
  expect(setup.material.getParameter('uUseCompleteDerivatives')!.value).toBe(1)
  expect(setup.material.getParameter('uSunShortWaveNormalScale')!.value).toBe(0.5)
  expect(setup.material.getParameter('uOpticsDeepScatterRadiance')!.value).toEqual([
    0.003, 0.06, 0.07
  ])
  expect(setup.environment.block.get('uDisplayExposure')!.value).toBe(0.9)
  let frame = 0
  const draw = () => {
    engine.render({
      frameNumber: ++frame,
      timeSeconds: frame / 60,
      deltaSeconds: 1 / 60,
      drawingBufferWidth: canvas.width,
      drawingBufferHeight: canvas.height,
      pixelRatio: 1
    })
    expect(gl.getError()).toBe(gl.NO_ERROR)
  }
  draw()
  await setup.environment.whenIdle()
  draw()
  expect(setup.environment.ready).toBe(true)
  expect(setup.environment.lastBakeError).toBeNull()
  click(stack, 'Freeze baseline')
  for (let i = 0; i < 32 && setup.simulation.state !== 'frozen'; i++) {
    draw()
    await tick()
  }
  expect(setup.simulation.state).toBe('frozen')
  draw()
  const pixels = new Uint8Array(canvas.width * canvas.height * 4)
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  expect(gl.getError()).toBe(gl.NO_ERROR)
  expect(new Set(pixels).size).toBeGreaterThan(80)
  // 新默认使用同一海上云层 绘制天空和预过滤反射；顶部天空行应有云层变化。
  const skyY = canvas.height - 2
  const skyRow = pixels.slice(skyY * canvas.width * 4, (skyY + 1) * canvas.width * 4)
  expect(new Set(skyRow).size).toBeGreaterThan(16)
  const y = Math.floor(canvas.height * 0.2)
  const row = pixels.slice(y * canvas.width * 4, (y + 1) * canvas.width * 4)
  expect(new Set(row).size).toBeGreaterThan(10)
  const full = (setup.material.getParameter('uDisplacementMap0')!.value as TextureSamplingBinding)
    .texture
  const coarse = (
    setup.material.getParameter('uGeometryDisplacementMap0')!.value as TextureSamplingBinding
  ).texture
  expect(coarse).toBe(full) // 大波频段完全在粗网格通带内，无需重复 IFFT。
  expect(
    (setup.material.getParameter('uGeometryDisplacementMap2')!.value as TextureSamplingBinding)
      .texture
  ).not.toBe(
    (setup.material.getParameter('uDisplacementMap2')!.value as TextureSamplingBinding).texture
  )
  expect(setup.material.getParameter('uLongWaveHeightStrength')!.value).toBe(1)
  expect(setup.material.getParameter('uLocalEmeraldStrength')!.value).toBe(1)
  const emerald = () =>
    (setup.material.getParameter('uEmeraldMask')!.value as TextureSamplingBinding).texture
  const originalMask = emerald()
  draw()
  expect(emerald()).toBe(originalMask) // A frozen, unchanged wave does not rerun the mask pass.
  input(stack, '大中波起伏增益', '0.5')
  draw()
  expect(emerald()).not.toBe(originalMask)
  expect(setup.simulation.state).toBe('frozen')
  // Tweakpane returns 0.49999999999999994 for this step from 1.0. Check the model value
  // reaches the material unmodified, and the exact float32 uploaded to the shader.
  const relief = setup.config.materialConfig.longWaveHeightStrength!
  expect(setup.material.getParameter('uLongWaveHeightStrength')!.value).toBe(relief)
  expect(Math.fround(relief)).toBe(0.5)
  input(stack, '浪体光程透亮', '0')
  expect(setup.material.getParameter('uLocalEmeraldStrength')!.value).toBe(0)
  input(stack, 'short-wave geometry strength', '0.6')
  click(stack, 'Reset ocean appearance')
  expect(setup.material.getParameter('uShortWaveGeometryStrength')!.value).toBe(0.56)
  expect(setup.material.getParameter('uShortWaveNormalStrength')!.value).toBe(0.5)
  expect(setup.material.getParameter('uUseFoam')!.value).toBe(0)
  expect(setup.environment.weather).toBe('open-water')
  expect(setup.environment.block.get('uDisplayExposure')!.value).toBe(0.9)
  expect(setup.material.getParameter('uLongWaveHeightStrength')!.value).toBe(1)
  expect(setup.material.getParameter('uLocalEmeraldStrength')!.value).toBe(1)
  for (let i = 0; i < 32 && setup.simulation.state !== 'frozen'; i++) {
    draw()
    await tick()
  }
  const loss = gl.getExtension('WEBGL_lose_context')!
  await contextEvent(canvas, 'webglcontextlost', () => loss.loseContext())
  await tick()
  await contextEvent(canvas, 'webglcontextrestored', () => loss.restoreContext())
  for (let i = 0; i < 33; i++) {
    draw()
    await tick()
  }
  await setup.environment.whenIdle()
  draw()
  expect(setup.environment.ready).toBe(true)
  expect(setup.simulation.state).toBe('frozen')
  expect(setup.material.getParameter('uLocalEmeraldStrength')!.value).toBe(1)
})

it('installs the open sea waves, sky, controls and whitecap history by default', async () => {
  const { canvas } = canvasFixture()
  const engine = Engine.create(canvas)
  const gl = canvas.getContext('webgl')!
  const session = openFFTOceanScene(engine, canvas)
  onTestFinished(async () => {
    await session.dispose()
    engine.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  })
  const setup = await session.ready
  expect(setup.appearance).toBe('open-sea')
  expect(setup.environment.weather).toBe('open-sea')
  expect(setup.config.surfaceMeshResolution).toBe(768)
  expect(setup.config.layers.map((layer) => layer.grid.fftResolution)).toEqual([256, 256, 256, 128])
  expect(setup.openSeaPlayback?.riseMeters).toBeCloseTo(0.052)
  const panel = document.querySelector('details.ocean-controls')
  expect(panel?.querySelector('summary')?.textContent).toContain('开阔海面')
  engine.render({
    frameNumber: 1,
    timeSeconds: 0,
    deltaSeconds: 0,
    drawingBufferWidth: canvas.width,
    drawingBufferHeight: canvas.height,
    pixelRatio: 1
  })
  expect(setup.material.getParameter('uBreakers')?.type).toBe('texture2D')
  expect(gl.getError()).toBe(gl.NO_ERROR)
  await setup.environment.whenIdle()
  await session.dispose()
  expect(panel!.isConnected).toBe(false)
}, 120000)

it('opens the navy water with sparse whitecaps and freezes its original water for comparison', async () => {
  const { canvas } = canvasFixture()
  const engine = Engine.create(canvas)
  const gl = canvas.getContext('webgl')!
  const unmount = mountRootSceneToggle('games202')
  let leaveScene: Awaited<ReturnType<typeof loadNavySeaScene>> | undefined
  onTestFinished(async () => {
    try {
      await leaveScene?.()
    } finally {
      unmount()
      engine.dispose()
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  })

  const link = document.querySelector<HTMLAnchorElement>('nav a[href*="scene=ocean-navy"]')
  expect(link?.textContent).toBe('深蓝风浪')
  expect(readRootScene(new URL(link!.href).searchParams)).toBe('ocean-navy')
  await engine.loadScene(async (context) => {
    leaveScene = await loadNavySeaScene(context)
  })
  const panel = document.querySelector('details.ocean-controls')
  expect(panel?.querySelector<HTMLSelectElement>('[aria-label="海面版本"]')?.value).toBe('june')
  expect(panel?.querySelector<HTMLSelectElement>('[aria-label="参与几何的波层"]')?.value).toBe(
    'both'
  )
  const mode = panel!.querySelector<HTMLSelectElement>('[aria-label="材质"]')!
  expect(mode.selectedOptions[0]?.text).toBe('水面 + 稀疏白沫')
  engine.render({
    frameNumber: 1,
    timeSeconds: 0,
    deltaSeconds: 0,
    drawingBufferWidth: canvas.width,
    drawingBufferHeight: canvas.height,
    pixelRatio: 1
  })
  expect(gl.getError()).toBe(gl.NO_ERROR)
  mode.value = '2'
  mode.dispatchEvent(new Event('change'))
  expect(mode.selectedOptions[0]?.text).toBe('原水面 · 无沫')
  expect(panel!.querySelector('#pause')?.getAttribute('aria-pressed')).toBe('true')
  expect(mode.querySelector('option[value="8"]')?.textContent).toBe('仅看白沫分布')
  await leaveScene?.()
  expect(panel!.isConnected).toBe(false)
}, 120000)
