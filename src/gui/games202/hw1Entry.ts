import { mountPane, unmountPane } from '../_shared/mountGUI'
import { loadHW1Scene } from '@/scenes/games202/hw1/loadHW1Scene'
import type { HW1SceneBuildResult } from '@/scenes/games202/hw1/createHW1Scene'
import type { HomeworkEntry } from './HomeworkEntry'

/**
 * 借用已安装的 HW1 光源；控件只修改下一帧提取的数据，不直接修改共享参数块或 GL。
 *
 * @remarks
 * [DESIGN-WEIGHT:2][hw1-controls-frame-input]
 * 只开放灯的 X 位置，保留 Y=80/Z=80，避免 GUI 把视线调到与 up 平行。
 * 本批只有 RGBA 硬阴影，不显示尚未迁移的 PCF/PCSS 选项。
 */
function mountHW1GUI(
  result: HW1SceneBuildResult,
  reportFailure: (error: unknown) => void
): () => void {
  const gui = mountPane()
  let closed = false
  const { light, shadow } = result
  const state = {
    lightX: light.transform.position[0],
    intensity: light.intensity,
    castShadow: light.castShadow,
    bias: shadow.settings.bias
  }
  const update = (action: () => void): void => {
    if (closed) return
    try {
      action()
    } catch (error) {
      reportFailure(error)
    }
    state.lightX = light.transform.position[0]
    state.intensity = light.intensity
    state.castShadow = light.castShadow
    state.bias = shadow.settings.bias
    gui.refresh()
  }
  try {
    const folder = gui.addFolder({ title: 'HW1 / Mary + Floor / Hard Shadow' })
    folder
      .addBinding(state, 'lightX', { label: '灯光 X', min: -100, max: 100 })
      .on('change', ({ value: x }) =>
        update(() => {
          const [, y, z] = light.transform.position
          light.transform.setPosition([x, y, z])
        })
      )
    folder
      .addBinding(state, 'intensity', { label: '光照强度', min: 0, max: 5 })
      .on('change', ({ value: value }) => update(() => light.setIntensity(value)))
    folder.addBinding(state, 'castShadow', { label: '硬阴影' }).on('change', ({ value: value }) =>
      update(() => {
        light.castShadow = value
      })
    )
    folder
      .addBinding(state, 'bias', { label: '深度 bias', min: 0, max: 0.01 })
      .on('change', ({ value: value }) => update(() => shadow.setBias(value)))
  } catch (error) {
    closed = true
    try {
      unmountPane(gui)
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'HW1 GUI mount and rollback failed')
    }
    throw error
  }
  return () => {
    closed = true
    unmountPane(gui)
  }
}

export const hw1Entry: HomeworkEntry = {
  open(engine, reportFailure) {
    const hw1 = loadHW1Scene(engine)
    return {
      ready: hw1.ready,
      dispose: () => hw1.dispose(),
      mountControls: () => hw1.current && mountHW1GUI(hw1.current, reportFailure)
    }
  }
}
