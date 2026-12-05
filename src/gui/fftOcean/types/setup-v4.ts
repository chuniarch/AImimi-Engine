import type { FFTOceanFoamParameterKey } from '@/simulation/ocean/fft/types/FFTOceanLayerRuntimeConfig'
import type { MaterialParameter } from '@/rendering/resources/materialParameters'
import type { FFTOceanConfig } from '@/scenes/water/fftOcean/types/FFTOceanConfig-MultiLayers'
// import { Spectrum } from '@/simulation/ocean/spectrums/Spectrum'

/**
 * 由 Scene 负责完成 Spectrum 创建、InitialSpectrum 生成和 ComputePass 更新。
 */
export type RebuildLayerSpectrum = (layerIndex: number) => void

/**
 * FFT Ocean GUI v4 的 deps 类型（基于 Tweakpane）
 *
 * 与 v3（dat.GUI）的区别仅在 GUI 句柄类型；其他依赖完全一致。
 * pane 由 Engine 在 init 阶段创建并通过 SceneContext 传入。
 */
export interface FFTOceanGUIDeps {
  /** 场景恢复基准并刷新绑定期间，忽略由 refresh 合成的参数变更。 */
  isRestoringAppearance?: () => boolean
  config: FFTOceanConfig
  setMaterialParameters(
    parameters: Record<string, Extract<MaterialParameter, { type: 'float' | 'vec3' }>>
  ): void
  computePass: {
    setLayerChoppiness(index: number, value: [number, number]): void
    setLayerFoamParameter(index: number, key: FFTOceanFoamParameterKey, value: number): void
  }
  registerCleanup?: (cleanup: () => void) => void
  // spectrum: Spectrum
  rebuildLayerSpectrum: RebuildLayerSpectrum
}
