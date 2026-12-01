import { FloatType, LinearSRGBColorSpace, RGBFormat, RGBAFormat, type DataTexture } from 'three'
import { loadHDR } from '@/loaders/loadHDR'
import type { HDRConfig } from '@/loaders/types/loadHDR'
import { InvalidTextureSourceError } from '@/rendering/core/errors'
import { DataTexture2D } from '@/rendering/resources/Texture2D'

export interface EnvironmentSourceConfig extends HDRConfig {
  /** 调用者确认文件像素已在线性 sRGB 工作色域。 */
  readonly inputColorSpace: 'linear-srgb'
  /** 文件辐亮度到场景相对光照尺度的固定倍率；不改变 alpha 或显示曝光。 */
  readonly radianceScale?: number
}

/**
 * 把解码器临时纹理适配成烘焙可借用的 CPU 数据资源。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][environment-source-pixel-contract]
 * 只接受已经采用线性 sRGB 的资产。解码器的色域标签用于检查输出，
 * 原始资产的 primaries 由调用者确认。统一像素首行对应纹理 v=0。
 * loadHDR 完成后复核取消，丢弃过期数据并释放临时 Three.js 纹理。
 */
export async function loadEnvironmentSource(
  config: EnvironmentSourceConfig,
  signal?: AbortSignal
): Promise<DataTexture2D> {
  signal?.throwIfAborted()
  const { basePath, extension, inputColorSpace, radianceScale = 1 } = config
  if (inputColorSpace !== 'linear-srgb') {
    throw new InvalidTextureSourceError(basePath, 'requires linear sRGB input')
  }
  if (!Number.isFinite(radianceScale) || radianceScale < 0) {
    throw new InvalidTextureSourceError(basePath, 'requires finite nonnegative radianceScale')
  }
  const decoded = await loadHDR({ basePath, extension })
  try {
    signal?.throwIfAborted()
    return createSource(decoded, basePath, radianceScale)
  } finally {
    decoded.dispose()
  }
}

function createSource(decoded: DataTexture, label: string, radianceScale: number): DataTexture2D {
  const invalid = (reason: string) => new InvalidTextureSourceError(label, reason)
  if (decoded.type !== FloatType || decoded.colorSpace !== LinearSRGBColorSpace) {
    throw invalid('expected a linear sRGB FloatType decode')
  }
  if (decoded.format !== RGBFormat && decoded.format !== RGBAFormat) {
    throw invalid('expected RGB or RGBA channels')
  }

  const image: unknown = decoded.image
  if (
    typeof image !== 'object' ||
    image === null ||
    !('width' in image) ||
    !('height' in image) ||
    !('data' in image)
  ) {
    throw invalid('expected decoded pixels and dimensions')
  }
  const { width, height, data } = image
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    !Number.isSafeInteger(width * height * 4)
  ) {
    throw invalid('invalid decoded dimensions')
  }
  const channels = decoded.format === RGBFormat ? 3 : 4
  const pixelCount = width * height
  if (!(data instanceof Float32Array) || data.length !== pixelCount * channels) {
    throw invalid('expected Float32Array matching decoded dimensions and channels')
  }
  if (!data.every(Number.isFinite)) throw invalid('decoded pixels must be finite')

  let pixels = data
  if (decoded.flipY || channels === 3) {
    pixels = new Float32Array(pixelCount * 4)
    for (let row = 0; row < height; row++) {
      // RGBE 的 flipY 为 true，EXR 解码器已倒序输出 scanline。
      const sourceRow = decoded.flipY ? height - 1 - row : row
      const sourceOffset = sourceRow * width * channels
      const destinationOffset = row * width * 4
      if (channels === 4) {
        pixels.set(data.subarray(sourceOffset, sourceOffset + width * 4), destinationOffset)
      } else {
        for (let column = 0; column < width; column++) {
          const src = sourceOffset + column * 3
          const dst = destinationOffset + column * 4
          pixels[dst] = data[src]!
          pixels[dst + 1] = data[src + 1]!
          pixels[dst + 2] = data[src + 2]!
          pixels[dst + 3] = 1
        }
      }
    }
  }

  if (radianceScale !== 1) {
    pixels = pixels.slice()
    for (let i = 0; i < pixels.length; i++) {
      if (i % 4 !== 3) pixels[i] = pixels[i]! * radianceScale
    }
    if (!pixels.every(Number.isFinite)) throw invalid('scaled pixels must be finite')
  }

  return new DataTexture2D({
    label,
    storage: { format: 'rgba', type: 'float32' },
    colorSpace: 'linear',
    sampler: { minFilter: 'linear', magFilter: 'linear' },
    source: { width, height, data: pixels }
  })
}
