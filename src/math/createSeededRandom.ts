const UINT32_RANGE = 2 ** 32

/**
 * 创建独立的可复现随机序列，每次返回 [0, 1) 中的一个值。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][fft-seeded-random-stream]
 * 每次先推进 32 位状态，再混合输出。混合后的值不写回状态。
 */
export function createSeededRandom(seed: number): () => number {
  if (!Number.isInteger(seed) || seed < 0 || seed >= UINT32_RANGE) {
    throw new RangeError('seed must be an integer in [0, 4294967295]')
  }

  let state = seed
  return () => {
    state = (state + 0x9e3779b9) >>> 0
    let word = Math.imul(state ^ (state >>> 16), 0x21f0aaad)
    word = Math.imul(word ^ (word >>> 15), 0x735a2d97)
    return ((word ^ (word >>> 15)) >>> 0) / UINT32_RANGE
  }
}
