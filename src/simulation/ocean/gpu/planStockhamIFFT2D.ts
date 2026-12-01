type Slot = 'input' | 'ping' | 'pong' | 'output'

export interface StockhamIFFTStage {
  readonly direction: 'horizontal' | 'vertical'
  readonly subtransformSize: number
  readonly read: Exclude<Slot, 'output'>
  readonly write: Exclude<Slot, 'input'>
}

/**
 * 为方形网格生成不可变的两轴 IFFT 调度。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][fft-stockham-stage-plan]
 * 垂直轴接着读水平轴的最后一次输出。每步使用独立的读写槽位。
 * 用整除验证网格大小，避免 JavaScript 位运算截断大整数。
 */
export function planStockhamIFFT2D(size: number): readonly StockhamIFFTStage[] {
  if (!Number.isSafeInteger(size) || size < 2) {
    throw new RangeError('size must be a power of two greater than one')
  }
  let remainder = size
  while (remainder % 2 === 0) remainder /= 2
  if (remainder !== 1) throw new RangeError('size must be a power of two greater than one')

  const stages: StockhamIFFTStage[] = []
  let read: StockhamIFFTStage['read'] = 'input'
  for (const direction of ['horizontal', 'vertical'] as const) {
    for (let subtransformSize = 2; subtransformSize <= size; subtransformSize *= 2) {
      const write: StockhamIFFTStage['write'] =
        direction === 'vertical' && subtransformSize === size
          ? 'output'
          : read === 'ping'
            ? 'pong'
            : 'ping'
      stages.push(Object.freeze({ direction, subtransformSize, read, write }))
      if (write !== 'output') read = write
    }
  }
  return Object.freeze(stages)
}
