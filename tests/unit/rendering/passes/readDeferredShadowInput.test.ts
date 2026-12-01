import { vec4 } from 'gl-matrix'
import { describe, expect, it, onTestFinished } from 'vitest'
import { InvalidDeferredLightingError } from '@/rendering/core/errors/InvalidDeferredLightingError'
import { ResourceDisposedError } from '@/rendering/core/errors'
import type { Mat4Tuple } from '@/rendering/core/math/tuples'
import type { ViewState } from '@/rendering/frame/ViewState'
import { createDirectionalLightSnapshot } from '@/rendering/frame/createDirectionalLightSnapshot'
import { DirectionalLight } from '@/rendering/scene/lights/DirectionalLight'
import { DirectionalLightShadow } from '@/rendering/shadows/DirectionalLightShadow'
import {
  readDeferredShadowInput,
  assertDeferredShadowInputCurrent
} from '@/rendering/passes/deferred/readDeferredShadowInput'

const IDENTITY: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const VIEW: Mat4Tuple = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1]
const LIGHT_VP: Mat4Tuple = [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 10, 20, 30, 1]

/** 使用真实发布块；没有模拟矩阵、版本或资源生命周期。 */
function fixture() {
  const shadow = new DirectionalLightShadow({
    label: 'test/deferred-shadow',
    mapSize: 16,
    halfExtent: 6,
    near: 0.1,
    far: 20,
    bias: 0.002
  })
  const light = new DirectionalLight({ castShadow: true, shadow, targetWorld: [0, 0, 0] })
  light.transform.setPosition([3, 5, 4])
  const view: ViewState = {
    viewMatrix: VIEW,
    projectionMatrix: IDENTITY,
    cameraWorldPosition: [0, 0, 0]
  }
  const snapshot = createDirectionalLightSnapshot(light, view)
  onTestFinished(() => shadow.dispose())
  return { shadow, light, view, snapshot }
}

describe('Deferred published shadow input', () => {
  /** 关闭投影不等于关闭灯光；helper 只决定是否提供阴影输入。 */
  it('无灯光或关闭投影时不读取 shadow', () => {
    const f = fixture()
    expect(readDeferredShadowInput(undefined, f.view)).toBeNull()
    expect(
      readDeferredShadowInput({ ...f.snapshot, castShadow: false, shadow: null }, f.view)
    ).toBeNull()
  })

  /** 错误必须是领域错误，不能在 clear/draw 后才读空资源。 */
  it('开启投影却没有资源时拒绝', () => {
    const f = fixture()
    expect(() => readDeferredShadowInput({ ...f.snapshot, shadow: null }, f.view)).toThrow(
      InvalidDeferredLightingError
    )
  })

  /** 全零矩阵是生产者撤销标记，不是有效 lightVP。 */
  it('拒绝初始或被撤销的发布结果', () => {
    const f = fixture()
    expect(() => readDeferredShadowInput(f.snapshot, f.view)).toThrow(InvalidDeferredLightingError)
    f.shadow.publish(LIGHT_VP, 0.002, f.shadow.target.revision)
    f.shadow.publishNoShadow()
    expect(() => readDeferredShadowInput(f.snapshot, f.view)).toThrow(InvalidDeferredLightingError)
  })

  /**
   * @remarks
   * [DESIGN-WEIGHT:3][deferred-shadow-view-to-light]
   * 独立手算：world=(1,2,3) → view=(3,7,10)；light clip=(12,26,42)。
   * 漏 inverse(view)、交换乘法顺序或只处理平移，都会失败。
   */
  it('把观察空间位置转换到发布的灯光 clip space', () => {
    const f = fixture()
    f.shadow.publish(LIGHT_VP, 0.002, f.shadow.target.revision)
    const input = readDeferredShadowInput(f.snapshot, f.view)!
    const actual = vec4.transformMat4(
      vec4.create(),
      [3, 7, 10, 1],
      new Float32Array(input.viewToLightClip)
    )
    expect(Array.from(actual)).toEqual([12, 26, 42, 1])
    expect(input.map).toEqual(f.shadow.target.getColorAttachment(0))
    expect(Object.isFrozen(input.viewToLightClip)).toBe(true)
  })

  /** GUI 设置只影响下次生产，不能替换已经绘制时采用的 bias。 */
  it('读取已发布 bias，而不是此刻可变 settings', () => {
    const f = fixture()
    f.shadow.publish(LIGHT_VP, 0.003, f.shadow.target.revision)
    f.shadow.setBias(0.02)
    expect(readDeferredShadowInput(f.snapshot, f.view)!.bias).toBe(0.003)
  })

  /** 数值输入有限仍可能在求逆后溢出 Float32；不能把 NaN/Infinity 上传给 shader。 */
  it.each(['singular', 'overflow'] as const)('拒绝 %s 的相机逆矩阵', (kind) => {
    const f = fixture()
    f.shadow.publish(LIGHT_VP, 0.002, f.shadow.target.revision)
    const view: [...Mat4Tuple] = [...IDENTITY]
    view[0] = kind === 'singular' ? 0 : 1e-40
    expect(() => readDeferredShadowInput(f.snapshot, { ...f.view, viewMatrix: view })).toThrow(
      InvalidDeferredLightingError
    )
  })

  /** 合法但极大的 lightVP 与相机逆矩阵相乘也可能溢出。 */
  it('拒绝 view-to-light 乘积溢出', () => {
    const f = fixture()
    const vp: [...Mat4Tuple] = [...IDENTITY]
    vp[0] = 3e38
    f.shadow.publish(vp, 0.002, f.shadow.target.revision)
    const view: Mat4Tuple = [0.5, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    expect(() => readDeferredShadowInput(f.snapshot, { ...f.view, viewMatrix: view })).toThrow(
      InvalidDeferredLightingError
    )
  })

  /**
   * @remarks
   * [DESIGN-WEIGHT:3][deferred-shadow-publication-boundary]
   * 只验证读取至提交之间未变化；不能用版本号独立证明“这是哪一帧”。
   */
  it.each(['resize', 'block', 'dispose'] as const)('拒绝读取后发生 %s', (change) => {
    const f = fixture()
    f.shadow.publish(LIGHT_VP, 0.002, f.shadow.target.revision)
    const input = readDeferredShadowInput(f.snapshot, f.view)!
    expect(() => assertDeferredShadowInputCurrent(input)).not.toThrow()
    if (change === 'resize') f.shadow.prepareSize(32)
    else if (change === 'block') f.shadow.publishNoShadow()
    else f.shadow.dispose()
    expect(() => assertDeferredShadowInputCurrent(input)).toThrow(
      change === 'dispose' ? ResourceDisposedError : InvalidDeferredLightingError
    )
  })
})
