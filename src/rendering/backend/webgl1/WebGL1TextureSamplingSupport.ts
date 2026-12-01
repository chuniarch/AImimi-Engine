import type { WebGL1ResourceGeneration } from './WebGL1ResourceGeneration'
import { WebGLContextLostError } from '@/rendering/core/errors'
import { assertTextureOperation } from './WebGL1TextureUploadSupport'

/**
 * 采样参数配置只改变当前单元的纹理绑定，不读取或修改 UNPACK 上传状态。
 * callback 必须同步，不能上传像素、切换活动单元或修改另一种 target 的绑定。
 * GL 错误按保存、应用、恢复边界检查；生命周期守卫仍覆盖每条资源命令。
 * Manager 只在 sampler 缓存未命中时调用；首次应用、参数变化和 legacy 借用仍完整查错。
 */
export function withTextureSamplingState<T>(
  gl: WebGLRenderingContext,
  target: number,
  generation: WebGL1ResourceGeneration,
  label: string,
  callback: () => T
): T {
  function command<V>(operation: string, action: () => V): V {
    generation.assertCurrent(operation)
    try {
      const result = action()
      generation.assertCurrent(operation)
      return result
    } catch (cause) {
      if (generation.lost) generation.invalidate()
      throw cause
    }
  }
  function checked<V>(operation: string, action: () => V): V {
    const result = command(operation, action)
    assertTextureOperation(gl, operation, label)
    generation.assertCurrent(operation)
    return result
  }

  // 同一批只查错一次；在确认快照成功之前不改变任何绑定。
  const previous = checked('capture texture sampling state', () => ({
    activeUnit: command(
      'capture active texture unit',
      () => gl.getParameter(gl.ACTIVE_TEXTURE) as number
    ),
    texture: command(
      'capture texture binding',
      () =>
        gl.getParameter(
          target === gl.TEXTURE_CUBE_MAP ? gl.TEXTURE_BINDING_CUBE_MAP : gl.TEXTURE_BINDING_2D
        ) as WebGLTexture | null
    )
  }))
  const failures: unknown[] = []
  let result!: T
  try {
    result = checked('apply texture sampler', callback)
  } catch (cause) {
    failures.push(cause)
  }

  function restore(operation: string, action: () => void): boolean {
    if (generation.lost) {
      if (!failures.some((cause) => cause instanceof WebGLContextLostError))
        failures.push(new WebGLContextLostError(operation))
      return false
    }
    try {
      checked(operation, action)
      return true
    } catch (cause) {
      failures.push(cause)
      return false
    }
  }
  // 必须先确认活动单元恢复成功，不能把入口纹理错误地绑定到另一个单元。
  if (restore('restore sampling texture unit', () => gl.activeTexture(previous.activeUnit)))
    restore('restore sampling texture binding', () => gl.bindTexture(target, previous.texture))

  if (failures.length === 1) throw failures[0]
  if (failures.length > 1)
    throw new AggregateError(failures, 'Texture sampling or state restoration failed')
  return result
}
