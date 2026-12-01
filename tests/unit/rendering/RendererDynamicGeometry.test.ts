import { expect, it } from 'vitest'
import { Renderer } from '@/rendering/Renderer'
import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { Mesh } from '@/rendering/scene/Mesh'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import { RenderPipeline } from '@/rendering/passes/RenderPipeline'
import { InvalidGeometryError } from '@/rendering/core/errors'
import { createRenderFixture, RecordingBackend } from './helpers/createRenderFixture'

/** 不能在阴影 Pass 后修改位置再让 Forward Pass 读另一版；异常也必须解锁。 */
it('Renderer 整帧锁定共享 Geometry，Pass 抛错后允许下一帧发布', () => {
  const f = createRenderFixture()
  const g = new Geometry({
    topology: 'points',
    dynamicAttributes: ['position'],
    attributes: { position: new VertexAttribute({ data: new Float32Array(6), itemSize: 3 }) }
  })
  const original = f.mesh()
  f.scene.add(new Mesh(g, original.material), new Mesh(g, original.material))
  const pipeline = new RenderPipeline()
  pipeline.addPass({
    name: 'illegal-writer',
    execute: () => {
      g.publish({ drawRange: { first: 0, count: 1 } })
      return undefined
    },
    dispose: () => {}
  })
  const renderer = new Renderer(new RecordingBackend(), pipeline, new RenderListBuilder())
  expect(() => renderer.render(f.view)).toThrow(InvalidGeometryError)
  expect(g.drawCount).toBe(2)
  g.publish({ drawRange: { first: 0, count: 1 } })
  expect(g.drawCount).toBe(1)
  renderer.dispose()
  f.scene.dispose()
  g.dispose()
})
