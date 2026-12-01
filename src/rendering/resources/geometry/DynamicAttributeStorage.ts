import { InvalidGeometryError } from '@/rendering/core/errors'
import { VertexAttribute, type VertexAttributeData } from '../VertexAttribute'

/**
 * [新增 P1-storage] Geometry 私有拥有的可写存储，不是粒子系统，也不独立拥有 GPU 资源。
 * [DESIGN-WEIGHT:3][geometry-owned-dynamic-storage]
 *
 * 外部只能经 Geometry.publish 修改它，不能拿到内部 TypedArray。
 * 这样位置与颜色可以先一起验证，再一起提交；不会把半帧数据暴露给另一个 Pass。
 * 布局、类型和容量在构造时固定。将来需要增长时应显式替换存储并使 VAO 失效。
 */
export class DynamicAttributeStorage {
  readonly itemSize: number
  readonly normalized: boolean
  private readonly data: VertexAttributeData

  constructor(source: VertexAttribute) {
    this.itemSize = source.itemSize
    this.normalized = source.normalized
    this.data = source.copyData()
    this.assertFinite(this.data)
  }

  /** 容量按顶点数计，与当帧 drawCount 无关。 */
  get count(): number {
    return this.data.length / this.itemSize
  }

  /** 同类型 slice 创建独立 CPU 副本；这里没有 GPU 读回。 */
  copyRange(first: number, count: number): VertexAttributeData {
    return this.data.slice(first * this.itemSize, (first + count) * this.itemSize)
  }

  /** 返回值仍遵循旧 VertexAttribute 的不可变契约；不适合每帧全量查询。 */
  snapshot(): VertexAttribute {
    return new VertexAttribute({
      data: this.data,
      itemSize: this.itemSize,
      normalized: this.normalized
    })
  }

  /**
   * 验证并复制补丁，但不写入正式存储。
   * @returns 可安全提交的独立副本；调用者仍须先验证同一次发布的其他属性。
   */
  prepare(first: number, data: VertexAttributeData): VertexAttributeData {
    if (!(data instanceof this.data.constructor) || data.constructor !== this.data.constructor) {
      throw new InvalidGeometryError('dynamic patch must keep its TypedArray type')
    }
    if (
      !Number.isSafeInteger(first) ||
      first < 0 ||
      data.length % this.itemSize !== 0 ||
      first > this.count ||
      data.length / this.itemSize > this.count - first
    ) {
      throw new InvalidGeometryError('dynamic patch exceeds capacity or splits a vertex')
    }
    this.assertFinite(data)
    return data.slice()
  }

  /** 仅接收 prepare 的结果；不向应用开放，必须在全部验证完成后调用。 */
  commit(first: number, validatedData: VertexAttributeData): void {
    this.data.set(validatedData, first * this.itemSize)
  }

  /** NaN/Infinity 不能成为顶点位置或其他动态 float 属性。 */
  private assertFinite(data: VertexAttributeData): void {
    for (const value of data) {
      if (!Number.isFinite(value)) throw new InvalidGeometryError('dynamic data must be finite')
    }
  }
}
