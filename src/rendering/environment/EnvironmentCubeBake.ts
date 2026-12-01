import { mat4 } from 'gl-matrix'
import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import { createRenderTexture } from '@/rendering/resources/RenderTexture'
import type { CubeFace, RenderTextureProduction } from '@/rendering/resources/textureTypes'
import { fullTextureMipCount } from '@/rendering/resources/textureResourceValidation'
import { getCaptureViewMatrices } from '@/textures/cubemap/shared/getCaptureViewMatrices'
import vertexSource from '@/shaders/environment/bakeBase/vertex.vert?raw'
import { EnvironmentTextureBake } from './EnvironmentTextureBake'

const FACES: readonly CubeFace[] = [
  'positive-x',
  'negative-x',
  'positive-y',
  'negative-y',
  'positive-z',
  'negative-z'
]

/** 两个环境 cube pass 共用的 face/mip 布局和方向。 */
export abstract class EnvironmentCubeBake extends EnvironmentTextureBake {
  private readonly faceToWorld = getCaptureViewMatrices().map((view) =>
    Array.from(mat4.transpose(mat4.create(), view))
  )

  protected constructor(
    label: string,
    faceSize: number,
    production: RenderTextureProduction,
    fragmentSource: string
  ) {
    if (
      !Number.isSafeInteger(faceSize) ||
      faceSize < 1 ||
      2 ** Math.floor(Math.log2(faceSize)) !== faceSize
    ) {
      throw new RangeError('environment faceSize must be a positive power of two')
    }
    const cube = createRenderTexture({
      label,
      production,
      descriptor: {
        dimension: 'cube',
        width: faceSize,
        height: faceSize,
        mipLevelCount: fullTextureMipCount(faceSize, faceSize),
        storage: { format: 'rgba', type: 'float32' },
        colorSpace: 'linear'
      },
      defaultSampler: { minFilter: 'linear-mipmap-linear', magFilter: 'linear' }
    })
    super(
      { kind: 'cube-face', face: 'positive-x', mipLevel: 0, texture: cube },
      vertexSource,
      fragmentSource
    )
  }

  protected renderMip(backend: RenderBackend, mipLevel: number, assertCurrent: () => void): void {
    for (const [index, face] of FACES.entries()) {
      assertCurrent()
      this.target.replaceAttachments({
        colors: [{ kind: 'cube-face', face, mipLevel, texture: this.texture }]
      })
      this.material.setParameter('uFaceToWorld', {
        type: 'mat4',
        value: this.faceToWorld[index]!
      })
      this.drawSurface(backend, assertCurrent, this.texture.label + '/' + face + '/mip' + mipLevel)
    }
  }
}
