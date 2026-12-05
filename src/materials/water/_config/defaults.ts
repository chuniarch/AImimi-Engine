import type { WaterMaterialConfig } from '../types/WaterMaterialConfig'
import type { FFTOceanMaterialConfig } from '../types/FFTOceanMaterialConfig'

/** 所有水体材质共享的默认值 */
export const WATER_MATERIAL_DEFAULTS: Required<WaterMaterialConfig> = {
  // ── 环境反射开关 ──
  useEnvironmentMap: 0,

  // ── 1.5 多层 FFT shader 独有的子通路开关 ──
  useFoam: 1, // 默认开（按需关闭以 debug PBR 主体）
  useFog: 1, // 默认开（horizon 蓝灰更自然，关闭可观察远场原色）

  // ── 2. 水体颜色 ──
  ambientColor: [0.35, 0.5, 0.65],
  // waterColor: [0.1, 0.3, 0.5],
  // deepWaterColor: [0.0, 0.1, 0.2],
  // shallowWaterColor: [0.2, 0.6, 0.8],

  // ── 水体折射 ──
  refractiveIndex: 1.33,

  // ── 6. Cook-Torrance(exclusive) ──
  roughness: 0.15,

  // ── 7. SSS ──
  wavePeakScatterStrength: 1.0,
  scatterStrength: 1.0,
  scatterShadowStrength: 0.5,
  ambientDensity: 0.3,
  scatterColor: [0.016, 0.073, 0.165], // 深青蓝（体散射常见色）
  scatterPeakColor: [0.4, 0.85, 0.9], // 亮青（波峰透光）

  // ── 8. 环境反射 ──
  envirLightStrength: 1.0,

  // ── 9. 阴影 ──
  shadowIntensity: 0.2, // 作者 0.2

  // ── 10. Foam ──
  foamColor: [1.0, 1.0, 1.0],
  foamUVScale: 0.5, // Mesh 中的 2m 为一个采样周期
  foamRoughness: 0.2,

  // ---- 11. Fog ----
  fogColor: [0.7, 0.78, 0.85], // horizon 蓝灰
  fogDensity: 0.004, // = 1/256m
  fogPower: 1.0, // 标准 exp fog

  // ---- 12. 近/远法线过渡 ----
  varMaskRange: 3.0,
  varMaskPower: 3.0,
  varMaskTexScale: 2.0,

  // ── 13. 远近距离衰减（相机距离，与几何方法无关）──
  displaceDepthAttenuation: 10.0,

  // ── 14. 表面缩放（任何有 normal/height 的水都能用）──
  normalStrength: 0.2,
  heightStrength: 1.0
}

/** FFT Ocean 默认值 */
export const FFT_OCEAN_MATERIAL_DEFAULTS: Required<FFTOceanMaterialConfig> = {
  ...WATER_MATERIAL_DEFAULTS,

  shortWaveGeometryStrength: 1,
  longWaveHeightStrength: 1,
  localEmeraldStrength: 0,
  shortWaveNormalStrength: 1
}
