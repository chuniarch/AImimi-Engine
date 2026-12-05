import { describe, expect, it } from 'vitest'
import { clearFFTOceanFoamHistory } from '@/renderers/passes/fft/clearFFTOceanFoamHistory'

/** 使用真实 FLOAT 纹理验证清历史；不能用重传 H0 或 JS 状态变化代替 GPU alpha 清零。 */
describe('FFT foam history reset real WebGL1', () => {
  it('清空两份历史的全部 alpha，保留位移 RGB 和调用方的 MRT、scissor、clear 状态', () => {
    const gl = document.createElement('canvas').getContext('webgl')
    if (gl === null) throw new Error('WebGL1 required')
    for (const name of ['OES_texture_float', 'WEBGL_color_buffer_float']) {
      if (gl.getExtension(name) === null) throw new Error('Missing ' + name)
    }
    const mrt = gl.getExtension('WEBGL_draw_buffers')
    if (mrt === null) throw new Error('MRT required')
    const textures = [0.5, 0.75].map((alpha) => {
      const texture = gl.createTexture()
      if (texture === null) throw new Error('Texture allocation failed')
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        2,
        2,
        0,
        gl.RGBA,
        gl.FLOAT,
        new Float32Array([1, 2, 3, alpha, -1, -2, -3, alpha, 4, 5, 6, alpha, 7, 8, 9, alpha])
      )
      return texture
    })
    const caller = gl.createFramebuffer()
    const reader = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, caller)
    textures.forEach((texture, i) =>
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, texture, 0)
    )
    mrt.drawBuffersWEBGL([mrt.COLOR_ATTACHMENT0_WEBGL, mrt.COLOR_ATTACHMENT1_WEBGL])
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(0, 0, 1, 1)
    gl.colorMask(false, true, false, true)
    gl.clearColor(0.1, 0.2, 0.3, 0.4)
    const clearColor = Array.from(gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array)
    try {
      clearFFTOceanFoamHistory(gl, textures)
      clearFFTOceanFoamHistory(gl, textures)
      expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBe(caller)
      expect(gl.getParameter(mrt.DRAW_BUFFER0_WEBGL)).toBe(mrt.COLOR_ATTACHMENT0_WEBGL)
      expect(gl.getParameter(mrt.DRAW_BUFFER1_WEBGL)).toBe(mrt.COLOR_ATTACHMENT1_WEBGL)
      expect(gl.isEnabled(gl.SCISSOR_TEST)).toBe(true)
      expect(gl.getParameter(gl.COLOR_WRITEMASK)).toEqual([false, true, false, true])
      expect(Array.from(gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array)).toEqual(clearColor)
      gl.bindFramebuffer(gl.FRAMEBUFFER, reader)
      for (const texture of textures) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
        expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE)
        const pixels = new Float32Array(16)
        gl.readPixels(0, 0, 2, 2, gl.RGBA, gl.FLOAT, pixels)
        expect([...pixels]).toEqual([1, 2, 3, 0, -1, -2, -3, 0, 4, 5, 6, 0, 7, 8, 9, 0])
      }
      expect(gl.getError()).toBe(gl.NO_ERROR)
    } finally {
      gl.deleteFramebuffer(caller)
      gl.deleteFramebuffer(reader)
      for (const texture of textures) gl.deleteTexture(texture)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  })
})
