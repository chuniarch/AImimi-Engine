import { describe, expect, it } from 'vitest'
import { Material } from '@/rendering/resources/Material'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { InvalidMaterialError } from '@/rendering/core/errors'

function shader() {
  return new ShaderModule({
    name: 'points',
    language: 'glsl-es-100',
    vertexSource: 'void main(){}',
    fragmentSource: 'void main(){}',
    builtInUniforms: { pointSizePixels: 'uPointSize' }
  })
}
/** 点尺寸先做 CPU 数值验证，再在实际 backend 上验证设备范围；不能静默截断。 */
describe('fixed drawing-buffer pixel size', () => {
  it.each([0, -1, NaN, Infinity, Number.MAX_VALUE, Number.MIN_VALUE])(
    '拒绝无效尺寸 %s',
    (pointSizePixels) => {
      const s = shader()
      expect(() => new Material({ shaderModule: s, pointSizePixels })).toThrow(InvalidMaterialError)
      s.dispose()
    }
  )
  it('点尺寸来源不可被普通参数覆盖，普通 Mesh Material 无需填写', () => {
    const s = shader()
    const m = new Material({ shaderModule: s, pointSizePixels: 7 })
    expect(m.pointSizePixels).toBe(7)
    expect(() => m.setParameter('uPointSize', { type: 'float', value: 8 })).toThrow(
      InvalidMaterialError
    )
    m.dispose()
    s.dispose()
  })
})
