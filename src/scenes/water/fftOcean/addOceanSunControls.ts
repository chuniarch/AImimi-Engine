import type { FolderApi } from 'tweakpane'

export interface OceanSunControls {
  sunIntensity: number
  sunAzimuth: number
  sunElevation: number
}

/** 同一个状态驱动方向光；角度 UI 与天气预设共用。 */
export function addOceanSunControls(
  folder: FolderApi,
  state: OceanSunControls,
  onChange: () => void
): void {
  folder
    .addBinding(state, 'sunIntensity', {
      label: 'sun strength',
      min: 0,
      max: 3,
      step: 0.05
    })
    .on('change', onChange)
  // step 会在 refresh 时量化并写回角度；显示格式与拖动速度不应改写天气的精确方向。
  folder
    .addBinding(state, 'sunAzimuth', {
      label: 'sun azimuth (deg)',
      min: -180,
      max: 180,
      keyScale: 0.1,
      pointerScale: 0.1,
      format: (value) => value.toFixed(1)
    })
    .on('change', onChange)
  folder
    .addBinding(state, 'sunElevation', {
      label: 'sun elevation (deg)',
      min: 1,
      max: 89,
      keyScale: 0.1,
      pointerScale: 0.1,
      format: (value) => value.toFixed(1)
    })
    .on('change', onChange)
}
