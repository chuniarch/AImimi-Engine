import type { DirectionalLight } from '@/rendering/scene/lights/DirectionalLight'
import { mountDatGUI, unmountDatGUI } from '../_shared/mountGUI'

export function mountHW3LightGUI(light: DirectionalLight): () => void {
  const gui = mountDatGUI()
  let active = true
  try {
    const folder = gui.addFolder('HW3 Cave Light')
    const [x, y, z] = light.transform.position
    const state = {
      x,
      y,
      z,
      color: light.colorLinear.map((v) => Math.round(255 * v)),
      intensity: light.intensity,
      castShadow: light.castShadow
    }
    for (const axis of ['x', 'y', 'z'] as const) {
      folder
        .add(state, axis, axis === 'y' ? 0 : -100, 100)
        .name('pos' + axis.toUpperCase())
        .onChange(() => {
          if (active) light.transform.setPosition([state.x, state.y, state.z])
        })
    }
    folder.addColor(state, 'color').onChange(([r, g, b]: number[]) => {
      if (active) light.setColorLinear([r! / 255, g! / 255, b! / 255])
    })
    folder.add(state, 'intensity', 0, 20).onChange((value: number) => {
      if (active) light.setIntensity(value)
    })
    folder
      .add(state, 'castShadow')
      .name('硬阴影')
      .onChange((enabled: boolean) => {
        if (active) light.castShadow = enabled
      })
    folder.open()
  } catch (error) {
    active = false
    unmountDatGUI(gui)
    throw error
  }
  return () => {
    active = false
    unmountDatGUI(gui)
  }
}
