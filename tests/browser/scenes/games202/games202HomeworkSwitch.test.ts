import { expect, it, onTestFinished, vi } from 'vitest'
import { page } from 'vitest/browser'
import { Engine } from '@/engine'
import { loadGames202Scenes } from '@/scenes/games202/loadGames202Scene'

it('draws every Games202 menu entry without rendering or clearing legacy passes', async () => {
  await page.viewport(640, 360)
  const canvas = document.createElement('canvas')
  const stack = document.createElement('div')
  stack.id = 'gui-stack'
  document.body.append(canvas, stack)
  const engine = Engine.create(canvas, { pixelRatio: () => 1 })
  const gl = canvas.getContext('webgl')!
  const legacyRender = vi.spyOn(engine.legacyRenderer, 'render')
  const legacyClear = vi.spyOn(engine.legacyRenderer, 'clearRenderPasses')
  const drawElements = vi.spyOn(gl, 'drawElements')
  const drawArrays = vi.spyOn(gl, 'drawArrays')
  let close: (() => Promise<void>) | undefined
  onTestFinished(async () => {
    engine.stop()
    try {
      await close?.()
    } finally {
      legacyRender.mockRestore()
      legacyClear.mockRestore()
      drawElements.mockRestore()
      drawArrays.mockRestore()
      try {
        engine.dispose()
      } finally {
        gl.getExtension('WEBGL_lose_context')?.loseContext()
        canvas.remove()
        stack.remove()
        document.getElementById('performance-monitor')?.remove()
      }
    }
  })

  await engine.init()
  await engine.loadScene(async (ctx) => {
    close = await loadGames202Scenes(ctx)
  })
  engine.start()
  const menu = Array.from(stack.querySelectorAll('select')).find((select) =>
    Array.from(select.options).some((option) => option.value === 'Deferred/Lambert')
  )
  if (!menu) throw new Error('Games202 homework selector is missing')
  expect(menu.value).toBe('HW2')

  async function waitForDraw(sceneName: string) {
    await vi.waitFor(() => expect(engine.currentSceneBinding?.scene.name).toBe(sceneName), {
      timeout: 20000
    })
    const scene = engine.currentSceneBinding!.scene
    // Only count draws made after this particular scene is installed.
    drawElements.mockClear()
    drawArrays.mockClear()
    await vi.waitFor(
      () =>
        expect(drawElements.mock.calls.length + drawArrays.mock.calls.length).toBeGreaterThan(0),
      { timeout: 10000 }
    )
    expect(engine.currentSceneBinding?.scene).toBe(scene)
    expect(engine.running).toBe(true)
    expect(engine.lastFailure).toBeNull()
    expect(engine.lastSceneCleanupFailure).toBeNull()
    expect(engine.lastPipelineCleanupFailure).toBeNull()
    expect(legacyRender).not.toHaveBeenCalled()
    expect(legacyClear).not.toHaveBeenCalled()
    return scene
  }

  const defaultScene = 'CornellBox / Mary / Shadowed'
  let current = await waitForDraw(defaultScene)
  for (const [homework, sceneName] of [
    ['HW1', 'HW1 / Mary + Floor / Hard Shadow'],
    ['HW3', 'HW3 / Cave'],
    ['HW4', 'HW4 / Cook-Torrance + Kulla-Conty'],
    ['Deferred/Lambert', 'Deferred / Lambert + Hard Shadow / Floor + Box'],
    ['HW2', defaultScene]
  ] as const) {
    const previous = current
    await page.elementLocator(menu).selectOptions(homework)
    current = await waitForDraw(sceneName)
    expect(previous.disposed).toBe(true)
  }

  engine.stop()
  await close!()
  close = undefined
  expect(current.disposed).toBe(true)
  expect(engine.currentSceneBinding).toBeNull()
  expect(() => engine.assertLegacyMode()).not.toThrow()
  // Engine.dispose() performs its own application-level cleanup after these assertions.
  expect(legacyRender).toHaveBeenCalledTimes(0)
  expect(legacyClear).toHaveBeenCalledTimes(0)
}, 90000)
