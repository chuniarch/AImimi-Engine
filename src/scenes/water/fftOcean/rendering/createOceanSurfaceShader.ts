import { ShaderModule } from '@/rendering/resources/ShaderModule'
import vertex from '@/shaders/water/fftOcean/vertex-multi-layers.vert?raw'
import fragment from '@/shaders/water/fftOcean/fragment-multi-layers.frag?raw'

/** 复用现有光学模型；适配顶点语义及泡沫图片的上传方向，计算纹理保持原方向。 */
export function createOceanSurfaceShader(
  filteredGeometry = false,
  openWater = false,
  surfaceFragment = fragment
): ShaderModule {
  return new ShaderModule({
    name: 'ocean/surface',
    language: 'glsl-es-100',
    vertexSource: (filteredGeometry ? '#define OCEAN_FILTERED_GEOMETRY\n' + vertex : vertex)
      .replace(/\baVertexPosition\b/g, 'position')
      .replace(/\baTextureCoord\b/g, 'uv'),
    // 旧 Texture.createFromImage 使用 UNPACK_FLIP_Y=true；新 Backend 固定不翻转。
    // 只对图片采样反转 V，两次颗粒采样都处理；IFFT/Assembly 纹理不受影响。
    fragmentSource: (filteredGeometry
      ? (openWater ? '#define OCEAN_OPEN_WATER\n' : '') +
        '#define OCEAN_LOCAL_EMERALD\n' +
        surfaceFragment
      : surfaceFragment
    ).replace(/texture2D\(uFoamMap, (\w+)\)/g, 'texture2D(uFoamMap, vec2($1.x, 1.0 - $1.y))'),
    requiresShaderTextureLod: true,
    requiresStandardDerivatives: true,
    // 位移图同时被顶点和片元阶段读取，必须分别计入两个阶段的纹理单元预算。
    textureUsage: {
      uDisplacementMap0: 'both',
      uDisplacementMap1: 'both',
      uDisplacementMap2: 'both',
      uDisplacementMap3: 'both',
      ...(filteredGeometry
        ? ({
            uGeometryDisplacementMap0: 'vertex',
            uGeometryDisplacementMap1: 'vertex',
            uGeometryDisplacementMap2: 'vertex',
            uGeometryDisplacementMap3: 'vertex'
          } as const)
        : {})
    },
    builtInUniforms: {
      modelMatrix: 'uModelMatrix',
      viewMatrix: 'uViewMatrix',
      projectionMatrix: 'uProjectionMatrix',
      worldNormalMatrix: 'uNormalMatrix',
      cameraPosition: 'uCameraPos'
    }
  })
}
