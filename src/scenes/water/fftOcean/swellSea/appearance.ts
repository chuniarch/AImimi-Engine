/** 低日照涌浪的光照、水色与白沫。颜色使用线性 RGB。 */
export const swellSeaAppearance = {
  sunElevationDegrees: 3,
  sunAzimuthDegrees: 29,
  skyZenithTint: [0.095, 0.174, 0.3],
  sunDiskRadiance: [10, 8, 4.8],
  waterTint: [0.01, 0.012, 0.013],
  // 基础粗糙度。远景未解析的细波会进一步展宽太阳反光。
  roughness: 0.077,
  sunReflectionTint: [1, 0.73, 0.32],
  foamAmbientTint: [0.12, 0.14, 0.154],
  foamSunTint: [0.32, 0.23, 0.11],
  // 缩放细波开始、充分起沫的两个压缩阈值。调高会减少新沫。
  breakingCompressionScale: 0.82,
  // 细波比四个邻点均值高出多少时开始、充分贡献新沫（米）。
  localRiseRangeMeters: [0.002, 0.019],
  // 无新沫补充时的残沫半衰期（秒），原衰减率为每秒 1.10。
  foamResidueHalfLife: Math.LN2 / 1.1
} as const
