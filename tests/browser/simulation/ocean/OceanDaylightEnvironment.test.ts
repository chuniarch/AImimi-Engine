import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createOceanSkyFaces, sampleOceanDaylightRadiance } from '@/scenes/water/fftOcean/oceanSky'
import { CubeTexture } from '@/rendering/resources/CubeTexture'
import { WebGL1TextureManager } from '@/rendering/backend/webgl1/WebGL1TextureManager'
import { WebGL1ResourceGeneration } from '@/rendering/backend/webgl1/WebGL1ResourceGeneration'
import { detectWebGL1Capabilities } from '@/rendering/backend/webgl1/WebGL1Capabilities'

/**
 * 蓝天的颜色设计由截图审阅；这里验证同一环境用于天空与 IBL 时不可破坏的数值和 GPU 契约。
 * 不把某一种蓝色的常量写成快照测试，也不把通过测试等同于外观已达到参考图。
 */
describe('Ocean daylight environment real WebGL1', () => {
  let gl: WebGLRenderingContext
  let textures: WebGL1TextureManager

  function skyTexture(resolution: number, config?: Parameters<typeof createOceanSkyFaces>[1]) {
    const cube = new CubeTexture({
      label: 'test/ocean/daylight',
      storage: { format: 'rgba', type: 'float32' },
      colorSpace: 'linear',
      sampler: { minFilter: 'linear', magFilter: 'linear' },
      source: { kind: 'data', faces: createOceanSkyFaces(resolution, config) }
    })
    return { cube, handle: textures.get(cube).handle }
  }

  beforeAll(() => {
    const context = document.createElement('canvas').getContext('webgl')
    if (context === null) throw new Error('WebGL1 required')
    gl = context
    textures = new WebGL1TextureManager(
      gl,
      detectWebGL1Capabilities(gl),
      new WebGL1ResourceGeneration(gl),
      {
        invalidateState: () => undefined,
        assertAvailable: () => undefined,
        beforeDelete: () => undefined
      }
    )
    for (const name of [
      'OES_texture_float',
      'OES_texture_float_linear',
      'WEBGL_color_buffer_float'
    ]) {
      if (gl.getExtension(name) === null) throw new Error('Missing ' + name)
    }
  })

  afterAll(() => {
    textures?.dispose()
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  })

  /** 天空只依赖方向；相同射线的不同长度不能改变天空颜色或导致 cubemap 接缝。 */
  it('方向采样确定且与向量长度无关', () => {
    const a = sampleOceanDaylightRadiance([1, 2, -3])
    const b = sampleOceanDaylightRadiance([10, 20, -30])
    expect(a).toEqual(sampleOceanDaylightRadiance([1, 2, -3]))
    for (const i of [0, 1, 2]) expect(a[i]).toBeCloseTo(b[i]!, 10)
  })

  /** 忽略传入天气或把线性 HDR 截断到 1，会破坏此处手算的常量环境。 */
  const uniformSky = {
    horizon: [0.25, 1.5, 2] as const,
    zenith: [0.25, 1.5, 2] as const,
    ground: [0.25, 1.5, 2] as const,
    cloudShadow: [0.25, 1.5, 2] as const,
    cloudLit: [0.25, 1.5, 2] as const,
    cloudScale: 2,
    cloudThreshold: 0.5,
    cloudSoftness: 0.2,
    cloudCover: 0.8
  }

  it('使用所选天空配置并保留大于一的线性辐亮度', () => {
    for (const direction of [
      [1, 0, 0],
      [0, 1, 0],
      [0, -1, 0]
    ] as const) {
      expect(sampleOceanDaylightRadiance(direction, uniformSky)).toEqual([0.25, 1.5, 2])
    }
  })

  it('把所选天气的 HDR 数据上传到 GPU', () => {
    const { cube, handle } = skyTexture(8, uniformSky)
    const framebuffer = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    try {
      for (let face = 0; face < 6; face++) {
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_CUBE_MAP_POSITIVE_X + face,
          handle,
          0
        )
        expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE)
        const pixel = new Float32Array(4)
        gl.readPixels(3, 5, 1, 1, gl.RGBA, gl.FLOAT, pixel)
        expect(Array.from(pixel)).toEqual([0.25, 1.5, 2, 1])
      }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.deleteFramebuffer(framebuffer)
      cube.dispose()
    }
  })

  /** 六个轴、地平线和几乎位于极点的射线都必须有有限、非负的线性辐亮度。 */
  it.each([
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
    [1e-8, 1, 1e-8],
    [1, -1e-8, 1]
  ] as const)('采样方向 %j 不产生 NaN 或负光', (x, y, z) => {
    for (const value of sampleOceanDaylightRadiance([x, y, z])) {
      expect(Number.isFinite(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(0)
    }
  })

  /** 空向量没有方向，必须明确报错，不能悄悄制造某个天空朝向。 */
  it('拒绝没有定义方向的输入', () => {
    expect(() => sampleOceanDaylightRadiance([0, 0, 0])).toThrow(RangeError)
  })

  /** 本场景只构造 POT 静态环境，不能用无效尺寸发布半成品。 */
  it.each([0, -1, 3, NaN, Infinity])('拒绝非法 cubemap 尺寸 %s', (resolution) => {
    expect(() => createOceanSkyFaces(resolution)).toThrow(RangeError)
  })

  /**
   * 实际把六个面逐一接到 FLOAT FBO，再读取非边界像素。
   * 删除某一面上传、上传零数据、颠倒面/行列或返回另一纹理都会使本测试失败。
   * 比较的是方向函数到 GPU 存储的传递，不测试具体美术配色常量。
   */
  it('六面数据与同一线性天空方向函数对应，并恢复外部 texture binding', () => {
    const external = gl.createTexture()
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, external)
    const { cube, handle } = skyTexture(8)
    expect(gl.getParameter(gl.ACTIVE_TEXTURE)).toBe(gl.TEXTURE1)
    expect(gl.getParameter(gl.TEXTURE_BINDING_CUBE_MAP)).toBe(external)
    const framebuffer = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    const s = (2 * 3.5) / 8 - 1
    const t = (2 * 5.5) / 8 - 1
    const directions = [
      [1, -t, -s],
      [-1, -t, s],
      [s, 1, t],
      [s, -1, -t],
      [s, -t, 1],
      [-s, -t, -1]
    ] as const
    try {
      for (const [face, direction] of directions.entries()) {
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_CUBE_MAP_POSITIVE_X + face,
          handle,
          0
        )
        expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE)
        const pixel = new Float32Array(4)
        gl.readPixels(3, 5, 1, 1, gl.RGBA, gl.FLOAT, pixel)
        const expected = sampleOceanDaylightRadiance(direction)
        for (const i of [0, 1, 2]) expect(pixel[i]).toBeCloseTo(expected[i]!, 5)
        expect(pixel[3]).toBe(1)
      }
      expect(gl.getError()).toBe(gl.NO_ERROR)
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.deleteFramebuffer(framebuffer)
      cube.dispose()
      gl.deleteTexture(external)
    }
  })
})
