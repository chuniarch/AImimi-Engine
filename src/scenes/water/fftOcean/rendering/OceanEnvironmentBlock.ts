import { InvalidParameterBlockError } from '@/rendering/core/errors'
import { ParameterBlock } from '@/rendering/resources/ParameterBlock'
import type { MaterialParameter } from '@/rendering/resources/materialParameters'
import type { TextureResource } from '@/rendering/resources/TextureResource'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'

export interface OceanEnvironmentTextures {
  readonly skybox: TextureResource
  readonly prefilteredEnvironment: TextureResource
  readonly brdfLUT: TextureResource
  readonly maxReflectionLod: number
}
export function oceanEnvironmentBindings(
  input: OceanEnvironmentTextures
): Record<string, MaterialParameter> {
  if (!Number.isFinite(input.maxReflectionLod) || input.maxReflectionLod < 0)
    throw new RangeError('Invalid reflection LOD')
  return {
    uSkybox: {
      type: 'cubeTexture',
      value: createTextureSamplingBinding(input.skybox, { minFilter: 'linear' })
    },
    uPrefilteredEnvMap: {
      type: 'cubeTexture',
      value: createTextureSamplingBinding(input.prefilteredEnvironment)
    },
    uBRDFLUT: { type: 'texture2D', value: createTextureSamplingBinding(input.brdfLUT) },
    uMaxReflectionLod: { type: 'float', value: input.maxReflectionLod }
  }
}
/** 天空与海面借用同一块；线性环境生产和最终显示参数分别保存。 */
export function createOceanEnvironmentBlock(input: OceanEnvironmentTextures): ParameterBlock {
  return new ParameterBlock({
    label: 'ocean/environment',
    entries: {
      ...oceanEnvironmentBindings(input),
      uDisplayExposure: { type: 'float', value: 0.8 },
      uDisplayToneMapping: { type: 'int', value: 1 }
    }
  })
}
export function assertOceanEnvironmentBlock(block: ParameterBlock): void {
  block.assertUsable()
  const layout = {
    uSkybox: 'cubeTexture',
    uPrefilteredEnvMap: 'cubeTexture',
    uBRDFLUT: 'texture2D',
    uMaxReflectionLod: 'float',
    uDisplayExposure: 'float',
    uDisplayToneMapping: 'int'
  }
  if (
    block.names.length !== 6 ||
    Object.entries(layout).some(([name, type]) => block.get(name)?.type !== type)
  ) {
    throw new InvalidParameterBlockError(block.label, 'entries', 'invalid ocean environment layout')
  }
}
