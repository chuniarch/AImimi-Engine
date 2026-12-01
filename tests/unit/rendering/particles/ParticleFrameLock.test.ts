import { expect, it } from 'vitest'
import { Renderer } from '@/rendering/Renderer'
import { RenderPipeline } from '@/rendering/passes/RenderPipeline'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import { ParticleNode } from '@/rendering/scene/ParticleNode'
import { CpuParticleSource } from '@/rendering/particles/CpuParticleSource'
import { InvalidGeometryError } from '@/rendering/core/errors'
import { createRenderFixture, RecordingBackend } from '../helpers/createRenderFixture'

/** 生产者仍能提交下一帧，但本帧派生几何不能被 Pass 中的重入提取改写。 */
it('真实 Renderer 将粒子几何锁到 Pipeline 结束，错误退出也释放锁', () => {
  const f = createRenderFixture(),
    s = new CpuParticleSource(1),
    node = new ParticleNode(s, { kind: 'points' })
  f.scene.add(node)
  const pipeline = new RenderPipeline()
  pipeline.addPass({
    name: 'bad consumer',
    execute: () => {
      node.resources.geometry.publish({ drawRange: { first: 0, count: 1 } })
      return undefined
    },
    dispose: () => {}
  })
  const renderer = new Renderer(new RecordingBackend(), pipeline, new RenderListBuilder())
  try {
    expect(() => renderer.render(f.view)).toThrow(InvalidGeometryError)
    expect(node.resources.geometry.drawCount).toBe(0)
    node.resources.geometry.publish({ drawRange: { first: 0, count: 1 } })
    expect(node.resources.geometry.drawCount).toBe(1)
  } finally {
    renderer.dispose()
    node.resources.dispose()
    s.dispose()
    f.scene.dispose()
  }
})
