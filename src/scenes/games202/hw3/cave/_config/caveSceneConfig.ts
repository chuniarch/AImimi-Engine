import { ModelPaths } from '@/models/_config/modelPaths'

export const caveSun = {
  radiance: [20, 20, 20],
  position: [-0.45, 25.40507, 0.637043],
  target: [-0.840498811, 6.30403828, 0.43861147],
  shadowResolution: 2048,
  shadowConfig: { orthoSize: 100, near: 0.1, far: 300 }
} as const

export const CAVE_SCENE_CONFIG_GBUFFER = {
  cameraConfig: { position: [30, 10, 30], target: [0, 10, 0] },
  modelConfigs: [{ path: ModelPaths.HW3_CAVE, name: 'cave' }]
} as const
