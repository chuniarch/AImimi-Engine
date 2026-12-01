import { describe, expect, it, vi } from 'vitest'
import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { WebGL1GeometryManager } from '@/rendering/backend/webgl1/WebGL1GeometryManager'
import { WebGLContextLostError, WebGLOperationError } from '@/rendering/core/errors'
import { createFakeWebGL1ResourceContext } from '../fakes/createFakeWebGL1ResourceContext'

/** 记录真实 Manager 向设备边界提交的参数；后续浏览器测试再验证像素。 */
function setup() {
  const f = createFakeWebGL1ResourceContext()
  const sub = vi.fn((_target: number, _offset: number, _view: ArrayBufferView) => {})
  Object.assign(f.gl, { POINTS: 0, DYNAMIC_DRAW: 0x88e8, bufferSubData: sub })
  const manager = new WebGL1GeometryManager(
    f.gl,
    { elementIndexUint: null },
    { invalidateState: () => undefined }
  )
  const g = new Geometry({
    topology: 'points',
    dynamicAttributes: ['position'],
    attributes: {
      position: new VertexAttribute({
        data: new Float32Array([-0.5, 0, 0, 0.5, 0, 0]),
        itemSize: 3
      })
    }
  })
  return { ...f, sub, manager, g }
}

describe('unified geometry GPU synchronization', () => {
  it('首次固定容量；只动 B 上传 offset=12 的 12 字节，并保持绑定身份', () => {
    const f = setup(),
      old = f.manager.get(f.g),
      buffer = old.attributes.get('position')!.buffer
    expect(f.calls.bufferData.mock.calls[0]![2]).toBe(0x88e8)
    f.g.publish({
      attributes: { position: { firstVertex: 1, data: new Float32Array([0.25, 0, 0]) } }
    })
    expect(f.manager.get(f.g)).toBe(old)
    expect(old.attributes.get('position')!.buffer).toBe(buffer)
    expect(f.sub.mock.calls[0]).toEqual([f.gl.ARRAY_BUFFER, 12, new Float32Array([0.25, 0, 0])])
    expect(f.calls.bufferData).toHaveBeenCalledTimes(1)
  })
  it('只改范围不上传；两个 Manager 的上传版本互不影响', () => {
    const f = setup()
    const a = f.manager.get(f.g)
    const other = new WebGL1GeometryManager(
      f.gl,
      { elementIndexUint: null },
      { invalidateState: () => undefined }
    )
    other.get(f.g)
    f.g.publish({ drawRange: { first: 1, count: 1 } })
    expect(f.manager.get(f.g).drawCount).toBe(1)
    expect(a.drawFirst).toBe(1)
    other.get(f.g)
    expect(f.sub).not.toHaveBeenCalled()
    f.g.publish({ attributes: { position: { firstVertex: 1, data: new Float32Array([1, 2, 3]) } } })
    f.manager.get(f.g)
    other.get(f.g)
    expect(f.sub).toHaveBeenCalledTimes(2)
  })
  it('中途失败不发布新范围，下一次完整重传且不重建 VBO', () => {
    const f = setup()
    const old = f.manager.get(f.g)
    f.g.publish({
      attributes: { position: { firstVertex: 1, data: new Float32Array([1, 2, 3]) } },
      drawRange: { first: 1, count: 1 }
    })
    f.sub.mockImplementationOnce(() => f.setError(f.gl.OUT_OF_MEMORY))
    expect(() => f.manager.get(f.g)).toThrow(WebGLOperationError)
    expect(old.drawCount).toBe(2)
    expect(f.manager.get(f.g)).toBe(old)
    expect(f.sub.mock.calls[1]).toEqual([
      f.gl.ARRAY_BUFFER,
      0,
      new Float32Array([-0.5, 0, 0, 1, 2, 3])
    ])
    expect(old.drawFirst).toBe(1)
    expect(old.drawCount).toBe(1)
    expect(f.calls.createBuffer).toHaveBeenCalledTimes(1)
  })
  it('漏版完整上传；恢复绑定；lost 后新 Manager 重建最新 CPU 数据', () => {
    const f = setup()
    f.manager.get(f.g)
    const outer = f.gl.createBuffer()
    f.gl.bindBuffer(f.gl.ARRAY_BUFFER, outer)
    f.g.publish({ attributes: { position: { firstVertex: 0, data: new Float32Array([3, 2, 1]) } } })
    f.g.publish({ attributes: { position: { firstVertex: 1, data: new Float32Array([6, 5, 4]) } } })
    f.manager.get(f.g)
    expect(f.sub.mock.calls[0]).toEqual([
      f.gl.ARRAY_BUFFER,
      0,
      new Float32Array([3, 2, 1, 6, 5, 4])
    ])
    expect(f.gl.getParameter(f.gl.ARRAY_BUFFER_BINDING)).toBe(outer)
    f.setLost(true)
    expect(() => f.manager.get(f.g)).toThrow(WebGLContextLostError)
    f.setLost(false)
    expect(() => f.manager.get(f.g)).toThrow(WebGLContextLostError)
    const next = new WebGL1GeometryManager(
      f.gl,
      { elementIndexUint: null },
      { invalidateState: () => undefined }
    )
    next.get(f.g)
    expect(f.calls.bufferData.mock.calls.at(-1)![1]).toEqual(new Float32Array([3, 2, 1, 6, 5, 4]))
  })
})

/** Float32 xyz 与 Uint8 rgba 的 byte offset 不同；第二项失败必须重传两项。 */
it('多属性半上传失败，下次恢复完整位置和颜色；Uint8 颜色偏移按 4 字节', () => {
  const f = setup()
  const g = new Geometry({
    topology: 'points',
    dynamicAttributes: ['position', 'color'],
    attributes: {
      position: new VertexAttribute({ data: new Float32Array(6), itemSize: 3 }),
      color: new VertexAttribute({ data: new Uint8Array(8), itemSize: 4, normalized: true })
    }
  })
  const gpu = f.manager.get(g)
  g.publish({
    attributes: {
      position: { firstVertex: 1, data: new Float32Array([1, 2, 3]) },
      color: { firstVertex: 1, data: new Uint8Array([255, 128, 0, 255]) }
    },
    drawRange: { first: 1, count: 1 }
  })
  f.sub
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => f.setError(f.gl.OUT_OF_MEMORY))
  expect(() => f.manager.get(g)).toThrow(WebGLOperationError)
  expect(f.sub.mock.calls[1]![1]).toBe(4)
  expect(gpu.drawFirst).toBe(0)
  f.sub.mockClear()
  f.manager.get(g)
  expect(f.sub.mock.calls.map((call) => [call[1], call[2].byteLength])).toEqual([
    [0, 24],
    [0, 8]
  ])
  expect(gpu.drawFirst).toBe(1)
  g.dispose()
  expect(f.calls.deleteBuffer).toHaveBeenCalledTimes(2)
})
