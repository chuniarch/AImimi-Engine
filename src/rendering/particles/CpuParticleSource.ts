import { Resource } from '@/rendering/core/Resource'
import { InvalidParticleError } from '@/rendering/core/errors/InvalidParticleError'
import { assertNonArrayObject, requireFiniteNumber } from '@/rendering/core/validation'
import type { CpuParticlePublication, CpuParticleSnapshot } from './types'

/** 复制固定容量存储，只验证活跃槽；空槽允许保留旧值/NaN，消费方不能读取空槽。 */
function copyArray(
  value: unknown,
  length: number,
  field: string,
  valid: (n: number) => boolean,
  slots: readonly number[],
  itemSize: number
): Float32Array {
  if (!(value instanceof Float32Array) || value.length !== length)
    throw new InvalidParticleError(field, `must be Float32Array(${length})`)
  const copy = new Float32Array(value)
  for (const slot of slots)
    for (let component = 0; component < itemSize; component++) {
      const n = copy[slot * itemSize + component]!
      if (!Number.isFinite(n) || !valid(n))
        throw new InvalidParticleError(field, 'active slot contains an invalid component')
    }
  return copy
}

/**
 * [新增 P2-source] CPU 状态发布入口，同时适配人工数据、轨迹、可选粒子池与外部求解器。
 * [DESIGN-WEIGHT:3][particle-publication-owner]
 *
 * 本资源拥有一份已验证的 CPU 快照，不拥有生产者、不计算运动、不调用 WebGL。
 * 所有数组先复制/验证，最后一次替换 snapshot，失败不留下半帧。
 * copySnapshot 是 CPU→CPU，正常流程没有 GPU 读回。Worker 必须先完成消息/共享内存同步。
 * 首版全状态发布成本 O(capacity)；后续可以加有界补丁，但不能取消事务和借用期约定。
 */
export class CpuParticleSource extends Resource {
  protected readonly resourceType = 'CpuParticleSource'
  public readonly capacity: number
  public readonly space: 'local' | 'world'
  private snapshotValue: CpuParticleSnapshot | null

  constructor(capacity: number, space: 'local' | 'world' = 'local') {
    super()
    if (!Number.isSafeInteger(capacity) || capacity <= 0 || capacity > 0x3fffffff)
      throw new InvalidParticleError('capacity', 'must be a positive bounded safe integer')
    if (space !== 'local' && space !== 'world')
      throw new InvalidParticleError('space', 'must be local or world')
    this.capacity = capacity
    this.space = space
    this.snapshotValue = {
      revision: 0,
      timeSeconds: 0,
      slots: Object.freeze([]),
      positions: new Float32Array(capacity * 3),
      colors: new Float32Array(capacity * 4).fill(1),
      radii: new Float32Array(capacity).fill(0.05)
    }
  }

  /** 发布序号只表示 CPU 提交次数；同一时间也可以提交多个修订。 */
  get revision(): number {
    this.assertUsable()
    return this.snapshotValue!.revision
  }

  /** 完整状态原子发布；不把数组 length 或粒子 ID 当作活跃数量。 */
  publish(input: CpuParticlePublication): void {
    this.assertUsable()
    assertNonArrayObject(input, () => new InvalidParticleError('publication', 'must be an object'))
    const timeSeconds = requireFiniteNumber(
      input.timeSeconds,
      () => new InvalidParticleError('timeSeconds', 'must be finite')
    )
    const active = input.active
    assertNonArrayObject(
      active,
      () => new InvalidParticleError('active', 'must be an addressing object')
    )
    let slots: number[]
    switch (active.kind) {
      case 'range': {
        const { first, count } = active
        if (
          !Number.isSafeInteger(first) ||
          !Number.isSafeInteger(count) ||
          first < 0 ||
          count < 0 ||
          first > this.capacity ||
          count > this.capacity - first
        )
          throw new InvalidParticleError('active.range', 'outside capacity')
        slots = Array.from({ length: count }, (_, index) => first + index)
        break
      }
      case 'slots': {
        if (!Array.isArray(active.slots) && !(active.slots instanceof Uint32Array))
          throw new InvalidParticleError('active.slots', 'must be an array of slots')
        // Array.isArray 会引入 any[]；先按 unknown 读元素，再逐个验证，避免伪造类型安全。
        slots = Array.from<unknown>(active.slots).map((slot) => {
          if (
            typeof slot !== 'number' ||
            !Number.isSafeInteger(slot) ||
            slot < 0 ||
            slot >= this.capacity
          )
            throw new InvalidParticleError('active.slots', 'slot is outside capacity')
          return slot
        })
        if (new Set(slots).size !== slots.length)
          throw new InvalidParticleError('active.slots', 'must be unique slots inside capacity')
        break
      }
      default:
        throw new InvalidParticleError('active.kind', 'unsupported addressing')
    }
    const positions = copyArray(
      input.positions,
      this.capacity * 3,
      'positions',
      () => true,
      slots,
      3
    )
    const colors =
      input.colors === undefined
        ? new Float32Array(this.capacity * 4).fill(1)
        : copyArray(input.colors, this.capacity * 4, 'colors', (n) => n >= 0 && n <= 1, slots, 4)
    const radii =
      input.radii === undefined
        ? new Float32Array(this.capacity).fill(0.05)
        : copyArray(input.radii, this.capacity, 'radii', (n) => n > 0, slots, 1)
    let ids: readonly number[] | undefined
    if (input.ids !== undefined) {
      if (!Array.isArray(input.ids) || input.ids.length !== this.capacity)
        throw new InvalidParticleError('ids', 'must have capacity entries')
      ids = Object.freeze(
        Array.from<unknown>(input.ids).map((id) => {
          if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0)
            throw new InvalidParticleError('ids', 'must contain nonnegative safe integers')
          return id
        })
      )
      const activeIds = slots.map((slot) => ids![slot]!)
      if (new Set(activeIds).size !== activeIds.length)
        throw new InvalidParticleError(
          'ids',
          'active identities must be unique nonnegative safe integers'
        )
    }
    const revision = this.revision
    if (revision === Number.MAX_SAFE_INTEGER)
      throw new InvalidParticleError('revision', 'exhausted safe integers')
    this.snapshotValue = {
      revision: revision + 1,
      timeSeconds,
      positions,
      colors,
      radii,
      slots: Object.freeze(slots),
      ids
    }
  }

  /** 数组复制而不是只加 readonly：JS 调用者也不能偷偷改变已发布数据。 */
  copySnapshot(): CpuParticleSnapshot {
    this.assertUsable()
    const value = this.snapshotValue!
    return Object.freeze({
      ...value,
      positions: new Float32Array(value.positions),
      colors: new Float32Array(value.colors),
      radii: new Float32Array(value.radii)
    })
  }

  protected disposeCPUData(): void {
    this.snapshotValue = null
  }
}
