import { describe, expect, it } from 'vitest'
import { Pane } from 'tweakpane'
import { addOceanSunControls } from '@/scenes/water/fftOcean/addOceanSunControls'

describe('Ocean sun preset GUI stability', () => {
  it('首次和后续 refresh 均保留天气预设的精确角度，不偷偷改变方向光', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const pane = new Pane({ container })
    const state = { sunIntensity: 1, sunAzimuth: 0, sunElevation: 45 }
    let currentDirection = [0, 0, 0]
    const push = () => {
      const a = (state.sunAzimuth * Math.PI) / 180
      const e = (state.sunElevation * Math.PI) / 180
      currentDirection = [Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)]
    }
    try {
      addOceanSunControls(pane.addFolder({ title: 'Sun' }), state, push)
      for (let round = 0; round < 2; round++) {
        Object.assign(state, { sunAzimuth: -40.333333, sunElevation: 45.999999 })
        push()
        const beforeRefresh = [...currentDirection]
        pane.refresh()
        expect(state.sunAzimuth).toBe(-40.333333)
        expect(state.sunElevation).toBe(45.999999)
        expect(currentDirection).toEqual(beforeRefresh)
      }
    } finally {
      pane.dispose()
      container.remove()
    }
  })
})
