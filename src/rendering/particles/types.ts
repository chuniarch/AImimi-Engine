/** [新增 P2-source] CPU 来源的一次完整发布。GPU 纹理来源在 P3 独立实现，不伪造 CPU 位置。 */
export interface CpuParticlePublication {
  /** 固定容量 × 3，槽位顺序的 xyz；一世界单位为一米。仅活跃槽需有效，返回后可复用原数组。 */
  readonly positions: Float32Array
  /** 活跃槽位可以稀疏；count 不能替代 slots。 */
  readonly active:
    | { readonly kind: 'range'; readonly first: number; readonly count: number }
    | { readonly kind: 'slots'; readonly slots: readonly number[] | Uint32Array }
  /** 生产者时间，秒。允许回放；不是 renderer 的帧数，也不是 GPU 完成栅栏。 */
  readonly timeSeconds: number
  /** capacity × 4 的线性 RGB 和 alpha，均在 [0,1]；省略为白色/不透明。 */
  readonly colors?: Float32Array
  /** capacity 个世界空间米制半径；省略为 0.05m。诊断点不使用物理半径。 */
  readonly radii?: Float32Array
  /** 可选，当前来源内唯一的安全整数身份；不上传 shader，外部求解器可以不提供。 */
  readonly ids?: readonly number[]
}

/** 消费者拥有的 CPU 副本；修改这里的 TypedArray 不会影响来源。 */
export interface CpuParticleSnapshot {
  readonly revision: number
  readonly timeSeconds: number
  readonly slots: readonly number[]
  readonly positions: Float32Array
  readonly colors: Float32Array
  readonly radii: Float32Array
  readonly ids?: readonly number[]
}

/** 显示策略与运动算法独立：点为固定像素，billboard 为世界空间半径。 */
export type ParticleDisplayOptions =
  | { readonly kind: 'points'; readonly pointSizePixels?: number }
  | { readonly kind: 'billboard' }
