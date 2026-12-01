import { expect, it, onTestFinished } from 'vitest'
import { page } from 'vitest/browser'
import { Vector3 } from 'three'
import { Engine } from '@/engine'
import { FrameClock } from '@/renderers/FrameClock'
import { Mesh } from '@/rendering/scene/Mesh'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { createHW4Scene } from '@/scenes/games202/hw4/createHW4Scene'
import { loadHW4Scene } from '@/scenes/games202/hw4/loadHW4Scene'

const width = 1280
const height = 720

function readFrame(gl: WebGLRenderingContext) {
  const pixels = new Uint8Array(width * height * 4)
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  expect(gl.getError()).toBe(gl.NO_ERROR)
  return pixels
}

function maxRGBDifference(a: Uint8Array, b: Uint8Array, i: number) {
  return Math.max(
    Math.abs(a[i]! - b[i]!),
    Math.abs(a[i + 1]! - b[i + 1]!),
    Math.abs(a[i + 2]! - b[i + 2]!)
  )
}

function compareBall(
  old: Uint8Array,
  current: Uint8Array,
  background: Uint8Array,
  cx: number,
  cy: number
) {
  let interior = 0,
    changed = 0,
    luminanceDelta = 0
  let oldBoundary = 0,
    boundaryChanges = 0
  // A 90px window at either camera pose contains one whole model including its base.
  for (let y = cy - 45; y <= cy + 45; y++) {
    for (let x = cx - 45; x <= cx + 45; x++) {
      const i = (y * width + x) * 4
      const covered = maxRGBDifference(old, background, i) > 8
      if (covered) oldBoundary++
      if (covered !== maxRGBDifference(current, background, i) > 8) boundaryChanges++
      if (
        !covered ||
        ![-2, 2, -2 * width, 2 * width].every(
          (d) => maxRGBDifference(old, background, i + 4 * d) > 8
        )
      )
        continue
      interior++
      if (maxRGBDifference(old, current, i) > 2) changed++
      luminanceDelta +=
        0.2126 * (current[i]! - old[i]!) +
        0.7152 * (current[i + 1]! - old[i + 1]!) +
        0.0722 * (current[i + 2]! - old[i + 2]!)
    }
  }
  expect(interior).toBeGreaterThan(500)
  expect(boundaryChanges / oldBoundary).toBeLessThan(0.01)
  expect(changed / interior).toBeLessThan(0.01)
  return luminanceDelta / interior
}

it('matches legacy rendering for all ten real ball models at the front and orbit camera poses', async () => {
  await page.viewport(width, height)
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const engine = Engine.create(canvas, { pixelRatio: () => 1 })
  const gl = canvas.getContext('webgl')!
  const clock = new FrameClock(gl)
  let closeLegacy: (() => void) | undefined
  onTestFinished(() => {
    closeLegacy?.()
    engine.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.remove()
    document.getElementById('performance-monitor')?.remove()
  })
  await engine.loadScene(async (ctx) => {
    closeLegacy = await loadHW4Scene(ctx)
  })
  expect([gl.drawingBufferWidth, gl.drawingBufferHeight]).toEqual([width, height])
  const poses = [0, 0.2].map((yaw) => {
    const position: [number, number, number] = [30 + 80 * Math.sin(yaw), 0, 80 * Math.cos(yaw)]
    engine.camera.position.set(...position)
    engine.camera.lookAt(30, 0, 0)
    engine.camera.updateMatrixWorld()
    const centers = [0, -15].map((y) =>
      [0, 15, 30, 45, 60].map((x) => {
        const p = new Vector3(x, y + 2.8, 0).project(engine.camera)
        return [Math.round(((p.x + 1) * width) / 2), Math.round(((p.y + 1) * height) / 2)] as const
      })
    )
    engine.legacyRenderer.render(clock.tick())
    return { yaw, position, centers, old: readFrame(gl) }
  })
  closeLegacy!()
  closeLegacy = undefined
  engine.legacyRenderer.clearRenderPasses()
  await engine.enterRenderMode()
  const setup = await createHW4Scene(new AbortController().signal)
  engine.setScene(setup)
  const balls = setup.scene.children.filter(
    (node): node is Mesh => node instanceof Mesh && node.material.queue === 'opaque'
  )
  expect(balls).toHaveLength(40)
  expect(new Set(balls.map((m) => m.geometry)).size).toBe(4)
  expect(new Set(balls.map((m) => m.material)).size).toBe(10)
  const lut = balls
    .find((m) => m.name.startsWith('Kulla-Conty/'))!
    .material.getParameter('uEavgLut')
  if (lut?.type !== 'texture2D' || !(lut.value instanceof DataTexture2D))
    throw new Error('Missing HW4 average energy table')
  const pixels = lut.value.copySource()
  expect(pixels.data[(19 * 128 + 64) * 4]).toBe(248)
  const frame = {
    frameNumber: 0,
    timeSeconds: 0,
    deltaSeconds: 0,
    drawingBufferWidth: width,
    drawingBufferHeight: height,
    pixelRatio: 1
  }
  for (const { position, yaw, centers, old } of poses) {
    setup.camera.transform.setPosition(position)
    setup.camera.transform.setRotation([0, yaw, 0])
    engine.render(frame)
    const current = readFrame(gl)
    for (const mesh of balls) mesh.visible = false
    engine.render(frame)
    const background = readFrame(gl)
    for (const mesh of balls) mesh.visible = true
    let mismatches = 0
    for (let i = 0; i < old.length; i += 4) if (maxRGBDifference(old, current, i) > 2) mismatches++
    expect(mismatches / (width * height)).toBeLessThan(0.001)
    const means = centers.map((row) =>
      row.map(([x, y]) => compareBall(old, current, background, x, y))
    )
    for (let col = 0; col < 5; col++)
      expect(Math.abs(means[1]![col]! - means[0]![col]!)).toBeLessThan(1)
  }
}, 60000)
