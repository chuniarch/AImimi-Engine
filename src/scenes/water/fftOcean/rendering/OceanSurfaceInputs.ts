import type { ParameterBlock } from '@/rendering/resources/ParameterBlock'
import type { Texture2DSamplingSource } from '@/rendering/resources/textureSamplingSource'

/** 生产者拥有纹理资源；海面材质只借用这些采样来源。 */
export interface OceanSurfaceLayerInput {
  readonly displacement: Texture2DSamplingSource
  readonly gradient: Texture2DSamplingSource
  readonly derivatives: Texture2DSamplingSource
  readonly size: number
  readonly contribute: number
}

/** 当前四层 GLSL 所需的完整输入；不接收原生 GPU 句柄或 null 占位。 */
export interface OceanSurfaceInputs {
  /** Scene 拥有灯光块；材质与 OceanLightingPass 借用。 */
  readonly lighting: ParameterBlock
  readonly layers: readonly OceanSurfaceLayerInput[]
  /** OceanEnvironment 拥有共享的线性环境与显示参数。 */
  readonly environment: ParameterBlock
  readonly foam: Texture2DSamplingSource
}
