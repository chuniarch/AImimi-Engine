/**
 * [新增 F2] 一次从 ParticlePool 读出的、可修改数值的运动状态工作副本。
 * [DESIGN-WEIGHT:3][particle-batch-row-versus-slot]
 *
 * @remarks
 * row 是本批次紧凑排列中的行号，不是池内 slot，也不是 drawIndex。
 * ids[row] 沿用池的粒子 ID；每行位置/速度分别位于 row*3 开始的三个元素。
 * 外壳和 ids 在运行时冻结；两个 Float32Array 的元素刻意允许写候选结果。
 * 调用方不得重新排列行。位置与速度必须保持同一行对应同一颗粒子。
 * 只有原池 readKinematics 发出的同一个对象才能提交；展开复制不保留提交资格。
 * 首版限单 JS 线程同步使用。它不是 SharedArrayBuffer 协议，也不是 Worker 消息协议。
 */
export interface ParticleKinematicsBatch {
  /** 读取时的池运动状态版本；不是 CpuParticleSource 的显示发布版本。 */
  readonly revision: number
  /** 本批活跃粒子数量；两个工作数组的长度均为 count*3。 */
  readonly count: number
  /** 每行原有粒子身份；只读并冻结，没有发射第二套粒子。 */
  readonly ids: readonly number[]
  /** 独立的紧凑位置工作数组；坐标空间与 pool.source.space 一致。 */
  readonly positions: Float32Array
  /** 独立的紧凑速度工作数组；与位置同空间，本 FLIP 场景使用 m/s。 */
  readonly velocities: Float32Array
}
