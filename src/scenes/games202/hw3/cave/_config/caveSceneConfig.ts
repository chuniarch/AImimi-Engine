import { hw3GbufferPassLight } from '@/lights/directionalLight/_presets/hw3Lights'
import { ModelPaths } from '@/models/_config/modelPaths'

import { ShaderPaths } from '@/shaders/_config/shaderPaths'
import type { CaveSceneConfig } from '../../types/CaveSceneConfig'

/** Cave 场景配置 -- HW3 GBuffer & SSR */
export const CAVE_SCENE_CONFIG_GBUFFER: CaveSceneConfig = {
  cameraConfig: {
    position: [30, 10, 30],
    target: [0, 10, 0]
  },
  modelConfigs: [
    {
      path: ModelPaths.HW3_CAVE,
      name: 'cave',
      format: 'gltf',
      vertShaderPath: ShaderPaths.GBUFFER_VERTEX,
      fragShaderPath: ShaderPaths.GBUFFER_FRAGMENT
    }
  ],
  lightConfigs: [
    {
      id: 'HW3 Cave Light',
      light: hw3GbufferPassLight,
      guiConfig: {
        name: 'HW3 Cave Light',
        positionRange: { x: [-100, 100], y: [0, 100], z: [-100, 100] }
      }
    }
  ]
  // 没有天空盒
}
