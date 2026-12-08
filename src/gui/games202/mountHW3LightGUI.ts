import type { DirectionalLight } from '@/rendering/scene/lights/DirectionalLight'
import { mountPane, unmountPane } from '../_shared/mountGUI'

export function mountHW3LightGUI(light: DirectionalLight): () => void {
  const gui = mountPane()
  let active = true
  try {
    const folder = gui.addFolder({ title: 'HW3 Cave Light' })
    const [x, y, z] = light.transform.position
    const state = {
      x,
      y,
      z,
      color: { r: light.colorLinear[0], g: light.colorLinear[1], b: light.colorLinear[2] },
      intensity: light.intensity,
      castShadow: light.castShadow
    }
    for (const axis of ['x', 'y', 'z'] as const) {
      folder
        .addBinding(state, axis, {
          min: axis === 'y' ? 0 : -100,
          max: 100,
          label: 'pos' + axis.toUpperCase()
        })
        .on('change', () => {
          if (active) light.transform.setPosition([state.x, state.y, state.z])
        })
    }
    folder
      .addBinding(state, 'color', { color: { type: 'float' } })
      .on('change', ({ value: { r, g, b } }) => {
        if (active) light.setColorLinear([r, g, b])
      })
    folder.addBinding(state, 'intensity', { min: 0, max: 20 }).on('change', ({ value }) => {
      if (active) light.setIntensity(value)
    })
    folder
      .addBinding(state, 'castShadow', { label: '硬阴影' })
      .on('change', ({ value: enabled }) => {
        if (active) light.castShadow = enabled
      })
  } catch (error) {
    active = false
    unmountPane(gui)
    throw error
  }
  return () => {
    active = false
    unmountPane(gui)
  }
}
