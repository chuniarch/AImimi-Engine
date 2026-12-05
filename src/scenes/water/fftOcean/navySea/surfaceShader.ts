import type { Material } from '@/rendering/resources/Material'
import type { Texture2D } from '@/rendering/resources/Texture2D'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import vertex from '@/shaders/water/fftOcean/navySea/surface.vert?raw'
import fragment from '@/shaders/water/fftOcean/navySea/surface.frag?raw'
import whitecaps from '@/shaders/water/fftOcean/openSea/whitecaps.glsl?raw'
import { navySeaAppearance } from './appearance'
import { navySeaStartTime } from './settings'
import { navySeaMesh } from './waves'

const firstRing = `const float firstRingRadius = float(${navySeaMesh.centralSize / 2});`

export function createNavySeaSurfaceShader(): ShaderModule {
  return new ShaderModule({
    name: 'ocean/navy-sea/surface',
    language: 'glsl-es-100',
    vertexSource: `#extension GL_EXT_shader_texture_lod : enable
precision highp float;
precision highp sampler2D;
${firstRing}
const float ringGrowth = float(${navySeaMesh.horizonGrowth});
${vertex}`,
    fragmentSource: `#extension GL_EXT_shader_texture_lod : require
#extension GL_OES_standard_derivatives : require
precision highp float;
precision highp sampler2D;
precision highp samplerCube;
${firstRing}
const float scatteringLoopSeconds = float(${navySeaAppearance.scatteringLoopSeconds});
${fragment.replace('// INCLUDE whitecaps.glsl', whitecaps)}`,
    requiresShaderTextureLod: true,
    requiresStandardDerivatives: true,
    textureUsage: {
      uDisplacementMap0: 'both',
      uDisplacementMap1: 'both',
      uDisplacementMap2: 'both',
      uDisplacementMap3: 'vertex',
      uGeometryDisplacementMap0: 'vertex',
      uGeometryDisplacementMap1: 'vertex',
      uGeometryDisplacementMap2: 'vertex',
      uGeometryDisplacementMap3: 'vertex'
    },
    builtInUniforms: {
      modelMatrix: 'uModelMatrix',
      viewMatrix: 'uViewMatrix',
      projectionMatrix: 'uProjectionMatrix',
      cameraPosition: 'uCameraPos'
    }
  })
}

export function bindNavySeaSurfaceParameters(material: Material, pores: Texture2D): void {
  material.setParameters({
    uWaterTint: { type: 'vec3', value: navySeaAppearance.waterTint },
    uLitWaterTint: { type: 'vec3', value: navySeaAppearance.litWaterTint },
    uShadedWaterTint: { type: 'vec3', value: navySeaAppearance.shadedWaterTint },
    uSkyFillTint: { type: 'vec3', value: navySeaAppearance.skyFillTint },
    uOvercastReflectionTint: { type: 'vec3', value: navySeaAppearance.overcastReflectionTint },
    uSunwardReflectionTint: { type: 'vec3', value: navySeaAppearance.sunwardReflectionTint },
    uBaseRoughness: { type: 'float', value: navySeaAppearance.roughness },
    uSunReflectionGain: { type: 'float', value: navySeaAppearance.sunReflectionGain },
    uJadeSampleDepthMeters: { type: 'float', value: navySeaAppearance.jadeSampleDepthMeters },
    uLightEntryDistancesMeters: {
      type: 'vec2',
      value: navySeaAppearance.lightEntryDistancesMeters
    },
    uJadeBodyFilter: { type: 'vec3', value: navySeaAppearance.jadeBodyFilter },
    uJadeTint: { type: 'vec3', value: navySeaAppearance.jadeTint },
    uJadeStrength: { type: 'float', value: navySeaAppearance.jadeStrength },
    uPores: { type: 'texture2D', value: pores },
    uWetFoamLightGain: { type: 'float', value: navySeaAppearance.wetFoamLightGain },
    uViewMode: { type: 'int', value: 0 },
    uWaveTime: { type: 'float', value: navySeaStartTime }
  })
}
