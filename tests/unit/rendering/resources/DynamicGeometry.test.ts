import { describe, expect, it } from 'vitest'
import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { InvalidGeometryError, ResourceDisposedError } from '@/rendering/core/errors'

/** 三槽固定容量；颜色保持独立布局，用来捕获多属性半提交。 */
function fixture(topology: 'points' | 'lines' | 'line-strip' | 'triangles' = 'points') {
  return new Geometry({
    topology,
    dynamicAttributes: ['position', 'color'],
    drawRange: { first: 0, count: 0 },
    attributes: {
      position: new VertexAttribute({ data: new Float32Array(9), itemSize: 3 }),
      color: new VertexAttribute({ data: new Uint8Array(12), itemSize: 4, normalized: true })
    }
  })
}

/** 验证可观察数据、原子发布和范围，不通过访问私有字段验证实现。 */
describe('Geometry atomic dynamic publication', () => {
  it('容量与绘制数量分开；一次发布同时生效，并复制输入', () => {
    const g = fixture()
    const positions = new Float32Array([1, 2, 3, 4, 5, 6])
    expect(g.vertexCount).toBe(3)
    expect(g.drawCount).toBe(0)
    g.publish({
      attributes: { position: { firstVertex: 0, data: positions } },
      drawRange: { first: 0, count: 2 }
    })
    positions[0] = 999
    expect(g.getAttribute('position')!.copyData()).toEqual(
      new Float32Array([1, 2, 3, 4, 5, 6, 0, 0, 0])
    )
    expect(g.drawCount).toBe(2)
    expect(g.revision).toBe(1)
  })
  it('第二属性无效时位置、范围、版本全部不变', () => {
    const g = fixture()
    expect(() =>
      g.publish({
        attributes: {
          position: { firstVertex: 0, data: new Float32Array([1, 2, 3]) },
          color: { firstVertex: 0, data: new Float32Array(4) }
        },
        drawRange: { first: 0, count: 1 }
      })
    ).toThrow(InvalidGeometryError)
    expect(g.revision).toBe(0)
    expect(g.drawCount).toBe(0)
    expect(g.getAttribute('position')!.copyData()).toEqual(new Float32Array(9))
  })
  it('快照不会随之后的 publish 改变', () => {
    const g = fixture()
    const old = g.getAttribute('position')!
    g.publish({ attributes: { position: { firstVertex: 1, data: new Float32Array([4, 5, 6]) } } })
    expect(old.copyData()).toEqual(new Float32Array(9))
    const copy = g.getAttribute('position')!.copyData()
    copy[3] = 888
    expect(g.getAttribute('position')!.copyData()[3]).toBe(4)
  })
  it('同版无更新、相邻版局部、漏版完整，count-only 不上传属性', () => {
    const g = fixture()
    g.publish({
      attributes: { position: { firstVertex: 1, data: new Float32Array([1, 2, 3]) } },
      drawRange: { first: 0, count: 2 }
    })
    expect(g.getUploadPlan(0).ranges).toEqual([
      { name: 'position', firstVertex: 1, vertexCount: 1 }
    ])
    expect(g.getUploadPlan(1).ranges).toEqual([])
    g.publish({ drawRange: { first: 1, count: 1 } })
    expect(g.getUploadPlan(1).ranges).toEqual([])
    expect(g.getUploadPlan(0).ranges).toEqual([
      { name: 'position', firstVertex: 0, vertexCount: 3 },
      { name: 'color', firstVertex: 0, vertexCount: 3 }
    ])
    expect(g.drawFirst).toBe(1)
  })
  it.each(['lines', 'line-strip', 'triangles'] as const)('同一更新协议服务 %s', (topology) => {
    const g = fixture(topology)
    const count = topology === 'triangles' ? 3 : 2
    g.publish({ drawRange: { first: 0, count } })
    expect(g.drawCount).toBe(count)
    g.publish({ drawRange: { first: 0, count: 0 } })
    expect(g.drawCount).toBe(0)
    expect(() => g.publish({ drawRange: { first: 0, count: 1 } })).toThrow(InvalidGeometryError)
  })
  it.each([
    { first: -1, count: 1 },
    { first: 0, count: 4 },
    { first: 0.5, count: 1 },
    { first: 0, count: NaN },
    { first: Number.MAX_SAFE_INTEGER, count: 1 }
  ])('拒绝范围 %o 且不推进版本', (drawRange) => {
    const g = fixture()
    expect(() => g.publish({ drawRange })).toThrow(InvalidGeometryError)
    expect(g.revision).toBe(0)
  })
  it('拒绝修改未声明动态的属性及越界补丁', () => {
    const g = new Geometry({
      topology: 'points',
      dynamicAttributes: ['position'],
      attributes: {
        position: new VertexAttribute({ data: new Float32Array(6), itemSize: 3 }),
        uv: new VertexAttribute({ data: new Float32Array(4), itemSize: 2 })
      }
    })
    expect(() =>
      g.publish({ attributes: { uv: { firstVertex: 0, data: new Float32Array(2) } } })
    ).toThrow(InvalidGeometryError)
    expect(() =>
      g.publish({ attributes: { position: { firstVertex: 2, data: new Float32Array(3) } } })
    ).toThrow(InvalidGeometryError)
    expect(() =>
      g.publish({
        attributes: { position: { firstVertex: 0, data: new Float32Array([NaN, 0, 0]) } }
      })
    ).toThrow(InvalidGeometryError)
  })
  it('读取期禁止发布；解锁幂等，不会提前结束其他消费者', () => {
    const g = fixture(),
      a = g.acquireReadLock(),
      b = g.acquireReadLock()
    a()
    a()
    expect(() => g.publish({ drawRange: { first: 0, count: 1 } })).toThrow(InvalidGeometryError)
    b()
    g.publish({ drawRange: { first: 0, count: 1 } })
    expect(g.drawCount).toBe(1)
    g.dispose()
    expect(() => g.publish({})).toThrow(ResourceDisposedError)
  })
  it('静态入口仍不允许发布，索引窗口按索引元素计数', () => {
    const attr = new VertexAttribute({ data: new Float32Array(9), itemSize: 3 })
    const s = new Geometry({ attributes: { position: attr } })
    expect(() => s.publish({ drawRange: { first: 0, count: 0 } })).toThrow(InvalidGeometryError)
    const g = new Geometry({
      topology: 'points',
      dynamicAttributes: ['position'],
      attributes: { position: attr },
      indices: new Uint16Array([2, 0, 1]),
      drawRange: { first: 1, count: 2 }
    })
    expect(g.drawFirst).toBe(1)
    expect(g.drawCount).toBe(2)
    expect(g.copyIndices()).toEqual(new Uint16Array([2, 0, 1]))
  })
})
