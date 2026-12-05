import { expect, it, onTestFinished } from 'vitest'
import { page } from 'vitest/browser'
import { Engine } from '@/engine'
import { openFFTOceanScene } from '@/scenes/water/fftOcean/loadFFTOceanScene'
import { loadFFTOceanScene as loadLegacy } from '@/scenes/water/fftOcean/loadFFTOceanScene-multi-layers-v4'
import { DEFAULT_FFT_OCEAN_CONFIG as config } from '@/scenes/water/fftOcean/_config/fftOceanSceneConfig-MultiLayers'

it('matches the legacy frozen ocean in reflection, underwater, foam and composite views', async () => {
  const oldURL = location.href
  const storage = localStorage.getItem('fftOcean.gui.v5.snapshot')
  localStorage.removeItem('fftOcean.gui.v5.snapshot')
  history.replaceState(null, '', location.pathname + '?seed=1234&stage=1')
  const stack = document.createElement('div')
  stack.id = 'gui-stack'
  document.body.append(stack)
  const before = {
    resolution: config.surfaceMeshResolution,
    layers: config.layers.map((l) => l.grid.fftResolution)
  }
  // Same geometry and frequency samples on both paths; production sizes have a separate acceptance.
  config.surfaceMeshResolution = 64
  config.layers.forEach((l) => {
    l.grid.fftResolution = 32
  })
  const oldCanvas = document.createElement('canvas'),
    canvas = document.createElement('canvas')
  document.body.append(oldCanvas, canvas)
  const oldEngine = Engine.create(oldCanvas),
    engine = Engine.create(canvas)
  const session = openFFTOceanScene(engine, canvas, { seed: 1234, appearance: 'legacy' })
  const gl = canvas.getContext('webgl')!,
    oldGL = oldCanvas.getContext('webgl')!
  onTestFinished(async () => {
    await session.dispose()
    engine.dispose()
    oldEngine.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    oldGL.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.remove()
    oldCanvas.remove()
    stack.remove()
    config.surfaceMeshResolution = before.resolution
    config.layers.forEach((l, i) => {
      l.grid.fftResolution = before.layers[i]!
    })
    history.replaceState(null, '', oldURL)
    if (storage === null) localStorage.removeItem('fftOcean.gui.v5.snapshot')
    else localStorage.setItem('fftOcean.gui.v5.snapshot', storage)
  })
  const setup = await session.ready
  await oldEngine.loadScene(loadLegacy)
  const panes = Array.from(stack.children)
  const newPane = panes[0]!,
    oldPane = panes[1]!
  function button(p: Element, title: string) {
    const b = Array.from(p.querySelectorAll('button')).find((b) => b.textContent === title)
    expect(b).toBeDefined()
    b!.click()
  }
  let frame = 0
  const oldDraw = () =>
    oldEngine.legacyRenderer.render({
      frame: ++frame,
      elapsedTime: frame / 60,
      deltaTime: 1 / 60,
      resolution: { width: canvas.width, height: canvas.height },
      mouse: { x: 0, y: 0, clickX: 0, clickY: 0, pressed: false },
      textureUnitCounter: 0
    })
  const draw = () =>
    engine.render({
      frameNumber: ++frame,
      timeSeconds: frame / 60,
      deltaSeconds: 1 / 60,
      drawingBufferWidth: canvas.width,
      drawingBufferHeight: canvas.height,
      pixelRatio: 1
    })
  for (let i = 0; i < 33; i++) {
    oldDraw()
    draw()
    await new Promise<void>((r) => requestAnimationFrame(() => r()))
  }
  await setup.environment.whenIdle()
  draw()
  expect(setup.simulation.state).toBe('frozen')
  expect(setup.environment.ready).toBe(true)
  function view(p: Element, mode: number) {
    const row = Array.from(p.querySelectorAll('.tp-lblv')).find(
      (r) => r.querySelector('.tp-lblv_l')?.textContent === 'optics view'
    )!
    const select = row.querySelector('select')!
    select.selectedIndex = mode
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const read = (g: WebGLRenderingContext) => {
    const a = new Uint8Array(g.canvas.width * g.canvas.height * 4)
    g.readPixels(0, 0, g.canvas.width, g.canvas.height, g.RGBA, g.UNSIGNED_BYTE, a)
    expect(g.getError()).toBe(g.NO_ERROR)
    return a
  }
  button(newPane, 'Reset ocean appearance')
  button(oldPane, 'Reset ocean appearance')
  for (let i = 0; i < 33; i++) {
    oldDraw()
    draw()
    await new Promise<void>((r) => requestAnimationFrame(() => r()))
  }
  await setup.environment.whenIdle()
  const metrics = []
  for (const mode of [5, 4, 19, 14, 0]) {
    view(newPane, mode)
    view(oldPane, mode)
    oldDraw()
    const a = read(oldGL)
    draw()
    const b = read(gl)
    let total = 0,
      max = 0,
      count = 0,
      changed = 0
    // Water region excludes the old sun visualizer and edge silhouettes.
    for (let y = 10; y < canvas.height * 0.45; y++)
      for (let x = (canvas.width * 0.2) | 0; x < canvas.width * 0.8; x++)
        for (let c = 0; c < 3; c++) {
          const i = (y * canvas.width + x) * 4 + c,
            d = Math.abs(a[i]! - b[i]!)
          total += d
          max = Math.max(max, d)
          count++
          if (d > 2) changed++
        }
    metrics.push({ mode, mean: total / count, max, changedFraction: changed / count })
  }
  console.log('OLD_NEW_FROZEN_COMPARISON', JSON.stringify(metrics))
  // Small rounding differences are allowed; a direction, channel or display mismatch is not.
  metrics.forEach((m) => {
    expect(m.mean, 'mode ' + m.mode).toBeLessThan(1)
    expect(m.changedFraction, 'mode ' + m.mode).toBeLessThan(0.03)
  })
  stack.style.display = 'none'
  await page.screenshot({
    path: '/Users/zhanghaoting/code-projects/Games/GAMES202/Homework/refactored-games202-project/codex-workspace/codex-fft-ocean-reference-plan/2026-11-25-short-wave-gains-integration/verification/legacy-comparison.png',
    element: canvas
  })
}, 300000)
