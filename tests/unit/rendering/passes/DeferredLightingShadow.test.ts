import { describe, expect, it, onTestFinished } from 'vitest'
import type { RenderSurfaceScopeDescriptor } from '@/rendering/backend/RenderSurface'
import { InvalidDeferredLightingError } from '@/rendering/core/errors/InvalidDeferredLightingError'
import type { Mat4Tuple } from '@/rendering/core/math/tuples'
import { createDirectionalLightSnapshot } from '@/rendering/frame/createDirectionalLightSnapshot'
import { RenderList } from '@/rendering/frame/RenderList'
import { createGBufferShaderModule } from '@/rendering/gbuffer/createGBufferMaterial'
import { DeferredLightingPass } from '@/rendering/passes/DeferredLightingPass'
import { GBufferPass } from '@/rendering/passes/GBufferPass'
import { ShadowMapPass } from '@/rendering/passes/ShadowMapPass'
import { RenderPipeline } from '@/rendering/passes/RenderPipeline'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { DirectionalLight } from '@/rendering/scene/lights/DirectionalLight'
import { DirectionalLightShadow } from '@/rendering/shadows/DirectionalLightShadow'
import { createPackedDepthShaderModule } from '@/rendering/shadows/createPackedDepthShaderModule'
import { RecordingBackend } from '../helpers/createRenderFixture'

const IDENTITY: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** 只替换设备边界，在进入默认 framebuffer 前模拟同步回调。 */
class BoundaryBackend extends RecordingBackend {
  public beforeDefault?: () => void
  public failShadow = false
  override withRenderSurface(
    descriptor: RenderSurfaceScopeDescriptor,
    callback: () => undefined
  ): void {
    if (descriptor.surface.kind === 'default-framebuffer') this.beforeDefault?.()
    else if (this.failShadow) throw new Error('shadow output failed')
    super.withRenderSurface(descriptor, callback)
  }
}

/** 用真实三个 Pass 证明顺序；空 caster 仍会清深度图并发布合法结果。 */
function fixture() {
  const shader = createGBufferShaderModule()
  const depthShader = createPackedDepthShaderModule()
  const shadow = new DirectionalLightShadow({
    label: 'test/deferred-shadow',
    mapSize: 16,
    halfExtent: 6,
    near: 0.1,
    far: 20,
    bias: 0.002
  })
  const light = new DirectionalLight({
    castShadow: true,
    shadow,
    targetWorld: [0, 0, 0],
    intensity: Math.PI
  })
  light.transform.setPosition([3, 5, 4])
  const producer = new GBufferPass({ shaderModule: shader, label: 'test/gbuffer' })
  const shadowPass = new ShadowMapPass({ depthShader })
  const pass = new DeferredLightingPass(producer)
  const backend = new BoundaryBackend()
  const pipeline = new RenderPipeline()
  for (const entry of [shadowPass, producer, pass]) pipeline.addPass(entry)
  function context(): RenderPassContext {
    const view = {
      viewMatrix: IDENTITY,
      projectionMatrix: IDENTITY,
      cameraWorldPosition: [0, 0, 0] as const
    }
    return {
      backend,
      view,
      lights: [createDirectionalLightSnapshot(light, view)],
      renderList: new RenderList([], []),
      frame: {
        frameNumber: 1,
        timeSeconds: 0,
        deltaSeconds: 0,
        drawingBufferWidth: 4,
        drawingBufferHeight: 4,
        pixelRatio: 1
      }
    }
  }
  onTestFinished(() => {
    pipeline.dispose()
    shadow.dispose()
    depthShader.dispose()
    shader.dispose()
  })
  return { backend, pipeline, producer, pass, light, shadow, context }
}

describe('Deferred hard shadow submission', () => {
  /** 缺少位置或阴影 sampler，真实 shader 就无法做同一表面的深度比较。 */
  it('按 Shadow → GBuffer → Lighting 顺序提交位置、发布矩阵和阴影地址', () => {
    const f = fixture()
    const ctx = f.context()
    f.pipeline.execute(ctx)
    expect(f.backend.scopes.map((s) => s.surface.kind)).toEqual([
      'render-target',
      'render-target',
      'default-framebuffer'
    ])
    const material = f.backend.submissions[0]!.item.material
    expect(material.getParameter('uPositionView')).toEqual({
      type: 'texture2D',
      value: f.producer.getOutput(ctx).positionView
    })
    expect(material.getParameter('uShadowMap')).toEqual({
      type: 'texture2D',
      value: f.shadow.target.getColorAttachment(0)
    })
    expect(material.getParameter('uShadowEnabled')).toEqual({ type: 'bool', value: true })
    const actual = material.getParameter('uViewToLightClip')
    const published = f.shadow.block.get('uLightViewProjection')
    expect(actual?.type).toBe('mat4')
    if (actual?.type !== 'mat4' || published?.type !== 'mat4') throw new Error('matrix required')
    // 乘单位矩阵可把 -0 变成 +0；此处契约是空间变换，不要求零的符号一致。
    for (let index = 0; index < 16; index++) {
      expect(actual.value[index]).toBeCloseTo(published.value[index]!, 6)
    }
    expect(material.getParameter('uShadowBias')).toEqual(f.shadow.block.get('uShadowBias'))
  })

  /**
   * @remarks
   * [DESIGN-WEIGHT:2][deferred-shadow-disabled-sampler]
   * shader 分支关闭不消除反射到的 sampler；必须解绑旧阴影并提供合法替代纹理。
   */
  it('关闭投影保留光照，使用自有 fallback，不释放借用 shadow', () => {
    const f = fixture()
    f.pipeline.execute(f.context())
    const material = f.backend.submissions[0]!.item.material
    const radiance = material.getParameter('uRadiance')
    f.light.castShadow = false
    f.pipeline.execute(f.context())
    expect(material.getParameter('uShadowEnabled')).toEqual({ type: 'bool', value: false })
    expect(material.getParameter('uRadiance')).toEqual(radiance)
    const parameter = material.getParameter('uShadowMap')
    expect(parameter?.type).toBe('texture2D')
    if (parameter?.type !== 'texture2D' || !(parameter.value instanceof DataTexture2D))
      throw new Error('fallback required')
    const fallback = parameter.value
    expect(fallback.colorSpace).toBe('linear')
    expect(fallback.copySource().data).toEqual(new Uint8Array([255, 255, 255, 255]))
    f.pass.dispose()
    expect(fallback.disposed).toBe(true)
    expect(f.shadow.disposed).toBe(false)
    expect(f.shadow.target.disposed).toBe(false)
  })

  /** 灯被移除时，阴影开关和 radiance 必须同时覆盖旧值。 */
  it('零灯光不残留上一帧阴影参数', () => {
    const f = fixture()
    f.pipeline.execute(f.context())
    f.pipeline.execute({ ...f.context(), lights: [] })
    const material = f.backend.submissions.at(-1)!.item.material
    expect(material.getParameter('uShadowEnabled')).toEqual({ type: 'bool', value: false })
    expect(material.getParameter('uRadiance')).toEqual({ type: 'vec3', value: [0, 0, 0] })
  })

  /** 用真实发布版本制造过期输入；必须在 draw 之前拒绝。 */
  it.each(['resize', 'block'] as const)('scope 入口 %s 后不提交 Lighting', (kind) => {
    const f = fixture()
    f.backend.beforeDefault = () => {
      if (kind === 'resize') f.shadow.prepareSize(32)
      else f.shadow.publishNoShadow()
    }
    expect(() => f.pipeline.execute(f.context())).toThrow(InvalidDeferredLightingError)
    expect(f.backend.submissions).toHaveLength(0)
  })

  it.each(['frame', 'epoch'] as const)('GBuffer 重画后仍拒绝过期的阴影 %s', (change) => {
    const f = fixture()
    const frame = f.context()
    f.pipeline.execute(frame)
    f.backend.submissions.length = 0

    const next = change === 'frame' ? f.context() : frame
    if (change === 'epoch') {
      f.backend.ready = false
      f.backend.ready = true
    }
    f.producer.execute(next)
    expect(() => f.pass.execute(next)).toThrow(InvalidDeferredLightingError)
    expect(f.backend.submissions).toHaveLength(0)
  })

  /** 生产失败不能被吞掉并继续消费旧深度图。 */
  it('Shadow 输出失败中止后两个 Pass，下一帧可以重试', () => {
    const f = fixture()
    f.backend.failShadow = true
    expect(() => f.pipeline.execute(f.context())).toThrow('shadow output failed')
    expect(f.backend.scopes).toHaveLength(0)
    expect(f.backend.submissions).toHaveLength(0)
    f.backend.failShadow = false
    f.pipeline.execute(f.context())
    expect(f.backend.submissions).toHaveLength(1)
  })
})
