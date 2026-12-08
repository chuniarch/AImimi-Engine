import type { HomeworkEntry } from './HomeworkEntry'
import { BALL_SCENE_CONFIG } from '@/scenes/games202/hw4/_config/ballSceneConfig'
import { loadHW4BackendScene } from '@/scenes/games202/hw4/loadHW4BackendScene'

export const hw4Entry: HomeworkEntry = {
  orbit: {
    target: BALL_SCENE_CONFIG.cameraConfig.target,
    minDistance: 0.1,
    maxDistance: 1000,
    rotateSpeed: 0.3,
    panSpeed: 0.8
  },
  open: (engine) => loadHW4BackendScene(engine)
}
