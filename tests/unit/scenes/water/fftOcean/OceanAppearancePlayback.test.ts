import { describe, expect, it } from 'vitest'

import { OceanAppearancePlayback } from '@/scenes/water/fftOcean/OceanAppearancePlayback'

describe('Ocean appearance reproducible playback', () => {
  /** 真实播放按 delta 推进；不依赖 Engine 已经运行了多久。 */
  it('实时播放使用自己的时间，不修改调用方的时钟', () => {
    const playback = new OceanAppearancePlayback()
    expect(playback.advance(0.25)).toEqual([{ time: 0.25, delta: 0.25, frame: 1 }])
    expect(playback.advance(0.1)[0]!.time).toBeCloseTo(0.35)
  })

  /**
   * 固定画面包含固定的泡沫历史，而不只是固定最后一个时间值。
   * 每次重放从 t=3 到 t=5，以 1/60s 步长运行 121 帧，然后停止重复计算。
   * GPU reset 应只消费一次，不能在每个渲染帧都清掉历史。
   */
  it('分批重放固定历史，然后冻结波形及泡沫', () => {
    const playback = new OceanAppearancePlayback()
    playback.freezeAt(5)
    expect(playback.consumeReset()).toBe(true)
    expect(playback.consumeReset()).toBe(false)
    const steps = []
    while (playback.state !== 'frozen') steps.push(...playback.advance(0.37))
    expect(steps).toHaveLength(121)
    expect(steps[0]).toEqual({ time: 3, delta: 1 / 60, frame: 0 })
    expect(steps[120]).toEqual({ time: 5, delta: 1 / 60, frame: 120 })
    expect(steps[60]!.time).toBe(4)
    expect(playback.time).toBe(5)
    expect(playback.advance(10)).toEqual([])
  })

  /** 同一场景内保留同一组 H0；再次重放时 GPU 应得到完全相同的时间和历史序列。 */
  it('墙钟耗时与画面切换不改变固定重放序列', () => {
    const collect = (playback: OceanAppearancePlayback, delta: number) => {
      const result = []
      playback.freezeAt(7)
      while (playback.state !== 'frozen') result.push(...playback.advance(delta))
      return result
    }
    const playback = new OceanAppearancePlayback()
    expect(collect(playback, 0.001)).toEqual(collect(playback, 2))
  })

  /** 恢复后从 5s 继续，而不是跳回应用墙钟时间；不会重放或丢弃既有泡沫历史。 */
  it('恢复播放从固定画面连续推进', () => {
    const playback = new OceanAppearancePlayback()
    playback.freezeAt(5)
    playback.consumeReset()
    while (playback.state !== 'frozen') playback.advance(1)
    playback.resume()
    expect(playback.consumeReset()).toBe(false)
    expect(playback.advance(0.25)).toEqual([{ time: 5.25, delta: 0.25, frame: 121 }])
  })

  /** 无效控制输入不得部分改写时间和播放状态。 */
  it.each([NaN, Infinity, -1, 1.99])('拒绝不能容纳两秒历史的固定时间 %s', (time) => {
    const playback = new OceanAppearancePlayback()
    playback.advance(0.5)
    expect(() => playback.freezeAt(time)).toThrow(RangeError)
    expect(playback.state).toBe('live')
    expect(playback.time).toBe(0.5)
  })

  it.each([NaN, Infinity, -0.1])('拒绝非法 delta %s', (delta) => {
    const playback = new OceanAppearancePlayback()
    expect(() => playback.advance(delta)).toThrow(RangeError)
    expect(playback.time).toBe(0)
  })
})
