import type { RenderPass } from './RenderPass'
import type { RenderPassContext } from './RenderPassContext'

/**
 * [新增 P2-pass] 消费 Builder 准备好的粒子队列；在 ForwardPass 后使用原颜色/深度，不清屏。
 * [DESIGN-WEIGHT:3][particle-pass-depth-and-order]
 *
 * points 先写深度，透明 billboard 后绘制且不写深度。仿真与排序均不在 Pass 中执行。
 * 当前接线验证 Forward → ParticlePass；Deferred 默认输出若没有场景深度，不能直接当作已支持。
 * 将来需要由 Pipeline 提供一致的颜色和深度目标，不在此偷偷 readPixels 或猜测遮挡。
 */
export class ParticlePass implements RenderPass {
  public readonly name = 'ParticlePass'
  execute(context: RenderPassContext): undefined {
    if (context.renderList.particles.length === 0) return undefined
    context.backend.withRenderSurface({ surface: { kind: 'default-framebuffer' } }, () => {
      for (const item of context.renderList.particles)
        context.backend.draw({ item, view: context.view })
      return undefined
    })
  }
  /** 队列和资源均为借用；Scene/显示资源所有者决定何时释放。 */
  dispose(): void {}
}
