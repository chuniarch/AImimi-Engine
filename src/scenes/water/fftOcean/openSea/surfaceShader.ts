import foam from '@/shaders/water/fftOcean/openSea/whitecaps.glsl?raw'
import type { Material } from '@/rendering/resources/Material'
import type { Texture2D } from '@/rendering/resources/Texture2D'
import fragment from '@/shaders/water/fftOcean/openSea/surface.frag?raw'
import { createOceanSurfaceShader } from '../rendering/createOceanSurfaceShader'
import { openSeaAppearance } from './appearance'

export function createOpenSeaSurfaceShader() {
  return createOceanSurfaceShader(true, true, fragment.replace('// INCLUDE whitecaps.glsl', foam))
}

export function bindOpenSeaSurfaceParameters(material: Material, pores: Texture2D): void {
  material.setParameters({
    uWaterTint: { type: 'vec3', value: openSeaAppearance.waterTint },
    uLitWaterTint: { type: 'vec3', value: openSeaAppearance.litWaterTint },
    uSunReflectionTint: { type: 'vec3', value: openSeaAppearance.sunReflectionTint },
    uJadeStrength: { type: 'float', value: openSeaAppearance.jadeStrength },
    uJadeSampleDepthMeters: {
      type: 'float',
      value: openSeaAppearance.jadeSampleDepthMeters
    },
    uJadeTint: { type: 'vec3', value: openSeaAppearance.jadeTint },
    uPores: { type: 'texture2D', value: pores },
    uWetFoamLightGain: { type: 'float', value: openSeaAppearance.wetFoamLightGain },
    uViewMode: { type: 'int', value: 0 },
    uSeaTime: { type: 'float', value: 0 }
  })
}
