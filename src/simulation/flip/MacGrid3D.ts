import { InvalidMacGridError } from './errors/InvalidMacGridError'

/** 同一仿真坐标系中的物理位置，单位 m；不是整数数组地址。 */
export type GridPoint3D = readonly [x: number, y: number, z: number]
/** 离散格子/采样点坐标；实际合法范围由对应的 index 方法验证。 */
export type GridIndex3D = readonly [i: number, j: number, k: number]

/** 固定的、轴对齐、均匀立方格配置。旋转由外层坐标转换处理。 */
export interface MacGrid3DOptions {
  /** x/y/z 方向的格子数，不是面数或粒子容量；均须为正安全整数。 */
  readonly nx: number
  readonly ny: number
  readonly nz: number
  /** 每条格边长度 h，单位 m；本版三个方向使用同一个 h。 */
  readonly cellSize: number
  /** 域的最小角坐标，默认 [0,0,0]；输入将被复制并冻结。 */
  readonly origin?: GridPoint3D
  /** 仅三份面速度数组的字节预算，默认 64 MiB；不代表完整求解器预算。 */
  readonly maxVelocityBytes?: number
}

/** 拒绝非整数、非正数及超出 Number 精确整数范围的长度。 */
function requirePositiveInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new InvalidMacGridError(field, 'must be a positive safe integer')
  }
  return value
}

/** 坐标和格长不接受字符串、NaN 或 Infinity。 */
function requireFinite(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new InvalidMacGridError(field, 'must be a finite number')
  }
  return value
}

/** 验证一个数组的完整三维地址；禁止越界折叠到下一行。 */
function requireIndex(value: number, size: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value >= size) {
    throw new InvalidMacGridError(field, `must be an integer in [0, ${size})`)
  }
}

/**
 * 三维 MAC 面速度存储与坐标/地址转换，供 CPU FLIP 求解器拥有。
 * [DESIGN-WEIGHT:3][mac-staggered-layout]
 *
 * @remarks
 * u/v/w 分别为 +x/+y/+z 方向的速度标量，单位 m/s；三个采样位置不同。
 * 包含外边界面，不包含 ghost 层。所有数组采用 x 最快的布局。
 * 格心只提供地址与位置；压力、分类、权重和有效面标记由后续步骤加入。
 * 新数组初始为 0 只是内存初始化，不能把未采样空气面当成已知零速度。
 *
 * 本对象是 solver 的可写工作区，不是发布快照，不继承渲染 Resource。
 * readonly 固定 TypeScript 属性引用，不冻结 TypedArray 元素；没有线程安全保证。
 * Float64 保留 CPU 网格计算精度，池仍为 Float32；并不表示 GPU 必须用双精度。
 * 销毁 solver 时释放其引用，由 JS 回收；若其他对象仍持有数组，内存不会立即回收。
 */
export class MacGrid3D {
  /** 固定的三个格子数；改变分辨率应建立新网格并重新初始化场。 */
  public readonly nx: number
  public readonly ny: number
  public readonly nz: number
  /** h，单位 m。 */
  public readonly cellSize: number
  /** 复制并冻结的最小角位置。 */
  public readonly origin: GridPoint3D
  /** 格心采样总数；本课未分配 pressure 数组。 */
  public readonly cellCount: number
  /** 三份当前速度数组的实际总字节数，不含对象与后续临时区。 */
  public readonly velocityByteLength: number
  /** x 面速度，尺寸 (nx+1) × ny × nz。 */
  public readonly u: Float64Array
  /** y 面速度，尺寸 nx × (ny+1) × nz。 */
  public readonly v: Float64Array
  /** z 面速度，尺寸 nx × ny × (nz+1)。 */
  public readonly w: Float64Array
  private readonly maxCorner: GridPoint3D

  /**
   * 分配前完成尺寸、内存预算和基本可表示性检查。
   * @throws InvalidMacGridError 配置或预算无效；宿主内存分配仍可能失败。
   * @remarks 预算是应用限制，不是保证操作系统一定有相应可用内存。
   */
  constructor(options: MacGrid3DOptions) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new InvalidMacGridError('options', 'must be an object')
    }
    this.nx = requirePositiveInteger(options.nx, 'nx')
    this.ny = requirePositiveInteger(options.ny, 'ny')
    this.nz = requirePositiveInteger(options.nz, 'nz')
    // 必须还容得下边界面的 +1，不能只验证格子数本身。
    for (const size of [this.nx, this.ny, this.nz]) {
      requirePositiveInteger(size + 1, 'face dimension')
    }
    this.cellSize = requireFinite(options.cellSize, 'cellSize')
    if (this.cellSize <= 0 || !Number.isFinite(1 / this.cellSize)) {
      throw new InvalidMacGridError('cellSize', 'must be positive with a finite reciprocal')
    }
    const { origin = [0, 0, 0] } = options
    if (!Array.isArray(origin) || origin.length !== 3) {
      throw new InvalidMacGridError('origin', 'must contain exactly three coordinates')
    }
    this.origin = Object.freeze([
      requireFinite(origin[0], 'origin.x'),
      requireFinite(origin[1], 'origin.y'),
      requireFinite(origin[2], 'origin.z')
    ])
    const h = this.cellSize
    this.maxCorner = Object.freeze([
      this.origin[0] + this.nx * h,
      this.origin[1] + this.ny * h,
      this.origin[2] + this.nz * h
    ])
    // 大原点 + 太小的 h 可能舍入成同一个数；不能建立没有可区分格心的域。
    for (let axis = 0; axis < 3; axis++) {
      const start = this.origin[axis]!
      const end = this.maxCorner[axis]!
      if (!Number.isFinite(end) || end <= start || start + h / 2 <= start || end - h / 2 >= end) {
        throw new InvalidMacGridError(
          'domain',
          'extent and half-cell offsets must remain representable'
        )
      }
    }
    this.cellCount = requirePositiveInteger(this.nx * this.ny * this.nz, 'cellCount')
    const uCount = requirePositiveInteger((this.nx + 1) * this.ny * this.nz, 'uCount')
    const vCount = requirePositiveInteger(this.nx * (this.ny + 1) * this.nz, 'vCount')
    const wCount = requirePositiveInteger(this.nx * this.ny * (this.nz + 1), 'wCount')
    this.velocityByteLength = requirePositiveInteger(
      (uCount + vCount + wCount) * Float64Array.BYTES_PER_ELEMENT,
      'velocityByteLength'
    )
    const { maxVelocityBytes = 64 * 1024 * 1024 } = options
    const budget = requirePositiveInteger(maxVelocityBytes, 'maxVelocityBytes')
    if (this.velocityByteLength > budget) {
      throw new InvalidMacGridError(
        'maxVelocityBytes',
        `requires ${this.velocityByteLength} bytes; budget is ${budget}`
      )
    }
    this.u = new Float64Array(uCount)
    this.v = new Float64Array(vCount)
    this.w = new Float64Array(wCount)
  }

  /** 格心地址：i<nx、j<ny、k<nz；只返回元素下标，不分配格心对象。 */
  cellIndex(i: number, j: number, k: number): number {
    return this.index(i, j, k, this.nx, this.ny, this.nz, 'cell')
  }

  /** u 面地址：允许 i=nx，左右外边界面均有存储。 */
  uIndex(i: number, j: number, k: number): number {
    return this.index(i, j, k, this.nx + 1, this.ny, this.nz, 'u')
  }

  /** v 面地址：允许 j=ny。 */
  vIndex(i: number, j: number, k: number): number {
    return this.index(i, j, k, this.nx, this.ny + 1, this.nz, 'v')
  }

  /** w 面地址：允许 k=nz。 */
  wIndex(i: number, j: number, k: number): number {
    return this.index(i, j, k, this.nx, this.ny, this.nz + 1, 'w')
  }

  /** 格心位置：三个方向都偏移半格；返回独立 tuple。 */
  cellCenter(i: number, j: number, k: number): GridPoint3D {
    this.cellIndex(i, j, k)
    return this.point(i + 0.5, j + 0.5, k + 0.5)
  }

  /** u 面中心：x 落在格边，y/z 各偏移半格。 */
  uFaceCenter(i: number, j: number, k: number): GridPoint3D {
    this.uIndex(i, j, k)
    return this.point(i, j + 0.5, k + 0.5)
  }

  /** v 面中心：y 落在格边，x/z 各偏移半格。 */
  vFaceCenter(i: number, j: number, k: number): GridPoint3D {
    this.vIndex(i, j, k)
    return this.point(i + 0.5, j, k + 0.5)
  }

  /** w 面中心：z 落在格边，x/y 各偏移半格。 */
  wFaceCenter(i: number, j: number, k: number): GridPoint3D {
    this.wIndex(i, j, k)
    return this.point(i + 0.5, j + 0.5, k)
  }

  /**
   * 将物理位置定位到格子，不改粒子、速度或网格。
   * [DESIGN-WEIGHT:3][mac-half-open-domain]
   * @returns 域内的 [i,j,k]，或域外 null；最小边界包含，最大边界排除。
   * @throws InvalidMacGridError 坐标非有限。有限域外点不是格式错误。
   * @remarks
   * 不 clamp，不决定碰撞处理。内部格边归较大索引一侧。
   * 极靠近边界仍受浮点舍入影响；这里不暗加 epsilon 改变分类规则。
   */
  findCell(x: number, y: number, z: number): GridIndex3D | null {
    requireFinite(x, 'position.x')
    requireFinite(y, 'position.y')
    requireFinite(z, 'position.z')
    if (
      x < this.origin[0] ||
      x >= this.maxCorner[0] ||
      y < this.origin[1] ||
      y >= this.maxCorner[1] ||
      z < this.origin[2] ||
      z >= this.maxCorner[2]
    )
      return null
    const i = Math.floor((x - this.origin[0]) / this.cellSize)
    const j = Math.floor((y - this.origin[1]) / this.cellSize)
    const k = Math.floor((z - this.origin[2]) / this.cellSize)
    if (i < 0 || i >= this.nx || j < 0 || j >= this.ny || k < 0 || k >= this.nz) return null
    return [i, j, k]
  }

  /** 统一地址公式。size 参数描述当前数组，不一定等于格子数。 */
  private index(
    i: number,
    j: number,
    k: number,
    sx: number,
    sy: number,
    sz: number,
    field: string
  ): number {
    requireIndex(i, sx, `${field}.i`)
    requireIndex(j, sy, `${field}.j`)
    requireIndex(k, sz, `${field}.k`)
    return i + sx * (j + sy * k)
  }

  /** 归一到格长的坐标 → 物理位置；调用者已检查对应整数地址。 */
  private point(x: number, y: number, z: number): GridPoint3D {
    return [
      this.origin[0] + x * this.cellSize,
      this.origin[1] + y * this.cellSize,
      this.origin[2] + z * this.cellSize
    ]
  }
}
