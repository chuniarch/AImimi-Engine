import { IncompleteFramebufferError, WebGLResourceCreationError } from '@/rendering/core/errors'
import { requireNonNull } from '@/rendering/core/requireNonNull'
import { captureGLState, restoreGLState } from '@/utils/gl/withCleanGLState'

/**
 * 清空 displacement ping-pong 纹理中的泡沫 alpha，保留位移 RGB。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][ocean-appearance-fixed-history]
 * 重传 H0 不会清除已有 FBO 的 alpha；固定时间前必须独立清零两份历史。
 * 使用临时单附件 FBO，避免修改原 MRT 的 drawBuffers 配置。
 * scissor 不能让清零只覆盖半张图；clear color、color mask 和原 framebuffer 均须恢复。
 * 不取得纹理所有权，不改频谱、位移或泡沫的生成/衰减公式。
 */
export function clearFFTOceanFoamHistory(
  gl: WebGLRenderingContext,
  textures: readonly WebGLTexture[]
): void {
  if (textures.length === 0) return
  const framebuffer = requireNonNull(
    gl.createFramebuffer(),
    () => new WebGLResourceCreationError('framebuffer', 'FFT foam history reset')
  )
  const saved = captureGLState(gl)
  const clearColor = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array
  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.disable(gl.SCISSOR_TEST)
    gl.colorMask(false, false, false, true)
    gl.clearColor(0, 0, 0, 0)
    for (const texture of textures) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
      if (status !== gl.FRAMEBUFFER_COMPLETE)
        throw new IncompleteFramebufferError(status, 'FFT foam history reset')
      gl.clear(gl.COLOR_BUFFER_BIT)
    }
  } finally {
    restoreGLState(gl, saved)
    gl.clearColor(clearColor[0]!, clearColor[1]!, clearColor[2]!, clearColor[3]!)
    gl.deleteFramebuffer(framebuffer)
  }
}
