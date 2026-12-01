import { expect, it, onTestFinished } from 'vitest'
import { page } from 'vitest/browser'
import { Engine } from '@/engine'
import { FrameClock } from '@/renderers/FrameClock'
import { Mesh } from '@/rendering/scene/Mesh'
import { createHW3Scene } from '@/scenes/games202/hw3/cave/createHW3Scene'
import { loadHW3Scene } from '@/scenes/games202/hw3/cave/loadHW3Scene'

it('reproduces the visible Cave pixels from both legacy camera poses and renders optional cast shadows', async () => {
  const width = 640,
    height = 360
  await page.viewport(width, height)
  const canvas = document.createElement('canvas')
  const stack = document.createElement('div')
  stack.id = 'gui-stack'
  document.body.append(canvas, stack)
  const engine = Engine.create(canvas, { pixelRatio: () => 1 })
  const gl = canvas.getContext('webgl')!
  const clock = new FrameClock(gl)
  let closeLegacy: (() => void) | undefined
  onTestFinished(() => {
    closeLegacy?.()
    engine.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.remove()
    stack.remove()
    document.getElementById('performance-monitor')?.remove()
  })
  function pixels() {
    const rgba = new Uint8Array(width * height * 4)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
    expect(gl.getError()).toBe(gl.NO_ERROR)
    return rgba
  }
  await engine.loadScene(async (ctx) => {
    closeLegacy = await loadHW3Scene(ctx)
  })
  expect([gl.drawingBufferWidth, gl.drawingBufferHeight]).toEqual([width, height])
  const poses = [0, 0.2].map((angle) => {
    const position: [number, number, number] = [
      30 * (Math.cos(angle) + Math.sin(angle)),
      10,
      30 * (Math.cos(angle) - Math.sin(angle))
    ]
    engine.camera.position.set(...position)
    engine.camera.lookAt(0, 10, 0)
    engine.camera.updateMatrixWorld()
    engine.legacyRenderer.render(clock.tick())
    // The original shadow pass can leave INVALID_OPERATION on this GPU.
    expect([gl.NO_ERROR, gl.INVALID_OPERATION]).toContain(gl.getError())
    return { position, angle, before: pixels() }
  })
  closeLegacy!()
  closeLegacy = undefined
  engine.legacyRenderer.clearRenderPasses()
  await engine.enterRenderMode()
  const setup = await createHW3Scene(new AbortController().signal)
  engine.setScene(setup)
  expect(setup.passes.map((p) => p.name)).toEqual([
    'ShadowMapPass',
    'GBufferPass',
    'ScreenSpaceDiffuseLightingPass'
  ])
  const meshes = setup.scene.children.filter((m): m is Mesh => m instanceof Mesh)
  expect(meshes).toHaveLength(12)
  expect(
    meshes.every(
      (m) =>
        m.geometry.getAttribute('tangent')?.itemSize === 4 &&
        m.material.getParameter('uNormalMap')?.type === 'texture2D'
    )
  ).toBe(true)
  expect(setup.camera.transform.position).toEqual([30, 10, 30])
  expect(setup.light.castShadow).toBe(false)
  const frame = {
    frameNumber: 1,
    timeSeconds: 0,
    deltaSeconds: 0,
    drawingBufferWidth: width,
    drawingBufferHeight: height,
    pixelRatio: 1
  }
  for (const { position, angle, before } of poses) {
    if (angle) {
      setup.camera.transform.setPosition(position)
      setup.camera.transform.setRotation([0, Math.PI / 4 + angle, 0])
    }
    engine.render(frame)
    const after = pixels()
    let visible = 0,
      changed = 0
    for (let i = 0; i < after.length; i += 4) {
      if (before[i] || before[i + 1] || before[i + 2] || after[i] || after[i + 1] || after[i + 2])
        visible++
      if (
        Math.abs(before[i]! - after[i]!) > 2 ||
        Math.abs(before[i + 1]! - after[i + 1]!) > 2 ||
        Math.abs(before[i + 2]! - after[i + 2]!) > 2
      )
        changed++
    }
    expect(visible).toBeGreaterThan(4000)
    expect(changed / visible).toBeLessThan(0.01)
  }
  setup.light.castShadow = true
  engine.render(frame)
  const shadowed = pixels()
  setup.light.castShadow = false
  engine.render(frame)
  const lit = pixels()
  let darkened = 0
  for (let i = 0; i < lit.length; i += 4) if (lit[i]! - shadowed[i]! > 20) darkened++
  expect(darkened).toBeGreaterThan(300)
}, 60000)
