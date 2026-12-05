import type { WaterMaterialConfig } from './WaterMaterialConfig'

/** FFT Ocean 特有参数 */
export interface FFTOceanMaterialConfig extends WaterMaterialConfig {
  /** 第三、第四层 XYZ 位移的额外增益；独立于层混合权重和着色法线。 */
  shortWaveGeometryStrength?: number
  /** 前两层竖直高度与对应着色坡度的同步增益；水平位移保持原值。 */
  longWaveHeightStrength?: number
  /** 波谷与弱波峰的局部透亮增量；0 完全恢复原水体着色。 */
  localEmeraldStrength?: number
  /** 第三、第四层着色坡度的额外增益；不会改变网格位移。 */
  shortWaveNormalStrength?: number

  // FFT 输出纹理（由 ComputePass 绑定，初始为 null）
  displacementMap?: WebGLTexture | null
  gradientMap?: WebGLTexture | null
  dispDerivativeMap?: WebGLTexture | null
}
