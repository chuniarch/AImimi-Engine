import { openSeaAppearance } from '../openSea/appearance'
import { navySeaSunDirection } from '../navySea/sky'
import { swellSeaSunDirection } from '../swellSea/sky'
import { TexturePaths } from '@/textures/_config/texturePaths'
import type { EnvironmentSourceConfig } from '@/rendering/environment/loadEnvironmentSource'

/** 线性相对辐亮度；天空和 IBL 共用，不含窄太阳圆盘。 */
export type OceanRadiance = readonly [number, number, number]

export interface OceanSkyConfig {
  readonly cloudProjection?: 'marine' | 'open-sea' | 'waterline' | 'swell-sea' | 'navy-sea'
  readonly horizon: OceanRadiance
  readonly zenith: OceanRadiance
  readonly ground: OceanRadiance
  readonly cloudShadow: OceanRadiance
  readonly cloudLit: OceanRadiance
  readonly cloudScale: number
  readonly cloudThreshold: number
  readonly cloudSoftness: number
  /** 云层最低覆盖，0 保留日光配方，1 为整片云盖。 */
  readonly cloudCover: number
}

export interface OceanWeatherPreset {
  /** 文件天空未就绪或设备重建时的程序天空。 */
  readonly sky: OceanSkyConfig
  /** 有值时，背景与反射共同烘焙此文件；sky 仅作为加载兜底。 */
  readonly source?: EnvironmentSourceConfig
  /** 可独立于环境反射源指定空气雾色。 */
  readonly fogColor?: OceanRadiance
  /** surface → sun；位置与着色方向仍由同一个 DirectionalLight 推导。 */
  readonly sunDirection: readonly [number, number, number]
  readonly sunRadiance: OceanRadiance
}

/** 原第二组实验均匀环境源的线性 RGB；上下半球同色是外观近似。 */
const SECOND_GROUP_SKY = [0.20604455471038818, 0.2911945879459381, 0.3384787142276764] as const

const openWaterWeather = {
  sky: {
    cloudProjection: 'marine',
    horizon: [0.41, 0.63, 0.69],
    zenith: [0.07, 0.2, 0.285],
    ground: [0.018, 0.057, 0.076],
    cloudShadow: [0.065, 0.13, 0.175],
    cloudLit: [0.5, 0.62, 0.66],
    cloudScale: 4,
    cloudThreshold: 0.48,
    cloudSoftness: 0.22,
    cloudCover: 0.38
  },
  fogColor: [0.215, 0.47, 0.54],
  sunDirection: [0.77471918, 0.38486499, 0.50168628],
  sunRadiance: [0.85, 0.9, 0.95]
} as const satisfies OceanWeatherPreset

export const OCEAN_WEATHER_PRESETS = {
  'open-water': openWaterWeather,
  'navy-sea': {
    ...openWaterWeather,
    sky: { ...openWaterWeather.sky, cloudProjection: 'navy-sea' },
    sunDirection: navySeaSunDirection
  },
  'swell-sea': {
    ...openWaterWeather,
    sky: { ...openWaterWeather.sky, cloudProjection: 'swell-sea' },
    sunDirection: swellSeaSunDirection
  },
  'reference-waterline': {
    ...openWaterWeather,
    sky: { ...openWaterWeather.sky, cloudProjection: 'waterline' },
    sunDirection: [-0.95, 0.29, -0.22]
  },
  'open-sea': {
    ...openWaterWeather,
    sky: { ...openWaterWeather.sky, cloudProjection: 'open-sea' },
    sunDirection: openSeaAppearance.sunDirection
  },
  'kloofendal-overcast': {
    source: {
      basePath: TexturePaths.KLOOFENDAL_OVERCAST_PURESKY_2K_HDR,
      extension: '.hdr',
      inputColorSpace: 'linear-srgb',
      // 匹配旧均匀源的上半球立体角平均亮度，不做逐帧自动曝光或颜色染色。
      radianceScale: 0.22515291907695234
    },
    sky: {
      horizon: [0.15162583, 0.16117178, 0.18008064],
      zenith: [0.25902142, 0.27731969, 0.31992531],
      ground: [0.15162583, 0.16117178, 0.18008064],
      cloudShadow: [0.15162583, 0.16117178, 0.18008064],
      cloudLit: [0.25902142, 0.27731969, 0.31992531],
      cloudScale: 1.6,
      cloudThreshold: 0.46,
      cloudSoftness: 0.22,
      cloudCover: 0.78
    },
    // 同一 HDRI 地平线上方 0～5° 的线性均值；避免远雾与天空脱节。
    fogColor: [0.15162583, 0.16117178, 0.18008064],
    // 对齐最亮云区的加权中心；不是从遮云照片中精确恢复太阳圆盘。
    sunDirection: [0.77471918, 0.384865, 0.50168628],
    sunRadiance: [0.85, 0.9, 0.95]
  },
  'uniform-overcast': {
    sky: {
      horizon: SECOND_GROUP_SKY,
      zenith: SECOND_GROUP_SKY,
      ground: SECOND_GROUP_SKY,
      cloudShadow: SECOND_GROUP_SKY,
      cloudLit: SECOND_GROUP_SKY,
      cloudScale: 1.6,
      cloudThreshold: 0.46,
      cloudSoftness: 0.22,
      cloudCover: 0.78
    },
    fogColor: [0.32, 0.5, 0.58],
    sunDirection: [-0.45, 0.72, 0.53],
    sunRadiance: [0.85, 0.9, 0.95]
  },
  daylight: {
    fogColor: [0.2, 0.5, 0.68],
    sky: {
      horizon: [0.2, 0.5, 0.68],
      zenith: [0.035, 0.19, 0.4],
      ground: [0.025, 0.07, 0.105],
      cloudShadow: [0.28, 0.43, 0.52],
      cloudLit: [1.4, 1.38, 1.3],
      cloudScale: 3.2,
      cloudThreshold: 0.56,
      cloudSoftness: 0.12,
      cloudCover: 0
    },
    sunDirection: [-0.45, 0.72, 0.53],
    sunRadiance: [2.8, 2.65, 2.4]
  },
  overcast: {
    fogColor: [0.32, 0.5, 0.58],
    sky: {
      horizon: [0.32, 0.5, 0.58],
      zenith: [0.12, 0.22, 0.28],
      ground: [0.025, 0.06, 0.08],
      cloudShadow: [0.12, 0.2, 0.26],
      cloudLit: [0.55, 0.68, 0.75],
      cloudScale: 1.6,
      cloudThreshold: 0.46,
      cloudSoftness: 0.22,
      cloudCover: 0.78
    },
    // 第一轮保留日光方向，单独观察阴云与较弱直射光的影响。
    sunDirection: [-0.45, 0.72, 0.53],
    sunRadiance: [0.85, 0.9, 0.95]
  }
} as const satisfies Record<string, OceanWeatherPreset>

export type OceanWeatherId = keyof typeof OCEAN_WEATHER_PRESETS

/** Edge 同帧试调候选；与纯天气切换分开应用，不覆盖原日光/水体基线。 */
export const OVERCAST_APPEARANCE_CANDIDATE = {
  ambientScatterRadiance: [0.003, 0.06, 0.07] as const,
  exposure: 0.9,
  shortWaveNormalStrength: 2
} as const
