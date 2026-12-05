import type { Material } from '@/rendering/resources/Material'
import type { Texture2D } from '@/rendering/resources/Texture2D'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import crestHeight from '@/shaders/water/fftOcean/swellSea/crest-height.glsl?raw'
import { crestHeightBand, defaultCrestSpacing, swellSeaMesh } from './waves'
import { swellSeaAppearance } from './appearance'
import vertex from '@/shaders/water/fftOcean/swellSea/surface.vert?raw'
import fragment from '@/shaders/water/fftOcean/swellSea/surface.frag?raw'

// GLSL ES requires extension directives to precede the shared declarations.
const vertexPreamble = `#extension GL_EXT_shader_texture_lod : enable
precision highp sampler2D;
const float firstRingRadius = float(${swellSeaMesh.centralSize / 2});
const float horizonRingGrowth = float(${swellSeaMesh.horizonGrowth});`
const fragmentPreamble = `#extension GL_EXT_shader_texture_lod : require
#extension GL_OES_standard_derivatives : require
precision highp float;
precision highp sampler2D;
precision highp samplerCube;`

export function createSwellSeaSurfaceShader(): ShaderModule {
  return new ShaderModule({
    name: 'ocean/swell-sea/surface',
    language: 'glsl-es-100',
    vertexSource: [vertexPreamble, crestHeight, vertex].join('\n'),
    fragmentSource: [fragmentPreamble, crestHeight, fragment].join('\n'),
    requiresShaderTextureLod: true,
    requiresStandardDerivatives: true,
    textureUsage: {
      uDisplacementMap0: 'both',
      uDisplacementMap1: 'both',
      uGeometryDisplacementMap0: 'vertex',
      uGeometryDisplacementMap1: 'vertex'
    },
    builtInUniforms: {
      modelMatrix: 'uModelMatrix',
      viewMatrix: 'uViewMatrix',
      projectionMatrix: 'uProjectionMatrix',
      cameraPosition: 'uCameraPos'
    }
  })
}

export function bindSwellSeaSurfaceParameters(
  material: Material,
  emptyHistory: Texture2D,
  detailPeriod: number
): void {
  material.setParameters({
    uWaterTint: { type: 'vec3', value: swellSeaAppearance.waterTint },
    uBaseRoughness: { type: 'float', value: swellSeaAppearance.roughness },
    uSunReflectionTint: { type: 'vec3', value: swellSeaAppearance.sunReflectionTint },
    uFoamAmbientTint: { type: 'vec3', value: swellSeaAppearance.foamAmbientTint },
    uFoamSunTint: { type: 'vec3', value: swellSeaAppearance.foamSunTint },
    uViewMode: { type: 'int', value: 0 },
    uBreakers: { type: 'texture2D', value: emptyHistory },
    uFoamDomain: {
      type: 'vec3',
      value: [0, 0, detailPeriod * defaultCrestSpacing]
    },
    uCrestSpacing: { type: 'float', value: defaultCrestSpacing },
    uCrestHeightBand: {
      type: 'vec3',
      value: [crestHeightBand.nearMetres, crestHeightBand.farMetres, crestHeightBand.farGain]
    }
  })
}
