/** 开阔海面的光照、水色、透青与白沫参数。颜色为线性 RGB，距离为米，时间为秒。 */
export const openSeaAppearance = {
  sunDirection: [0.716, 0.575, 0.396],
  skyZenithTint: [0.085, 0.31, 0.43],
  horizonTint: [0.257, 0.55, 0.637],
  sunwardHorizonTint: [0.681, 0.74, 0.772],
  waterTint: [0.002, 0.014, 0.029],
  litWaterTint: [0.013, 0.085, 0.112],
  sunReflectionTint: [1, 0.976, 0.91],
  // 0 关闭透青。调高会增强迎光水面已有的透青。
  jadeStrength: 0.7,
  // 沿视线折射到水面下这一深度取样。调大时，浪坡的起伏会让取样位置偏移得更远。
  jadeSampleDepthMeters: 2.6,
  jadeTint: [0.012, 0.18, 0.157],
  // 两侧水面都低于浪肩时，触发局部白沫所需的最小高差。
  localRiseMeters: 0.052,
  // 主浪脊起沫的水平压缩门槛，调高会减少这类新沫。
  breakingCompression: 0.255,
  // 残沫指数衰减的半衰期；稀薄的残沫还会逐渐消散。
  foamResidueHalfLife: 2.65,
  // 水下气泡和湿膜相对于同处海水的额外亮度。
  wetFoamLightGain: 0.68
} as const
