import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Pane } from 'tweakpane'

import { buildLayerDescriptors } from '@/gui/fftOcean/v4/descriptors'
import { useTiering } from '@/gui/fftOcean/v4/hooks/useTiering'
import type { FFTOceanGUIDeps } from '@/gui/fftOcean/types/setup-v4'
import { DEFAULT_FFT_OCEAN_CONFIG } from '@/scenes/water/fftOcean/_config/fftOceanSceneConfig-MultiLayers'
import { takeFFTOceanSnapshot } from '@/gui/fftOcean/v4/persistenceSnapshot'
import { createSecondOceanConfig } from '@/scenes/water/fftOcean/appearance/createSecondOceanConfig'
import {
  createFFTOceanScene,
  type FFTOceanScene
} from '@/scenes/water/fftOcean/createFFTOceanScene'
import { mountFFTOceanSceneGUI } from '@/scenes/water/fftOcean/mountFFTOceanSceneGUI'

/**
 * 真正挂载 Tweakpane，捕获“仅显示 GUI 就偷偷改动 FFT 输入”的问题。
 * 渲染器只作为副作用边界：本测试不绘图，也不以 mock 结果替代 GUI 的配置行为。
 */
describe('Ocean appearance GUI preserves authored inputs', () => {
  it.each([
    { layer: 0, key: 'foamBias', expected: 0.55 },
    { layer: 3, key: 'kMax', expected: 80 }
  ])('挂载和 refresh 保留第 $layer 层 $key=$expected', ({ layer, key, expected }) => {
    const config = {
      ...DEFAULT_FFT_OCEAN_CONFIG,
      materialConfig: structuredClone(DEFAULT_FFT_OCEAN_CONFIG.materialConfig),
      layers: structuredClone(DEFAULT_FFT_OCEAN_CONFIG.layers)
    }
    const rebuiltLayers: number[] = []
    const deps = {
      config,
      setMaterialParameters() {},
      computePass: { setLayerFoamParameter() {} },
      rebuildLayerSpectrum(index: number) {
        rebuiltLayers.push(index)
      }
    } as unknown as FFTOceanGUIDeps
    const container = document.createElement('div')
    document.body.appendChild(container)
    const pane = new Pane({ container })
    try {
      const descriptor = buildLayerDescriptors(layer, 'jonswap').find(
        (entry) => 'key' in entry && entry.key === key
      )!
      useTiering(deps).addControl(pane, descriptor)
      pane.refresh()

      const authored = config.layers[layer]!
      const received = key === 'kMax' ? authored.evaluation.kMax : authored.runtime.foamBias
      expect(received).toBe(expected)
      expect(rebuiltLayers).toEqual([])
    } finally {
      pane.dispose()
      container.remove()
    }
  })
})

const secondGroupKey = 'fftOcean.gui.second-group.v2.snapshot'
const legacyKey = 'fftOcean.gui.v5.snapshot'

function profileFixture() {
  const canvas = document.createElement('canvas')
  const stack = document.createElement('div')
  stack.id = 'gui-stack'
  document.body.append(canvas, stack)
  const previous = [secondGroupKey, legacyKey].map(
    (key) => [key, localStorage.getItem(key)] as const
  )
  localStorage.removeItem(secondGroupKey)
  localStorage.removeItem(legacyKey)
  onTestFinished(() => {
    canvas.remove()
    stack.remove()
    for (const [key, value] of previous) {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    }
  })

  async function open() {
    const config = createSecondOceanConfig()
    const setup = await createFFTOceanScene(new AbortController().signal, {
      appearance: 'second-group',
      config: {
        ...config,
        surfaceMeshResolution: 32,
        layers: config.layers.map((layer) => ({
          ...layer,
          grid: { ...layer.grid, fftResolution: 8 }
        }))
      },
      seed: 1234,
      loadFoam: async () => {
        const image = new Image()
        image.src =
          'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/%3E'
        await image.decode()
        return image
      }
    })
    const gui = mountFFTOceanSceneGUI(setup, canvas)
    onTestFinished(() => {
      gui.dispose()
      for (const pass of setup.passes) pass.dispose()
      setup.scene.dispose()
    })
    return { setup, gui }
  }

  function field(label: string) {
    const row = Array.from(stack.querySelectorAll('.tp-lblv')).find(
      (el) => el.querySelector('.tp-lblv_l')?.textContent === label
    )
    const input = row?.querySelector('input')
    if (!input) throw new Error(`Missing input for ${label}`)
    return input
  }

  function edit(label: string, value: string) {
    const input = field(label)
    input.value = value
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }

  function click(title: string) {
    const button = Array.from(stack.querySelectorAll('button')).find(
      (el) => el.textContent === title
    )
    if (!button) throw new Error(`Missing button ${title}`)
    button.click()
  }

  const gainFields = ['short-wave geometry strength', 'short-wave normal strength'] as const

  function expectGains(setup: FFTOceanScene, geometry: number, normal: number) {
    expect.soft(setup.config.materialConfig.shortWaveGeometryStrength).toBeCloseTo(geometry)
    expect.soft(setup.config.materialConfig.shortWaveNormalStrength).toBeCloseTo(normal)
    expect
      .soft(setup.material.getParameter('uShortWaveGeometryStrength')?.value)
      .toBeCloseTo(geometry)
    expect.soft(setup.material.getParameter('uShortWaveNormalStrength')?.value).toBeCloseTo(normal)
    expect.soft(Number(field(gainFields[0]).value)).toBeCloseTo(geometry)
    expect.soft(Number(field(gainFields[1]).value)).toBeCloseTo(normal)
  }

  return { open, field, edit, click, expectGains, gainFields }
}

describe('Second-group ocean appearance persistence', () => {
  it('restores saved edits on reopening and persists the baseline when reset after saving', async () => {
    const { open, edit, click, expectGains, gainFields } = profileFixture()
    const before = await open()
    edit(gainFields[0], '0.75')
    edit(gainFields[1], '0.3')
    edit('大中波起伏增益', '0.6')
    edit('波谷与弱波峰透亮', '0.8')
    expectGains(before.setup, 0.75, 0.3)
    expect(localStorage.getItem(secondGroupKey)).toBeNull()
    await vi.waitFor(() => expect(localStorage.getItem(secondGroupKey)).not.toBeNull(), 1500)
    const saved = localStorage.getItem(secondGroupKey)!
    expect(JSON.parse(saved).materialConfig).toMatchObject({
      shortWaveGeometryStrength: expect.closeTo(0.75),
      shortWaveNormalStrength: expect.closeTo(0.3),
      longWaveHeightStrength: expect.closeTo(0.6),
      localEmeraldStrength: expect.closeTo(0.8)
    })

    before.gui.dispose()
    const reopened = await open()
    expectGains(reopened.setup, 0.75, 0.3)
    expect(reopened.setup.material.getParameter('uLongWaveHeightStrength')!.value).toBeCloseTo(0.6)
    expect(reopened.setup.material.getParameter('uLocalEmeraldStrength')!.value).toBeCloseTo(0.8)
    click('Reset ocean appearance')
    expectGains(reopened.setup, 0.25, 0.5)
    expect(reopened.setup.material.getParameter('uLongWaveHeightStrength')!.value).toBe(0.75)
    expect(reopened.setup.material.getParameter('uLocalEmeraldStrength')!.value).toBe(1)
    expect(
      JSON.parse(localStorage.getItem(secondGroupKey)!).materialConfig.shortWaveGeometryStrength
    ).toBe(0.25)
    reopened.gui.dispose()
    expectGains((await open()).setup, 0.25, 0.5)
  })

  it('persists the baseline when reset before a pending edit is saved', async () => {
    const { open, edit, click, expectGains, gainFields } = profileFixture()
    const before = await open()
    edit(gainFields[0], '0.75')
    expectGains(before.setup, 0.75, 0.5)
    expect(localStorage.getItem(secondGroupKey)).toBeNull()
    click('Reset ocean appearance')
    expect(
      JSON.parse(localStorage.getItem(secondGroupKey)!).materialConfig.shortWaveGeometryStrength
    ).toBe(0.25)
    before.gui.dispose()
    expectGains((await open()).setup, 0.25, 0.5)
  })

  it('restores the factory UI and uniforms and cancels a pending save on factory reset', async () => {
    const { open, edit, click, field, expectGains } = profileFixture()
    const stored = takeFFTOceanSnapshot(createSecondOceanConfig())
    for (const layer of stored.layers) layer.grid.fftResolution = 8
    Object.assign(stored.materialConfig, {
      shortWaveGeometryStrength: 0.6,
      shortWaveNormalStrength: 0.3,
      roughness: 0.2
    })
    localStorage.setItem(secondGroupKey, JSON.stringify(stored))
    localStorage.setItem(legacyKey, 'legacy snapshot')
    const { setup } = await open()

    expectGains(setup, 0.6, 0.3)
    expect(setup.config.materialConfig.roughness).toBeCloseTo(0.2, 5)
    expect(setup.material.getParameter('uRoughness')?.value).toBeCloseTo(0.2, 5)
    expect(Number(field('roughness ⭐').value)).toBeCloseTo(0.2, 5)

    edit('roughness ⭐', '0.3')
    click('♻️ Reset to factory')
    expect(localStorage.getItem(secondGroupKey)).toBeNull()
    expect.soft(setup.config.materialConfig.roughness).toBeCloseTo(0.055, 5)
    expect.soft(setup.material.getParameter('uRoughness')?.value).toBeCloseTo(0.055, 5)
    expect.soft(Number(field('roughness ⭐').value)).toBeCloseTo(0.055, 5)
    expectGains(setup, 0.25, 0.5)
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(localStorage.getItem(secondGroupKey)).toBeNull()
    expect(localStorage.getItem(legacyKey)).toBe('legacy snapshot')
  })
})
