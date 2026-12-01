import { mat4 } from 'gl-matrix'
import { describe, expect, it, vi } from 'vitest'
import { CpuParticleSource } from '@/rendering/particles/CpuParticleSource'
import { ParticleNode } from '@/rendering/scene/ParticleNode'
import { Material } from '@/rendering/resources/Material'
import { createDebugPointMaterial } from '@/rendering/particles/createDebugPointMaterial'
import { Scene } from '@/rendering/scene/Scene'
import { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import { InvalidParticleError } from '@/rendering/core/errors/InvalidParticleError'
import { ResourceDisposedError } from '@/rendering/core/errors'
import type { ViewState } from '@/rendering/frame/ViewState'
import type { Mat4Tuple } from '@/rendering/core/math/tuples'

const identity = Array.from(mat4.create()) as unknown as Mat4Tuple
const view: ViewState = {
  viewMatrix: identity,
  projectionMatrix: identity,
  cameraWorldPosition: [0, 0, 0]
}
function source(space: 'local' | 'world' = 'local') {
  const s = new CpuParticleSource(2, space)
  s.publish({
    positions: new Float32Array([0, 0, -2, 1, 0, -4]),
    active: { kind: 'range', first: 0, count: 2 },
    timeSeconds: 0
  })
  return s
}

describe('Particle display preparation', () => {
  it('同一 CPU 来源可显示为 2 点或 12 个三角形顶点；节点是独立显示身份', () => {
    const s = source(),
      point = new ParticleNode(s, { kind: 'points' }),
      billboard = new ParticleNode(s, { kind: 'billboard' })
    point.prepare(view, identity)
    billboard.prepare(view, identity)
    expect(point.resources.geometry.topology).toBe('points')
    expect(point.resources.geometry.drawCount).toBe(2)
    expect(billboard.resources.geometry.topology).toBe('triangles')
    expect(billboard.resources.geometry.drawCount).toBe(12)
    expect(point.uuid).not.toBe(billboard.uuid)
    expect(billboard.resources.material.state).toMatchObject({
      blend: 'premultiplied-alpha',
      depthWrite: false,
      depthTest: true
    })
    point.resources.dispose()
    billboard.resources.dispose()
    expect(s.disposed).toBe(false)
    s.dispose()
  })
  /** 远处 B 必须在近处 A 前绘制；相机变化只影响绘制顺序，不改变 source。 */
  it('按相机观察深度排序，重复提取无新发布，两相机重新排序但不推进仿真', () => {
    const s = source(),
      node = new ParticleNode(s, { kind: 'billboard' })
    node.prepare(view, identity)
    expect(node.resources.geometry.copyAttributeRange('position', 0, 1)).toEqual(
      new Float32Array([1, 0, -4])
    )
    const rev = node.resources.geometry.revision
    node.prepare(view, identity)
    expect(node.resources.geometry.revision).toBe(rev)
    const backwards = Array.from(mat4.fromYRotation(mat4.create(), Math.PI)) as unknown as Mat4Tuple
    node.prepare({ ...view, viewMatrix: backwards }, identity)
    expect(node.resources.geometry.copyAttributeRange('position', 0, 1)).toEqual(
      new Float32Array([0, 0, -2])
    )
    expect(s.revision).toBe(1)
    node.resources.dispose()
    s.dispose()
  })
  it('仅移动 B，派生点几何只发布 position 的顶点 1，零活跃不清空容量', () => {
    const s = source(),
      node = new ParticleNode(s, { kind: 'points' })
    node.prepare(view, identity)
    const old = node.resources.geometry.revision
    s.publish({
      positions: new Float32Array([0, 0, -2, 2, 0, -4]),
      active: { kind: 'range', first: 0, count: 2 },
      timeSeconds: 1
    })
    node.prepare(view, identity)
    expect(node.resources.geometry.getUploadPlan(old).ranges).toEqual([
      { name: 'position', firstVertex: 1, vertexCount: 1 }
    ])
    s.publish({
      positions: new Float32Array(6),
      active: { kind: 'range', first: 0, count: 0 },
      timeSeconds: 2
    })
    node.prepare(view, identity)
    expect(node.resources.geometry.drawCount).toBe(0)
    expect(node.resources.geometry.vertexCount).toBe(2)
    node.resources.dispose()
    s.dispose()
  })
  it('world 来源不重复施加 node transform；local 中心受变换，radius 始终为世界米', () => {
    const local = source(),
      world = source('world'),
      a = new ParticleNode(local, { kind: 'billboard' }),
      b = new ParticleNode(world, { kind: 'billboard' })
    const model = Array.from(mat4.fromScaling(mat4.create(), [10, 10, 10])) as unknown as Mat4Tuple
    expect(a.prepare(view, model).item.worldMatrix).toEqual(model)
    expect(b.prepare(view, model).item.worldMatrix).toEqual(identity)
    expect(a.resources.geometry.copyAttributeRange('radius', 0, 1)[0]).toBeCloseTo(0.05)
    a.resources.dispose()
    b.resources.dispose()
    local.dispose()
    world.dispose()
  })
  it('读取锁期间无法重排/更新；解除后消费最新 source', () => {
    const s = source(),
      node = new ParticleNode(s, { kind: 'points' })
    node.prepare(view, identity)
    const unlock = node.resources.geometry.acquireReadLock()
    s.publish({
      positions: new Float32Array(6),
      active: { kind: 'range', first: 0, count: 1 },
      timeSeconds: 1
    })
    expect(() => node.prepare(view, identity)).toThrow()
    unlock()
    node.prepare(view, identity)
    expect(node.resources.geometry.drawCount).toBe(1)
    node.resources.dispose()
    s.dispose()
  })
  it('聚合资源清理失败可重试，不释放借用来源', () => {
    const s = source(),
      node = new ParticleNode(s, { kind: 'points' })
    const cleanup = vi.fn().mockImplementationOnce(() => {
      throw new Error('retry')
    })
    node.resources.geometry.onDispose(cleanup)
    expect(() => node.resources.dispose()).toThrow()
    expect(node.resources.cleanupState).toBe('failed')
    node.resources.dispose()
    expect(node.resources.cleanupState).toBe('complete')
    expect(cleanup).toHaveBeenCalledTimes(2)
    expect(s.disposed).toBe(false)
    s.dispose()
  })
  it('拒绝非法显示或已释放来源', () => {
    const s = source()
    expect(() => new ParticleNode(s, { kind: 'unknown' } as never)).toThrow(InvalidParticleError)
    const node = new ParticleNode(s, { kind: 'points' })
    s.dispose()
    expect(() => node.prepare(view, identity)).toThrow(ResourceDisposedError)
    node.resources.dispose()
  })
  it('缩放相机无法保证世界米制半径，明确拒绝而非悄悄改变尺寸', () => {
    const s = source(),
      node = new ParticleNode(s, { kind: 'billboard' })
    const scale = Array.from(mat4.fromScaling(mat4.create(), [2, 2, 2])) as unknown as Mat4Tuple
    expect(() => node.prepare({ ...view, viewMatrix: scale }, identity)).toThrow(
      InvalidParticleError
    )
    node.resources.dispose()
    s.dispose()
  })
  it('减少 count 后重新增加，零值新粒子不能误用 CPU 尾部旧数据', () => {
    const s = source(),
      node = new ParticleNode(s, { kind: 'points' })
    node.prepare(view, identity)
    s.publish({
      positions: new Float32Array(6),
      active: { kind: 'range', first: 0, count: 0 },
      timeSeconds: 1
    })
    node.prepare(view, identity)
    s.publish({
      positions: new Float32Array(6),
      active: { kind: 'range', first: 0, count: 2 },
      timeSeconds: 2
    })
    node.prepare(view, identity)
    expect(node.resources.geometry.copyAttributeRange('position', 0, 2)).toEqual(
      new Float32Array(6)
    )
    node.resources.dispose()
    s.dispose()
  })
  it.each([null, true, 'alpha', 'additive'])('拒绝未定义的 blend %s', (blend) => {
    const pair = createDebugPointMaterial()
    expect(
      () => new Material({ shaderModule: pair.shaderModule, state: { blend } as never })
    ).toThrow()
    pair.material.dispose()
    pair.shaderModule.dispose()
  })
  it('真实 Builder 提取独立粒子队列，Mesh opaque 与 Shadow/GBuffer 不受污染', () => {
    const s = source(),
      node = new ParticleNode(s, { kind: 'points' }),
      scene = new Scene()
    scene.add(node)
    const camera = new PerspectiveCamera({ fovY: Math.PI / 2, aspect: 1, near: 0.1, far: 100 })
    const result = new RenderListBuilder().build({
      scene,
      camera,
      frame: {
        frameNumber: 0,
        timeSeconds: 0,
        deltaSeconds: 0,
        drawingBufferWidth: 32,
        drawingBufferHeight: 32,
        pixelRatio: 1
      }
    })
    expect(result.renderList.opaque).toHaveLength(0)
    expect(result.renderList.particles).toHaveLength(1)
    expect(result.renderList.particles[0]!.castShadow).toBe(false)
    scene.dispose()
    node.resources.dispose()
    s.dispose()
  })
})
