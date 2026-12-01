import { mat4 } from 'gl-matrix'
import { Resource } from '@/rendering/core/Resource'
import { InvalidParticleError } from '@/rendering/core/errors/InvalidParticleError'
import { assertNonArrayObject } from '@/rendering/core/validation'
import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttributeSemantic } from '@/rendering/resources/VertexAttributeSemantic'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import type { Material } from '@/rendering/resources/Material'
import type { ShaderModule } from '@/rendering/resources/ShaderModule'
import type { ViewState } from '@/rendering/frame/ViewState'
import type { RenderItem } from '@/rendering/frame/RenderItem'
import { copyMat4Snapshot } from '@/rendering/frame/copyMat4Snapshot'
import type { Mat4Tuple } from '@/rendering/core/math/tuples'
import { CpuParticleSource } from './CpuParticleSource'
import type { CpuParticleSnapshot, ParticleDisplayOptions } from './types'
import { createDebugPointMaterial } from './createDebugPointMaterial'
import { createBillboardParticleMaterial } from './createBillboardParticleMaterial'

const IDENTITY = copyMat4Snapshot(mat4.create(), 'particle.identity')
const CORNERS = [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]

/** 帧提取使用的 CPU 结果，sortDepth 是观察空间 z；越负越远。 */
export interface PreparedParticleDraw {
  readonly item: RenderItem
  readonly sortDepth: number
}

/**
 * [新增 P2-display-owner] 一个节点独占的派生绘制资源；借用来源，拥有 geometry/material/shader。
 * [DESIGN-WEIGHT:3][particle-display-derived-storage]
 *
 * sources 可共享，派生 geometry 不共享：不同相机/节点可能要求不同透明排序。
 * prepare 在 Renderer 获取 Geometry 锁之前执行，不推进仿真。
 * Scene.retain(node.resources) 管理本束资源；不要再单独 retain 它的子资源。
 * 每颗 billboard 展开六个顶点，成本高于实例化，但不依赖 WebGL1 instancing 扩展。
 * 后续实例化可以替换此派生布局，而不改变来源、ID、半径和物理算法。
 */
export class ParticleRenderResources extends Resource {
  protected readonly resourceType = 'ParticleRenderResources'
  public readonly geometry: Geometry
  public readonly material: Material
  private readonly shader: ShaderModule
  private readonly source: CpuParticleSource
  private readonly billboard: boolean
  private readonly verticesPerParticle: number
  private snapshotValue: CpuParticleSnapshot | null = null
  private preparedRevision = -1
  private preparedMatrix: readonly number[] = []
  private sortDepth = 0
  /** 与 Geometry 内部当前数据同步的影子值；仅用来决定补丁，不代表 GPU 已上传成功。 */
  private readonly packed = new Map<string, { size: number; data: Float32Array }>()

  constructor(source: CpuParticleSource, options: ParticleDisplayOptions) {
    super()
    if (!(source instanceof CpuParticleSource))
      throw new InvalidParticleError('source', 'requires a CpuParticleSource')
    source.assertUsable()
    assertNonArrayObject(options, () => new InvalidParticleError('display', 'must be an object'))
    if (options.kind !== 'points' && options.kind !== 'billboard')
      throw new InvalidParticleError('display.kind', 'unsupported display')
    this.source = source
    this.billboard = options.kind === 'billboard'
    this.verticesPerParticle = this.billboard ? 6 : 1
    const count = source.capacity * this.verticesPerParticle
    const attrs: Record<string, VertexAttribute> = {}
    for (const [name, size] of [
      [VertexAttributeSemantic.Position, 3],
      [VertexAttributeSemantic.Color, 4],
      ...(this.billboard ? [['radius', 1] as const] : [])
    ] as const) {
      const data = new Float32Array(count * size)
      this.packed.set(name, { size, data })
      attrs[name] = new VertexAttribute({ data, itemSize: size })
    }
    if (this.billboard) {
      const corners = new Float32Array(count * 2)
      for (let i = 0; i < source.capacity; i++) corners.set(CORNERS, i * 12)
      attrs.corner = new VertexAttribute({ data: corners, itemSize: 2 })
    }
    this.geometry = new Geometry({
      attributes: attrs,
      topology: this.billboard ? 'triangles' : 'points',
      dynamicAttributes: [...this.packed.keys()],
      drawRange: { first: 0, count: 0 }
    })
    try {
      const pair =
        options.kind === 'points'
          ? createDebugPointMaterial(options.pointSizePixels)
          : createBillboardParticleMaterial()
      this.material = pair.material
      this.shader = pair.shaderModule
    } catch (error) {
      this.geometry.dispose()
      throw error
    }
  }

  /**
   * 根据最新发布状态及本次相机准备派生几何；重复 render 不等于重复 simulation.step。
   * [DESIGN-WEIGHT:3][particle-sort-before-frame-lock]
   *
   * source 为 world 时使用单位 model，避免重复平移；local 中心应用 node worldMatrix。
   * radius 始终在 view space 以世界米偏移，节点 scale 不放大 radius。
   * camera 约定为刚体观察变换；缩放相机不属于物理米制相机的使用方式。
   */
  prepare(view: ViewState, nodeWorld: Mat4Tuple): PreparedParticleDraw {
    this.assertUsable()
    this.source.assertUsable()
    this.geometry.assertUsable()
    this.material.assertUsable()
    // [新增 P2-world-units] 世界米制半径要求刚体相机；缩放相机会改变观察空间单位。
    if (this.billboard) {
      const v = view.viewMatrix
      const axes = [
        [v[0], v[1], v[2]],
        [v[4], v[5], v[6]],
        [v[8], v[9], v[10]]
      ]
      for (let a = 0; a < 3; a++)
        for (let b = a; b < 3; b++) {
          const dot = axes[a]!.reduce((sum, n, i) => sum + n * axes[b]![i]!, 0)
          if (!Number.isFinite(dot) || Math.abs(dot - (a === b ? 1 : 0)) > 1e-4)
            throw new InvalidParticleError(
              'camera.viewMatrix',
              'billboard metre radii require a rigid camera'
            )
        }
    }
    const model =
      this.source.space === 'world' ? IDENTITY : copyMat4Snapshot(nodeWorld, 'particle.worldMatrix')
    if (this.snapshotValue?.revision !== this.source.revision)
      this.snapshotValue = this.source.copySnapshot()
    const snapshot = this.snapshotValue
    const matrix = new Float32Array(16)
    mat4.multiply(matrix, view.viewMatrix, model)
    for (const n of matrix)
      if (!Number.isFinite(n))
        throw new InvalidParticleError('modelView', 'must remain finite Float32')
    const changedView =
      this.billboard && matrix.some((n, i) => !Object.is(n, this.preparedMatrix[i]))
    if (snapshot.revision !== this.preparedRevision || changedView) this.pack(snapshot, matrix)
    return {
      item: {
        castShadow: false,
        geometry: this.geometry,
        material: this.material,
        worldMatrix: model
      },
      sortDepth: this.sortDepth
    }
  }

  /** 先求排序、准备所有补丁，再一次 Geometry.publish；失败时保留原来的成功派生记录。 */
  private pack(snapshot: CpuParticleSnapshot, matrix: Float32Array): void {
    const order = snapshot.slots.map((slot, index) => {
      const p = slot * 3
      const z =
        matrix[2]! * snapshot.positions[p]! +
        matrix[6]! * snapshot.positions[p + 1]! +
        matrix[10]! * snapshot.positions[p + 2]! +
        matrix[14]!
      if (!Number.isFinite(z)) throw new InvalidParticleError('viewDepth', 'must be finite')
      return { slot, index, z }
    })
    // 显式 index 决胜，使同深度的原活跃顺序稳定，不把排序位置误认为 ID。
    if (this.billboard) order.sort((a, b) => a.z - b.z || a.index - b.index)
    const count = order.length * this.verticesPerParticle
    const next = new Map<string, Float32Array>()
    for (const [name, { size }] of this.packed) next.set(name, new Float32Array(count * size))
    for (let i = 0; i < order.length; i++) {
      const slot = order[i]!.slot
      for (let corner = 0; corner < this.verticesPerParticle; corner++) {
        const vertex = i * this.verticesPerParticle + corner
        next
          .get(VertexAttributeSemantic.Position)!
          .set(snapshot.positions.subarray(slot * 3, slot * 3 + 3), vertex * 3)
        next
          .get(VertexAttributeSemantic.Color)!
          .set(snapshot.colors.subarray(slot * 4, slot * 4 + 4), vertex * 4)
        if (this.billboard) next.get('radius')![vertex] = snapshot.radii[slot]!
      }
    }
    const attributes: Record<string, { firstVertex: number; data: Float32Array }> = {}
    for (const [name, data] of next) {
      const previous = this.packed.get(name)!
      let first = count,
        last = -1
      for (let i = 0; i < data.length; i++)
        if (!Object.is(data[i], previous.data[i])) {
          const vertex = Math.floor(i / previous.size)
          first = Math.min(first, vertex)
          last = vertex
        }
      if (last >= first)
        attributes[name] = {
          firstVertex: first,
          data: data.subarray(first * previous.size, (last + 1) * previous.size)
        }
    }
    this.geometry.publish({ attributes, drawRange: { first: 0, count } })
    // 不清空尾部：Geometry 没有发布尾部清零，影子值必须与真实 CPU 存储一致。
    for (const [name, data] of next) this.packed.get(name)!.data.set(data)
    this.preparedRevision = snapshot.revision
    this.preparedMatrix = Array.from(matrix)
    this.sortDepth = order.length === 0 ? 0 : order.reduce((sum, p) => sum + p.z / order.length, 0)
  }

  /** Resource 会重试 CPU 清理；成功子资源的 dispose 幂等，失败子资源仍留在本束中。 */
  protected disposeCPUData(): void {
    const errors: unknown[] = []
    for (const resource of [this.geometry, this.material, this.shader]) {
      try {
        resource.dispose()
        if (resource.cleanupState !== 'complete')
          throw new InvalidParticleError('cleanup', 'child is not complete')
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length)
      throw new AggregateError(errors, 'Particle render resources cleanup incomplete')
    this.snapshotValue = null
    this.packed.clear()
    this.preparedMatrix = []
  }
}
