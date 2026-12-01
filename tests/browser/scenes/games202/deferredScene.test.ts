import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { mat4, vec4 } from 'gl-matrix'
import { Engine } from '@/engine'
import { openDeferredSceneSession } from '@/gui/games202/openDeferredSceneSession'
import { Renderer } from '@/rendering/Renderer'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import { RenderPipeline } from '@/rendering/passes/RenderPipeline'
import { GBufferPass } from '@/rendering/passes/GBufferPass'
import { Mesh } from '@/rendering/scene/Mesh'
import { createDeferredScene } from '@/scenes/games202/deferred/createDeferredScene'
import type { SceneContext } from '@/scenes/types/SceneContext'

/**
 * 将指定的地面世界点投影到 readPixels 的左下角坐标系。
 * 用独立相机矩阵定位像素，不从受测阴影矩阵反推期望结果。
 */
function floorPixel(
  f: Awaited<ReturnType<typeof fixture>>,
  pixels: Uint8Array,
  width: number,
  height: number,
  point: readonly [number, number, number]
): number[] {
  const world = mat4.create()
  f.camera.copyWorldMatrixTo(world)
  const view = mat4.invert(mat4.create(), world)!
  const projection = mat4.create()
  f.camera.copyProjectionMatrixTo(projection)
  const clip = vec4.transformMat4(
    vec4.create(),
    [...point, 1],
    mat4.multiply(mat4.create(), projection, view)
  )
  const x = Math.floor(((clip[0] / clip[3]) * 0.5 + 0.5) * width)
  const y = Math.floor(((clip[1] / clip[3]) * 0.5 + 0.5) * height)
  expect(x).toBeGreaterThanOrEqual(0)
  expect(x).toBeLessThan(width)
  expect(y).toBeGreaterThanOrEqual(0)
  expect(y).toBeLessThan(height)
  return Array.from(pixels.slice((y * width + x) * 4, (y * width + x) * 4 + 3))
}

/** 独立数值：128/255 线性反射率 × 5/sqrt(50)，精确显示编码约为 161。 */
function expectLitFloor(rgb: number[]): void {
  for (const value of rgb) expect(Math.abs(value - 161)).toBeLessThanOrEqual(3)
}

describe('Deferred hard shadow real GPU', () => {
  /**
   * @remarks
   * [DESIGN-WEIGHT:3][deferred-shadow-view-to-light]
   * 左后方地面点在方块投影内；镜像移动光源后遮挡应转到右侧。
   * 没有深度比较、误用相机坐标、读取旧图，都会产生错误像素。
   */
  it('方块投影落在地面，移动光源后阴影随之移动', async () => {
    const f = await fixture()
    let pixels = f.render(128, 128)
    expect(floorPixel(f, pixels, 128, 128, [-1.8, 0, -1.2])).toEqual([0, 0, 0])
    expectLitFloor(floorPixel(f, pixels, 128, 128, [1.8, 0, -1.2]))
    f.light.transform.setPosition([-3, 5, 4])
    pixels = f.render(128, 128)
    expectLitFloor(floorPixel(f, pixels, 128, 128, [-1.8, 0, -1.2]))
    expect(floorPixel(f, pixels, 128, 128, [1.8, 0, -1.2])).toEqual([0, 0, 0])
  })

  /** caster 开关只影响深度生产，不影响该模型继续写入 GBuffer。 */
  it('关闭方块投影后地面恢复光照，方块仍然可见', async () => {
    const f = await fixture()
    const box = f.scene.children.find(
      (node) => node instanceof Mesh && node.name === 'Deferred box'
    ) as Mesh
    expect(floorPixel(f, f.render(128, 128), 128, 128, [-1.8, 0, -1.2])).toEqual([0, 0, 0])
    box.castShadow = false
    const pixels = f.render(128, 128)
    expectLitFloor(floorPixel(f, pixels, 128, 128, [-1.8, 0, -1.2]))
    expectFront(pixels, 128, 128)
  })

  /** 关闭阴影不能连 Lambert 一起关闭，也不能留下上帧的贴图绑定效果。 */
  it('关闭灯光投影保留直接光照', async () => {
    const f = await fixture()
    f.render(128, 128)
    f.light.castShadow = false
    expectLitFloor(floorPixel(f, f.render(128, 128), 128, 128, [-1.8, 0, -1.2]))
  })

  /** 相机改变只改变观察方式；同一世界点是否被光遮挡不应改变。 */
  it('移动相机及 resize 后，阴影仍在相同世界位置', async () => {
    const f = await fixture()
    f.render(128, 128)
    f.camera.transform.setPosition([0, 5, 7])
    f.camera.transform.setRotation([-Math.atan2(4, 7), 0, 0])
    f.light.shadow!.setMapSize(256)
    const pixels = f.render(96, 80)
    expect(floorPixel(f, pixels, 96, 80, [-1.8, 0, -1.2])).toEqual([0, 0, 0])
    expectLitFloor(floorPixel(f, pixels, 96, 80, [1.8, 0, -1.2]))
    expect(f.light.shadow!.target.width).toBe(256)
  })

  /** 视锥外不能靠 CLAMP_TO_EDGE 得到边缘阴影，必须在采样前明确当作可见。 */
  it('灯光覆盖范围外保持受光', async () => {
    const f = await fixture()
    f.render(128, 128)
    f.light.shadow!.setExtent(0.2, 0.1, 20)
    expectLitFloor(floorPixel(f, f.render(128, 128), 128, 128, [-1.8, 0, -1.2]))
  })
})

/** 真实 SceneSetup/Renderer/Backend/GPU，不用手工 RenderItem 代替场景提取。 */
async function fixture() {
  const result = await createDeferredScene(new AbortController().signal)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 64
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'test/Deferred scene', {
    antialias: false,
    preserveDrawingBuffer: true
  })
  const gl = canvas.getContext('webgl')!
  const pipeline = new RenderPipeline()
  for (const pass of result.passes) pipeline.addPass(pass)
  const renderer = new Renderer(backend, pipeline, new RenderListBuilder())
  onTestFinished(() => {
    try {
      renderer.dispose()
    } finally {
      result.scene.dispose()
      if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext()
      canvas.remove()
    }
  })
  for (const name of ['WEBGL_draw_buffers', 'OES_texture_float', 'WEBGL_color_buffer_float']) {
    if (!gl.getExtension(name)) throw new Error('GPU acceptance requires ' + name)
  }
  let frameNumber = 0
  function render(width = 64, height = 64): Uint8Array {
    backend.resizeDrawingBuffer(width, height, 1)
    const { camera } = result
    camera.setPerspective({
      fovY: camera.fovY,
      aspect: width / height,
      near: camera.near,
      far: camera.far
    })
    renderer.render({
      scene: result.scene,
      camera,
      frame: {
        frameNumber: ++frameNumber,
        timeSeconds: frameNumber / 60,
        deltaSeconds: 1 / 60,
        drawingBufferWidth: width,
        drawingBufferHeight: height,
        pixelRatio: 1
      }
    })
    const pixels = new Uint8Array(width * height * 4)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    expect(gl.getError()).toBe(gl.NO_ERROR)
    return pixels
  }
  return { ...result, canvas, gl, backend, render }
}

/** 独立手算：front cosine=4/sqrt(50)，intensity=PI 抵消 Lambert 的 PI。 */
function expectFront(pixels: Uint8Array, width: number, height: number): void {
  const offset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4
  const expected = [179, 94, 68]
  for (let c = 0; c < 3; c++)
    expect(Math.abs(pixels[offset + c]! - expected[c]!)).toBeLessThanOrEqual(2)
}

/** 事件监听先登记；超时显式失败，不将缺失恢复事件当作跳过成功。 */
async function contextEvent(
  canvas: HTMLCanvasElement,
  name: string,
  trigger: () => void
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      canvas.removeEventListener(name, done)
      reject(new Error('timeout: ' + name))
    }, 10000)
    function done() {
      clearTimeout(timeout)
      resolve()
    }
    canvas.addEventListener(name, done, { once: true })
    trigger()
  })
}

describe('Deferred scene real GPU', () => {
  /** 把地面放在后提交，深度测试仍应保留前方橙色方块。 */
  it('地面后画也不会盖过方块，画面含灰色地面和橙色模型', async () => {
    const f = await fixture()
    const floor = f.scene.children.find(
      (node) => node instanceof Mesh && node.name === 'Deferred floor'
    )!
    floor.removeFromParent()
    f.scene.add(floor)
    const pixels = f.render()
    expectFront(pixels, 64, 64)
    let gray = 0,
      orange = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (
        pixels[i]! > 80 &&
        Math.abs(pixels[i]! - pixels[i + 1]!) < 3 &&
        Math.abs(pixels[i + 1]! - pixels[i + 2]!) < 3
      )
        gray++
      if (pixels[i]! > pixels[i + 1]! + 30 && pixels[i + 1]! > pixels[i + 2]! + 10) orange++
    }
    expect(gray).toBeGreaterThan(100)
    expect(orange).toBeGreaterThan(100)
  })

  /** 删除逐帧灯光提取或忘记 resize 附件都会失败。 */
  it('灯光归零后无旧光照，恢复强度与 resize 后重新生产', async () => {
    const f = await fixture()
    expectFront(f.render(), 64, 64)
    f.light.setIntensity(0)
    const dark = f.render()
    for (let i = 0; i < dark.length; i += 4) expect([...dark.slice(i, i + 3)]).toEqual([0, 0, 0])
    f.light.setIntensity(Math.PI)
    expectFront(f.render(80, 48), 80, 48)
    const target = f.passes.find((pass) => pass instanceof GBufferPass)!.target
    expect(target.width).toBe(80)
    expect(target.height).toBe(48)
  })

  /** CPU Scene/Pass 保留，恢复只重建 GPU 表示；生产者必须重新画全部附件。 */
  it('context 恢复后的首个新帧重新生产同一画面', async () => {
    const f = await fixture()
    const before = f.render()
    const lose = f.gl.getExtension('WEBGL_lose_context')
    if (!lose) throw new Error('WEBGL_lose_context required')
    await contextEvent(f.canvas, 'webglcontextlost', () => lose.loseContext())
    expect(f.backend.ready).toBe(false)
    expect(f.scene.disposed).toBe(false)
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    await contextEvent(f.canvas, 'webglcontextrestored', () => lose.restoreContext())
    await vi.waitFor(() => expect(f.backend.ready).toBe(true))
    expect(f.render()).toEqual(before)
  }, 30000)

  /** 真正 Engine rAF/GUI/同一 context；不在测试里替换 setScene 或 Backend。 */
  it('真实 Engine 进入、退出并再次进入，旧模式只在退出后获准', async () => {
    const canvas = document.createElement('canvas')
    canvas.style.width = canvas.style.height = '64px'
    const stack = document.createElement('div')
    stack.id = 'gui-stack'
    document.body.append(canvas, stack)
    const engine = Engine.create(canvas)
    const gl = canvas.getContext('webgl')!
    const legacy = vi.spyOn(engine.legacyRenderer, 'render')
    const createFBO = vi.spyOn(gl, 'createFramebuffer')
    const failures: unknown[] = []
    let close: (() => void) | undefined
    let context!: SceneContext
    onTestFinished(() => {
      try {
        close?.()
      } finally {
        engine.dispose()
        legacy.mockRestore()
        createFBO.mockRestore()
        gl.getExtension('WEBGL_lose_context')?.loseContext()
        canvas.remove()
        stack.remove()
        document.getElementById('performance-monitor')?.remove()
      }
    })
    await engine.loadScene(async (ctx) => {
      context = ctx
      close = await openDeferredSceneSession(ctx, (error) => failures.push(error))
    })
    engine.start()
    await vi.waitFor(() => expect(createFBO).toHaveBeenCalled(), { timeout: 10000 })
    const previous = engine.currentSceneBinding!.scene
    expect(engine.lastFailure).toBeNull()
    expect(legacy).not.toHaveBeenCalled()
    engine.stop()
    close!()
    close = undefined
    expect(previous.disposed).toBe(true)
    expect(() => engine.assertLegacyMode()).not.toThrow()
    const count = createFBO.mock.calls.length
    close = await openDeferredSceneSession(context, (error) => failures.push(error))
    engine.start()
    await vi.waitFor(() => expect(createFBO.mock.calls.length).toBeGreaterThan(count), {
      timeout: 10000
    })
    expect(engine.currentSceneBinding!.scene).not.toBe(previous)
    expect(engine.lastFailure).toBeNull()
    expect(failures).toEqual([])
    expect(legacy).not.toHaveBeenCalled()
    engine.stop()
  }, 30000)
})
