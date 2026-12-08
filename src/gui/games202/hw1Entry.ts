import { mountDatGUI, unmountDatGUI } from '../_shared/mountGUI'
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
  const gui = mountDatGUI()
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
  }
  try {
    const folder = gui.addFolder('HW1 / Mary + Floor / Hard Shadow')
    folder
      .add(state, 'lightX', -100, 100)
      .name('灯光 X')
      .listen()
      .onChange((x: number) =>
        update(() => {
          const [, y, z] = light.transform.position
          light.transform.setPosition([x, y, z])
        })
      )
    folder
      .add(state, 'intensity', 0, 5)
      .name('光照强度')
      .listen()
      .onChange((value: number) => update(() => light.setIntensity(value)))
    folder
      .add(state, 'castShadow')
      .name('硬阴影')
      .listen()
      .onChange((value: boolean) =>
        update(() => {
          light.castShadow = value
        })
      )
    folder
      .add(state, 'bias', 0, 0.01)
      .name('深度 bias')
      .listen()
      .onChange((value: number) => update(() => shadow.setBias(value)))
    folder.open()
  } catch (error) {
    closed = true
    try {
      unmountDatGUI(gui)
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'HW1 GUI mount and rollback failed')
    }
    throw error
  }
  return () => {
    closed = true
    unmountDatGUI(gui)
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
