import { sampleNavySeaSky } from './navySea/sky'
import { sampleSwellSeaSky } from './swellSea/sky'
import { sampleWaterlineSky } from './referenceWaterline/sky'
import { openSeaSky } from './openSea/sky'
import { sampleMarineSky } from './appearance/marineSky'
import type { CubeFaces } from '@/rendering/resources/CubeTexture'
import type { TexturePixelSource2D } from '@/rendering/resources/texturePixelSnapshot'
import { OCEAN_WEATHER_PRESETS, type OceanSkyConfig } from './_config/oceanWeatherPresets'

type Direction = readonly [number, number, number]
type Radiance = readonly [number, number, number]

/** 本日光外观的太阳方向，世界空间 surface → sun；直接高光和水体照明共用。 */
export const OCEAN_DAYLIGHT_SUN_DIRECTION: Direction = OCEAN_WEATHER_PRESETS.daylight.sunDirection

const smooth = (value: number): number => {
  const x = Math.max(0, Math.min(1, value))
  return x * x * (3 - 2 * x)
}

/** 固定空间 hash；不消耗 FFT 的 Math.random 序列，也不会每帧改变云形。 */
function lattice(x: number, y: number, z: number): number {
  const value = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453
  return value - Math.floor(value)
}

/** 三维连续 value noise，按方向采样使相邻 cubemap 面没有独立的二维接缝。 */
function noise(x: number, y: number, z: number): number {
  const ix = Math.floor(x),
    iy = Math.floor(y),
    iz = Math.floor(z)
  const u = smooth(x - ix),
    v = smooth(y - iy),
    w = smooth(z - iz)
  const mix = (a: number, b: number, t: number): number => a + (b - a) * t
  const row = (dy: number, dz: number): number =>
    mix(lattice(ix, iy + dy, iz + dz), lattice(ix + 1, iy + dy, iz + dz), u)
  return mix(mix(row(0, 0), row(1, 0), v), mix(row(0, 1), row(1, 1), v), w)
}

/**
 * 本海面专用的静态日光天空，返回未经显示变换的线性 RGB。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][ocean-sky-reflection-common-source]
 * 蓝天渐变、云层和地平线是一套艺术近似，不是大气多次散射求解。
 * CPU 仅在场景建立时烘焙一次；逐帧水面使用常规 cubemap 采样。
 * 天空显示和 IBL 必须读取同一份线性数据，不能给水面另外染一个“反射颜色”。
 * 窄太阳圆盘由方向光高光表示；这里不再放入第二个高能太阳圆盘以重复计算。
 */
export function sampleOceanDaylightRadiance(
  direction: Direction,
  config: OceanSkyConfig = OCEAN_WEATHER_PRESETS.daylight.sky
): Radiance {
  const length = Math.hypot(...direction)
  if (!Number.isFinite(length) || length === 0)
    throw new RangeError('Sky direction must be finite and nonzero')
  const [x, y, z] = direction.map((value) => value / length) as [number, number, number]
  if (config.cloudProjection === 'navy-sea') return sampleNavySeaSky(x, y, z)
  if (config.cloudProjection === 'swell-sea') return sampleSwellSeaSky(x, y, z)
  if (config.cloudProjection === 'waterline') return sampleWaterlineSky(x, y, z)
  if (config.cloudProjection === 'open-sea') return openSeaSky([x, y, z])
  if (config.cloudProjection === 'marine') return sampleMarineSky(x, y, z, config)
  const elevation = Math.pow(Math.max(y, 0), 0.45)
  const { horizon, zenith, ground, cloudShadow, cloudLit } = config
  if (y < 0) {
    const weight = smooth(-y * 4)
    return horizon.map((value, i) => value + (ground[i]! - value) * weight) as [
      number,
      number,
      number
    ]
  }
  const sky = horizon.map((value, i) => value + (zenith[i]! - value) * elevation)
  let density = 0,
    amplitude = 0.57,
    frequency = config.cloudScale
  for (let octave = 0; octave < 4; octave++) {
    density += amplitude * noise(x * frequency + 8.3, y * frequency + 1.7, z * frequency - 4.1)
    frequency *= 2.03
    amplitude *= 0.5
  }
  const core = smooth((density - config.cloudThreshold) / config.cloudSoftness)
  const cloud = (config.cloudCover + (1 - config.cloudCover) * core) * smooth((y - 0.04) / 0.16)
  return sky.map((value, i) => {
    const cloudColor = cloudShadow[i]! + (cloudLit[i]! - cloudShadow[i]!) * core
    return value + (cloudColor - value) * cloud
  }) as [number, number, number]
}

/** 与旧上传路径完全相同的面顺序、像素中心与线性 HDR 数值。 */
export function createOceanSkyFaces(
  resolution = 256,
  config: OceanSkyConfig = OCEAN_WEATHER_PRESETS.daylight.sky
): CubeFaces<TexturePixelSource2D> {
  if (
    !Number.isInteger(resolution) ||
    resolution < 2 ||
    resolution > 1024 ||
    (resolution & (resolution - 1)) !== 0
  ) {
    throw new RangeError('Daylight cubemap resolution must be a power of two in [2,1024]')
  }
  const face = (index: number): TexturePixelSource2D => {
    const data = new Float32Array(resolution * resolution * 4)
    for (let row = 0; row < resolution; row++) {
      const t = (2 * (row + 0.5)) / resolution - 1
      for (let column = 0; column < resolution; column++) {
        const s = (2 * (column + 0.5)) / resolution - 1
        const directions: Direction[] = [
          [1, -t, -s],
          [-1, -t, s],
          [s, 1, t],
          [s, -1, -t],
          [s, -t, 1],
          [-s, -t, -1]
        ]
        const color = sampleOceanDaylightRadiance(directions[index]!, config)
        data.set([...color, 1], (row * resolution + column) * 4)
      }
    }
    return { width: resolution, height: resolution, data }
  }
  return [face(0), face(1), face(2), face(3), face(4), face(5)]
}
