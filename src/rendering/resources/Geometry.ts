import { assertNever } from '@/errors/helper/helpers'
import { Resource } from '@/rendering/core/Resource'
import { InvalidGeometryError } from '@/rendering/core/errors'
import { VertexAttribute, type VertexAttributeData } from './VertexAttribute'
import { VertexAttributeSemantic } from './VertexAttributeSemantic'
import { DynamicAttributeStorage } from './geometry/DynamicAttributeStorage'

/** [沿用] 索引仍为不可变快照；动态更新本批只覆盖 vertex attributes。 */
export type IndexData = Uint8Array | Uint16Array | Uint32Array
/** [修改 P1-topology] 在既有图元中加入 points，不能只修改 GL 映射而遗漏 CPU 验证。 */
export type PrimitiveTopology = 'points' | 'triangles' | 'lines' | 'line-strip' | 'triangle-strip'
/** [新增 P1-range] 非索引时单位为顶点，索引时单位为索引元素，永远不是字节。 */
export interface GeometryDrawRange {
  readonly first: number
  readonly count: number
}
/** 一个属性的一段连续修改；firstVertex 按顶点计，不按 float 分量计。 */
export interface GeometryAttributePatch {
  readonly firstVertex: number
  readonly data: VertexAttributeData
}
/** 一次原子发布：位置、颜色以及有效绘制范围要么全部生效，要么全部不变。 */
export interface GeometryPublication {
  readonly attributes?: Readonly<Record<string, GeometryAttributePatch>>
  readonly drawRange?: GeometryDrawRange
}
/** 只描述需要同步的 CPU 区段；没有 WebGLBuffer、VAO 或 gl enum。 */
export interface GeometryUploadRange {
  readonly name: string
  readonly firstVertex: number
  readonly vertexCount: number
}
/** 某一个消费者相对于自己已同步版本的同步计划。 */
export interface GeometryUploadPlan {
  readonly revision: number
  readonly ranges: readonly GeometryUploadRange[]
}
/** [修改 P1-options] 原有静态构造调用无须改写。 */
export interface GeometryOptions {
  readonly attributes: Readonly<Record<string, VertexAttribute>>
  readonly indices?: IndexData
  readonly topology?: PrimitiveTopology
  readonly dynamicAttributes?: readonly string[]
  readonly drawRange?: GeometryDrawRange
}

function copyIndexData(indices: IndexData): IndexData {
  if (indices instanceof Uint8Array) return new Uint8Array(indices)
  if (indices instanceof Uint16Array) return new Uint16Array(indices)
  if (indices instanceof Uint32Array) return new Uint32Array(indices)

  throw new InvalidGeometryError('indices use an unsupported TypedArray type')
}

/**
 * 验证 topology 能否用指定 drawCount 形成至少一个完整 primitive。
 *
 * @param topology - Geometry 声明的图元组织方式。
 * @param drawCount - indexed 时为 index count，否则为 position vertex count。
 *
 * @throws {@link InvalidGeometryError}
 * drawCount 不满足 topology 的最小数量或独立分组要求时抛出。
 * @throws `ExhaustiveMatchError`
 * 运行时输入绕过 PrimitiveTopology 联合类型并进入 default 分支时，由
 * {@link assertNever} 抛出。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][geometry-topology-exhaustiveness]
 *
 * triangles 和 lines 的每个 primitive 使用互不共享的固定分组；strip topology
 * 则在第一个 primitive 之后复用先前顶点，因此只要求最小数量。
 *
 * 每个合法 case 使用 break 离开 switch；default 必须保留在 switch 内部并调用
 * assertNever。这样既不会在 switch 后制造 TypeScript TS7027 不可达代码，又能让
 * 新增 PrimitiveTopology 成员但遗漏对应 case 时产生编译错误。
 */
function assertValidDrawCount(
  topology: PrimitiveTopology,
  drawCount: number,
  allowEmpty = false
): void {
  switch (topology) {
    // [新增 P1-topology] points 是通用图元；empty 动态范围表示当前没有可见元素。
    case 'points': {
      if (drawCount < 1 && !allowEmpty)
        throw new InvalidGeometryError('points require at least one vertex')
      break
    }
    case 'triangles': {
      if (!(allowEmpty && drawCount === 0) && (drawCount < 3 || drawCount % 3 !== 0)) {
        throw new InvalidGeometryError(
          `triangles require at least 3 draw elements and a count divisible by 3; received ${drawCount}`,
          {
            topology,
            drawCount
          }
        )
      }
      break
    }

    case 'lines': {
      if (!(allowEmpty && drawCount === 0) && (drawCount < 2 || drawCount % 2 !== 0)) {
        throw new InvalidGeometryError(
          `lines require at least 2 draw elements and a count divisible by 2; received ${drawCount}`,
          {
            topology,
            drawCount
          }
        )
      }
      break
    }

    case 'line-strip': {
      if (drawCount < 2 && !(allowEmpty && drawCount === 0)) {
        throw new InvalidGeometryError(
          `line-strip requires at least 2 draw elements; received ${drawCount}`,
          {
            topology,
            drawCount
          }
        )
      }
      break
    }

    case 'triangle-strip': {
      if (drawCount < 3 && !(allowEmpty && drawCount === 0)) {
        throw new InvalidGeometryError(
          `triangle-strip requires at least 3 draw elements; received ${drawCount}`,
          {
            topology,
            drawCount
          }
        )
      }
      break
    }

    default: {
      assertNever(topology, `[Geometry] unsupported primitive topology: ${String(topology)}`)
    }
  }
}

/**
 * [修改 P1-geometry] 通用 CPU 几何：静态属性保持不变，显式声明的动态属性可原子发布。
 * [DESIGN-WEIGHT:3][geometry-publication-boundary]
 *
 * 它只认识属性、布局、容量、索引和绘制范围，不认识粒子 ID、寿命、速度或压力。
 * CPU FLIP、飞溅系统、动态折线都可以把计算结果交给同一 publish 接口。
 * Mesh / Material / ResourceManager 继续使用 Geometry 这一个缓存身份。
 */
export class Geometry extends Resource {
  protected readonly resourceType = 'Geometry'
  /** 静态值直接借用不可变对象；动态值由 Geometry 独占其可写存储。 */
  private readonly attributesValue = new Map<string, VertexAttribute | DynamicAttributeStorage>()
  private indicesValue: IndexData | null
  private readonly vertexCountValue: number
  private readonly topologyValue: PrimitiveTopology
  private readonly dynamicNames: readonly string[]
  private rangeValue: GeometryDrawRange
  private revisionValue = 0
  private lastRanges: readonly GeometryUploadRange[] = Object.freeze([])
  private readers = 0

  constructor(options: GeometryOptions) {
    super()
    const { attributes, indices, topology = 'triangles', dynamicAttributes = [] } = options
    const entries = new Map(Object.entries(attributes))
    const position = entries.get(VertexAttributeSemantic.Position)
    if (!(position instanceof VertexAttribute))
      throw new InvalidGeometryError('a position attribute is required')
    const capacity = position.count
    if (capacity === 0)
      throw new InvalidGeometryError('the position attribute must contain at least one vertex')
    for (const [name, attribute] of entries) {
      if (!(attribute instanceof VertexAttribute) || attribute.count !== capacity) {
        throw new InvalidGeometryError(`attribute ${name} must contain ${capacity} vertices`)
      }
    }
    if (!Array.isArray(dynamicAttributes)) {
      throw new InvalidGeometryError('dynamicAttributes must be an array')
    }
    // 运行时数组检查不等于验证了每个元素是 string；用 unknown 逐项收窄。
    const candidates: readonly unknown[] = dynamicAttributes
    const names: string[] = []
    for (const name of candidates) {
      if (typeof name !== 'string' || !entries.has(name) || names.includes(name)) {
        throw new InvalidGeometryError('dynamicAttributes must name distinct existing attributes')
      }
      names.push(name)
    }
    this.dynamicNames = Object.freeze(names)
    for (const [name, attribute] of entries) {
      this.attributesValue.set(
        name,
        this.dynamicNames.includes(name) ? new DynamicAttributeStorage(attribute) : attribute
      )
    }
    this.indicesValue = indices === undefined ? null : copyIndexData(indices)
    if (this.indicesValue !== null) {
      for (const index of this.indicesValue) {
        if (index >= capacity)
          throw new InvalidGeometryError(`index ${index} is outside vertex count ${capacity}`)
      }
    }
    this.vertexCountValue = capacity
    this.topologyValue = topology
    this.rangeValue = this.validateRange(
      options.drawRange ?? { first: 0, count: this.indicesValue?.length ?? capacity }
    )
  }

  /**
   * [新增 P1-publish] 验证 → 复制全部补丁 → 提交 → 推进版本。
   * [DESIGN-WEIGHT:3][geometry-atomic-publish]
   *
   * 例：B 位于顶点 1，发布 firstVertex=1 的三个 float，只标脏 B 的 12 字节。
   * 删除 A 后由粒子系统决定打包或调整范围；Geometry 不替它管理稳定身份。
   * 所有普通验证错误都在提交之前发生。输入在返回后可立即复用。
   */
  publish(publication: GeometryPublication): void {
    this.assertUsable()
    if (this.dynamicNames.length === 0)
      throw new InvalidGeometryError('static geometry cannot publish')
    if (this.readers !== 0)
      throw new InvalidGeometryError('cannot publish during a render read scope')
    if (publication === null || typeof publication !== 'object' || Array.isArray(publication)) {
      throw new InvalidGeometryError('publication must be an object')
    }
    const range =
      publication.drawRange === undefined
        ? this.rangeValue
        : this.validateRange(publication.drawRange)
    const patches = publication.attributes ?? {}
    if (publication.attributes === null || typeof patches !== 'object' || Array.isArray(patches)) {
      throw new InvalidGeometryError('attribute patches must be an object')
    }
    const prepared: {
      name: string
      storage: DynamicAttributeStorage
      first: number
      data: VertexAttributeData
    }[] = []
    for (const [name, patch] of Object.entries(patches)) {
      const storage = this.attributesValue.get(name)
      if (!(storage instanceof DynamicAttributeStorage))
        throw new InvalidGeometryError(`attribute ${name} is not dynamic`)
      if (patch === null || typeof patch !== 'object')
        throw new InvalidGeometryError(`invalid patch ${name}`)
      const data = storage.prepare(patch.firstVertex, patch.data)
      if (data.length > 0) prepared.push({ name, storage, first: patch.firstVertex, data })
    }
    if (
      prepared.length === 0 &&
      range.first === this.rangeValue.first &&
      range.count === this.rangeValue.count
    )
      return
    if (this.revisionValue === Number.MAX_SAFE_INTEGER)
      throw new InvalidGeometryError('geometry revision exhausted')
    // 先建立元数据，之后不再进行可失败的用户输入验证或分配补丁。
    const ranges = Object.freeze(
      prepared.map((p) =>
        Object.freeze({
          name: p.name,
          firstVertex: p.first,
          vertexCount: p.data.length / p.storage.itemSize
        })
      )
    )
    for (const p of prepared) p.storage.commit(p.first, p.data)
    this.rangeValue = range
    this.lastRanges = ranges
    this.revisionValue += 1
  }

  /**
   * [新增 P1-consumer-version] 每个 context 独立报告自己已上传的版本。
   * [DESIGN-WEIGHT:3][geometry-missed-publication]
   * 只保存最后一次补丁，避免无限历史。漏过两次发布就全量同步动态容量；
   * 不采用全局 clearDirty，否则第一个 Manager 会吞掉第二个 Manager 的更新。
   */
  getUploadPlan(uploadedRevision: number | null): GeometryUploadPlan {
    this.assertUsable()
    if (
      uploadedRevision !== null &&
      (!Number.isSafeInteger(uploadedRevision) ||
        uploadedRevision < 0 ||
        uploadedRevision > this.revisionValue)
    ) {
      throw new InvalidGeometryError('invalid uploaded revision')
    }
    const ranges =
      uploadedRevision === this.revisionValue
        ? Object.freeze([])
        : uploadedRevision !== null && uploadedRevision === this.revisionValue - 1
          ? this.lastRanges
          : Object.freeze(
              this.dynamicNames.map((name) =>
                Object.freeze({ name, firstVertex: 0, vertexCount: this.vertexCountValue })
              )
            )
    return Object.freeze({ revision: this.revisionValue, ranges })
  }

  /** 只复制指定区间；避免为了更新 B 先复制整个百万粒子数组。 */
  copyAttributeRange(name: string, first: number, count: number): VertexAttributeData {
    this.assertUsable()
    const attribute = this.attributesValue.get(name)
    if (
      attribute === undefined ||
      !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(count) ||
      first < 0 ||
      count < 0 ||
      first > this.vertexCountValue ||
      count > this.vertexCountValue - first
    ) {
      throw new InvalidGeometryError('invalid attribute copy range')
    }
    return attribute instanceof DynamicAttributeStorage
      ? attribute.copyRange(first, count)
      : attribute.copyData().slice(first * attribute.itemSize, (first + count) * attribute.itemSize)
  }

  /** 冻结一帧的 CPU 几何版本；返回的释放函数幂等，多个读取者分别持有自己的锁。 */
  acquireReadLock(): () => void {
    this.assertUsable()
    this.readers += 1
    let released = false
    return () => {
      if (!released) {
        released = true
        this.readers -= 1
      }
    }
  }

  /** 静态属性仍返回原不可变对象；动态属性返回调用时的不可变快照。 */
  getAttribute(name: string): VertexAttribute | undefined {
    this.assertUsable()
    const value = this.attributesValue.get(name)
    return value instanceof DynamicAttributeStorage ? value.snapshot() : value
  }
  /** 返回独立名称数组，不泄露内部 Map。 */
  getAttributeNames(): readonly string[] {
    this.assertUsable()
    return [...this.attributesValue.keys()]
  }
  /** Manager 用来选择上传策略；DYNAMIC_DRAW 只是后端的性能提示。 */
  isAttributeDynamic(name: string): boolean {
    this.assertUsable()
    return this.dynamicNames.includes(name)
  }
  /** [沿用] 索引数据始终复制。 */
  copyIndices(): IndexData | null {
    this.assertUsable()
    return this.indicesValue === null ? null : copyIndexData(this.indicesValue)
  }
  /** 固定容量，不是当帧活跃数。 */
  get vertexCount(): number {
    this.assertUsable()
    return this.vertexCountValue
  }
  /** 当前提交的可绘制元素数；0 表示不画。 */
  get drawCount(): number {
    this.assertUsable()
    return this.rangeValue.count
  }
  /** 当前提交范围起点；Backend 再把索引元素偏移换成字节。 */
  get drawFirst(): number {
    this.assertUsable()
    return this.rangeValue.first
  }
  /** 每次有效发布递增一次；不用于时间或粒子身份。 */
  get revision(): number {
    this.assertUsable()
    return this.revisionValue
  }
  /** [沿用] 索引、拓扑在构造之后固定。 */
  get indexed(): boolean {
    this.assertUsable()
    return this.indicesValue !== null
  }
  get topology(): PrimitiveTopology {
    this.assertUsable()
    return this.topologyValue
  }

  /** 先验证容量，再验证组成图元的数量；静态默认仍拒绝空 draw。 */
  private validateRange(range: GeometryDrawRange): GeometryDrawRange {
    const limit = this.indicesValue?.length ?? this.vertexCountValue
    if (
      range === null ||
      typeof range !== 'object' ||
      !Number.isSafeInteger(range.first) ||
      !Number.isSafeInteger(range.count) ||
      range.first < 0 ||
      range.count < 0 ||
      range.first > limit ||
      range.count > limit - range.first
    ) {
      throw new InvalidGeometryError('draw range exceeds geometry capacity')
    }
    assertValidDrawCount(this.topologyValue, range.count, this.dynamicNames.length > 0)
    return Object.freeze({ first: range.first, count: range.count })
  }

  /** [沿用] Resource 先通知 Manager，再断开 CPU 存储；不在此调用 GL。 */
  protected disposeCPUData(): void {
    this.attributesValue.clear()
    this.indicesValue = null
    this.lastRanges = Object.freeze([])
  }
}
