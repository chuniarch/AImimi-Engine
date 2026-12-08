import type { HomeworkEntry } from './HomeworkEntry'
import { CAVE_SCENE_CONFIG_GBUFFER } from '@/scenes/games202/hw3/cave/_config/caveSceneConfig'
import { loadHW3BackendScene } from '@/scenes/games202/hw3/cave/loadHW3BackendScene'
import { mountHW3LightGUI } from './mountHW3LightGUI'

export const hw3Entry: HomeworkEntry = {
  orbit: {
    target: CAVE_SCENE_CONFIG_GBUFFER.cameraConfig.target,
    minDistance: 0.1,
    maxDistance: 1000,
    rotateSpeed: 0.3,
    panSpeed: 0.8
  },
  open(engine) {
    const cave = loadHW3BackendScene(engine)
    return {
      ready: cave.ready,
      dispose: () => cave.dispose(),
      mountControls: () => cave.current && mountHW3LightGUI(cave.current.light)
    }
  }
}
