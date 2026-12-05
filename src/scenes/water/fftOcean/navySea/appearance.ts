/** 深蓝风浪的外观参数。颜色使用线性 RGB，距离为米，时间为秒。 */
export const navySeaAppearance = {
  sunAzimuthDegrees: -24,
  sunElevationDegrees: 3,
  skyZenithTint: [0.2, 0.32, 0.51],

  // 浪坡受光程度决定两种水体底色的混合。暗部调色只作用于背光近水的弱反射区。
  waterTint: [0.0024, 0.007, 0.031],
  litWaterTint: [0.004, 0.014, 0.049],
  shadedWaterTint: [0.29, 0.74, 0.83],
  skyFillTint: [0.069, 0.1, 0.108],
  overcastReflectionTint: [0.145, 0.295, 0.55],
  sunwardReflectionTint: [0.86, 1.03, 1.15],
  roughness: 0.031,
  sunReflectionGain: 0.17,

  // 折射视线在水体内的采样深度，以及沿入光方向取样的近、远水平距离。
  jadeSampleDepthMeters: 1.7,
  lightEntryDistancesMeters: [1.8, 5.4],
  jadeBodyFilter: [0.48, 0.89, 0.96],
  jadeTint: [0, 0.105, 0.077],
  jadeStrength: 1,
  scatteringLoopSeconds: 180,

  // 起沫所需的局部高差、水平压缩门槛、残沫半衰期，以及湿泡沫的亮度。
  localRiseMeters: 0.052,
  breakingCompression: 0.255,
  foamResidueHalfLife: 2.65,
  wetFoamLightGain: 0.68
} as const
