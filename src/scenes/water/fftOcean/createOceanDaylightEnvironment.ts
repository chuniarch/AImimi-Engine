import { TextureCreationError } from '@/errors/EngineError/TextureError/TextureCreationError'
import { SkyboxMaterial } from '@/materials/environment/SkyboxMaterial'
import { SkyboxMesh } from '@/objects/SkyboxMesh'
import { MeshRenderer } from '@/renderers/MeshRenderer'
import { Shader } from '@/shaders/Shader'
import { ShaderPaths } from '@/shaders/_config/shaderPaths'
import { OCEAN_WEATHER_PRESETS, type OceanSkyConfig } from './_config/oceanWeatherPresets'

import { createOceanSkyFaces } from './oceanSky'
export { OCEAN_DAYLIGHT_SUN_DIRECTION, sampleOceanDaylightRadiance } from './oceanSky'

/**
 * 烘焙静态 FLOAT cubemap，并交还纹理所有权；不改外部 active unit 或 cube binding。
 * @param resolution POT 面尺寸；本场景默认 256，不需要逐帧烘焙。
 * @remarks [DESIGN-WEIGHT:3][ocean-sky-reflection-common-source]
 * 数据已经线性化，不得再次做 sRGB 解码。预滤波和天空材质借用这同一对象。
 */
export function createOceanDaylightCubemap(
  gl: WebGLRenderingContext,
  resolution = 256,
  config: OceanSkyConfig = OCEAN_WEATHER_PRESETS.daylight.sky
): WebGLTexture {
  const faces = createOceanSkyFaces(resolution, config)
  const texture = gl.createTexture()
  if (texture === null) throw new TextureCreationError('TEXTURE_CUBE_MAP')
  const previous = gl.getParameter(gl.TEXTURE_BINDING_CUBE_MAP) as WebGLTexture | null
  try {
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture)
    for (let face = 0; face < 6; face++) {
      const data = faces[face]!.data
      gl.texImage2D(
        gl.TEXTURE_CUBE_MAP_POSITIVE_X + face,
        0,
        gl.RGBA,
        resolution,
        resolution,
        0,
        gl.RGBA,
        gl.FLOAT,
        data
      )
    }
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return texture
  } catch (error) {
    gl.deleteTexture(texture)
    throw error
  } finally {
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, previous)
  }
}

/** 为 FFT Ocean 创建日光天空显示器；不替换其他作业使用的 HDR/EXR 加载路径。 */
export async function createOceanDaylightEnvironment(gl: WebGLRenderingContext) {
  const cubemap = createOceanDaylightCubemap(gl)
  const mesh = new SkyboxMesh(gl, 'Ocean daylight sky')
  const material = new SkyboxMaterial('Ocean daylight sky', {
    skyboxMap: cubemap,
    isHDR: 1,
    exposure: 0.8
  })
  try {
    const shader = await Shader.createShader(
      gl,
      ShaderPaths.SKYBOX_VERTEX,
      ShaderPaths.SKYBOX_FRAGMENT
    )
    const renderer = new MeshRenderer(gl, mesh, material, shader, 'Ocean daylight sky')
    renderer.receiveShadow = false
    renderer.castShadow = false
    return { renderer, cubemap }
  } catch (error) {
    mesh.dispose()
    gl.deleteTexture(cubemap)
    throw error
  }
}
