import { CubeTexture } from '@/rendering/resources/CubeTexture'
import cubeFragmentSource from '@/shaders/environment/bakeBase/cube.frag?raw'
import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import { InvalidTextureSourceError } from '@/rendering/core/errors'
import type { DataTexture2D } from '@/rendering/resources/Texture2D'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import fragmentSource from '@/shaders/environment/bakeBase/fragment.frag?raw'
import { EnvironmentCubeBake } from './EnvironmentCubeBake'

/**
 * 按需生产线性 HDR cubemap 的六个 base 面和普通 mip 链。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][environment-base-production]
 * source 由调用者持有。每次执行从第一面开始，六个 scope
 * 全部成功退出后显式生成 mip。生成成功且设备代次有效后才发布结果。
 */
export class EnvironmentBaseBake extends EnvironmentCubeBake {
  protected override readonly resourceType = 'EnvironmentBaseBake'

  constructor(source: DataTexture2D | CubeTexture, faceSize: number) {
    source.assertUsable()
    if (source.colorSpace !== 'linear' || source.descriptor.storage.type !== 'float32') {
      throw new InvalidTextureSourceError(
        source.label,
        'environment source requires linear float32'
      )
    }
    super(
      'environment/base',
      faceSize,
      'generated-from-base',
      source instanceof CubeTexture ? cubeFragmentSource : fragmentSource
    )
    this.material.setParameter('uEnvironment', {
      type: source instanceof CubeTexture ? 'cubeTexture' : 'texture2D',
      value: createTextureSamplingBinding(source, {
        minFilter: 'linear',
        magFilter: 'linear',
        wrapS: 'clamp-to-edge',
        wrapT: 'clamp-to-edge'
      })
    })
    if (!(source instanceof CubeTexture))
      this.material.setParameter('uSourceWidth', { type: 'float', value: source.width })
  }

  protected override bake(backend: RenderBackend, assertCurrent: () => void): void {
    this.renderMip(backend, 0, assertCurrent)
    assertCurrent()
    backend.generateMipmaps(this.texture)
  }
}
