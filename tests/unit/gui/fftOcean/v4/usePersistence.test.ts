import { describe, expect, it, vi } from 'vitest'

import { usePersistence } from '@/gui/fftOcean/v4/hooks/usePersistence'
import { DEFAULT_FFT_OCEAN_CONFIG } from '@/scenes/water/fftOcean/_config/fftOceanSceneConfig-MultiLayers'

describe('usePersistence', () => {
  it('snapshot 读取新 layers 结构且不再依赖旧 oceanParamsCascade', () => {
    const persistence = usePersistence(DEFAULT_FFT_OCEAN_CONFIG, 'unused-in-snapshot-test')

    const snapshot = persistence.snapshot()

    expect(snapshot.layers).toHaveLength(4)
    expect(snapshot.layers.map((layer) => layer.grid.size)).toStrictEqual([256, 64, 16, 4])
    expect(snapshot.layers[0]).not.toBe(DEFAULT_FFT_OCEAN_CONFIG.layers[0])
    expect('oceanParamsCascade' in snapshot).toBe(false)
  })
})

it('cancels a delayed save when the GUI is disposed', () => {
  vi.useFakeTimers()
  const setItem = vi.fn()
  vi.stubGlobal('localStorage', { setItem })
  try {
    const persistence = usePersistence(DEFAULT_FFT_OCEAN_CONFIG, 'closed-ocean')
    persistence.markDirty()
    persistence.dispose()
    vi.runAllTimers()
    persistence.markDirty()
    vi.runAllTimers()
    expect(setItem).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

it('cancels a delayed save when storage is cleared and allows subsequent edits', () => {
  vi.useFakeTimers()
  const setItem = vi.fn()
  const removeItem = vi.fn()
  vi.stubGlobal('localStorage', { setItem, removeItem })
  try {
    const persistence = usePersistence(DEFAULT_FFT_OCEAN_CONFIG, 'cleared-ocean')
    persistence.markDirty()
    persistence.clear()
    vi.runAllTimers()

    expect(removeItem).toHaveBeenCalledExactlyOnceWith('cleared-ocean')
    expect(setItem).not.toHaveBeenCalled()

    persistence.markDirty()
    vi.runAllTimers()
    expect(setItem).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
