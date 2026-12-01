import { Resource } from '@/rendering/core/Resource'
import { InvalidParticleError } from '@/rendering/core/errors/InvalidParticleError'
import { assertNonArrayObject } from '@/rendering/core/validation'
import { CpuParticleSource } from './CpuParticleSource'
import type { Vec3Tuple } from '@/rendering/core/math/tuples'
import type { ParticleKinematicsBatch } from './ParticleKinematicsBatch'

/** [修改 F1] 创建粒子的 CPU 状态；初速度可选，旧显示调用者无需补传。 */
export interface ParticleSpawnOptions {
  readonly position: Vec3Tuple
  /**
   * [新增 F1] 初速度 [vx, vy, vz]，省略时为零。
   * 与 position 使用同一个坐标系；本 FLIP 示例以米、秒为单位。
   * 这只是状态输入，不会触发积分、P2G 或任何 draw。
   */
  readonly velocity?: Vec3Tuple
  readonly color?: readonly [number, number, number, number]
  readonly radius?: number
}

/** 读取一个粒子时返回独立数值，不暴露可写槽位数组。 */
export interface ParticleRecord {
  readonly id: number
  readonly slot: number
  readonly position: Vec3Tuple
  /** [新增 F1] 当前速度的独立只读快照，后续修改池不会改变本记录。 */
  readonly velocity: Vec3Tuple
  readonly color: readonly [number, number, number, number]
  readonly radius: number
}

/** Float32 转换前后都验证，避免合法 number 在 GPU 存储中溢出。 */
function vector(value: unknown, size: number, field: string, color = false): number[] {
  if (!Array.isArray(value) || value.length !== size)
    throw new InvalidParticleError(field, `requires ${size} components`)
  return Array.from(value, (component) => {
    if (
      typeof component !== 'number' ||
      !Number.isFinite(Math.fround(component)) ||
      (color && (component < 0 || component > 1))
    )
      throw new InvalidParticleError(field, 'invalid component')
    return Math.fround(component)
  })
}

/** [新增 F2] 私有提交凭证：读取版本，以及每一行对应的真实槽位。 */
interface KinematicsBatchOrigin {
  readonly revision: number
  readonly slots: readonly number[]
}

/**
 * [新增 F2] 在改动池之前复制并验证一个完整结果数组。
 *
 * 复制保证提交后的池不与调用者的工作数组共享存储；已经是 Float32，
 * 这里只检查转换后的有限值，不再做重复的 Math.fround。
 * 数组被转移后长度可能变成 0，应按不完整结果拒绝。
 */
function copyFiniteKinematics(value: unknown, expectedLength: number, field: string): Float32Array {
  if (!(value instanceof Float32Array) || value.length !== expectedLength) {
    throw new InvalidParticleError(field, `requires Float32Array(${expectedLength})`)
  }
  const copy = new Float32Array(value)
  for (let index = 0; index < copy.length; index++) {
    if (!Number.isFinite(copy[index]!)) {
      throw new InvalidParticleError(field, `non-finite component at ${index}`)
    }
  }
  return copy
}

/**
 * [沿用 P2 / 修改 F1] 通用 CPU 粒子状态池：统一分配 ID、槽位并保存位置/速度。
 * 求解器可以组合本池，不需再分配另一套粒子身份；已有独立存储的来源仍可绕开它。
 * [DESIGN-WEIGHT:3][particle-id-slot-publication]
 *
 * ID 在本池内从 1 递增，死亡后不复用；跨池需要带池身份，不是全局序列化键。
 * release 不销毁 GPU 资源，spawn 不立即发布，publish 才将完整状态交给显示方。
 * source 由池独占拥有；Scene retain(pool)，不要另行 retain(pool.source)。
 * [修改 F2] 本项目新求解器组合使用此池；已有独立存储的外部求解器仍可直接用 CpuParticleSource。
 */
export class ParticlePool extends Resource {
  protected readonly resourceType = 'ParticlePool'
  public readonly source: CpuParticleSource
  /**
   * [新增 F2] 使旧批次失效的状态版本；成功写入（即使同值）或改变活跃集合时递增。
   * read/publish/失败输入/不存在 ID 的 release 不递增；空批成功提交仍递增一次。
   */
  private kinematicsRevisionValue = 0
  /**
   * [新增 F2] 记录本池签发的批次对象。WeakMap 不因登记而强行保留已被调用方丢弃的批次。
   * 私有 slots 不暴露给调用方；另一个池即使版本与 ID 数字相同，也不能提交到这里。
   */
  private kinematicsBatches = new WeakMap<ParticleKinematicsBatch, KinematicsBatchOrigin>()
  private nextId = 1
  private readonly slots = new Map<number, number>()
  private readonly free: number[]
  private positions: Float32Array
  /**
   * [新增 F1] 与 positions 共用 slot；每槽 3 个 Float32，依次存 vx/vy/vz。
   * [DESIGN-WEIGHT:3][particle-shared-slot-velocity]
   * 增加的是属性存储，没有第二份 IDs、free 或活跃集合。
   */
  private velocities: Float32Array
  private colors: Float32Array
  private radii: Float32Array
  private readonly ids: number[]

  constructor(capacity: number, space: 'local' | 'world' = 'local') {
    super()
    this.source = new CpuParticleSource(capacity, space)
    this.free = Array.from({ length: capacity }, (_, i) => capacity - 1 - i)
    this.positions = new Float32Array(capacity * 3)
    // [新增 F1] 分配容量，不增加活跃粒子；两槽共 6 个 Float32（24 字节）。
    this.velocities = new Float32Array(capacity * 3)
    this.colors = new Float32Array(capacity * 4).fill(1)
    this.radii = new Float32Array(capacity).fill(0.05)
    this.ids = Array<number>(capacity).fill(0)
  }

  get count(): number {
    this.assertUsable()
    return this.slots.size
  }

  /** [新增 F2] 当前运动状态版本，与 source.revision 各自管理不同的状态。 */
  get kinematicsRevision(): number {
    this.assertUsable()
    return this.kinematicsRevisionValue
  }

  /** 校验成功才消费一个空槽/ID；容量满时显式拒绝，不覆盖旧粒子。 */
  spawn(options: ParticleSpawnOptions): number {
    this.assertUsable()
    assertNonArrayObject(options, () => new InvalidParticleError('spawn', 'must be an object'))
    const position = vector(options.position, 3, 'position')
    // [新增 F1] 仅省略时默认静止；null/NaN/溢出等输入必须在消费槽位前拒绝。
    const { velocity: initialVelocity = [0, 0, 0] } = options
    const velocity = vector(initialVelocity, 3, 'velocity')
    let colorInput = options.color
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- JS 的 null 必须报错，不能作为默认白色。
    if (colorInput === undefined) colorInput = [1, 1, 1, 1]
    const color = vector(colorInput, 4, 'color', true)
    let radius = options.radius
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- 仅 undefined 默认；null 要被下面的类型校验拒绝。
    if (radius === undefined) radius = 0.05
    if (
      typeof radius !== 'number' ||
      !Number.isFinite(Math.fround(radius)) ||
      Math.fround(radius) <= 0
    )
      throw new InvalidParticleError('radius', 'must be positive finite Float32')
    if (this.free.length === 0) throw new InvalidParticleError('capacity', 'pool is full')
    if (this.nextId >= Number.MAX_SAFE_INTEGER)
      throw new InvalidParticleError('id', 'exhausted safe integers')
    // [新增 F2] 成功创建会改变批次成员；先确保版本可推进，再改动池。
    const nextRevision = this.nextKinematicsRevision()
    const slot = this.free.pop()!,
      id = this.nextId++
    this.positions.set(position, slot * 3)
    // [新增 F1] 新粒子和复用槽位都完整写入速度，避免 C 继承已死亡 A 的速度。
    this.velocities.set(velocity, slot * 3)
    this.colors.set(color, slot * 4)
    this.radii[slot] = radius
    this.ids[slot] = id
    this.slots.set(id, slot)
    this.kinematicsRevisionValue = nextRevision // [新增 F2] 旧批次失效。
    return id
  }

  /** 运动算法在调用方运行；本方法只改一个仍存活粒子的坐标。 */
  setPosition(id: number, position: Vec3Tuple): void {
    this.assertUsable()
    const slot = this.requireSlot(id),
      next = vector(position, 3, 'position')
    const nextRevision = this.nextKinematicsRevision() // [新增 F2]
    this.positions.set(next, slot * 3)
    this.kinematicsRevisionValue = nextRevision // [新增 F2]
  }

  /**
   * [新增 F1] 修改一个仍存活粒子的速度，不修改位置，也不立即发布显示快照。
   *
   * @param id 本池分配的粒子身份，不是可被复用的 slot。
   * @param velocity 同一坐标系中的 [vx, vy, vz]；本 FLIP 场景单位为 m/s。
   * @throws InvalidParticleError ID 已失效或速度不能表示为有限 Float32 时抛出。
   * @throws ResourceDisposedError 池已经释放时抛出。
   * @remarks
   * 先查身份，再完整验证三个分量，最后一次写入，避免非法分量造成部分修改。
   * 这是单个向量的输入校验保证，不是整个 FLIP 子步的事务或回滚实现。
   */
  setVelocity(id: number, velocity: Vec3Tuple): void {
    this.assertUsable()
    const slot = this.requireSlot(id)
    const next = vector(velocity, 3, 'velocity')
    const nextRevision = this.nextKinematicsRevision() // [新增 F2]
    this.velocities.set(next, slot * 3)
    this.kinematicsRevisionValue = nextRevision // [新增 F2]
  }

  /** 结束生命周期；重复 release 返回 false，旧 ID 再也不能修改复用该槽的新粒子。 */
  release(id: number): boolean {
    this.assertUsable()
    const slot = this.slots.get(id)
    if (slot === undefined) return false
    const nextRevision = this.nextKinematicsRevision() // [新增 F2] 实际回收才递增。
    this.slots.delete(id)
    this.free.push(slot)
    this.kinematicsRevisionValue = nextRevision
    return true
  }

  /** 返回指定生命周期的独立只读记录；slot 只用于诊断，不是下一次修改的权限凭证。 */
  read(id: number): ParticleRecord {
    this.assertUsable()
    const slot = this.requireSlot(id),
      p = slot * 3,
      c = slot * 4
    return Object.freeze({
      id,
      slot,
      position: Object.freeze([
        this.positions[p]!,
        this.positions[p + 1]!,
        this.positions[p + 2]!
      ] as const),
      // [新增 F1] 复制并冻结三个分量；不把内部可写存储交给调用方。
      velocity: Object.freeze([
        this.velocities[p]!,
        this.velocities[p + 1]!,
        this.velocities[p + 2]!
      ] as const),
      color: Object.freeze([
        this.colors[c]!,
        this.colors[c + 1]!,
        this.colors[c + 2]!,
        this.colors[c + 3]!
      ] as const),
      radius: this.radii[slot]!
    })
  }

  /**
   * [新增 F2] 一次复制当前活跃粒子的位置与速度，供求解器计算候选结果。
   * [DESIGN-WEIGHT:3][particle-batch-independent-workspace]
   *
   * @returns 外壳/ID 冻结、数值数组可写的独立批次。行顺序按当前 Map 的插入顺序。
   * @throws ResourceDisposedError 池已经释放时拒绝读取。
   * @remarks
   * 不调用逐粒子 read，不创建它的 ParticleRecord 和冻结向量快照；仍有 O(N) 遍历、复制和分配。
   * batch row 与 pool slot 分开：删除 A 后 B 可以是 row=0、slot=1。
   * 求解器修改工作数组不会提前改变池或上一次显示快照。
   */
  readKinematics(): ParticleKinematicsBatch {
    this.assertUsable()
    const count = this.slots.size
    const positions = new Float32Array(count * 3)
    const velocities = new Float32Array(count * 3)
    const ids: number[] = []
    const slots: number[] = []
    let row = 0

    for (const [id, slot] of this.slots) {
      const sourceOffset = slot * 3
      const targetOffset = row * 3
      for (let component = 0; component < 3; component++) {
        positions[targetOffset + component] = this.positions[sourceOffset + component]!
        velocities[targetOffset + component] = this.velocities[sourceOffset + component]!
      }
      ids.push(id)
      slots.push(slot)
      row++
    }

    const revision = this.kinematicsRevisionValue
    const batch: ParticleKinematicsBatch = Object.freeze({
      revision,
      count,
      ids: Object.freeze(ids),
      positions,
      velocities
    })
    this.kinematicsBatches.set(batch, { revision, slots })
    return batch
  }

  /**
   * [新增 F2] 验证整个批次后，一起写回所有活跃粒子的位置与速度。
   * [DESIGN-WEIGHT:3][particle-batch-validate-before-commit]
   *
   * @param batch 必须是本池 readKinematics 发出的、未过期且未成功提交过的原对象。
   * @throws InvalidParticleError 来自别的池、外壳被复制、版本过期或结果含非法数值时拒绝。
   * @throws ResourceDisposedError 池已释放时拒绝提交。
   * @remarks
   * 所有可报告的输入验证都在写回之前完成，失败时保留池的位置/速度与版本。
   * 数值错误修正后可重试同一批次；过期结果必须丢弃，重新读取并重新计算。
   * 提交后调用方继续改工作数组不会影响池。每次成功提交递增一次版本，并消费本批次。
   * 不自动 publish，不承诺回滚求解器的网格、时间或随机源；这是单线程同步 CPU 协议。
   */
  commitKinematics(batch: ParticleKinematicsBatch): void {
    this.assertUsable()
    const origin = this.requireCurrentKinematicsBatch(batch)
    const length = origin.slots.length * 3
    const positions = copyFiniteKinematics(batch.positions, length, 'batch.positions')
    const velocities = copyFiniteKinematics(batch.velocities, length, 'batch.velocities')
    const nextRevision = this.nextKinematicsRevision()

    // [新增 F2] 到这里全部验证完成；以下只访问私有普通存储，不调用用户回调。
    for (let row = 0; row < origin.slots.length; row++) {
      const sourceOffset = row * 3
      const targetOffset = origin.slots[row]! * 3
      for (let component = 0; component < 3; component++) {
        this.positions[targetOffset + component] = positions[sourceOffset + component]!
        this.velocities[targetOffset + component] = velocities[sourceOffset + component]!
      }
    }
    this.kinematicsRevisionValue = nextRevision
    this.kinematicsBatches.delete(batch)
  }

  /** [新增 F2] 来源校验靠对象身份，过期校验靠版本，二者不能相互替代。 */
  private requireCurrentKinematicsBatch(batch: ParticleKinematicsBatch): KinematicsBatchOrigin {
    const origin = this.kinematicsBatches.get(batch)
    if (origin === undefined) {
      throw new InvalidParticleError('batch', 'must be an unconsumed batch issued by this pool')
    }
    if (origin.revision !== this.kinematicsRevisionValue) {
      throw new InvalidParticleError('batch.revision', 'pool changed; read and compute again')
    }
    return origin
  }

  /** [新增 F2] 在任何状态写入之前拒绝安全整数版本耗尽。 */
  private nextKinematicsRevision(): number {
    if (this.kinematicsRevisionValue >= Number.MAX_SAFE_INTEGER) {
      throw new InvalidParticleError('kinematicsRevision', 'exhausted safe integers')
    }
    return this.kinematicsRevisionValue + 1
  }

  /**
   * [沿用 P2] 显式提交当前显示状态；多个 camera/Pass 读取同一 publication。
   * [F1 设计说明] 当前点/billboard 显示不读取速度，所以不扩展 publication；
   * 仿真读取池内的速度，未来需要运动模糊等效果时再显式增加显示协议。
   */
  publish(timeSeconds: number): void {
    this.assertUsable()
    this.source.publish({
      positions: this.positions,
      colors: this.colors,
      radii: this.radii,
      ids: this.ids,
      active: { kind: 'slots', slots: [...this.slots.values()] },
      timeSeconds
    })
  }

  private requireSlot(id: number): number {
    const slot = this.slots.get(id)
    if (slot === undefined)
      throw new InvalidParticleError('id', 'particle is not alive in this pool')
    return slot
  }

  /** 子资源清理失败仍保留引用；Resource 下一次 dispose 会继续重试。 */
  protected disposeCPUData(): void {
    this.source.dispose()
    if (this.source.cleanupState !== 'complete')
      throw new InvalidParticleError('cleanup', 'source cleanup is still pending')
    this.kinematicsBatches = new WeakMap() // [新增 F2] 放开所有未提交批次的私有元数据。
    this.slots.clear()
    this.free.length = 0
    this.ids.length = 0
    this.positions = new Float32Array(0)
    // [新增 F1] 同一生命周期结束时，放开速度存储的引用。
    this.velocities = new Float32Array(0)
    this.colors = new Float32Array(0)
    this.radii = new Float32Array(0)
  }
}
