import { SceneNode } from './SceneNode'
import { CpuParticleSource } from '@/rendering/particles/CpuParticleSource'
import {
  ParticleRenderResources,
  type PreparedParticleDraw
} from '@/rendering/particles/ParticleRenderResources'
import type { ParticleDisplayOptions } from '@/rendering/particles/types'
import type { ViewState } from '@/rendering/frame/ViewState'
import type { Mat4Tuple } from '@/rendering/core/math/tuples'

/**
 * [新增 P2-node] 可见粒子节点；继承树与 Transform，但不继承 Mesh 的表面/投影语义。
 * [DESIGN-WEIGHT:3][particle-node-pass-classification]
 *
 * Builder 放进独立 particles 队列，因此不会意外进入 Shadow/GBuffer 的 Mesh 循环。
 * add/remove 只操作树。调用方 retain(resources)，以及独立保活 source 或拥有 source 的 pool。
 * 删除一颗粒子只改来源；移除本节点也不会销毁仍可共享的来源。
 */
export class ParticleNode extends SceneNode {
  public readonly resources: ParticleRenderResources
  constructor(source: CpuParticleSource, display: ParticleDisplayOptions) {
    super()
    this.resources = new ParticleRenderResources(source, display)
  }
  protected override get debugType(): string {
    return 'ParticleNode'
  }
  /** 提取期准备数据；绝不在这里发射、回收、积分或读取模拟 dt。 */
  prepare(view: ViewState, world: Mat4Tuple): PreparedParticleDraw {
    return this.resources.prepare(view, world)
  }
}
