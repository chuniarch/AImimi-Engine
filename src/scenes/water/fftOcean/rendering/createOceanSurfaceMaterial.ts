import { assertOceanEnvironmentBlock } from './OceanEnvironmentBlock'
import { assertOceanLightBlock } from './OceanLightingPass'
import { Material, type MaterialParameter } from '@/rendering/resources/Material'
import type { ShaderModule } from '@/rendering/resources/ShaderModule'
import { FFT_OCEAN_MATERIAL_DEFAULTS } from '@/materials/water/_config/defaults'
import type { FFTOceanMaterialConfig } from '@/materials/water/types/FFTOceanMaterialConfig'
import type { OceanSurfaceInputs } from './OceanSurfaceInputs'

/** 这里只接收数值外观配置；纹理通过单独的逻辑资源输入提供。 */
export type OceanSurfaceConfig = Pick<
  FFTOceanMaterialConfig,
  | 'useEnvironmentMap'
  | 'useFoam'
  | 'useFog'
  | 'refractiveIndex'
  | 'ambientColor'
  | 'roughness'
  | 'foamRoughness'
  | 'wavePeakScatterStrength'
  | 'scatterStrength'
  | 'scatterShadowStrength'
  | 'ambientDensity'
  | 'scatterColor'
  | 'scatterPeakColor'
  | 'shadowIntensity'
  | 'heightStrength'
  | 'envirLightStrength'
  | 'normalStrength'
  | 'shortWaveGeometryStrength'
  | 'longWaveHeightStrength'
  | 'localEmeraldStrength'
  | 'shortWaveNormalStrength'
  | 'displaceDepthAttenuation'
  | 'varMaskRange'
  | 'varMaskPower'
  | 'varMaskTexScale'
  | 'foamUVScale'
  | 'foamColor'
  | 'fogColor'
  | 'fogDensity'
  | 'fogPower'
>

/**
 * 为现有四层海面 GLSL 创建新 Material，调用者取得材质的释放责任。
 * Shader、FFT 输出、泡沫和环境纹理均为借用，分别由 Scene 或生产者持有。
 * 矩阵和相机参数逐 draw 提供，不存进可共享的 Material。
 */
export function createOceanSurfaceMaterial(
  shader: ShaderModule,
  input: OceanSurfaceInputs,
  config: OceanSurfaceConfig = {}
): Material {
  assertOceanLightBlock(input.lighting)
  assertOceanEnvironmentBlock(input.environment)
  if (input.layers.length !== 4)
    throw new RangeError('Ocean surface shader requires exactly four layers')
  const p = { ...FFT_OCEAN_MATERIAL_DEFAULTS, ...config }
  const parameters: Record<string, MaterialParameter> = {
    uUseEnvironmentMap: { type: 'int', value: p.useEnvironmentMap },
    uUseFoam: { type: 'int', value: p.useFoam },
    uUseFog: { type: 'int', value: p.useFog },
    uRefractiveIndex: { type: 'float', value: p.refractiveIndex },
    uAmbientColor: { type: 'vec3', value: p.ambientColor },
    uRoughness: { type: 'float', value: p.roughness },
    uFoamRoughness: { type: 'float', value: p.foamRoughness },
    uWavePeakScatterStrength: { type: 'float', value: p.wavePeakScatterStrength },
    uScatterStrength: { type: 'float', value: p.scatterStrength },
    uScatterShadowStrength: { type: 'float', value: p.scatterShadowStrength },
    uAmbientDensity: { type: 'float', value: p.ambientDensity },
    uScatterColor: { type: 'vec3', value: p.scatterColor },
    uScatterPeakColor: { type: 'vec3', value: p.scatterPeakColor },
    uShadowIntensity: { type: 'float', value: p.shadowIntensity },
    uHeightStrength: { type: 'float', value: p.heightStrength },
    uEnvirLightStrength: { type: 'float', value: p.envirLightStrength },
    uNormalStrength: { type: 'float', value: p.normalStrength },
    uDisplaceDepthAttenuation: { type: 'float', value: p.displaceDepthAttenuation },
    uVarMaskRange: { type: 'float', value: p.varMaskRange },
    uVarMaskPower: { type: 'float', value: p.varMaskPower },
    uVarMaskTexScale: { type: 'float', value: p.varMaskTexScale },
    uFoamUVScale: { type: 'float', value: p.foamUVScale },
    uFoamColor: { type: 'vec3', value: p.foamColor },
    uFogColor: { type: 'vec3', value: p.fogColor },
    uFogDensity: { type: 'float', value: p.fogDensity },
    uFogPower: { type: 'float', value: p.fogPower },
    uFoamMap: { type: 'texture2D', value: input.foam },
    // 沿用当前海面场景的初始光学值；GUI 的接线在后续阶段完成。
    uOpticsBottomY: { type: 'float', value: -50 },
    uOpticsExtinction: { type: 'vec3', value: [0.35, 0.1, 0.045] },
    uOpticsDeepScatterRadiance: { type: 'vec3', value: [0.002, 0.045, 0.055] },
    uOpticsUseSunScatter: { type: 'int', value: 1 },
    uOpticsScatteringAlbedo: { type: 'vec3', value: [0.15, 0.55, 0.65] },
    uOpticsPhaseG: { type: 'float', value: 0.5 },
    uOpticsBulkLightDepth: { type: 'float', value: 4 },
    uOpticsCrestLightDepth: { type: 'float', value: 0.35 },
    uOpticsCrestHeight: { type: 'float', value: 1.5 },
    uOpticsCheckerSize: { type: 'float', value: 2 },
    uOpticsUseChecker: { type: 'int', value: 0 },
    uOpticsBottomRadianceA: { type: 'vec3', value: [0.55, 0.45, 0.3] },
    uOpticsBottomRadianceB: { type: 'vec3', value: [0.06, 0.07, 0.08] },
    uOpticsDebugMode: { type: 'int', value: 0 },
    uSlopeVarianceStrength: { type: 'float', value: 0 },
    uLongWaveHeightStrength: { type: 'float', value: p.longWaveHeightStrength },
    uLocalEmeraldStrength: { type: 'float', value: p.localEmeraldStrength },
    // Scene 的局部外观 Pass 在第一次绘制前替换；这里借用有效的零场。
    uEmeraldMask: { type: 'texture2D', value: input.layers[0]!.displacement },
    uEmeraldDomainSize: { type: 'float', value: input.layers[0]!.size },
    uShortWaveGeometryStrength: { type: 'float', value: p.shortWaveGeometryStrength },
    uUseCompleteDerivatives: { type: 'int', value: 0 },
    uSunShortWaveNormalScale: { type: 'float', value: 1 },
    uShortWaveGainsInSpectrum: { type: 'int', value: 0 },
    uLayerResolution: { type: 'vec4', value: [512, 512, 512, 512] },
    uShortWaveNormalStrength: { type: 'float', value: p.shortWaveNormalStrength },
    uFoamCoverageThreshold: { type: 'float', value: 0.025 },
    uFoamCoverageSoftness: { type: 'float', value: 0.08 },
    uFoamCoverageStrength: { type: 'float', value: 1.2 }
  }
  input.layers.forEach((layer, index) => {
    if (!Number.isFinite(layer.size) || layer.size <= 0 || !Number.isFinite(layer.contribute)) {
      throw new RangeError('Ocean layer size must be positive and contribution must be finite')
    }
    parameters['uDisplacementMap' + index] = { type: 'texture2D', value: layer.displacement }
    parameters['uGradientMap' + index] = { type: 'texture2D', value: layer.gradient }
    parameters['uDispDerivativeMap' + index] = { type: 'texture2D', value: layer.derivatives }
    parameters['uLayerSize' + index] = { type: 'float', value: layer.size }
    parameters['uLayerChoppiness' + index] = { type: 'vec2', value: [1, 1] }
    parameters['uLayerContribute' + index] = { type: 'float', value: layer.contribute }
  })
  return new Material({
    shaderModule: shader,
    blocks: [input.lighting, input.environment],
    parameters,
    state: {
      depthTest: true,
      depthWrite: true,
      depthFunction: 'less-equal',
      cullMode: 'none',
      dither: true
    }
  })
}
