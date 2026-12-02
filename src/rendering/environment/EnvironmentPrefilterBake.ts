import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import fragmentSource from '@/shaders/environment/IBL/prefilter/fragment.frag?raw'
import type { EnvironmentBaseBake } from './EnvironmentBaseBake'
import { EnvironmentCubeBake } from './EnvironmentCubeBake'

export interface EnvironmentPrefilterOptions {
  readonly faceSize: number
  readonly maxReflectionLod?: number
  readonly sampleCount?: number
  readonly fireflyClamp?: number
  /** false 保留只有 base 线性采样的来源语义（原海面天空）。 */
  readonly sourceMipmaps?: boolean
}

const MAX_SAMPLES = 1024

/**
 * 借用当前代次的原始环境 cube，逐面写入独立的 GGX roughness 链。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][environment-prefilter-production]
 * maxReflectionLod 以上的物理层也按 roughness 1 写满。
 * 镜面层固定读源 base，其余层沿用原 GGX shader 的隐式源 LOD。
 */
export class EnvironmentPrefilterBake extends EnvironmentCubeBake {
  private readonly source: EnvironmentBaseBake
  protected override readonly resourceType = 'EnvironmentPrefilterBake'
  public readonly maxReflectionLod: number
  private readonly sampleCount: number
  private readonly sourceMipmaps: boolean

  constructor(source: EnvironmentBaseBake, options: EnvironmentPrefilterOptions) {
    if (options.sourceMipmaps !== undefined && typeof options.sourceMipmaps !== 'boolean')
      throw new TypeError('sourceMipmaps must be boolean')
    const sampleCount = options.sampleCount ?? MAX_SAMPLES
    const fireflyClamp = options.fireflyClamp ?? -1
    if (!Number.isInteger(sampleCount) || sampleCount < 1 || sampleCount > MAX_SAMPLES) {
      throw new RangeError('environment sampleCount must be an integer from 1 to 1024')
    }
    if (!Number.isFinite(fireflyClamp) || (fireflyClamp !== -1 && fireflyClamp <= 0)) {
      throw new RangeError('environment fireflyClamp must be -1 or a finite positive value')
    }

    super('environment/prefilter', options.faceSize, 'manual', fragmentSource)
    this.source = source

    const lastMip = this.texture.descriptor.mipLevelCount - 1
    const maxReflectionLod = options.maxReflectionLod ?? Math.min(6, lastMip)
    if (!Number.isInteger(maxReflectionLod) || maxReflectionLod < 0 || maxReflectionLod > lastMip) {
      throw new RangeError('environment maxReflectionLod must address a declared mip level')
    }

    this.maxReflectionLod = maxReflectionLod
    this.sampleCount = sampleCount
    this.sourceMipmaps = options.sourceMipmaps ?? true
    this.material.setParameter('uFireflyClamp', { type: 'float', value: fireflyClamp })
  }

  protected override bake(backend: RenderBackend, assertCurrent: () => void): void {
    const source = this.source.getResult(backend)
    const mirror = createTextureSamplingBinding(source, { minFilter: 'linear' })
    const filtered = this.sourceMipmaps ? createTextureSamplingBinding(source) : mirror
    const roughnessDivisor = Math.max(1, this.maxReflectionLod)

    for (let mip = 0; mip < this.texture.descriptor.mipLevelCount; mip++) {
      this.material.setParameter('uSrcCubemap', {
        type: 'cubeTexture',
        value: mip === 0 ? mirror : filtered
      })
      this.material.setParameter('uRoughness', {
        type: 'float',
        value: Math.min(1, mip / roughnessDivisor)
      })
      this.material.setParameter('uSampleCount', {
        type: 'int',
        value: mip === 0 ? 1 : this.sampleCount
      })
      this.renderMip(backend, mip, assertCurrent)
    }
  }
}
