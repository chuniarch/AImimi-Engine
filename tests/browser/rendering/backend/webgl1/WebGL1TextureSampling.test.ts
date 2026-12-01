import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { EnvironmentBaseBake } from '@/rendering/environment/EnvironmentBaseBake'
import {
  EnvironmentBakePipeline,
  type EnvironmentBakeResult
} from '@/rendering/environment/EnvironmentBakePipeline'
import { EnvironmentBrdfLutBake } from '@/rendering/environment/EnvironmentBrdfLutBake'
import { EnvironmentPrefilterBake } from '@/rendering/environment/EnvironmentPrefilterBake'
import { loadEnvironmentSource } from '@/rendering/environment/loadEnvironmentSource'
import type { DrawSubmission } from '@/rendering/backend/RenderBackend'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { Resource } from '@/rendering/core/Resource'
import { RenderTargetUnavailableError, ResourceDisposedError } from '@/rendering/core/errors'
import type { Mat4Tuple } from '@/rendering/core/math/tuples'
import { requireNonNull } from '@/rendering/core/requireNonNull'
import { Geometry } from '@/rendering/resources/Geometry'
import { Material } from '@/rendering/resources/Material'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { createRenderTexture, type RenderTexture } from '@/rendering/resources/RenderTexture'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import { createTextureWriteView } from '@/rendering/resources/TextureWriteView'
import { RenderTargetBundle } from '@/rendering/resources/RenderTargetBundle'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { DataTexture2D, ImageTexture2D } from '@/rendering/resources/Texture2D'
import type { Texture2DSamplingSource } from '@/rendering/resources/Texture2DSamplingSource'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'

const IDENTITY: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** 顺序固定为左下、右下、左上、右上；期望值手工给定，不从 shader 计算。 */
const FOUR_COLORS = [
  [255, 0, 0, 255],
  [0, 255, 0, 255],
  [0, 0, 255, 255],
  [255, 255, 255, 255]
] as const

/** 第二次生产时交换 R/B，以发现错误沿用旧纹理或旧内容的问题。 */
const SWAPPED_COLORS = [
  [0, 0, 255, 255],
  [0, 255, 0, 255],
  [255, 0, 0, 255],
  [255, 255, 255, 255]
] as const

/** 全屏大三角形；UV 在可见区域为 [0, 1]，没有四边形中间的接缝。 */
const VERTEX_SOURCE = `
  attribute vec3 position;
  varying vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position, 1.0);
  }
`

/** 使用真实 fragment draw 写入四格，不用 clear 或 CPU 上传替代附件生产者。 */
const PRODUCER_SOURCE = `
  precision mediump float;
  varying vec2 vUv;
  uniform float uSwap;
  void main() {
    vec2 side = step(vec2(0.5), vUv);
    vec3 bottom = mix(vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), side.x);
    vec3 top = mix(vec3(0.0, 0.0, 1.0), vec3(1.0), side.x);
    vec3 color = mix(bottom, top, side.y);
    gl_FragColor = vec4(mix(color, color.bgr, uSwap), 1.0);
  }
`

/** sampler2D 必须参与输出，防止被编译器优化掉后绕过采样路径。 */
const CONSUMER_SOURCE = `
  precision mediump float;
  varying vec2 vUv;
  uniform sampler2D uMap;
  void main() {
    gl_FragColor = texture2D(uMap, vUv);
  }
`

/** 固定 UV 让 nearest/linear 的差异可用手算数值验证，不依赖肉眼。 */
const FILTER_SOURCE = `
  precision mediump float;
  uniform sampler2D uMap;
  void main() {
    gl_FragColor = texture2D(uMap, vec2(0.375, 0.375));
  }
`

/** 在同步 scope 内读取，避免默认 framebuffer 的内容跨帧被浏览器丢弃。 */
function readPixel(gl: WebGLRenderingContext, x: number, y: number): number[] {
  const pixel = new Uint8Array(4)
  gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
  return Array.from(pixel)
}

/** 验证 32×32 消费结果的四个内点；角落颜色、方向、alpha 都不可省略。 */
function expectScreenPattern(
  gl: WebGLRenderingContext,
  colors: readonly (readonly number[])[] = FOUR_COLORS
): void {
  expect(readPixel(gl, 4, 4)).toEqual(colors[0])
  expect(readPixel(gl, 28, 4)).toEqual(colors[1])
  expect(readPixel(gl, 4, 28)).toEqual(colors[2])
  expect(readPixel(gl, 28, 28)).toEqual(colors[3])
  expect(gl.getError()).toBe(gl.NO_ERROR)
}

/**
 * 建立真实 Backend/CPU 资源，不替换 GL 方法，不直接调用 Manager 绕过接线。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][test-texture-sampling-real-pixels]
 * helper 只负责 Arrange；所有纹理消费都必须经过 backend.draw()。
 * 本测试在组 C 之前应因 sampler2D 尚未接通而 RED，而不是把拒绝采样当成成功。
 * 清理属于测试自身：先结束 Backend，再释放借用的 CPU 资源，最后释放测试 context。
 */
function fixture() {
  const canvas = document.createElement('canvas')
  canvas.width = 32
  canvas.height = 32
  const backend = new WebGL1Backend(canvas, 'test/texture-sampling', { antialias: false })
  const gl = requireNonNull(canvas.getContext('webgl'), () => new Error('WebGL1 is required'))
  const resources: Resource[] = []

  onTestFinished(() => {
    try {
      backend.dispose()
    } finally {
      for (const resource of resources) resource.dispose()
      // 无须再次恢复这个已结束的测试 context，避免多用例累积触及浏览器上限。
      if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  })

  /** 记录测试的显式 CPU 所有权；不是 Scene 引用计数，也不由 Material 接管。 */
  function own<T extends Resource>(resource: T): T {
    resources.push(resource)
    return resource
  }

  const geometry = own(
    new Geometry({
      attributes: {
        position: new VertexAttribute({
          data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]),
          itemSize: 3
        })
      }
    })
  )

  /** 每个材质借用一个真实 GLSL ES 1.00 shader；深度和剔除不干扰全屏像素。 */
  function material(fragmentSource: string, requiresShaderTextureLod = false): Material {
    const shader = own(
      new ShaderModule({
        name: 'test/texture-sampling/shader',
        language: 'glsl-es-100',
        vertexSource: VERTEX_SOURCE,
        fragmentSource,
        requiresShaderTextureLod
      })
    )
    return own(
      new Material({
        shaderModule: shader,
        state: { depthTest: false, depthWrite: false, cullMode: 'none' }
      })
    )
  }

  const producer = material(PRODUCER_SOURCE)
  producer.setParameter('uSwap', { type: 'float', value: 0 })

  /** 只准备 CPU DrawSubmission；GPU program、纹理和 buffer 由 Backend 获取。 */
  function submission(drawMaterial: Material): DrawSubmission {
    return {
      item: { geometry, material: drawMaterial, worldMatrix: IDENTITY, castShadow: false },
      view: {
        viewMatrix: IDENTITY,
        projectionMatrix: IDENTITY,
        cameraWorldPosition: [0, 0, 0]
      }
    }
  }

  /** 输出初始 2×2 颜色存储；后续 resize 不替换这个逻辑目标的身份。 */
  function targetOwner(filter: 'nearest' | 'linear' = 'nearest'): RenderTargetBundle {
    return own(
      new RenderTargetBundle({
        width: 2,
        height: 2,
        label: 'test/texture-sampling/target',
        colors: [
          {
            storage: { format: 'rgba', type: 'uint8' },
            colorSpace: 'data',
            defaultSampler: { minFilter: filter, magFilter: filter }
          }
        ]
      })
    )
  }

  function target(filter: 'nearest' | 'linear' = 'nearest'): RenderTarget {
    return targetOwner(filter).target
  }

  /** 写入目标；不在函数内采样，便于单独证明生产端已经正常。 */
  function produce(output: RenderTarget, swap = false): void {
    producer.setParameter('uSwap', { type: 'float', value: swap ? 1 : 0 })
    backend.withRenderSurface(
      { surface: { kind: 'render-target', target: output }, clear: { color: [0, 0, 0, 1] } },
      () => {
        backend.draw(submission(producer))
      }
    )
  }

  /** Material 只借用 source；尤其不把附件读回为一份 DataTexture2D。 */
  function consumer(source: Texture2DSamplingSource, fixedUv = false): Material {
    const result = material(fixedUv ? FILTER_SOURCE : CONSUMER_SOURCE)
    result.setParameter('uMap', { type: 'texture2D', value: source })
    return result
  }

  /** 读回必须在 callback 内完成；scope 退出后只验证绑定恢复，不依赖屏幕旧像素。 */
  function consume(drawMaterial: Material, check: () => void): void {
    backend.withRenderSurface(
      { surface: { kind: 'default-framebuffer' }, clear: { color: [0, 0, 0, 1] } },
      () => {
        backend.draw(submission(drawMaterial))
        check()
      }
    )
  }

  return {
    canvas,
    gl,
    backend,
    own,
    target,
    targetOwner,
    material,
    producer,
    submission,
    produce,
    consumer,
    consume
  }
}

/**
 * 在 Backend scope 外建立独立的完整 FBO 和非整屏 viewport。
 *
 * @remarks
 * 这是外部状态夹具，不是生产者或消费者。被测代码必须恢复它，而非硬编码恢复 null。
 * 清理也在 scope 外完成，不删除退出 scope 时仍需恢复的 framebuffer。
 */
function externalSurface(gl: WebGLRenderingContext) {
  const texture = requireNonNull(gl.createTexture(), () => new Error('External texture failed'))
  const framebuffer = requireNonNull(gl.createFramebuffer(), () => new Error('External FBO failed'))
  onTestFinished(() => {
    if (!gl.isContextLost()) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.deleteFramebuffer(framebuffer)
      gl.deleteTexture(texture)
    }
  })
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 16, 16, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.bindTexture(gl.TEXTURE_2D, null)
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
  expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE)
  gl.viewport(2, 3, 11, 13)

  return {
    /** 正常和异常路径使用相同断言，错误不能把恢复义务悄悄取消。 */
    expectRestored(): void {
      expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBe(framebuffer)
      expect(Array.from(gl.getParameter(gl.VIEWPORT) as Int32Array)).toEqual([2, 3, 11, 13])
      expect(gl.getError()).toBe(gl.NO_ERROR)
    }
  }
}

/**
 * 每行两个 RGBA 像素，第一行是红/绿，第二行是蓝/白。
 * TypedArray 无上下方向元数据；上传的第一行对应 texture v=0 一侧。
 */
function pixelBytes(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255])
}

/** 测试内构造 PNG，不依赖网络；图片左上为红色，禁用 flip 后显示在屏幕左下。 */
async function decodedImage(): Promise<HTMLImageElement> {
  const canvas = document.createElement('canvas')
  canvas.width = 2
  canvas.height = 2
  const context = requireNonNull(canvas.getContext('2d'), () => new Error('Canvas2D is required'))
  context.putImageData(new ImageData(new Uint8ClampedArray(pixelBytes()), 2, 2), 0, 0)
  const image = new Image()
  image.src = canvas.toDataURL('image/png')
  await image.decode()
  return image
}

/** 先注册 listener 再触发事件；超时明确失败，并移除 listener，不静默 skip。 */
function triggerAndWait(target: EventTarget, type: string, trigger: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      target.removeEventListener(type, listener)
    }
    const listener = () => {
      cleanup()
      resolve()
    }
    const timer = window.setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for ' + type))
    }, 5000)
    target.addEventListener(type, listener, { once: true })
    try {
      trigger()
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}

describe('WebGL1 texture sampling real GPU', () => {
  /** Given 真实目标；When producer draw；Then 四个 texel 正确，隔离生产端与采样端故障。 */
  it('生产者实际写入 2×2 四色附件', () => {
    const f = fixture()
    const output = f.target()
    f.produce(output)
    f.backend.withRenderSurface({ surface: { kind: 'render-target', target: output } }, () => {
      expect(readPixel(f.gl, 0, 0)).toEqual(FOUR_COLORS[0])
      expect(readPixel(f.gl, 1, 0)).toEqual(FOUR_COLORS[1])
      expect(readPixel(f.gl, 0, 1)).toEqual(FOUR_COLORS[2])
      expect(readPixel(f.gl, 1, 1)).toEqual(FOUR_COLORS[3])
      expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
    })
  })

  /**
   * Given 外部 FBO/viewport 与新目标；When 生产后采样；Then 颜色、朝向与外部状态正确。
   * 漏接 resolver、绑定错误附件、错误翻转或硬编码恢复屏幕，都不能通过这个测试。
   */
  it('附件采样到 32×32 屏幕，正常结束恢复外部 FBO 和 viewport', () => {
    const f = fixture()
    const external = externalSurface(f.gl)
    const output = f.target()
    f.produce(output)
    external.expectRestored()
    f.consume(f.consumer(output.getColorAttachment(0)), () => expectScreenPattern(f.gl))
    external.expectRestored()
  })

  /**
   * Given 2×2 四色图；When 在 (0.375,0.375) 采样；Then 验证独立手算的值。
   * linear 的四个权重为 9/16、3/16、3/16、1/16，RGB≈(159,64,64)。
   * 允许 ±2 的设备舍入差，不允许把 LINEAR 与 NEAREST 都映射为同一种过滤。
   */
  it.each([
    { filter: 'nearest' as const, expected: [255, 0, 0, 255], tolerance: 0 },
    { filter: 'linear' as const, expected: [159, 64, 64, 255], tolerance: 2 }
  ])('附件 $filter 过滤得到约定像素', ({ filter, expected, tolerance }) => {
    const f = fixture()
    const output = f.target(filter)
    f.produce(output)
    f.consume(f.consumer(output.getColorAttachment(0), true), () => {
      const actual = readPixel(f.gl, 16, 16)
      for (let channel = 0; channel < 3; channel++) {
        expect(Math.abs(actual[channel]! - expected[channel]!)).toBeLessThanOrEqual(tolerance)
      }
      expect(actual[3]).toBe(255)
      expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
    })
  })

  it('same storage keeps correct nearest/linear pixels on sampler cache hits and misses', () => {
    const f = fixture()
    const output = f.target('nearest')
    f.produce(output)
    const texture = output.attachments.colors[0]!.texture
    const consumer = f.consumer(texture, true)
    const parameters = vi.spyOn(f.gl, 'texParameteri')
    for (const filter of [
      'nearest',
      'nearest',
      'linear',
      'linear',
      'nearest',
      'nearest'
    ] as const) {
      consumer.setParameter('uMap', {
        type: 'texture2D',
        value: createTextureSamplingBinding(texture, { minFilter: filter, magFilter: filter })
      })
      f.consume(consumer, () => {
        const actual = readPixel(f.gl, 16, 16)
        const expected = filter === 'nearest' ? [255, 0, 0] : [159, 64, 64]
        for (let channel = 0; channel < 3; channel++)
          expect(Math.abs(actual[channel]! - expected[channel]!)).toBeLessThanOrEqual(2)
      })
    }
    expect(parameters).toHaveBeenCalledTimes(8)
  })

  it('repeated native edits to an escaped legacy handle never produce stale sampler hits', () => {
    const f = fixture()
    const output = f.target('nearest')
    f.produce(output)
    const texture = output.attachments.colors[0]!.texture
    const handle = f.backend.borrowSurfaceTexture(texture)
    const consumer = f.consumer(texture, true)
    for (let i = 0; i < 2; i++) {
      f.gl.bindTexture(f.gl.TEXTURE_2D, handle)
      f.gl.texParameteri(f.gl.TEXTURE_2D, f.gl.TEXTURE_MAG_FILTER, f.gl.LINEAR)
      f.gl.texParameteri(f.gl.TEXTURE_2D, f.gl.TEXTURE_MIN_FILTER, f.gl.LINEAR)
      f.gl.bindTexture(f.gl.TEXTURE_2D, null)
      f.consume(consumer, () => expect(readPixel(f.gl, 16, 16)).toEqual([255, 0, 0, 255]))
    }
  })

  /** Given CPU 像素数组；When 同一来源重复 draw；Then 两次真实采样都保留四格颜色。 */
  it('DataTexture2D 经 Backend 上传并重复采样', () => {
    const f = fixture()
    const texture = f.own(
      new DataTexture2D({
        label: 'test/data-2d',
        storage: { format: 'rgba', type: 'uint8' },
        colorSpace: 'data',
        sampler: { minFilter: 'nearest', magFilter: 'nearest' },
        source: { width: 2, height: 2, data: pixelBytes() }
      })
    )
    const consumer = f.consumer(texture)
    f.consume(consumer, () => expectScreenPattern(f.gl))
    f.consume(consumer, () => expectScreenPattern(f.gl))
  })

  /** Given 已解码 PNG；When 上传不翻转；Then 图片首行红/绿对应 texture 的 v=0 一侧。 */
  it('HTMLImageElement 的真实颜色与无翻转方向正确', async () => {
    const f = fixture()
    const texture = f.own(
      new ImageTexture2D({
        label: 'test/image-2d',
        storage: { format: 'rgba', type: 'uint8' },
        colorSpace: 'linear',
        sampler: { minFilter: 'nearest', magFilter: 'nearest' },
        source: await decodedImage()
      })
    )
    f.consume(f.consumer(texture), () => expectScreenPattern(f.gl))
  })

  /**
   * Given 明确无翻转/无预乘/无颜色转换的 Bitmap；When 采样并结束 Backend；
   * Then 像素正确，Bitmap 仍可实际复制使用，最终只由测试这个所有者 close。
   */
  it('ImageBitmap 方向正确，Backend 释放不关闭借用来源', async () => {
    const f = fixture()
    const bitmap = await createImageBitmap(
      new ImageData(new Uint8ClampedArray(pixelBytes()), 2, 2),
      {
        imageOrientation: 'none',
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none'
      }
    )
    try {
      const texture = f.own(
        new ImageTexture2D({
          label: 'test/bitmap-2d',
          storage: { format: 'rgba', type: 'uint8' },
          colorSpace: 'linear',
          sampler: { minFilter: 'nearest', magFilter: 'nearest' },
          source: bitmap
        })
      )
      f.consume(f.consumer(texture), () => expectScreenPattern(f.gl))
      f.backend.dispose()
      expect(texture.disposed).toBe(false)
      const copy = await createImageBitmap(bitmap)
      try {
        expect([copy.width, copy.height]).toEqual([2, 2])
      } finally {
        copy.close()
      }
    } finally {
      bitmap.close()
    }
  })

  /**
   * [DESIGN-WEIGHT:3][attachment-content-rebuild]
   * Given 同一逻辑附件与材质；When resize 后重新画交换 R/B 的图；Then 读取新内容。
   * 不调用 consumer.setParameter，不重新获取 ref，防止“调用者重绑”掩盖旧 handle 缓存。
   */
  it('同一逻辑引用跨 resize 后采样重新生产的新内容', () => {
    const f = fixture()
    const owner = f.targetOwner()
    const output = owner.target
    const consumer = f.consumer(output.getColorAttachment(0))
    f.produce(output)
    f.consume(consumer, () => expectScreenPattern(f.gl))
    owner.resize(4, 4)
    f.produce(output, true)
    f.consume(consumer, () => expectScreenPattern(f.gl, SWAPPED_COLORS))
  })

  /**
   * [DESIGN-WEIGHT:3][test-context-restore-event-boundary]
   * Given 已写入的旧代目标；When 真正 lost/restore，再由生产者重画；Then 旧 ref 读新图。
   * await lost 只代表 listener 已执行；下一任务才请求 restore，避免事件派发中恢复。
   * 缺扩展或超过 5 秒未恢复必须失败；不能 skip 后宣称已验收。
   */
  it('真实 context 恢复后重画附件，旧逻辑引用读取新代内容', async () => {
    const f = fixture()
    const extension = requireNonNull(
      f.gl.getExtension('WEBGL_lose_context'),
      () => new Error('This acceptance test requires WEBGL_lose_context')
    )
    const query = vi.spyOn(f.gl, 'getParameter')
    const queriedSizeLimits = () =>
      query.mock.calls.filter(
        ([name]) => name === f.gl.MAX_TEXTURE_SIZE || name === f.gl.MAX_CUBE_MAP_TEXTURE_SIZE
      )
    const output = f.target()
    const consumer = f.consumer(output.getColorAttachment(0))
    f.produce(output)
    f.consume(consumer, () => expectScreenPattern(f.gl))
    expect(queriedSizeLimits()).toEqual([])
    await triggerAndWait(f.canvas, 'webglcontextlost', () => extension.loseContext())
    expect(f.backend.ready).toBe(false)
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
    await triggerAndWait(f.canvas, 'webglcontextrestored', () => extension.restoreContext())
    expect(f.backend.ready).toBe(true)
    expect(f.backend.lastFailure).toBeNull()
    expect(queriedSizeLimits()).toEqual([[f.gl.MAX_TEXTURE_SIZE], [f.gl.MAX_CUBE_MAP_TEXTURE_SIZE]])
    query.mockClear()
    f.produce(output, true)
    f.consume(consumer, () => expectScreenPattern(f.gl, SWAPPED_COLORS))
    expect(queriedSizeLimits()).toEqual([])
  }, 15000)

  /**
   * [DESIGN-WEIGHT:3][surface-texture-feedback]
   * Given 外层 A 已有图；When 内层 B 读 A；Then 合法，且内层结束后 A 内容未被重清。
   * 把所有祖先都当成“当前输出”的错误实现会误拒绝这个例子。
   */
  it('外层 A 暂停时内层 B 可以采样 A，并恢复外层及外部状态', () => {
    const f = fixture()
    const external = externalSurface(f.gl)
    const a = f.target()
    const b = f.target()
    const readA = f.consumer(a.getColorAttachment(0))
    f.produce(a)
    f.backend.withRenderSurface({ surface: { kind: 'render-target', target: a } }, () => {
      const outerFramebuffer: unknown = f.gl.getParameter(f.gl.FRAMEBUFFER_BINDING)
      f.backend.withRenderSurface({ surface: { kind: 'render-target', target: b } }, () => {
        f.backend.draw(f.submission(readA))
        expect(readPixel(f.gl, 0, 0)).toEqual(FOUR_COLORS[0])
        expect(readPixel(f.gl, 1, 1)).toEqual(FOUR_COLORS[3])
      })
      expect(f.gl.getParameter(f.gl.FRAMEBUFFER_BINDING)).toBe(outerFramebuffer)
      expect(Array.from(f.gl.getParameter(f.gl.VIEWPORT) as Int32Array)).toEqual([0, 0, 2, 2])
      expect(readPixel(f.gl, 0, 0)).toEqual(FOUR_COLORS[0])
      // 回到外层后，读 A 再次变成读写冲突，不可继续沿用内层的许可。
      expect(() => f.backend.draw(f.submission(readA))).toThrow(RenderTargetUnavailableError)
      expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
    })
    external.expectRestored()
    f.consume(f.consumer(b.getColorAttachment(0)), () => expectScreenPattern(f.gl))
    external.expectRestored()
  })

  /** Given 正在写 A；When 材质同时读 A；Then 抛领域错误、无 GL error、外部状态恢复。 */
  it('反馈环在 draw 前拒绝，异常退出仍恢复外部 FBO 和 viewport', () => {
    const f = fixture()
    const external = externalSurface(f.gl)
    const a = f.target()
    f.produce(a)
    const consumer = f.consumer(a.getColorAttachment(0))
    expect(() =>
      f.backend.withRenderSurface({ surface: { kind: 'render-target', target: a } }, () => {
        f.backend.draw(f.submission(consumer))
      })
    ).toThrow(RenderTargetUnavailableError)
    external.expectRestored()
  })

  /** Given 已保存合法来源的 Material；When 目标随后释放；Then 不采样旧 handle 或静默黑图。 */
  it('来源目标释放后 draw 明确失败，并恢复外部 FBO 和 viewport', () => {
    const f = fixture()
    const external = externalSurface(f.gl)
    const output = f.target()
    const consumer = f.consumer(output.getColorAttachment(0))
    f.produce(output)
    output.dispose()
    expect(() => f.consume(consumer, () => expectScreenPattern(f.gl))).toThrow(
      ResourceDisposedError
    )
    external.expectRestored()
  })
})

/**
 * @remarks
 * [DESIGN-WEIGHT:3][environment-bake-float-cube-roundtrip]
 * 先由 sampler2D 读取 HDR 像素并写 +X，再由 samplerCube 写另一张浮点目标。
 * 只有最后的像素读取和外部状态检查直接用 GL。
 */
function expectFloatCubeRoundTrip(
  f: ReturnType<typeof fixture>,
  source: DataTexture2D,
  samples: readonly {
    readonly uv: readonly [number, number]
    readonly expected: readonly [number, number, number, number]
  }[]
): void {
  const external = externalSurface(f.gl)
  const storage = { format: 'rgba', type: 'float32' } as const
  const sampler = { minFilter: 'linear', magFilter: 'linear' } as const
  const cube = f.own(
    createRenderTexture({
      label: 'test/environment/cube',
      production: 'manual',
      descriptor: {
        dimension: 'cube',
        width: 4,
        height: 4,
        mipLevelCount: 1,
        storage,
        colorSpace: 'linear'
      },
      defaultSampler: sampler
    })
  )
  const face = f.own(
    new RenderTarget(
      {
        colors: [
          createTextureWriteView({
            kind: 'cube-face',
            face: 'positive-x',
            mipLevel: 0,
            texture: cube
          })
        ]
      },
      { label: 'test/environment/+X/mip0' }
    )
  )
  const output = f.own(
    new RenderTargetBundle({
      label: 'test/environment/readback',
      width: 1,
      height: 1,
      colors: [{ storage, colorSpace: 'linear' }]
    })
  ).target

  const writer = f.material(`
    precision highp float;
    uniform highp sampler2D uSource;
    uniform vec2 uUv;
    void main() { gl_FragColor = texture2D(uSource, uUv); }
  `)
  writer.setParameter('uSource', {
    type: 'texture2D',
    value: createTextureSamplingBinding(source)
  })
  const reader = f.material(`
    precision highp float;
    uniform highp samplerCube uCube;
    void main() { gl_FragColor = textureCube(uCube, vec3(1.0, 0.0, 0.0)); }
  `)
  reader.setParameter('uCube', {
    type: 'cubeTexture',
    value: createTextureSamplingBinding(cube)
  })

  for (const { uv, expected } of samples) {
    writer.setParameter('uUv', { type: 'vec2', value: uv })
    f.backend.withRenderSurface({ surface: { kind: 'render-target', target: face } }, () => {
      expect(Array.from(f.gl.getParameter(f.gl.VIEWPORT) as Int32Array)).toEqual([0, 0, 4, 4])
      f.backend.draw(f.submission(writer))
      expect(f.gl.getError(), '+X mip 0 draw').toBe(f.gl.NO_ERROR)
    })
    external.expectRestored()

    f.backend.withRenderSurface({ surface: { kind: 'render-target', target: output } }, () => {
      f.backend.draw(f.submission(reader))
      expect(f.gl.getError(), '+X samplerCube draw').toBe(f.gl.NO_ERROR)
      const pixel = new Float32Array(4)
      f.gl.readPixels(0, 0, 1, 1, f.gl.RGBA, f.gl.FLOAT, pixel)
      expect(f.gl.getError(), 'RGBA float readback').toBe(f.gl.NO_ERROR)
      expected.forEach((value, channel) => {
        expect(Math.abs(pixel[channel]! - value), 'HDR channel ' + channel).toBeLessThanOrEqual(
          0.001
        )
      })
    })
    external.expectRestored()
  }
}

it('environment bake: round-trips signed HDR through the +X cube face', () => {
  const f = fixture()
  const expected = [4, -0.25, 0.5, 1] as const
  const source = f.own(
    new DataTexture2D({
      label: 'test/environment/input',
      storage: { format: 'rgba', type: 'float32' },
      colorSpace: 'linear',
      sampler: { minFilter: 'linear', magFilter: 'linear' },
      source: { width: 1, height: 1, data: new Float32Array(expected) }
    })
  )
  expectFloatCubeRoundTrip(f, source, [{ uv: [0.5, 0.5], expected }])
})

/**
 * [DESIGN-WEIGHT:3][environment-source-pixel-contract]
 * 两份 4×2 文件各有两行不同色值。UV 指向 texel 中心，检查不会翻转两次、
 * 不会交换通道或截断 HDR。EXR 下行的绿色通道专门验证负值。
 */
it.each([
  {
    extension: '.hdr',
    basePath: new URL('../../../../fixtures/environment/orientation.hdr', import.meta.url).href,
    bottom: [4, 4, 0, 1],
    top: [2, 0, 2, 1]
  },
  {
    extension: '.exr',
    basePath: new URL('../../../../fixtures/environment/orientation.exr', import.meta.url).href,
    bottom: [4, -0.25, 0.5, 1],
    top: [2, 0.75, 0.125, 1]
  }
] as const)(
  'environment bake: decodes a real $extension and preserves both rows through +X',
  async (asset) => {
    const f = fixture()
    const source = f.own(
      await loadEnvironmentSource({
        basePath: asset.basePath,
        extension: asset.extension,
        inputColorSpace: 'linear-srgb'
      })
    )
    expect(source.descriptor).toMatchObject({
      width: 4,
      height: 2,
      storage: { format: 'rgba', type: 'float32' },
      colorSpace: 'linear'
    })
    expectFloatCubeRoundTrip(f, source, [
      { uv: [0.125, 0.25], expected: asset.bottom },
      { uv: [0.125, 0.75], expected: asset.top }
    ])
  }
)

type Direction = readonly [number, number, number]

const LUT_RESOLUTION = 16
const LUT_SAMPLES = 256

/** CPU 参考按 N=(0,0,1) 直接求标量点积，不共享 shader 或采样实现。 */
function integrateBrdfReference(u: number, v: number): readonly [number, number] {
  const viewZ = Math.max(0.0001, u)
  const viewX = Math.sqrt(1 - viewZ ** 2)
  const roughness = Math.max(0.04, v)
  const k = roughness ** 2 / 2
  const smithView = viewZ * (1 - k) + k
  let scale = 0
  let bias = 0
  for (let index = 0; index < LUT_SAMPLES; index++) {
    // 反转 8 位整数得到 Hammersley 的第二维；本用例固定为 256 次采样。
    let bits = index
    let reversed = 0
    for (let bit = 0; bit < 8; bit++) {
      reversed = (reversed << 1) | (bits & 1)
      bits >>>= 1
    }
    const xi = reversed / 256
    const azimuth = (2 * Math.PI * index) / LUT_SAMPLES
    const halfZ = Math.sqrt((1 - xi) / (1 - xi + roughness ** 4 * xi))
    const halfX = Math.sin(azimuth) * Math.sqrt(1 - halfZ ** 2)
    const viewHalf = viewX * halfX + viewZ * halfZ
    const lightZ = 2 * viewHalf * halfZ - viewZ
    if (lightZ <= 0) continue

    const smith = (viewZ * lightZ) / (smithView * (lightZ * (1 - k) + k))
    const visibility = (smith * viewHalf) / Math.max(0.0001, viewZ * halfZ)
    const fresnel = (1 - viewHalf) ** 5
    scale += visibility * (1 - fresnel)
    bias += visibility * fresnel
  }
  return [scale / LUT_SAMPLES, bias / LUT_SAMPLES]
}

function brdfReferenceAtTexel(x: number, y: number): readonly [number, number] {
  return integrateBrdfReference((x + 0.5) / LUT_RESOLUTION, (y + 0.5) / LUT_RESOLUTION)
}

it('environment BRDF LUT: matches CPU integration at every 16×16 texel center', () => {
  const f = fixture()
  const external = externalSurface(f.gl)
  const bake = f.own(
    new EnvironmentBrdfLutBake({
      resolution: LUT_RESOLUTION,
      sampleCount: LUT_SAMPLES
    })
  )
  bake.execute(f.backend)
  external.expectRestored()
  const target = f.own(
    new RenderTarget(
      {
        colors: [{ kind: '2d', mipLevel: 0, texture: bake.getResult(f.backend) }]
      },
      { label: 'test/environment/brdf-lut-readback' }
    )
  )
  const pixels = new Float32Array(LUT_RESOLUTION ** 2 * 4)
  f.backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
    f.gl.readPixels(0, 0, LUT_RESOLUTION, LUT_RESOLUTION, f.gl.RGBA, f.gl.FLOAT, pixels)
    expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
  })
  external.expectRestored()
  let maxError = 0
  for (let y = 0; y < LUT_RESOLUTION; y++) {
    for (let x = 0; x < LUT_RESOLUTION; x++) {
      const [a, b] = brdfReferenceAtTexel(x, y)
      const offset = (y * LUT_RESOLUTION + x) * 4
      for (const [channel, expected] of [a, b, 0, 1].entries()) {
        const actual = pixels[offset + channel]!
        expect(Number.isFinite(actual), `texel (${x}, ${y}), channel ${channel}`).toBe(true)
        const error = Math.abs(actual - expected)
        maxError = Math.max(maxError, error)
        expect(
          error,
          `texel (${x}, ${y}), channel ${channel}, got ${actual}, expected ${expected}`
        ).toBeLessThanOrEqual(0.005)
      }
    }
  }
  console.info('environment BRDF LUT', { texels: LUT_RESOLUTION ** 2, maxError })
})

it('environment BRDF LUT: linearly samples A and B and combines them with a GGX cube', () => {
  const f = fixture()
  const external = externalSurface(f.gl)
  const radiance = [4, -0.25, 1.5] as const
  const source = floatSource(f, 1, 1, new Float32Array([...radiance, 1]))
  const base = f.own(new EnvironmentBaseBake(source, 4))
  base.execute(f.backend)
  const prefilter = f.own(new EnvironmentPrefilterBake(base, { faceSize: 4, sampleCount: 8 }))
  prefilter.execute(f.backend)
  const lut = f.own(
    new EnvironmentBrdfLutBake({
      resolution: LUT_RESOLUTION,
      sampleCount: LUT_SAMPLES
    })
  )
  lut.execute(f.backend)

  const material = f.material(`
    precision highp float;
    uniform highp samplerCube uPrefiltered;
    uniform highp sampler2D uBrdf;
    uniform vec2 uCoordinates;
    uniform vec3 uF0;
    void main() {
      vec2 coefficients = texture2D(uBrdf, uCoordinates).rg;
      vec3 prefiltered = textureCube(uPrefiltered, vec3(1.0, 0.0, 0.0)).rgb;
      gl_FragColor = vec4(prefiltered * (uF0 * coefficients.x + coefficients.y), 1.0);
    }
  `)
  const f0 = [0.04, 0.35, 0.8] as const
  const u = 8 / LUT_RESOLUTION
  const v = 5 / LUT_RESOLUTION
  material.setParameter('uPrefiltered', {
    type: 'cubeTexture',
    value: createTextureSamplingBinding(prefilter.getResult(f.backend))
  })
  material.setParameter('uBrdf', {
    type: 'texture2D',
    value: createTextureSamplingBinding(lut.getResult(f.backend))
  })
  material.setParameter('uCoordinates', { type: 'vec2', value: [u, v] })
  material.setParameter('uF0', { type: 'vec3', value: f0 })
  const output = f.own(
    new RenderTargetBundle({
      label: 'test/environment/brdf-combination',
      width: 1,
      height: 1,
      colors: [{ storage: { format: 'rgba', type: 'float32' }, colorSpace: 'linear' }]
    })
  ).target

  // (8/16, 5/16) 在四个 texel 中心之间，线性权重均为 1/4。
  const coefficients = [
    brdfReferenceAtTexel(7, 4),
    brdfReferenceAtTexel(8, 4),
    brdfReferenceAtTexel(7, 5),
    brdfReferenceAtTexel(8, 5)
  ]
  const a = coefficients.reduce((sum, [scale]) => sum + scale, 0) / 4
  const b = coefficients.reduce((sum, [, bias]) => sum + bias, 0) / 4
  const expected = [...radiance.map((value, channel) => value * (f0[channel]! * a + b)), 1]
  const pixel = new Float32Array(4)
  f.backend.withRenderSurface({ surface: { kind: 'render-target', target: output } }, () => {
    f.backend.draw(f.submission(material))
    f.gl.readPixels(0, 0, 1, 1, f.gl.RGBA, f.gl.FLOAT, pixel)
    expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
  })
  external.expectRestored()
  const errors = expected.map((value, channel) => Math.abs(pixel[channel]! - value))
  expect(Math.max(...errors)).toBeLessThanOrEqual(0.005)
  console.info('environment BRDF combination', { gpu: Array.from(pixel), cpu: expected })
})

function bakeCube(f: ReturnType<typeof fixture>, source: DataTexture2D, faceSize: number) {
  const external = externalSurface(f.gl)
  const bake = f.own(new EnvironmentBaseBake(source, faceSize))
  bake.execute(f.backend)
  external.expectRestored()
  return bake.getResult(f.backend)
}

/** 用独立浮点 FBO 通过 Backend 采样，保持原始 HDR 数值。 */
function cubeReadback(
  f: ReturnType<typeof fixture>,
  cube: RenderTexture,
  mode: 'explicit-lod' | 'implicit' = 'implicit'
) {
  const external = externalSurface(f.gl)
  const explicitLod = mode === 'explicit-lod'
  const reader = f.material(
    `${explicitLod ? '#extension GL_EXT_shader_texture_lod : require' : ''}
    precision highp float;
    uniform highp samplerCube uCube;
    uniform vec3 uDirection;
    uniform float uSample;
    void main() {
      gl_FragColor = ${
        explicitLod
          ? 'textureCubeLodEXT(uCube, uDirection, uSample)'
          : 'textureCube(uCube, uDirection + vec3(0.0, 0.0, uSample * (gl_FragCoord.x - 0.5)))'
      };
    }
  `,
    explicitLod
  )
  reader.setParameter('uCube', {
    type: 'cubeTexture',
    value: createTextureSamplingBinding(
      cube,
      explicitLod ? { minFilter: 'nearest-mipmap-nearest', magFilter: 'nearest' } : undefined
    )
  })
  const output = f.own(
    new RenderTargetBundle({
      label: 'test/environment/cube-readback',
      width: 2,
      height: 2,
      colors: [{ storage: { format: 'rgba', type: 'float32' }, colorSpace: 'linear' }]
    })
  ).target

  return (direction: Direction, sample = 0): Float32Array => {
    reader.setParameter('uDirection', { type: 'vec3', value: direction })
    reader.setParameter('uSample', { type: 'float', value: sample })
    const pixel = new Float32Array(4)
    f.backend.withRenderSurface({ surface: { kind: 'render-target', target: output } }, () => {
      f.backend.draw(f.submission(reader))
      f.gl.readPixels(0, 0, 1, 1, f.gl.RGBA, f.gl.FLOAT, pixel)
      expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
    })
    external.expectRestored()
    return pixel
  }
}

function cubeSampler(
  f: ReturnType<typeof fixture>,
  cube: RenderTexture,
  mode: 'explicit-lod' | 'implicit' = 'implicit'
) {
  const read = cubeReadback(f, cube, mode)
  return (direction: Direction, expected: readonly number[], tolerance: number, sample = 0) => {
    const pixel = read(direction, sample)
    for (const [channel, value] of expected.entries()) {
      expect(
        Math.abs(pixel[channel]! - value),
        `${mode} ${sample}, direction ${direction}, channel ${channel}, got ${pixel[channel]}, expected ${value}`
      ).toBeLessThanOrEqual(tolerance)
    }
  }
}

function bakeSampler(f: ReturnType<typeof fixture>, source: DataTexture2D) {
  return cubeSampler(f, bakeCube(f, source, 32))
}

function floatSource(
  f: ReturnType<typeof fixture>,
  width: number,
  height: number,
  data: Float32Array
) {
  return f.own(
    new DataTexture2D({
      label: 'test/environment/latlong',
      storage: { format: 'rgba', type: 'float32' },
      colorSpace: 'linear',
      source: { width, height, data }
    })
  )
}

function environmentPipeline(f: ReturnType<typeof fixture>) {
  return f.own(
    new EnvironmentBakePipeline({
      skyboxFaceSize: 4,
      prefilter: { faceSize: 4, sampleCount: 8 },
      brdfLut: { resolution: 4, sampleCount: 8 }
    })
  )
}

it('environment pipeline: keeps real GPU bindings alive through a complete group swap', async () => {
  const f = fixture()
  const external = externalSurface(f.gl)
  const pipeline = environmentPipeline(f)
  await pipeline.bake(f.backend, {
    basePath: new URL('../../../../fixtures/environment/orientation.exr', import.meta.url).href,
    extension: '.exr',
    inputColorSpace: 'linear-srgb'
  })
  const first = requireNonNull(
    pipeline.acquireResult(f.backend),
    () => new Error('first bake unavailable')
  )
  try {
    const previous = requireNonNull(first.getResult(), () => new Error('first lease unavailable'))
    const reader = f.material(`
      precision highp float;
      uniform highp samplerCube uSkybox;
      uniform highp samplerCube uPrefiltered;
      uniform highp sampler2D uBrdf;
      void main() {
        vec3 north = vec3(0.0, 1.0, 0.0);
        gl_FragColor = vec4(textureCube(uSkybox, north).r, textureCube(uPrefiltered, north).r,
                            texture2D(uBrdf, vec2(0.5)).r, 1.0);
      }
    `)
    const target = f.own(
      new RenderTargetBundle({
        label: 'test/environment/pipeline-readback',
        width: 1,
        height: 1,
        colors: [{ storage: { format: 'rgba', type: 'float32' }, colorSpace: 'linear' }]
      })
    ).target
    const bind = (result: EnvironmentBakeResult) => {
      reader.setParameter('uSkybox', {
        type: 'cubeTexture',
        value: createTextureSamplingBinding(result.skybox)
      })
      reader.setParameter('uPrefiltered', {
        type: 'cubeTexture',
        value: createTextureSamplingBinding(result.prefilteredEnvironment)
      })
      reader.setParameter('uBrdf', {
        type: 'texture2D',
        value: createTextureSamplingBinding(result.brdfLUT)
      })
    }
    const read = () => {
      const pixel = new Float32Array(4)
      f.backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
        f.backend.draw(f.submission(reader))
        f.gl.readPixels(0, 0, 1, 1, f.gl.RGBA, f.gl.FLOAT, pixel)
        expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
      })
      external.expectRestored()
      return Array.from(pixel)
    }
    bind(previous)
    const oldPixel = read()
    expect(oldPixel[0]).toBeCloseTo(2, 3)
    expect(oldPixel[1]).toBeCloseTo(2, 3)
    expect(oldPixel[2]).toBeGreaterThan(0)

    const nextSource = floatSource(f, 1, 1, new Float32Array([7, -0.25, 0.5, 1]))
    await pipeline.bake(f.backend, nextSource)
    const second = requireNonNull(
      pipeline.acquireResult(f.backend),
      () => new Error('second bake unavailable')
    )
    try {
      const next = requireNonNull(second.getResult(), () => new Error('second lease unavailable'))
      pipeline.collectRetired()
      expect(read()).toEqual(oldPixel)
      bind(next)
      first.release()
      pipeline.collectRetired()
      expect(
        [previous.skybox, previous.prefilteredEnvironment, previous.brdfLUT].map(
          (t) => t.cleanupState
        )
      ).toEqual(['complete', 'complete', 'complete'])
      expect(read()).toEqual([7, 7, oldPixel[2], 1])
      expect(nextSource.disposed).toBe(false)
    } finally {
      second.release()
    }
  } finally {
    first.release()
  }
})

it('environment pipeline: invalidates a pending bake and all old leases on real context loss', async () => {
  const f = fixture()
  const pipeline = environmentPipeline(f)
  const source = floatSource(f, 1, 1, new Float32Array([4, -0.25, 0.5, 1]))
  const extension = requireNonNull(
    f.gl.getExtension('WEBGL_lose_context'),
    () => new Error('This acceptance test requires WEBGL_lose_context')
  )
  await pipeline.bake(f.backend, source)
  const old = requireNonNull(
    pipeline.acquireResult(f.backend),
    () => new Error('old bake unavailable')
  )
  try {
    const first = old.getResult()
    const pending = pipeline.bake(f.backend, source)
    const rejected = expect(pending).rejects.toThrow(/epoch changed/)
    await triggerAndWait(f.canvas, 'webglcontextlost', () => extension.loseContext())
    await rejected
    expect(old.getResult()).toBeNull()
    expect(pipeline.acquireResult(f.backend)).toBeNull()

    await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
    await triggerAndWait(f.canvas, 'webglcontextrestored', () => extension.restoreContext())
    expect(f.backend.ready).toBe(true)
    expect(pipeline.acquireResult(f.backend)).toBeNull()
    expect(old.getResult()).toBeNull()

    await pipeline.bake(f.backend, source)
    const rebuilt = requireNonNull(
      pipeline.acquireResult(f.backend),
      () => new Error('rebake unavailable')
    )
    try {
      const result = requireNonNull(
        rebuilt.getResult(),
        () => new Error('rebake lease unavailable')
      )
      expect(result).not.toBe(first)
      cubeSampler(f, result.skybox)([1, 0, 0], [4, -0.25, 0.5, 1], 0.002)
      cubeSampler(f, result.prefilteredEnvironment, 'explicit-lod')(
        [1, 0, 0],
        [4, -0.25, 0.5, 1],
        0.002,
        result.maxReflectionLod
      )
      const target = f.own(
        new RenderTarget(
          { colors: [{ kind: '2d', mipLevel: 0, texture: result.brdfLUT }] },
          { label: 'test/environment/rebuilt-brdf' }
        )
      )
      const brdf = new Float32Array(4)
      f.backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
        f.gl.readPixels(2, 2, 1, 1, f.gl.RGBA, f.gl.FLOAT, brdf)
        expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
      })
      expect(brdf.every(Number.isFinite)).toBe(true)
      expect(brdf[0]).toBeGreaterThan(0)
      expect(brdf[3]).toBe(1)
    } finally {
      rebuilt.release()
    }
  } finally {
    old.release()
  }
}, 15000)

function mipFixtureSource(f: ReturnType<typeof fixture>) {
  const width = 256
  const height = 128
  const data = new Float32Array(width * height * 4)
  const positiveXColumns = [4, 8, 20, 16]
  for (let row = 0; row < height; row++) {
    const latitude = ((row + 0.5) / height - 0.5) * Math.PI
    for (let column = 0; column < width; column++) {
      const longitude = ((column + 0.5) / width - 0.5) * 2 * Math.PI
      const x = Math.cos(latitude) * Math.cos(longitude)
      const y = Math.sin(latitude)
      const z = Math.cos(latitude) * Math.sin(longitude)
      const axis = Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
      let face: number
      if (axis === Math.abs(x)) {
        face = x > 0 ? 0 : 1
      } else if (axis === Math.abs(y)) {
        face = y > 0 ? 2 : 3
      } else {
        face = z > 0 ? 4 : 5
      }
      const band = Math.min(3, Math.floor((1 - z / x) * 2))
      const red = face === 0 ? positiveXColumns[band]! : 4 + face
      data.set([red, (face - 3) * 0.25, 4 + face, 1], (row * width + column) * 4)
    }
  }
  return floatSource(f, width, height, data)
}

it('environment GGX: preserves signed HDR on all 54 face levels of a 256×256 cube', () => {
  const f = fixture()
  const external = externalSurface(f.gl)
  const expected = [4, -0.25, 64.5, 1]
  const source = floatSource(f, 1, 1, new Float32Array(expected))
  const generate = vi.spyOn(f.gl, 'generateMipmap')
  onTestFinished(() => {
    generate.mockRestore()
  })
  const base = f.own(new EnvironmentBaseBake(source, 4))
  base.execute(f.backend)
  const prefilter = f.own(new EnvironmentPrefilterBake(base, { faceSize: 256, sampleCount: 8 }))
  prefilter.execute(f.backend)
  external.expectRestored()
  expect(generate).toHaveBeenCalledTimes(1)
  const read = cubeSampler(f, prefilter.getResult(f.backend), 'explicit-lod')
  const centers: Direction[] = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1]
  ]
  for (let mip = 0; mip <= 8; mip++) {
    for (const direction of centers) read(direction, expected, 0.002, mip)
  }
}, 15000)

it('environment GGX: mirror LOD preserves face directions and clamps only when requested', () => {
  const f = fixture()
  const base = f.own(new EnvironmentBaseBake(mipFixtureSource(f), 4))
  base.execute(f.backend)
  const prefilter = f.own(new EnvironmentPrefilterBake(base, { faceSize: 4, sampleCount: 16 }))
  prefilter.execute(f.backend)
  const read = cubeSampler(f, prefilter.getResult(f.backend), 'explicit-lod')
  read([1, 0, 0.25], [8, -0.75, 4, 1], 0.002)
  read([1, 0, -0.25], [20, -0.75, 4, 1], 0.002)
  read([-1, 0, 0], [5, -0.5, 5, 1], 0.002)
  read([0, 1, 0], [6, -0.25, 6, 1], 0.002)
  read([0, -1, 0], [7, 0, 7, 1], 0.002)
  read([0, 0, 1], [8, 0.25, 8, 1], 0.002)
  read([0, 0, -1], [9, 0.5, 9, 1], 0.002)

  const clamped = f.own(
    new EnvironmentPrefilterBake(base, {
      faceSize: 1,
      fireflyClamp: 3
    })
  )
  clamped.execute(f.backend)
  cubeSampler(f, clamped.getResult(f.backend), 'explicit-lod')([1, 0, 0], [3, -0.75, 3, 1], 0.002)
})

it('environment GGX: lowers a bright peak and spreads light to nearby directions', () => {
  const f = fixture()
  const width = 128
  const height = 64
  const pixels = new Float32Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const latitude = ((y + 0.5) / height - 0.5) * Math.PI
    for (let x = 0; x < width; x++) {
      const longitude = ((x + 0.5) / width - 0.5) * 2 * Math.PI
      const insideCap = Math.cos(latitude) * Math.cos(longitude) > 0.95
      pixels.set([insideCap ? 16 : 1, 0, 0, 1], (y * width + x) * 4)
    }
  }
  const base = f.own(new EnvironmentBaseBake(floatSource(f, width, height, pixels), 32))
  base.execute(f.backend)
  const prefilter = f.own(
    new EnvironmentPrefilterBake(base, {
      faceSize: 32,
      maxReflectionLod: 3,
      sampleCount: 128
    })
  )
  prefilter.execute(f.backend)
  const read = cubeReadback(f, prefilter.getResult(f.backend), 'explicit-lod')
  const peak: Direction = [1, 0, 0]
  const nearby: Direction = [1, 0, 0.65]
  expect(read(peak)[0]).toBeCloseTo(16, 3)
  expect(read(nearby)[0]).toBeCloseTo(1, 3)
  const roughPeak = read(peak, 3)[0]!
  const roughNearby = read(nearby, 3)[0]!
  expect(roughPeak).toBeGreaterThan(1.4)
  expect(roughPeak).toBeLessThan(5)
  expect(roughNearby).toBeGreaterThan(1.15)
  expect(roughNearby).toBeLessThan(4)
  expect(read(peak, 5)[0]).toBeLessThan(5)
})

it('environment GGX: refuses sampling mip 0 while writing a different face at mip 1', () => {
  const f = fixture()
  const external = externalSurface(f.gl)
  const source = floatSource(f, 1, 1, new Float32Array([4, -0.25, 0.5, 1]))
  const base = f.own(new EnvironmentBaseBake(source, 4))
  base.execute(f.backend)
  const prefilter = f.own(new EnvironmentPrefilterBake(base, { faceSize: 4, sampleCount: 8 }))
  prefilter.execute(f.backend)
  const cube = prefilter.getResult(f.backend)
  const target = f.own(
    new RenderTarget(
      {
        colors: [{ kind: 'cube-face', face: 'negative-y', mipLevel: 1, texture: cube }]
      },
      { label: 'test/environment/cross-mip-feedback' }
    )
  )
  const reader = f.material(`
    precision highp float;
    uniform highp samplerCube uCube;
    void main() { gl_FragColor = textureCube(uCube, vec3(1.0, 0.0, 0.0)); }
  `)
  reader.setParameter('uCube', {
    type: 'cubeTexture',
    value: createTextureSamplingBinding(cube, { minFilter: 'linear' })
  })
  expect(() =>
    f.backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
      f.backend.draw(f.submission(reader))
    })
  ).toThrow(/cannot sample the current render target/)
  expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
  external.expectRestored()
})

it('environment bake: reads the generated 4×4, 2×2 and 1×1 levels on all six faces', () => {
  const f = fixture()
  const read = cubeSampler(f, bakeCube(f, mipFixtureSource(f), 4), 'explicit-lod')
  const constantFaces: readonly (readonly [Direction, readonly number[]])[] = [
    [
      [-1, 0, 0],
      [5, -0.5, 5, 1]
    ],
    [
      [0, 1, 0],
      [6, -0.25, 6, 1]
    ],
    [
      [0, -1, 0],
      [7, 0, 7, 1]
    ],
    [
      [0, 0, 1],
      [8, 0.25, 8, 1]
    ],
    [
      [0, 0, -1],
      [9, 0.5, 9, 1]
    ]
  ]
  // Point sampling separates mip contents from linear filtering across cube edges.
  // The two inner +X columns are 8 and 20. Pair averages give [6, 18], then 12.
  const positiveXLevels = [
    [8, 20],
    [6, 18],
    [12, 12]
  ] as const
  for (const [lod, [left, right]] of positiveXLevels.entries()) {
    read([1, 0, 0.25], [left, -0.75, 4, 1], 0.002, lod)
    read([1, 0, -0.25], [right, -0.75, 4, 1], 0.002, lod)
    for (const [direction, expected] of constantFaces) {
      read(direction, expected, 0.002, lod)
    }
  }
})

it('environment bake: default sampling selects the generated level under minification', () => {
  const f = fixture()
  const read = cubeSampler(f, bakeCube(f, mipFixtureSource(f), 4))
  read([1, 0, 0], [14, -0.75, 4, 1], 0.002)
  read([1, 0, 0.25], [8, -0.75, 4, 1], 0.002)
  // A unit change in z across a pixel spans two base texels on the +X face.
  // At s = -0.25, level 1 blends 75% of 6 with 25% of 18.
  read([1, 0, 0.25], [9, -0.75, 4, 1], 0.002, -1)
})

/**
 * [DESIGN-WEIGHT:3][environment-base-face-orientation]
 * 不从生产者视图矩阵生成预期值。每面中心和四个偏心点按 cube 采样约定给出，
 * 三个通道分别标记 x、y、z，能发现交换面、翻转和面内旋转。
 */
it('environment bake: matches six face centers and asymmetric corner probes', () => {
  const f = fixture()
  const width = 120
  const height = 60
  const data = new Float32Array(width * height * 4)
  for (let row = 0; row < height; row++) {
    const latitude = ((row + 0.5) / height - 0.5) * Math.PI
    for (let col = 0; col < width; col++) {
      const longitude = ((col + 0.5) / width - 0.5) * 2 * Math.PI
      data.set(
        [
          2 + Math.cos(latitude) * Math.cos(longitude),
          Math.sin(latitude),
          4 + Math.cos(latitude) * Math.sin(longitude),
          1
        ],
        (row * width + col) * 4
      )
    }
  }
  const sample = bakeSampler(f, floatSource(f, width, height, data))
  const orientations: readonly ((s: number, t: number) => Direction)[] = [
    (s, t) => [1, -t, -s],
    (s, t) => [-1, -t, s],
    (s, t) => [s, 1, t],
    (s, t) => [s, -1, -t],
    (s, t) => [s, -t, 1],
    (s, t) => [-s, -t, -1]
  ]
  for (const orient of orientations) {
    for (const [s, t] of [
      [0, 0],
      [-0.5, -0.5],
      [-0.5, 0.5],
      [0.5, -0.5],
      [0.5, 0.5]
    ] as const) {
      const direction = orient(s, t)
      const length = Math.hypot(...direction)
      const [x, y, z] = direction
      sample(direction, [2 + x / length, y / length, 4 + z / length, 1], 0.006)
    }
  }
})

it('environment bake: blends both sides of the NPOT longitude seam', () => {
  const f = fixture()
  const width = 10
  const height = 5
  const data = new Float32Array(width * height * 4)
  for (let row = 0; row < height; row++) {
    data.set([8, 0, 0, 1], row * width * 4)
  }
  const sample = bakeSampler(f, floatSource(f, width, height, data))
  const step = 1 / 32
  const firstColumnOffset = (width * Math.atan(step)) / (2 * Math.PI)
  sample([-1, 0, 0], [4, 0, 0, 1], 0.002)
  sample([-1, 0, -step], [8 * (0.5 + firstColumnOffset), 0, 0, 1], 0.002)
  sample([-1, 0, step], [8 * (0.5 - firstColumnOffset), 0, 0, 1], 0.002)
})

it('environment bake: maps actual EXR north and south rows to opposite faces', async () => {
  const f = fixture()
  const source = f.own(
    await loadEnvironmentSource({
      basePath: new URL('../../../../fixtures/environment/orientation.exr', import.meta.url).href,
      extension: '.exr',
      inputColorSpace: 'linear-srgb'
    })
  )
  const sample = bakeSampler(f, source)
  sample([0, 1, 0], [2, 0.75, 0.125, 1], 0.001)
  sample([0, -1, 0], [4, -0.25, 0.5, 1], 0.001)
})

it.each(['2d', 'cube'] as const)(
  'generated %s mip pixels and binding state survive real context restoration',
  async (dimension) => {
    const f = fixture()
    const texture = f.own(
      createRenderTexture({
        label: 'test/mipmap-state',
        production: 'generated-from-base',
        descriptor: {
          dimension,
          width: 4,
          height: 4,
          mipLevelCount: 3,
          storage: { format: 'rgba', type: 'uint8' },
          colorSpace: 'linear'
        },
        defaultSampler: { minFilter: 'nearest', magFilter: 'nearest' }
      })
    )
    const faces = [
      'positive-x',
      'negative-x',
      'positive-y',
      'negative-y',
      'positive-z',
      'negative-z'
    ] as const
    const outputs = (dimension === 'cube' ? faces : [faces[0]]).map((face) =>
      f.own(
        new RenderTarget(
          {
            colors: [
              createTextureWriteView(
                dimension === 'cube'
                  ? { kind: 'cube-face', texture, face, mipLevel: 0 }
                  : { kind: '2d', texture, mipLevel: 0 }
              )
            ]
          },
          { label: 'test/mipmap-base' }
        )
      )
    )
    const reader = f.material(
      `#extension GL_EXT_shader_texture_lod : require
      precision highp float;
      uniform ${dimension === 'cube' ? 'samplerCube' : 'sampler2D'} uMap;
      void main() {
        gl_FragColor = ${
          dimension === 'cube'
            ? 'textureCubeLodEXT(uMap, vec3(1.0, 0.0, 0.0), 2.0)'
            : 'texture2DLodEXT(uMap, vec2(0.5), 2.0)'
        };
      }`,
      true
    )
    reader.setParameter('uMap', {
      type: dimension === 'cube' ? 'cubeTexture' : 'texture2D',
      value: createTextureSamplingBinding(texture, {
        minFilter: 'nearest-mipmap-nearest',
        magFilter: 'nearest'
      })
    })
    for (let round = 0; round < 2; round++) {
      for (const target of outputs) f.produce(target)
      const gl = f.gl,
        target = dimension === 'cube' ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_2D
      const binding = dimension === 'cube' ? gl.TEXTURE_BINDING_CUBE_MAP : gl.TEXTURE_BINDING_2D
      const previous = requireNonNull(gl.createTexture(), () => new Error('texture required'))
      gl.activeTexture(gl.TEXTURE0 + 3)
      gl.bindTexture(target, previous)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 8)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
      const errors = vi.spyOn(gl, 'getError'),
        unpack = vi.spyOn(gl, 'pixelStorei')
      try {
        f.backend.generateMipmaps(texture)
        expect(errors).toHaveBeenCalledTimes(5)
        expect(unpack).not.toHaveBeenCalled()
        expect(gl.getParameter(gl.ACTIVE_TEXTURE)).toBe(gl.TEXTURE0 + 3)
        expect(gl.getParameter(binding)).toBe(previous)
        expect(gl.getParameter(gl.UNPACK_ALIGNMENT)).toBe(8)
        expect(gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL)).toBe(true)
        expect(gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)).toBe(true)
        expect(gl.getParameter(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL)).toBe(gl.NONE)
      } finally {
        errors.mockRestore()
        unpack.mockRestore()
        gl.deleteTexture(previous)
      }
      f.consume(reader, () => {
        const pixel = readPixel(gl, 16, 16)
        for (let i = 0; i < 3; i++) expect(Math.abs(pixel[i]! - 128)).toBeLessThanOrEqual(1)
        expect(pixel[3]).toBe(255)
        expect(gl.getError()).toBe(gl.NO_ERROR)
      })
      if (round === 0) {
        const extension = requireNonNull(
          gl.getExtension('WEBGL_lose_context'),
          () => new Error('context loss extension required')
        )
        const epoch = f.backend.resourceEpoch
        await triggerAndWait(f.canvas, 'webglcontextlost', () => extension.loseContext())
        expect(() => f.backend.generateMipmaps(texture)).toThrow()
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
        await triggerAndWait(f.canvas, 'webglcontextrestored', () => extension.restoreContext())
        expect(f.backend.ready).toBe(true)
        expect(f.backend.resourceEpoch).not.toBe(epoch)
      }
    }
  },
  15000
)
