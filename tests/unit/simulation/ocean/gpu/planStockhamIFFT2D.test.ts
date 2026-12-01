import { describe, expect, it } from 'vitest'
import { planStockhamIFFT2D } from '@/simulation/ocean/gpu/planStockhamIFFT2D'

/**
 * @remarks
 * [DESIGN-WEIGHT:3][fft-stockham-stage-plan]
 * 列出小网格的完整已知顺序，防止测试用同一段循环重新生成“期望计划”。
 * 这里只验证调度，不声称蝶形 shader 或 GPU 结果正确。
 */
describe('planStockhamIFFT2D', () => {
  it('N=2 只有水平和垂直各一步', () => {
    expect(planStockhamIFFT2D(2)).toEqual([
      { direction: 'horizontal', subtransformSize: 2, read: 'input', write: 'ping' },
      { direction: 'vertical', subtransformSize: 2, read: 'ping', write: 'output' }
    ])
  })

  it('N=4 跨轴继续 ping/pong，不重新读 input', () => {
    expect(planStockhamIFFT2D(4)).toEqual([
      { direction: 'horizontal', subtransformSize: 2, read: 'input', write: 'ping' },
      { direction: 'horizontal', subtransformSize: 4, read: 'ping', write: 'pong' },
      { direction: 'vertical', subtransformSize: 2, read: 'pong', write: 'ping' },
      { direction: 'vertical', subtransformSize: 4, read: 'ping', write: 'output' }
    ])
  })

  it('N=8 的奇数轴阶段数也正确衔接', () => {
    expect(planStockhamIFFT2D(8)).toEqual([
      { direction: 'horizontal', subtransformSize: 2, read: 'input', write: 'ping' },
      { direction: 'horizontal', subtransformSize: 4, read: 'ping', write: 'pong' },
      { direction: 'horizontal', subtransformSize: 8, read: 'pong', write: 'ping' },
      { direction: 'vertical', subtransformSize: 2, read: 'ping', write: 'pong' },
      { direction: 'vertical', subtransformSize: 4, read: 'pong', write: 'ping' },
      { direction: 'vertical', subtransformSize: 8, read: 'ping', write: 'output' }
    ])
  })

  it.each([
    0,
    1,
    -2,
    3,
    6,
    2.5,
    NaN,
    Infinity,
    2 ** 53,
    2 ** 52 - 1,
    2 ** 52 + 1,
    Number.MAX_SAFE_INTEGER,
    '4'
  ])('拒绝非法 N=%s', (size) => {
    expect(() => planStockhamIFFT2D(size as number)).toThrow(RangeError)
  })

  it('不使用 32 位位运算截断网格尺寸，也不按 N² 分配内存', () => {
    const stages = planStockhamIFFT2D(2 ** 52)
    expect(stages).toHaveLength(104)
    expect(stages.at(-1)?.subtransformSize).toBe(2 ** 52)
    expect(stages.at(-1)?.write).toBe('output')
  })

  /**
   * 实际场景的 N=512 必须包含两个方向各九步。
   * 显式列出尺寸，防止实现只对小测试网格正确，或在 N 之前提前结束循环。
   */
  it('N=512 每个方向依次使用 2 到 512，最后一步才写 output', () => {
    const stages = planStockhamIFFT2D(512)
    const sizes = [2, 4, 8, 16, 32, 64, 128, 256, 512]

    expect(stages).toHaveLength(18)
    expect(stages.slice(0, 9).every((stage) => stage.direction === 'horizontal')).toBe(true)
    expect(stages.slice(9).every((stage) => stage.direction === 'vertical')).toBe(true)
    expect(stages.slice(0, 9).map((stage) => stage.subtransformSize)).toEqual(sizes)
    expect(stages.slice(9).map((stage) => stage.subtransformSize)).toEqual(sizes)
    expect(stages.at(-1)).toEqual({
      direction: 'vertical',
      subtransformSize: 512,
      read: 'ping',
      write: 'output'
    })
  })

  it.each([2, 4, 8, 16, 512])('N=%s 中前一步输出就是后一步输入，且无同槽反馈', (size) => {
    const stages = planStockhamIFFT2D(size)
    expect(stages.filter((stage) => stage.write === 'output')).toHaveLength(1)
    for (let i = 0; i < stages.length; i++) {
      const stage = stages[i]!
      expect(stage.read).not.toBe(stage.write)
      if (i > 0) expect(stage.read).toBe(stages[i - 1]!.write)
    }
  })

  it('数组及每个步骤都是运行时冻结快照', () => {
    const stages = planStockhamIFFT2D(4)
    expect(Object.isFrozen(stages)).toBe(true)
    expect(stages.every(Object.isFrozen)).toBe(true)
    expect(Reflect.set(stages[0]!, 'write', 'input')).toBe(false)
    expect(planStockhamIFFT2D(4)[0]?.write).toBe('ping')
  })
})
