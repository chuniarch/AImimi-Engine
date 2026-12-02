import { MacGrid3D } from './MacGrid3D'
import { InvalidParticleToGridError } from './errors/InvalidParticleToGridError'

/**
 * P2G 所需的最小粒子数值视图，可直接读取 ParticlePool.readKinematics() 返回的 ParticleKinematicsBatch。
 * 不读取 ID、slot、显示颜色或发布版本；不分配第二套粒子身份。
 */
export interface P2GParticleData {
  /** 紧凑排列的粒子数，两份数组长度均须严格等于 count*3。 */
  readonly count: number
  /** 与网格 origin 同空间的 xyz，单位 m；本版借用同步、非共享 Float32 数组。 */
  readonly positions: Float32Array
  /** 与位置同空间的 vx/vy/vz，单位 m/s；所有粒子采用相同质量。 */
  readonly velocities: Float32Array
}

/**
 * 对应一类 MAC 面的本次传输诊断。
 * [DESIGN-WEIGHT:3][p2g-zero-versus-unknown]
 * @remarks
 * valid=1 表示权重和大于零，与速度是否为零无关；不是 solid/fluid/air 分类。
 * 数组由 transfer 拥有并复用。调用方只读借用，下一次成功 transfer 后内容更新；
 * 如需历史快照应自行复制。readonly 不在运行时冻结 TypedArray 元素。
 */
export interface P2GFaceData {
  readonly weightSums: Float64Array
  readonly valid: Uint8Array
}

/** 累加工作区；velocitySums 保存 Σ(空间权重×该分量速度)，不向调用者暴露。 */
interface FaceAccumulator extends P2GFaceData {
  readonly velocitySums: Float64Array
}

/** 一次分配固定容量工作区，后续 transfer 复用它。 */
function createAccumulator(length: number): FaceAccumulator {
  return {
    velocitySums: new Float64Array(length),
    weightSums: new Float64Array(length),
    valid: new Uint8Array(length)
  }
}

/** 只暴露权重与有效标志的借用引用，不暴露累加数组。 */
function publicView(work: FaceAccumulator): P2GFaceData {
  return Object.freeze({ weightSums: work.weightSums, valid: work.valid })
}

/** 每轮从零累加，避免同一粒子因多次 transfer 被重复计入上一轮。 */
function clear(work: FaceAccumulator): void {
  work.velocitySums.fill(0)
  work.weightSums.fill(0)
  work.valid.fill(0)
}

/**
 * 向某一种面阵列的至多八个邻居累加一个速度分量。
 * @param gx 已减去该分量半格偏移的 x 坐标，单位为格长；gy/gz 同理。
 * @param sx 当前面数组的 x 尺寸；sy/sz 同理，不一定等于格子数。
 * @param velocity 当前粒子的一个速度标量，不是整个 xyz 向量。
 * @remarks
 * 三轴线性权重相乘。零权重不标有效；网格外邻居被明确跳过。
 * 边缘截断不移动粒子、不 clamp 地址、不对每颗粒子的剩余权重重新归一化。
 * 这不是固体壁面边界条件，也不声称截断后的传输严格守恒。
 */
function accumulate(
  work: FaceAccumulator,
  sx: number,
  sy: number,
  sz: number,
  gx: number,
  gy: number,
  gz: number,
  velocity: number
): void {
  const i0 = Math.floor(gx),
    j0 = Math.floor(gy),
    k0 = Math.floor(gz)
  const tx = gx - i0,
    ty = gy - j0,
    tz = gz - k0
  for (let dz = 0; dz < 2; dz++) {
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const weight =
          (dx === 0 ? 1 - tx : tx) * (dy === 0 ? 1 - ty : ty) * (dz === 0 ? 1 - tz : tz)
        if (weight === 0) continue
        const i = i0 + dx,
          j = j0 + dy,
          k = k0 + dz
        if (i < 0 || i >= sx || j < 0 || j >= sy || k < 0 || k >= sz) continue
        const index = i + sx * (j + sy * k)
        work.velocitySums[index] = work.velocitySums[index]! + weight * velocity
        work.weightSums[index] = work.weightSums[index]! + weight
      }
    }
  }
}

/** 所有粒子都累加后才除以权重和；未知面写零占位并保留 valid=0。 */
function finish(work: FaceAccumulator, destination: Float64Array): void {
  for (let index = 0; index < destination.length; index++) {
    const weight = work.weightSums[index]!
    if (weight > 0) {
      destination[index] = work.velocitySums[index]! / weight
      work.valid[index] = 1
    } else {
      destination[index] = 0
      work.valid[index] = 0
    }
  }
}

/**
 * 在清空工作区前检查完整输入，返回捕获的三个字段引用。
 * 普通错误输入不会改变网格或上次元数据；没有 SharedArrayBuffer/Worker 事务语义。
 */
function requireParticles(input: P2GParticleData, grid: MacGrid3D): P2GParticleData {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidParticleToGridError('particles', 'must be an object')
  }
  const { count, positions, velocities } = input
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(count * 3)) {
    throw new InvalidParticleToGridError('count', 'must be a nonnegative safe count')
  }
  for (const [field, values] of [
    ['positions', positions],
    ['velocities', velocities]
  ] as const) {
    if (
      !(values instanceof Float32Array) ||
      values.length !== count * 3 ||
      !(values.buffer instanceof ArrayBuffer)
    ) {
      throw new InvalidParticleToGridError(field, 'requires an unshared Float32Array(count*3)')
    }
    for (let index = 0; index < values.length; index++) {
      if (!Number.isFinite(values[index]!)) {
        throw new InvalidParticleToGridError(field, `non-finite component at ${index}`)
      }
    }
  }
  for (let row = 0; row < count; row++) {
    const offset = row * 3
    if (
      grid.findCell(positions[offset]!, positions[offset + 1]!, positions[offset + 2]!) === null
    ) {
      throw new InvalidParticleToGridError('positions', `particle row ${row} is outside the grid`)
    }
  }
  return { count, positions, velocities }
}

/**
 * 等质量粒子的三维线性 P2G；组合固定 MacGrid3D，不拥有 ParticlePool。
 * [DESIGN-WEIGHT:3][p2g-transfer-boundary]
 * @remarks
 * transfer 只写 grid.u/v/w 与本对象工作区，不改变粒子、不 commit、不 publish、不 draw。
 * 网格和粒子必须在同一坐标系/单位中；类型无法自动判断 world/local 是否一致。
 * 支持域内粒子；边缘核支撑截断，域外粒子明确拒绝。无 ghost、固体或自由面条件。
 * 这是串行 CPU 基线。每轮 O(粒子数 + 面数)，没有逐粒子八邻居数组分配；
 * 输入验证复用 findCell 会产生临时 tuple，尚未做性能基准或并行归约。
 * 改变网格分辨率应新建本对象；CPU 生命周期由求解器持有/放开引用，不依赖 WebGL context。
 */
export class ParticleToGridTransfer {
  public readonly grid: MacGrid3D
  public readonly u: P2GFaceData
  public readonly v: P2GFaceData
  public readonly w: P2GFaceData
  /** 三份 sums、三份 weights、三份 valid 的字节总数，不含 grid 本身。 */
  public readonly workspaceByteLength: number
  private readonly uWork: FaceAccumulator
  private readonly vWork: FaceAccumulator
  private readonly wWork: FaceAccumulator

  /** @param maxWorkspaceBytes 本对象工作区预算，默认 64 MiB，分配前检查。 */
  constructor(grid: MacGrid3D, maxWorkspaceBytes = 64 * 1024 * 1024) {
    if (!(grid instanceof MacGrid3D)) {
      throw new InvalidParticleToGridError('grid', 'must reference a MacGrid3D')
    }
    const bytes =
      (grid.u.length + grid.v.length + grid.w.length) *
      (2 * Float64Array.BYTES_PER_ELEMENT + Uint8Array.BYTES_PER_ELEMENT)
    if (
      !Number.isSafeInteger(maxWorkspaceBytes) ||
      maxWorkspaceBytes <= 0 ||
      !Number.isSafeInteger(bytes) ||
      bytes > maxWorkspaceBytes
    ) {
      throw new InvalidParticleToGridError('maxWorkspaceBytes', `requires ${bytes} bytes`)
    }
    this.grid = grid
    this.workspaceByteLength = bytes
    this.uWork = createAccumulator(grid.u.length)
    this.vWork = createAccumulator(grid.v.length)
    this.wWork = createAccumulator(grid.w.length)
    this.u = publicView(this.uWork)
    this.v = publicView(this.vWork)
    this.w = publicView(this.wWork)
  }

  /**
   * 完整验证 → 清空本轮工作区 → 分量分别累加 → 归一化并写网格。
   * @param particles 可直接传入 pool.readKinematics() 的结果；数组只读借用。
   * @throws InvalidParticleToGridError 非法数组、非有限值或域外粒子，修改前拒绝。
   * @remarks 零粒子合法，会清空上一轮的网格占位值、权重和有效标志。
   */
  transfer(particles: P2GParticleData): void {
    const { count, positions, velocities } = requireParticles(particles, this.grid)
    const { nx, ny, nz, cellSize: h, origin } = this.grid
    clear(this.uWork)
    clear(this.vWork)
    clear(this.wWork)
    for (let row = 0; row < count; row++) {
      const offset = row * 3
      const gx = (positions[offset]! - origin[0]) / h
      const gy = (positions[offset + 1]! - origin[1]) / h
      const gz = (positions[offset + 2]! - origin[2]) / h
      accumulate(this.uWork, nx + 1, ny, nz, gx, gy - 0.5, gz - 0.5, velocities[offset]!)
      accumulate(this.vWork, nx, ny + 1, nz, gx - 0.5, gy, gz - 0.5, velocities[offset + 1]!)
      accumulate(this.wWork, nx, ny, nz + 1, gx - 0.5, gy - 0.5, gz, velocities[offset + 2]!)
    }
    finish(this.uWork, this.grid.u)
    finish(this.vWork, this.grid.v)
    finish(this.wWork, this.grid.w)
  }
}
