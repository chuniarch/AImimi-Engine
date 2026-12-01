import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import { createRenderTexture } from '@/rendering/resources/RenderTexture'
import vertexSource from '@/shaders/environment/bakeBrdfLut/vertex.vert?raw'
import fragmentSource from '@/shaders/environment/IBL/brdfLUT/fragment.frag?raw'
import { EnvironmentTextureBake } from './EnvironmentTextureBake'

export interface EnvironmentBrdfLutOptions {
  readonly resolution?: number
  readonly sampleCount?: number
}

const LABEL = 'environment/brdf-lut'
const MAX_SAMPLES = 1024

/**
 * 独占一个单层 BRDF LUT。横轴是 N·V，纵轴是 roughness，RG 储存 A/B。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][environment-brdf-lut-production]
 * 通过已有的积分 shader 在 texel 中心计算，与环境贴图和 F0 无关。
 */
export class EnvironmentBrdfLutBake extends EnvironmentTextureBake {
  protected override readonly resourceType = 'EnvironmentBrdfLutBake'

  constructor(options: EnvironmentBrdfLutOptions = {}) {
    const resolution = options.resolution ?? 256
    const sampleCount = options.sampleCount ?? MAX_SAMPLES
    if (!Number.isSafeInteger(resolution) || resolution < 1) {
      throw new RangeError('environment LUT resolution must be a positive integer')
    }
    if (!Number.isInteger(sampleCount) || sampleCount < 1 || sampleCount > MAX_SAMPLES) {
      throw new RangeError('environment LUT sampleCount must be an integer from 1 to 1024')
    }
    const lut = createRenderTexture({
      label: LABEL,
      production: 'manual',
      descriptor: {
        dimension: '2d',
        width: resolution,
        height: resolution,
        mipLevelCount: 1,
        storage: { format: 'rgba', type: 'float32' },
        colorSpace: 'data'
      },
      defaultSampler: {
        minFilter: 'linear',
        magFilter: 'linear',
        wrapS: 'clamp-to-edge',
        wrapT: 'clamp-to-edge'
      }
    })
    super({ kind: '2d', texture: lut, mipLevel: 0 }, vertexSource, fragmentSource)
    this.material.setParameter('uSampleCount', { type: 'int', value: sampleCount })
  }

  protected override bake(backend: RenderBackend, assertCurrent: () => void): void {
    this.drawSurface(backend, assertCurrent, LABEL + '/mip0')
  }
}
