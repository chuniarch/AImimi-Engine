import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import fragmentSource from '@/shaders/water/fftOcean/fragment-multi-layers.frag?raw'
import vertexSource from '@/shaders/water/fftOcean/vertex-multi-layers.vert?raw'

type Pair = readonly [number, number]
type Triple = readonly [number, number, number]
type Quad = readonly [number, number, number, number]

interface ProbeInput {
  readonly point: Triple
  readonly normal: Triple
  readonly view: Triple
  readonly bottomY: number
  readonly eta: number
  readonly extinction: Triple
  readonly scatter: Triple
  readonly bottomA: Triple
  readonly bottomB: Triple
  readonly cellSize: number
  readonly useChecker: boolean
}

/** 提取正式海面实际调用的函数；与独立手算值比较，不复制一份 CPU 实现。 */
function extractOpticsFunctions(): string {
  const start = fragmentSource.indexOf('vec3 ACESFilm(')
  const end = fragmentSource.indexOf('// ==================== Sample: layer size method')
  if (start < 0 || end <= start) throw new Error('Cannot locate production water optics functions')
  return fragmentSource.slice(start, end)
}

describe('FFT water optics real WebGL1', () => {
  let gl: WebGLRenderingContext
  let program: WebGLProgram
  let surfaceProgram: WebGLProgram
  let framebuffer: WebGLFramebuffer
  let texture: WebGLTexture
  let buffer: WebGLBuffer

  /** 编译与链接错误保留实际日志，不把失败的 WebGL 对象当成通过。 */
  function createProgram(vertex: string, fragment: string): WebGLProgram {
    const sources = [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment]
    ] as const
    const compiled: WebGLShader[] = []
    const result = gl.createProgram()
    if (result === null) throw new Error('createProgram returned null')
    try {
      for (const [type, source] of sources) {
        const shader = gl.createShader(type)
        if (shader === null) throw new Error('createShader returned null')
        compiled.push(shader)
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader compilation failed')
        }
        gl.attachShader(result, shader)
      }
      gl.linkProgram(result)
      if (!gl.getProgramParameter(result, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(result) ?? 'Program link failed')
      }
      return result
    } catch (error) {
      gl.deleteProgram(result)
      throw error
    } finally {
      for (const shader of compiled) gl.deleteShader(shader)
    }
  }

  beforeAll(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 2
    canvas.height = 2
    const context = canvas.getContext('webgl', { antialias: false, depth: false })
    if (context === null) throw new Error('WebGL1 is required for the FFT optical probe')
    gl = context
    for (const extension of [
      'OES_standard_derivatives',
      'EXT_shader_texture_lod',
      'OES_texture_float',
      'WEBGL_color_buffer_float'
    ]) {
      if (gl.getExtension(extension) === null) throw new Error('Missing extension: ' + extension)
    }
    program = createProgram(
      `attribute vec2 position;
       void main() { gl_Position = vec4(position, 0.0, 1.0); }`,
      `#extension GL_OES_standard_derivatives : enable
       precision highp float;
       const float PI = 3.14159265;
       uniform vec3 probePoint;
       uniform vec3 probeNormal;
       uniform vec3 probeView;
       uniform int probeOutput;
       uniform float uRefractiveIndex;
       uniform float uOpticsBottomY;
       uniform float uOpticsCheckerSize;
       uniform int uOpticsUseChecker;
       uniform vec3 uOpticsExtinction;
       uniform vec3 uOpticsDeepScatterRadiance;
       uniform vec3 uOpticsBottomRadianceA;
       uniform vec3 uOpticsBottomRadianceB;
       uniform int uOpticsUseSunScatter;
       uniform vec3 uOpticsScatteringAlbedo;
       uniform float uOpticsPhaseG;
       uniform float uOpticsBulkLightDepth;
       uniform float uOpticsCrestLightDepth;
       uniform float uOpticsCrestHeight;
       uniform float uDisplayExposure;
       uniform int uDisplayToneMapping;
       uniform float uWavePeakScatterStrength;
       uniform vec3 uScatterPeakColor;
       ${extractOpticsFunctions()}
       void main() {
         WaterOpticsResult r = evaluateWaterOptics(probePoint, probeNormal, probeView);
         if (probeOutput == 0) {
           gl_FragColor = vec4(r.pathLength, r.valid ? 1.0 : 0.0,
             waterOpticsFresnel(probeNormal, probeView), 1.0);
         } else if (probeOutput == 1) {
           gl_FragColor = vec4(r.transmittance, 1.0);
         } else if (probeOutput == 2) {
           gl_FragColor = vec4(r.bottomRadiance, 1.0);
         } else {
           gl_FragColor = vec4(r.underwaterRadiance, 1.0);
         }
       }`
    )
    /**
     * 用受控的水平三角形驱动完整正式 fragment。
     * 这样测试会经过 main 中的法线修正、有效性判断和显示分支，
     * 遗漏实际接线时不能仅靠辅助函数测试获得通过。
     */
    surfaceProgram = createProgram(
      `attribute vec2 position;
       uniform float geometryScale;
       uniform float probeWaveHeight;
       uniform float probeClipWeight;
       varying vec3 vWorldPosition;
       varying vec2 vWorldXZ;
       varying vec2 vSampleWorldXZ;
       varying float vWaveHeight;
       varying float vClipDepth;
       varying float vDisplacementY;
       void main() {
         vWorldPosition = vec3(position.x * geometryScale, 1.0, position.y * geometryScale);
         vWorldXZ = vWorldPosition.xz;
         vSampleWorldXZ = vWorldPosition.xz;
         vWaveHeight = probeWaveHeight;
         vClipDepth = probeClipWeight;
         vDisplacementY = 0.0;
         gl_Position = vec4(position, 0.0, 1.0);
       }`,
      fragmentSource
    )
    const target = gl.createFramebuffer()
    const color = gl.createTexture()
    const vertices = gl.createBuffer()
    if (target === null || color === null || vertices === null)
      throw new Error('Cannot create the optical readback fixture')
    framebuffer = target
    texture = color
    buffer = vertices
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 2, 2, 0, gl.RGBA, gl.FLOAT, null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.useProgram(program)
    const position = gl.getAttribLocation(program, 'position')
    gl.enableVertexAttribArray(position)
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
    gl.viewport(0, 0, 2, 2)
    expect(gl.getError()).toBe(gl.NO_ERROR)
  })

  afterAll(() => {
    if (gl === undefined) return
    gl.deleteBuffer(buffer)
    gl.deleteTexture(texture)
    gl.deleteFramebuffer(framebuffer)
    gl.deleteProgram(program)
    gl.deleteProgram(surfaceProgram)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  })

  /**
   * 完整重置输入，避免测试间共享 uniform 状态。
   * FLOAT 附件保留大于 1 的米数，不能用 RGBA8 截断后冒充精确光程。
   */
  function probe(output: number, changes: Partial<ProbeInput> = {}): Float32Array {
    const input: ProbeInput = {
      point: [0, 1, 0.5],
      normal: [0, 1, 0],
      view: [0, 1, 0],
      bottomY: -4,
      eta: 4 / 3,
      extinction: [0.35, 0.1, 0.045],
      scatter: [0.003, 0.025, 0.04],
      bottomA: [0.55, 0.45, 0.3],
      bottomB: [0.06, 0.07, 0.08],
      cellSize: 2,
      useChecker: true,
      ...changes
    }
    gl.useProgram(program)
    const location = (name: string): WebGLUniformLocation => {
      const value = gl.getUniformLocation(program, name)
      if (value === null) throw new Error('Missing probe uniform: ' + name)
      return value
    }
    const vec3 = (name: string, value: Triple): void =>
      gl.uniform3f(location(name), value[0], value[1], value[2])
    vec3('probePoint', input.point)
    vec3('probeNormal', input.normal)
    vec3('probeView', input.view)
    vec3('uOpticsExtinction', input.extinction)
    vec3('uOpticsDeepScatterRadiance', input.scatter)
    vec3('uOpticsBottomRadianceA', input.bottomA)
    vec3('uOpticsBottomRadianceB', input.bottomB)
    gl.uniform1f(location('uRefractiveIndex'), input.eta)
    gl.uniform1f(location('uOpticsBottomY'), input.bottomY)
    gl.uniform1f(location('uOpticsCheckerSize'), input.cellSize)
    // 旧实现没有消费该 uniform 时位置为 null；WebGL 的空位置写入是 no-op。
    // 棋盘关闭测试因此会在旧实现上得到错误图案，而不是因缺少 API 提前报错。
    gl.uniform1i(gl.getUniformLocation(program, 'uOpticsUseChecker'), Number(input.useChecker))
    gl.uniform1i(location('probeOutput'), output)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    const pixel = new Float32Array(4)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel)
    expect(gl.getError()).toBe(gl.NO_ERROR)
    expect([...pixel].every(Number.isFinite)).toBe(true)
    return pixel
  }

  /**
   * 为完整水面 shader 提供已知梯度和实际几何导数，读取左下角片元。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][water-optics-normal-integration-test]
   * 2×2 viewport 左下角的世界位置是 (-scale/2, 1, -scale/2)。
   * camera = 该位置 + viewOffset，因而观察方向可以独立手算。
   * 关闭环境、方向光、泡沫和雾，使黑色或洋红色不能冒充正常水下贡献。
   */
  function probeSurface(
    options: {
      readonly slope?: readonly [number, number]
      readonly viewOffset?: Triple
      readonly geometryScale?: number
      readonly outputMode?: number
      readonly lightDirection?: Triple
      readonly lightRadiance?: Triple
      readonly extinction?: Triple
      readonly ambientScatter?: Triple
      readonly bottomRadiance?: Triple
      readonly sunScatter?: boolean
      readonly scatteringAlbedo?: Triple
      readonly phaseG?: number
      readonly bulkLightDepth?: number
      readonly crestLightDepth?: number
      readonly crestHeight?: number
      readonly jacobian?: number
      readonly crestStrength?: number
      readonly waveHeight?: number
      readonly bottomY?: number
      readonly roughness?: number
      readonly clipWeight?: number
      readonly gradientMips?: boolean
      readonly slopeSecondMoment?: number
      readonly mipSecondMoment?: number
      readonly shortWaveNormalStrength?: number
      readonly rawDerivatives?: Quad
      readonly rawDerivativeTexels?: readonly Quad[]
      readonly rawSecondMoments?: Pair
      readonly choppiness?: Pair
      readonly sunShortWaveNormalScale?: number
      readonly useEnvironment?: boolean
      readonly additionalLayer?: number
      readonly varMaskRange?: number
      readonly varianceStrength?: number
      readonly layerWeight?: number
      readonly activeLayer?: number
      readonly foamHistory?: number
      readonly foamPattern?: number
      readonly foamStrength?: number
      readonly exposure?: number
      readonly toneMapping?: number
      readonly showFog?: boolean
      readonly fogDensity?: number
      readonly fogPower?: number
      readonly fogColor?: Triple
      readonly showFoam?: boolean
    } = {}
  ): Float32Array {
    const {
      slope = [0, 0],
      viewOffset = [0, 3, 0],
      geometryScale = 1,
      outputMode = 0,
      lightDirection = [0, 1, 0],
      lightRadiance = [0, 0, 0],
      extinction = [0.35, 0.1, 0.045],
      ambientScatter = [0.003, 0.025, 0.04],
      bottomRadiance = [0.3, 0.3, 0.3],
      sunScatter = false,
      scatteringAlbedo = [0.15, 0.55, 0.65],
      phaseG = 0.5,
      bulkLightDepth = 4,
      crestLightDepth = 0.35,
      crestHeight = 3,
      jacobian = 1,
      crestStrength = 0,
      waveHeight = 0,
      bottomY = -4,
      roughness = 0.05,
      clipWeight = 1,
      gradientMips = false,
      slopeSecondMoment = slope[0] ** 2 + slope[1] ** 2,
      mipSecondMoment = 0,
      shortWaveNormalStrength = 1,
      rawDerivatives,
      rawDerivativeTexels,
      rawSecondMoments,
      choppiness = [1, 1],
      sunShortWaveNormalScale = 1,
      useEnvironment = false,
      additionalLayer,
      varMaskRange = 0,
      varianceStrength = 1,
      layerWeight = 1,
      activeLayer = 0,
      foamHistory = 0,
      foamPattern = 1,
      foamStrength = 1,
      exposure = 0.8,
      toneMapping = 1,
      showFog = false,
      fogDensity = 0.1,
      fogPower = 1,
      fogColor = [0.2, 0.4, 0.6],
      showFoam = false
    } = options
    const textures: WebGLTexture[] = []
    const createTexture = (): WebGLTexture => {
      const value = gl.createTexture()
      if (value === null) throw new Error('Cannot create surface probe texture')
      textures.push(value)
      return value
    }
    const location = (name: string): WebGLUniformLocation | null =>
      gl.getUniformLocation(surfaceProgram, name)
    const scalar = (name: string, value: number): void => gl.uniform1f(location(name), value)
    const integer = (name: string, value: number): void => gl.uniform1i(location(name), value)
    const vector = (name: string, value: Triple): void =>
      gl.uniform3f(location(name), value[0], value[1], value[2])

    try {
      gl.useProgram(surfaceProgram)
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      const position = gl.getAttribLocation(surfaceProgram, 'position')
      gl.enableVertexAttribArray(position)
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
      gl.viewport(0, 0, 2, 2)
      scalar('geometryScale', geometryScale)
      scalar('probeWaveHeight', waveHeight)
      scalar('probeClipWeight', clipWeight)
      gl.uniformMatrix3fv(location('uNormalMatrix'), false, [1, 0, 0, 0, 1, 0, 0, 0, 1])
      vector('uCameraPos', [
        -geometryScale / 2 + viewOffset[0],
        1 + viewOffset[1],
        -geometryScale / 2 + viewOffset[2]
      ])
      vector('uLightDir', lightDirection)
      vector('uLightRadiance', lightRadiance)
      vector('uOpticsExtinction', extinction)
      vector('uOpticsDeepScatterRadiance', ambientScatter)
      vector('uOpticsBottomRadianceA', bottomRadiance)
      vector('uOpticsBottomRadianceB', bottomRadiance)
      integer('uOpticsUseSunScatter', Number(sunScatter))
      vector('uOpticsScatteringAlbedo', scatteringAlbedo)
      scalar('uOpticsPhaseG', phaseG)
      scalar('uOpticsBulkLightDepth', bulkLightDepth)
      scalar('uOpticsCrestLightDepth', crestLightDepth)
      scalar('uOpticsCrestHeight', crestHeight)
      scalar('uDisplayExposure', exposure)
      integer('uDisplayToneMapping', toneMapping)
      scalar('uFogDensity', fogDensity)
      scalar('uFogPower', fogPower)
      vector('uFogColor', fogColor)
      scalar('uWavePeakScatterStrength', crestStrength)
      vector('uScatterPeakColor', [0.01, 0.7, 0.95])
      scalar('uRefractiveIndex', 4 / 3)
      scalar('uOpticsBottomY', bottomY)
      scalar('uOpticsCheckerSize', 2)
      scalar('uRoughness', roughness)
      scalar('uSlopeVarianceStrength', varianceStrength)
      scalar('uNormalStrength', 1)
      scalar('uLongWaveHeightStrength', 1)
      scalar('uShortWaveNormalStrength', shortWaveNormalStrength)
      integer(
        'uUseCompleteDerivatives',
        Number(rawDerivatives !== undefined || rawDerivativeTexels !== undefined)
      )
      scalar('uSunShortWaveNormalScale', sunShortWaveNormalScale)
      const resolution = rawDerivativeTexels ? 2 : 1
      gl.uniform4f(location('uLayerResolution'), resolution, resolution, resolution, resolution)
      scalar('uFoamCoverageThreshold', 0.025)
      scalar('uFoamCoverageSoftness', 0.075)
      scalar('uFoamCoverageStrength', foamStrength)
      scalar('uFoamUVScale', 1)
      scalar('uEnvirLightStrength', Number(useEnvironment))
      vector('uFoamColor', [0.8, 0.8, 0.8])
      scalar('uDisplaceDepthAttenuation', 1)
      scalar('uVarMaskRange', varMaskRange)
      scalar('uVarMaskPower', 1)
      integer('uOpticsDebugMode', outputMode)
      for (const name of ['uUseEnvironmentMap', 'uUseFoam', 'uUseFog', 'uOpticsUseChecker'])
        integer(name, 0)
      integer('uUseEnvironmentMap', Number(useEnvironment))
      integer('uUseFoam', Number(showFoam))
      integer('uUseFog', Number(showFog))

      /** 相同的常量梯度用于各层；只有 layer 0 的权重非零。 */
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, createTexture())
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        gradientMips ? gl.NEAREST_MIPMAP_NEAREST : gl.NEAREST
      )
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gradientMips ? 4 : 1,
        gradientMips ? 4 : 1,
        0,
        gl.RGBA,
        gl.FLOAT,
        new Float32Array(
          Array.from({ length: gradientMips ? 16 : 1 }, () => [
            slope[0],
            slope[1],
            rawSecondMoments?.[0] ?? slopeSecondMoment,
            rawSecondMoments?.[1] ?? 0
          ]).flat()
        )
      )
      if (gradientMips) {
        gl.texImage2D(
          gl.TEXTURE_2D,
          1,
          gl.RGBA,
          2,
          2,
          0,
          gl.RGBA,
          gl.FLOAT,
          new Float32Array(Array.from({ length: 4 }, () => [0, 0, mipSecondMoment, 0]).flat())
        )
        gl.texImage2D(
          gl.TEXTURE_2D,
          2,
          gl.RGBA,
          1,
          1,
          0,
          gl.RGBA,
          gl.FLOAT,
          new Float32Array([0, 0, mipSecondMoment, 0])
        )
      }
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, createTexture())
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        1,
        1,
        0,
        gl.RGBA,
        gl.FLOAT,
        new Float32Array([0, 0, 0, foamHistory])
      )
      gl.activeTexture(gl.TEXTURE2)
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, createTexture())
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      for (let face = 0; face < 6; face++) {
        gl.texImage2D(
          gl.TEXTURE_CUBE_MAP_POSITIVE_X + face,
          0,
          gl.RGBA,
          1,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array(useEnvironment ? [255, 180, 60, 255] : [0, 0, 0, 0])
        )
      }
      gl.activeTexture(gl.TEXTURE3)
      gl.bindTexture(gl.TEXTURE_2D, createTexture())
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        1,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array([foamPattern * 255, foamPattern * 255, foamPattern * 255, 255])
      )
      gl.activeTexture(gl.TEXTURE4)
      gl.bindTexture(gl.TEXTURE_2D, createTexture())
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        resolution,
        resolution,
        0,
        gl.RGBA,
        gl.FLOAT,
        new Float32Array(rawDerivativeTexels?.flat() ?? rawDerivatives ?? [0, 0, 0, jacobian])
      )
      if (useEnvironment) {
        // A LUT with bias varying in NoV makes incorrect normal routing visible
        // even when both normals reflect into the same cube face.
        gl.activeTexture(gl.TEXTURE5)
        gl.bindTexture(gl.TEXTURE_2D, createTexture())
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          2,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array([0, 0, 0, 255, 0, 255, 0, 255])
        )
      }
      for (let layer = 0; layer < 4; layer++) {
        integer('uGradientMap' + layer, 0)
        integer('uDisplacementMap' + layer, 1)
        integer('uDispDerivativeMap' + layer, 4)
        scalar('uLayerSize' + layer, 1)
        gl.uniform2f(location('uLayerChoppiness' + layer), choppiness[0], choppiness[1])
        scalar(
          'uLayerContribute' + layer,
          layer === activeLayer || layer === additionalLayer ? layerWeight : 0
        )
      }
      integer('uBRDFLUT', useEnvironment ? 5 : 1)
      integer('uFoamMap', 3)
      integer('uPrefilteredEnvMap', 2)

      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      const pixel = new Float32Array(4)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel)
      expect(gl.getError()).toBe(gl.NO_ERROR)
      expect([...pixel].every(Number.isFinite)).toBe(true)
      return pixel
    } finally {
      for (const value of textures) gl.deleteTexture(value)
      gl.activeTexture(gl.TEXTURE0)
    }
  }

  /**
   * [DESIGN-WEIGHT:3][water-direct-specular-contract]
   * 用正式 main 的 Sun 视图检验直射项，不能让环境图或水体颜色掩盖错误。
   * 背光面必须为零；把 NdotL 强行夹到正 epsilon 会使本测试失败。
   */
  it('太阳位于水面背面时不产生镜面光', () => {
    const pixel = probeSurface({
      outputMode: 8,
      lightDirection: [0.8, -0.6, 0],
      lightRadiance: [6, 6, 6],
      roughness: 0.7
    })
    expect([...pixel.slice(0, 3)]).toEqual([0, 0, 0])
  })

  /** 远处应滤掉小波细节，不能抹掉仍然可见的大波方向，制造一片水平镜面。 */
  it('仅有大尺度波浪时，远场过渡保留大波的 Fresnel 轮廓', () => {
    const near = probeSurface({
      slope: [0, 0.3],
      viewOffset: [0, 1, 3],
      outputMode: 6,
      clipWeight: 1
    })
    const far = probeSurface({
      slope: [0, 0.3],
      viewOffset: [0, 1, 3],
      outputMode: 6,
      clipWeight: 0.1
    })
    expect(far[0]).toBeCloseTo(near[0]!, 6)
  })

  /**
   * 当前像素足迹覆盖 2×2 个基础 texel；提供已知的高层 mip（斜率为零）。
   * 强制 LOD 0 会仍读取基础层的强斜率，使本测试失败。
   * 此处手动构造 mip 只为区分采样路径，不作为生产 FFT 数据。
   */
  it('梯度采样按像素足迹选择 mip，避免远处仍强制读取最细斜率', () => {
    const flat = probeSurface({ outputMode: 6, viewOffset: [0, 1, 3] })
    const filtered = probeSurface({
      outputMode: 6,
      viewOffset: [0, 1, 3],
      slope: [0, 0.8],
      gradientMips: true
    })
    expect(filtered[0]).toBeCloseTo(flat[0]!, 5)
  })

  /**
   * NdotV=1、NdotL=0.8、NdotH=VdotH=sqrt(0.9)、IOR=4/3、r=0.35。
   * 按 GGX D、height-correlated Smith visibility 与 Schlick(VdotH) 独立手算：
   * D=0.370755443301，visibility=0.311843314289，F=0.020408511875。
   * 6*D*visibility*F*NdotL=0.011325999790；现有显示变换后为 0.074312003781。
   * 本测试防止误用 NdotV 算直接光 Fresnel，或把分母中的 NdotV 换成 NdotL。
   */
  it('太阳高光采用与 IBL 一致的 GGX 粗糙度及正确观察角归一化', () => {
    const pixel = probeSurface({
      outputMode: 8,
      lightDirection: [0.6, 0.8, 0],
      lightRadiance: [6, 6, 6],
      roughness: 0.35
    })
    for (const index of [0, 1, 2]) expect(pixel[index]).toBeCloseTo(0.074312003781, 5)
  })

  it.each([2, 3])(
    'routes complete layer %i to IBL and the half-strength B2 normal to the sun',
    (layer) => {
      const heightSlope: Pair = [0.34, -0.31]
      const rawDerivatives: Quad = [0.25, -0.4, 0.37, heightSlope[0] * heightSlope[1]]
      const choppiness: Pair = [1.6, 0.55]
      const layerWeight = 0.75
      const gain = 0.5
      const sunScale = 0.5
      const clipWeight = 0.4

      // Independently solve J^T * worldSlope = parameterSlope at each gain.
      // Legacy single-layer rendering with that worldSlope supplies a BRDF oracle.
      const worldSlope = (scale: number): Pair => {
        const [dxx, dzz, dxz] = rawDerivatives
        const a = 1 + scale * choppiness[0] * dxx
        const b = scale * choppiness[0] * dxz
        const c = scale * choppiness[1] * dxz
        const d = 1 + scale * choppiness[1] * dzz
        const det = a * d - b * c
        const [sx, sz] = heightSlope
        return [(scale * (d * sx - c * sz)) / det, (scale * (a * sz - b * sx)) / det]
      }
      const full = worldSlope(layerWeight * gain)
      const sun = worldSlope(layerWeight * gain * sunScale)
      const fullNy = 1 / Math.hypot(full[0], 1, full[1])
      const blend = (clipWeight * fullNy) / (1 - clipWeight + clipWeight * fullNy)
      const fullClipped: Pair = [full[0] * blend, full[1] * blend]
      const lighting = {
        roughness: 0.35,
        lightDirection: [-0.25, 1, 0.18] as Triple,
        lightRadiance: [3, 3, 3] as Triple,
        viewOffset: [2, 1.5, 0.1] as Triple,
        useEnvironment: true,
        varianceStrength: 0
      }
      const complete = {
        ...lighting,
        slope: heightSlope,
        rawSecondMoments: [heightSlope[0] ** 2, heightSlope[1] ** 2] as Pair,
        rawDerivatives,
        choppiness,
        layerWeight,
        activeLayer: layer,
        shortWaveNormalStrength: gain,
        sunShortWaveNormalScale: sunScale,
        clipWeight
      }
      for (const [outputMode, expectedSlope, otherSlope] of [
        [6, fullClipped, sun],
        [7, fullClipped, sun],
        [8, sun, fullClipped]
      ] as const) {
        const expected = probeSurface({ ...lighting, outputMode, slope: expectedSlope })
        const pixel = probeSurface({ ...complete, outputMode })
        const swapped = probeSurface({ ...lighting, outputMode, slope: otherSlope })
        expect(Math.abs(expected[0]! - swapped[0]!)).toBeGreaterThan(1e-3)
        expect(pixel[0]).toBeCloseTo(expected[0]!, 5)
      }
    }
  )

  it.each([-2, -3])('uses the geometric normal for singular or folded displacement (%i)', (dxx) => {
    const lighting = {
      outputMode: 8,
      roughness: 0.4,
      lightDirection: [0.4, 1, 0.1] as Triple,
      lightRadiance: [4, 4, 4] as Triple,
      varianceStrength: 0
    }
    const expected = probeSurface(lighting)
    const actual = probeSurface({
      ...lighting,
      activeLayer: 2,
      slope: [0.4, 0.2],
      rawSecondMoments: [0.16, 0.04],
      rawDerivatives: [dxx, 0, 0, 0.08],
      shortWaveNormalStrength: 0.5,
      sunShortWaveNormalScale: 0.5
    })
    expect(expected[0]).toBeGreaterThan(0.1)
    expect(actual[0]).toBeCloseTo(expected[0]!, 5)
  })

  it('uses the full model normal when only the solar derivative map folds', () => {
    // At scale 0.25 the horizontal diagonals are (-1, 1/3), so J folds.
    // At scale 0.5 they are (-3, -1/3), so det(J) is positive again.
    const lighting = {
      outputMode: 8,
      roughness: 0.4,
      lightDirection: [0.15, 1, 0.3] as Triple,
      lightRadiance: [3, 3, 3] as Triple,
      varianceStrength: 0
    }
    const expected = probeSurface({ ...lighting, slope: [-0.05 / 3, -0.225] })
    const actual = probeSurface({
      ...lighting,
      activeLayer: 2,
      slope: [0.1, 0.15],
      rawSecondMoments: [0.01, 0.0225],
      rawDerivatives: [-8, -8 / 3, 0, 0.015],
      shortWaveNormalStrength: 0.5,
      sunShortWaveNormalScale: 0.5,
      clipWeight: 0.4
    })
    expect(Math.abs(expected[0]! - probeSurface(lighting)[0]!)).toBeGreaterThan(1e-3)
    expect(actual[0]).toBeCloseTo(expected[0]!, 5)
  })

  it('transforms the gained raw covariance including the mixed moment', () => {
    const gain = 0.5
    const raw: Quad = [0.25, -0.4, 0.37, 0.06]
    const chop: Pair = [1.6, 0.55]
    const lhs = [1 + gain * chop[0] * raw[0], gain * chop[1] * raw[2]] as const
    const rhs = [gain * chop[0] * raw[2], 1 + gain * chop[1] * raw[1]] as const
    const det = lhs[0] * rhs[1] - lhs[1] * rhs[0]
    // The two covariance terms represent independent components of raw slopes.
    // 0.09 * (1, 2/3)(1, 2/3)^T + 0.12 * (0, 1)(0, 1)^T.
    const transformEnergy = (x: number, z: number) =>
      ((rhs[1] * x - lhs[1] * z) ** 2 + (lhs[0] * z - rhs[0] * x) ** 2) / det ** 2
    const expected = gain ** 2 * (0.09 * transformEnergy(1, 2 / 3) + 0.12 * transformEnergy(0, 1))
    const pixel = probeSurface({
      outputMode: 15,
      activeLayer: 2,
      rawSecondMoments: [0.09, 0.16],
      rawDerivatives: raw,
      choppiness: chop,
      shortWaveNormalStrength: gain
    })
    expect(pixel[0]).toBeCloseTo(expected, 6)
  })

  it('blends low and complete slopes with distance and retains hidden energy', () => {
    const slope: Pair = [0.15, -0.2]
    const gain = 0.5
    const viewOffset: Triple = [0, 1.5, -2]
    // At distance 2 m, range 62.5 and zero displacement noise, the mask is 0.5.
    const visibility = 0.5
    const lowAndShort = {
      slope,
      rawSecondMoments: [slope[0] ** 2, slope[1] ** 2] as Pair,
      rawDerivatives: [0, 0, 0, slope[0] * slope[1]] as Quad,
      activeLayer: 0,
      additionalLayer: 2,
      shortWaveNormalStrength: gain,
      varMaskRange: 62.5,
      viewOffset
    }
    const shaded = probeSurface({ ...lowAndShort, outputMode: 6 })
    const expected = probeSurface({
      outputMode: 6,
      slope: [slope[0] * (1 + gain * visibility), slope[1] * (1 + gain * visibility)],
      viewOffset
    })
    expect(shaded[0]).toBeCloseTo(expected[0]!, 6)
    const variance = probeSurface({ ...lowAndShort, outputMode: 15 })
    const residual = (1 - visibility ** 2) * gain ** 2 * (slope[0] ** 2 + slope[1] ** 2)
    expect(variance[0]).toBeCloseTo(residual, 6)
  })

  it('bilinearly reconstructs a separate LOD-0 determinant for each crest layer', () => {
    const texels: readonly Quad[] = [
      [-0.5, -0.4, 0.25, 0],
      [-0.2, -0.2, -0.25, 0],
      [-0.45, -0.35, 0.15, 0],
      [-0.35, -0.25, -0.3, 0]
    ]
    const weight = 0.8
    const gain = 0.5
    const choppiness: Pair = [1, 0.7]
    const determinant = (scale: number) => {
      const chopX = choppiness[0] * scale
      const chopZ = choppiness[1] * scale
      // Leftmost pixel samples (-0.5, -0.5), midway among the four texels.
      const mean = texels.reduce(
        (sum, [a, d, b]) => sum + ((1 + chopX * a) * (1 + chopZ * d) - chopX * chopZ * b * b) / 4,
        0
      )
      return 1 - weight + weight * mean
    }
    const optics = {
      outputMode: 18,
      crestStrength: 2,
      viewOffset: [0, 1, -3] as Triple,
      lightDirection: [0, 0.4, 1] as Triple,
      lightRadiance: [3, 3, 3] as Triple
    }
    const expected = probeSurface({ ...optics, jacobian: determinant(1) * determinant(gain) })
    const actual = probeSurface({
      ...optics,
      activeLayer: 0,
      additionalLayer: 2,
      layerWeight: weight,
      shortWaveNormalStrength: gain,
      rawSecondMoments: [0, 0],
      rawDerivativeTexels: texels,
      choppiness
    })
    expect(expected[1]).toBeGreaterThan(0.1)
    expect(actual[1]).toBeCloseTo(expected[1]!, 5)
  })

  it('相反的入射与观察方向不会把零长度半角向量变成 NaN', () => {
    const pixel = probeSurface({
      outputMode: 8,
      lightDirection: [0, -1, 0],
      lightRadiance: [6, 6, 6]
    })
    expect([...pixel.slice(0, 3)]).toEqual([0, 0, 0])
  })

  it('实际 FFT vertex 与完整 fragment 能在 WebGL1 编译并链接', () => {
    const complete = createProgram(vertexSource, fragmentSource)
    gl.deleteProgram(complete)
    expect(gl.getError()).toBe(gl.NO_ERROR)
  })

  /**
   * mip 中均值为零、二阶矩为 0.25；它对应被平均掉的 +0.5/-0.5 细波。
   * 若只读取 RG，便会将其错误地当作完全平坦的水面。
   */
  it('正式表面能从 mip 中恢复未解析斜率的方差', () => {
    const pixel = probeSurface({
      outputMode: 15,
      gradientMips: true,
      slope: [0, 0.5],
      mipSecondMoment: 0.25
    })
    expect(pixel[0]).toBeCloseTo(0.25, 6)
  })

  /** 短波着色增益不应扩大低频斜率；手算 Schlick，IOR=4/3，V=(0,1,3)。 */
  it.each([2, 3])('短波层 %i 的独立增益改变 Fresnel，零值关闭短波斜率', (activeLayer) => {
    for (const [gain, expected] of [
      [0, 0.166828858356],
      [1, 0.091003684202],
      [2, 0.052220761763]
    ]) {
      const pixel = probeSurface({
        activeLayer,
        slope: [0, -0.1],
        viewOffset: [0, 1, 3],
        outputMode: 6,
        shortWaveNormalStrength: gain
      })
      expect(pixel[0]).toBeCloseTo(expected!, 5)
    }
  })

  it.each([0, 1])('短波增益不改变大波层 %i 的 Fresnel', (activeLayer) => {
    const before = probeSurface({
      activeLayer,
      slope: [0, -0.1],
      viewOffset: [0, 1, 3],
      outputMode: 6
    })
    const after = probeSurface({
      activeLayer,
      slope: [0, -0.1],
      viewOffset: [0, 1, 3],
      outputMode: 6,
      shortWaveNormalStrength: 2
    })
    expect([...after]).toEqual([...before])
  })

  it.each([2, 3])('短波层 %i 的未解析方差按增益平方缩放', (activeLayer) => {
    const pixel = probeSurface({
      activeLayer,
      outputMode: 15,
      slopeSecondMoment: 0.0625,
      shortWaveNormalStrength: 2
    })
    expect(pixel[0]).toBeCloseTo(0.25, 6)
  })

  it('短波法线增益不改变相同纹理输入的泡沫历史', () => {
    const before = probeSurface({ activeLayer: 2, outputMode: 19, foamHistory: 0.4 })
    const after = probeSurface({
      activeLayer: 2,
      outputMode: 19,
      foamHistory: 0.4,
      shortWaveNormalStrength: 2
    })
    expect([...after]).toEqual([...before])
    expect(after[0]).toBeCloseTo(0.4, 6)
  })

  it('级联权重减半时，斜率方差按平方缩小到四分之一', () => {
    const pixel = probeSurface({ outputMode: 15, slopeSecondMoment: 0.25, layerWeight: 0.5 })
    expect(pixel[0]).toBeCloseTo(0.0625, 6)
  })

  it('倾斜平面的二阶矩扣除均值平方后不额外增粗', () => {
    const pixel = probeSurface({ outputMode: 16, slope: [0.3, 0.4], slopeSecondMoment: 0.25 })
    expect(pixel[0]).toBeCloseTo(0.05, 6)
  })

  it('方差进入 GGX 的 alpha 平方，输出仍为感知粗糙度', () => {
    const pixel = probeSurface({ outputMode: 16, slopeSecondMoment: 0.25 })
    // (0.05^4 + 0.25/2)^(1/4)，不能把斜率方差直接加到感知粗糙度上。
    expect(pixel[0]).toBeCloseTo(0.59461099, 5)
  })

  it('关闭补偿严格恢复基础粗糙度，允许同帧 A/B', () => {
    const pixel = probeSurface({ outputMode: 16, slopeSecondMoment: 0.25, varianceStrength: 0 })
    expect(pixel[0]).toBeCloseTo(0.05, 6)
  })

  it('浮点舍入导致二阶矩略小于均值平方时，不出现负方差或 NaN', () => {
    const pixel = probeSurface({ outputMode: 16, slope: [0.3, 0.4], slopeSecondMoment: 0.2499999 })
    expect(pixel[0]).toBeCloseTo(0.05, 6)
  })

  /** 淡出短波法线不等于抹掉风浪能量；0.5²*(1-0.1²)=0.2475。 */
  it.each([
    { gain: 1, expected: 0.2475 },
    { gain: 2, expected: 0.99 }
  ])('远场淡出的短波变化按增益 $gain 的平方转入方差', ({ gain, expected }) => {
    const pixel = probeSurface({
      outputMode: 15,
      activeLayer: 2,
      slope: [0, 0.5],
      slopeSecondMoment: 0.25,
      clipWeight: 0.1,
      shortWaveNormalStrength: gain
    })
    expect(pixel[0]).toBeCloseTo(expected, 6)
  })

  /** 有效粗糙度必须接入真实太阳着色，不能仅显示在诊断视图中。 */
  it('太阳 GGX 使用方差补偿后的粗糙度进行实际着色', () => {
    const pixel = probeSurface({
      outputMode: 8,
      slopeSecondMoment: 0.04,
      lightDirection: [0.6, 0.8, 0],
      lightRadiance: [6, 6, 6]
    })
    // r=(0.05^4+0.04/2)^(1/4)=0.376089685578；独立 GGX 手算后沿用显示变换。
    for (const index of [0, 1, 2]) expect(pixel[index]).toBeCloseTo(0.084994285473, 5)
  })

  it('很大的斜率方差仍给出有限且不超过 1 的有效粗糙度', () => {
    const pixel = probeSurface({ outputMode: 16, slopeSecondMoment: 4 })
    expect(pixel[0]).toBeCloseTo(1, 6)
  })

  /** 只有镜面宽度参与 A/B；若实现误改折射法线或水体颜色，此测试会失败。 */
  it('粗糙度补偿开关不改变同一表面的水下颜色贡献', () => {
    const off = probeSurface({ outputMode: 4, slopeSecondMoment: 0.25, varianceStrength: 0 })
    const on = probeSurface({ outputMode: 4, slopeSecondMoment: 0.25, varianceStrength: 1 })
    for (const index of [0, 1, 2]) expect(on[index]).toBeCloseTo(off[index]!, 6)
  })

  /**
   * 读取正式 main 的覆盖诊断，验证历史量和纹理空洞共同决定泡沫出现位置。
   * 旧版 mix(0.6,1,texture) 会让黑纹理仍覆盖水面，产生白纱；该行为必须消失。
   */
  it.each([
    { foamHistory: 0, foamPattern: 1, foamStrength: 1, expected: 0 },
    { foamHistory: 1, foamPattern: 0, foamStrength: 1, expected: 0 },
    { foamHistory: 1, foamPattern: 1, foamStrength: 0, expected: 0 },
    { foamHistory: 1, foamPattern: 1, foamStrength: 1, expected: 1 }
  ])('泡沫覆盖不把零历史、纹理空洞或关闭强度变成白色薄膜：%o', ({ expected, ...input }) => {
    const pixel = probeSurface({ ...input, outputMode: 14 })
    for (const index of [0, 1, 2]) expect(pixel[index]).toBeCloseTo(expected, 6)
  })

  /** 不只验证新诊断视图：Composite 必须真正使用同一份覆盖，纹理空洞仍露出原水面。 */
  it('完整合成中的泡沫空洞保留原水面，实心泡沫改变受光结果', () => {
    const input = {
      foamHistory: 1,
      lightDirection: [0.6, 0.8, 0] as Triple,
      lightRadiance: [0.9, 0.9, 0.9] as Triple,
      roughness: 0.35
    }
    const water = probeSurface(input)
    const hole = probeSurface({ ...input, showFoam: true, foamPattern: 0 })
    const foam = probeSurface({ ...input, showFoam: true, foamPattern: 1 })
    for (const index of [0, 1, 2]) expect(hole[index]).toBeCloseTo(water[index]!, 6)
    // 泡沫不保证比镜面水体更亮。此处是 baseColor * Li * NdotL / PI：
    // 0.8 * 0.9 * 0.8 / PI = 0.183346494442，显示后约为 0.491369。
    // 固定环境为黑色，因此不应有另一份未归一化的环境/太阳亮度混入。
    for (const index of [0, 1, 2]) expect(foam[index]).toBeCloseTo(0.491369, 5)
  })

  it('垂直观察时光程等于 5 米垂直水深', () => {
    const pixel = probe(0)
    expect(pixel[0]).toBeCloseTo(5, 5)
    expect(pixel[1]).toBe(1)
  })

  /**
   * [DESIGN-WEIGHT:3][water-optics-refracted-path-length]
   * I=(0.8,-0.6,0)，eta=3/4；Snell 给出 D=(0.6,-0.8,0)。
   * 5 米垂直水深对应 6.25 米光程，错误使用 5 或颠倒 eta 都会失败。
   */
  it('斜视时使用 6.25 米折射光程，而不是垂直水深或空气中的方向', () => {
    const pixel = probe(0, { view: [-0.8, 0.6, 0] })
    expect(pixel[0]).toBeCloseTo(6.25, 4)
    expect(pixel[1]).toBe(1)
  })

  it('棋盘由折射交点采样，而不是水面位置或垂直投影位置', () => {
    const pixel = probe(2, { view: [-0.8, 0.6, 0], bottomA: [1, 0, 0], bottomB: [0, 0, 1] })
    const pattern = 0.5 + 0.5 * Math.sin((Math.PI * 3.75) / 2) * Math.sin((Math.PI * 0.5) / 2)
    expect(pixel[0]).toBeCloseTo(1 - pattern, 4)
    expect(pixel[2]).toBeCloseTo(pattern, 4)
  })

  /** 若关闭开关仍采样图案，两个交点会输出不同颜色，不能通过平均色断言。 */
  it('关闭棋盘时不同折射交点均返回两种底色的平均值', () => {
    for (const view of [
      [0, 1, 0],
      [-0.8, 0.6, 0]
    ] as const) {
      const pixel = probe(2, {
        view,
        useChecker: false,
        bottomA: [1, 0.2, 0],
        bottomB: [0, 0.4, 1]
      })
      expect(pixel[0]).toBeCloseTo(0.5, 6)
      expect(pixel[1]).toBeCloseTo(0.3, 6)
      expect(pixel[2]).toBeCloseTo(0.5, 6)
    }
  })

  /** 原 Ns=(-0.8,0.6,0)，V=(0.8,0.6,0)：Ns·V=-0.28，但水平几何朝向有效。 */
  it('完整水面为背向相机的着色法线恢复正常颜色，而不是输出洋红或黑色', () => {
    const pixel = probeSurface({ slope: [4 / 3, 0], viewOffset: [4, 3, 0] })
    expect(pixel[1]).toBeGreaterThan(0)
    expect(pixel[0]).toBeLessThan(1)
  })

  /** 若把所有细节法线直接改成 Ng，F 会错误地按 NoV=0.6 计算。 */
  it('修正后保留倾斜细节，Fresnel 对应手算的 NoV=1/sqrt(10)', () => {
    const pixel = probeSurface({ slope: [4 / 3, 0], viewOffset: [4, 3, 0], outputMode: 6 })
    const f0 = 1 / 49
    const expected = f0 + (1 - f0) * (1 - 1 / Math.sqrt(10)) ** 5
    expect(pixel[0]).toBeCloseTo(expected, 4)
    expect(pixel[1]).toBeCloseTo(expected, 4)
  })

  /** Ns·V 本来为正，但 reflect(-V,Ns) 的 y=-0.28，仍需要几何半球约束。 */
  it('着色法线面向相机但反射进入几何内部时也会修正', () => {
    const pixel = probeSurface({ slope: [-4 / 3, 0], outputMode: 6 })
    const f0 = 1 / 49
    const expected = f0 + (1 - f0) * (1 - 1 / Math.sqrt(2)) ** 5
    expect(pixel[0]).toBeCloseTo(expected, 5)
  })

  it('方向已经合理的着色法线保留原 Fresnel', () => {
    const pixel = probeSurface({ viewOffset: [4, 3, 0], outputMode: 6 })
    expect(pixel[0]).toBeCloseTo(1 / 49 + (48 / 49) * 0.4 ** 5, 6)
  })

  it('真实几何背面继续输出无效诊断，不因法线修正变成有效水面', () => {
    expect([...probeSurface({ viewOffset: [0, -3, 0], outputMode: 1 })]).toEqual([1, 0, 1, 1])
  })

  it('退化三角形不能用安全归一化的备用法线冒充有效表面', () => {
    expect([...probeSurface({ geometryScale: 0, outputMode: 1 })]).toEqual([1, 0, 1, 1])
  })

  /**
   * 太阳项的受控输入：关闭底面和环境散射，避免其他光掩盖太阳项未接入的错误。
   * 读取正式 main 的总散射视图，经过与普通海面相同的显示变换。
   */
  const sunOnly = {
    sunScatter: true,
    lightRadiance: [6, 6, 6] as const,
    ambientScatter: [0, 0, 0] as const,
    bottomRadiance: [0, 0, 0] as const,
    scatteringAlbedo: [0.5, 0.5, 0.5] as const,
    extinction: [0.1, 0.1, 0.1] as const,
    phaseG: 0,
    outputMode: 10
  }

  it('太阳散射实际接入完整水面，零光强时该项严格为零', () => {
    const lit = probeSurface(sunOnly)
    const dark = probeSurface({ ...sunOnly, lightRadiance: [0, 0, 0] })
    expect(lit[1]).toBeGreaterThan(0)
    expect([...dark]).toEqual([0, 0, 0, 1])
  })

  it('关闭太阳散射可恢复仅有环境和底面贡献的基线', () => {
    expect([...probeSurface({ ...sunOnly, sunScatter: false })]).toEqual([0, 0, 0, 1])
  })

  /** 入射光向下，出射光向上；此时是后向散射，负 g 应比正 g 更强。 */
  it('相函数按真实传播方向区分前向和后向，不把 g 的含义颠倒', () => {
    const forwardMedium = probeSurface({ ...sunOnly, phaseG: 0.5 })
    const backwardMedium = probeSurface({ ...sunOnly, phaseG: -0.5 })
    expect(backwardMedium[1]).toBeGreaterThan(forwardMedium[1]!)
    expect(forwardMedium[1]).toBeGreaterThan(0)
  })

  it('其余观察条件相同时，较薄的波峰获得更多太阳散射', () => {
    const trough = probeSurface({ ...sunOnly, waveHeight: 0, crestHeight: 2 })
    const crest = probeSurface({ ...sunOnly, waveHeight: 2, crestHeight: 2 })
    expect(crest[1]).toBeGreaterThan(trough[1]!)
    expect(trough[1]).toBeGreaterThan(0)
  })

  /**
   * 5m 垂直观察光程、4m 有效入射深度、sigma=0.1、omega=0.5、g=0。
   * 光在太阳和观察两段路径上同时衰减，积分比率 k=2。
   * Ls=6*(48/49)/(4*PI)*0.5*exp(-0.4)*(1-exp(-1))/2
   *   =0.049546008747；经过现有显示变换后是 0.205263174541。
   * 忘记太阳入水 Fresnel、4*PI 归一化、k 或其中一段衰减都会失败。
   */
  it('太阳散射的两段光程积分与独立手算结果一致', () => {
    const pixel = probeSurface({ ...sunOnly, outputMode: 11 })
    for (const index of [0, 1, 2]) expect(pixel[index]).toBeCloseTo(0.205263174541, 5)
  })

  /**
   * 局部浪脊受光是独立的艺术近似；以压缩和逆光选择局部位置，不能再次按高度染整座浪。
   * 正式 main 的独立视图避免 IBL 或底色掩盖没有接入该项的错误。
   */
  const localCrest = {
    outputMode: 18,
    jacobian: 0.1,
    crestStrength: 4,
    lightDirection: [-2 / Math.sqrt(5), 1 / Math.sqrt(5), 0] as const,
    viewOffset: [2, 1, 0] as const,
    lightRadiance: [3, 3, 3] as const,
    ambientScatter: [0, 0, 0] as const,
    bottomRadiance: [0, 0, 0] as const
  }

  it('局部压缩浪脊在逆光下受光，未压缩水面即使很高也不被染色', () => {
    const compressed = probeSurface(localCrest)
    expect(compressed[1]).toBeGreaterThan(0)
    expect([...probeSurface({ ...localCrest, jacobian: 1, waveHeight: 100 })]).toEqual([0, 0, 0, 1])
  })

  it('局部浪脊受光不以绝对高度作为开关', () => {
    expect([...probeSurface({ ...localCrest, waveHeight: 0 })]).toEqual([
      ...probeSurface({ ...localCrest, waveHeight: 100 })
    ])
  })

  it.each([
    { lightRadiance: [0, 0, 0] as const },
    { extinction: [0, 0, 0] as const },
    { scatteringAlbedo: [0, 0, 0] as const },
    { crestStrength: 0 },
    { lightDirection: [0, -1, 0] as const }
  ])('局部浪脊项不能在无照明或无散射介质时发光：%j', (overrides) => {
    expect([...probeSurface({ ...localCrest, ...overrides })]).toEqual([0, 0, 0, 1])
  })

  /**
   * [DESIGN-WEIGHT:3][water-camera-contribution-diagnostic]
   * 新诊断必须显示 Composite 真正使用的水体项，排除同时存在的直射镜面高光。
   * 正视水面时 F=1/49；独立积分乘 48/49 后，再执行显示变换。
   * 忘记出水透射、重复乘两次或误返回完整 Composite 都不能通过。
   */
  it('到达相机的水体贡献视图恰好使用一次出水界面透射', () => {
    const pixel = probeSurface({ ...sunOnly, outputMode: 17 })
    for (const index of [0, 1, 2]) expect(pixel[index]).toBeCloseTo(0.202240337113, 5)
  })

  it('有效太阳入水路径不随解析底面深度改变', () => {
    const shallow = probeSurface({ ...sunOnly, outputMode: 13, bottomY: -4 })
    const deep = probeSurface({ ...sunOnly, outputMode: 13, bottomY: -40 })
    for (const pixel of [shallow, deep]) {
      for (const index of [0, 1, 2]) expect(pixel[index]).toBeCloseTo(0.4, 6)
    }
  })

  it('波峰遮罩在定义范围外饱和，不随任意高的波峰无限增亮', () => {
    const crest = probeSurface({ ...sunOnly, waveHeight: 2, crestHeight: 2 })
    const exaggerated = probeSurface({ ...sunOnly, waveHeight: 200, crestHeight: 2 })
    for (const index of [0, 1, 2]) expect(exaggerated[index]).toBeCloseTo(crest[index]!, 6)
  })

  it('零消光时没有参与散射的介质，不会凭空产生太阳散射', () => {
    expect([...probeSurface({ ...sunOnly, extinction: [0, 0, 0] })]).toEqual([0, 0, 0, 1])
  })

  it('纯吸收介质的散射反照率为零，太阳项也为零', () => {
    expect([...probeSurface({ ...sunOnly, scatteringAlbedo: [0, 0, 0] })]).toEqual([0, 0, 0, 1])
  })

  it('太阳落到空气侧地平线以下时不从水底照亮水体', () => {
    expect([...probeSurface({ ...sunOnly, lightDirection: [0, -1, 0] })]).toEqual([0, 0, 0, 1])
  })

  /** [DESIGN-WEIGHT:3][water-optics-extinction-units] */
  it('三通道透射率与 exp(-sigma * 6.25m) 手算值一致', () => {
    const pixel = probe(1, { view: [-0.8, 0.6, 0] })
    for (const [index, sigma] of [0.35, 0.1, 0.045].entries()) {
      expect(pixel[index]).toBeCloseTo(Math.exp(-sigma * 6.25), 5)
    }
  })

  it('底面逐渐降低时各通道透射率连续减小', () => {
    const shallow = probe(1, { bottomY: -4 })
    const middle = probe(1, { bottomY: -20 })
    const deep = probe(1, { bottomY: -50 })
    for (const index of [0, 1, 2]) {
      expect(shallow[index]).toBeGreaterThan(middle[index]!)
      expect(middle[index]).toBeGreaterThan(deep[index]!)
    }
    const before = probe(1, { bottomY: -8 })
    const after = probe(1, { bottomY: -8.001 })
    expect(before[1]! - after[1]!).toBeGreaterThan(0)
    expect(before[1]! - after[1]!).toBeLessThan(0.0001)
  })

  it('零消光保留完整底面贡献，也不凭空增加散射', () => {
    const changes = { extinction: [0, 0, 0] as const }
    expect([...probe(1, changes).slice(0, 3)]).toEqual([1, 1, 1])
    const bottom = probe(2, changes)
    const underwater = probe(3, changes)
    for (const index of [0, 1, 2]) expect(underwater[index]).toBeCloseTo(bottom[index]!, 6)
  })

  it('水下贡献按透射底面加散射计算，长光程趋近有效散射色', () => {
    const pixel = probe(3, { bottomA: [0.6, 0.6, 0.6], bottomB: [0.6, 0.6, 0.6] })
    for (const [index, sigma] of [0.35, 0.1, 0.045].entries()) {
      const t = Math.exp(-sigma * 5)
      const scatter = [0.003, 0.025, 0.04][index]!
      expect(pixel[index]).toBeCloseTo(t * 0.6 + (1 - t) * scatter, 5)
    }
    const deep = probe(3, { bottomY: -1000 })
    for (const [index, value] of [0.003, 0.025, 0.04].entries())
      expect(deep[index]).toBeCloseTo(value, 6)
  })

  it('无底面出射光且无散射源时不会凭空产生水下亮度', () => {
    const pixel = probe(3, { bottomA: [0, 0, 0], bottomB: [0, 0, 0], scatter: [0, 0, 0] })
    expect([...pixel.slice(0, 3)]).toEqual([0, 0, 0])
  })

  it('Fresnel 法向值由同一折射率给出，并向掠射增大', () => {
    const eta = 1.33
    const normal = probe(0, { eta })
    const grazing = probe(0, { eta, view: [Math.sqrt(1 - 0.05 ** 2), 0.05, 0] })
    const f0 = ((eta - 1) / (eta + 1)) ** 2
    expect(normal[2]).toBeCloseTo(f0, 6)
    expect(grazing[2]).toBeCloseTo(f0 + (1 - f0) * 0.95 ** 5, 5)
    expect(grazing[2]).toBeGreaterThan(normal[2]!)
  })

  it.each([
    { name: '底面穿过水面', input: { bottomY: 2 } },
    { name: '底面恰好位于水面', input: { bottomY: 1 } },
    { name: '观察方向位于水侧', input: { view: [0, -1, 0] as const } },
    { name: '法线背向观察者', input: { normal: [0, -1, 0] as const } }
  ])('$name 标记为无效，安全计算仍保持有限值', ({ input }) => {
    expect(probe(0, input)[1]).toBe(0)
  })
  /** 数值无效仍在诊断视图输出洋红；Composite 丢弃该片元，不能假造一片有效水色。 */
  it('普通合成不显示洋红诊断，并保留无效几何的透明空位', () => {
    expect([...probeSurface({ geometryScale: 0 })]).toEqual([0, 0, 0, 0])
  })

  /** 泡沫历史、纹理覆盖和受光是三件事；黑色纹理不能抹掉历史或变成白色涂层。 */
  it('泡沫历史与覆盖诊断独立，纹理空洞只影响覆盖', () => {
    const history = probeSurface({ outputMode: 19, foamHistory: 0.3, foamPattern: 0 })
    expect(history[0]).toBeCloseTo(0.3, 6)
    expect([...probeSurface({ outputMode: 14, foamHistory: 0.3, foamPattern: 0 })]).toEqual([
      0, 0, 0, 1
    ])
  })

  it('泡沫受光视图排除水色和反射，纹理空洞没有泡沫辐亮度', () => {
    const input = { outputMode: 20, foamHistory: 1, lightRadiance: [6, 6, 6] as const }
    const lit = probeSurface(input)
    for (const channel of [0, 1, 2]) expect(lit[channel]).toBeCloseTo(0.925330648387, 5)
    expect([...probeSurface({ ...input, foamPattern: 0 })]).toEqual([0, 0, 0, 1])
  })

  /**
   * 5m 光程、sigma=.1、散射源=.1、F=1/49；线性水体项为 .038543935375。
   * 预先独立计算显示输出，捕捉曝光没有接入、在 gamma 后乘曝光或重复 tone mapping。
   */
  const displayInput = {
    ambientScatter: [0.1, 0.1, 0.1] as const,
    extinction: [0.1, 0.1, 0.1] as const,
    bottomRadiance: [0, 0, 0] as const
  }

  it.each([
    { exposure: 0.8, toneMapping: 1, expected: 0.171351133395 },
    { exposure: 1.6, toneMapping: 1, expected: 0.281283795408 },
    { exposure: 0.8, toneMapping: 2, expected: 0.205685059246 }
  ])('统一显示输入在线性辐亮度之后作用：%j', (options) => {
    const pixel = probeSurface({ ...displayInput, ...options })
    for (const channel of [0, 1, 2]) expect(pixel[channel]).toBeCloseTo(options.expected, 5)
  })

  it('零曝光不改变 Fresnel 等原始比例诊断', () => {
    const a = probeSurface({ outputMode: 6, exposure: 0 })
    const b = probeSurface({ outputMode: 6, exposure: 2 })
    expect([...a]).toEqual([...b])
    expect([...probeSurface({ ...displayInput, exposure: 0 })]).toEqual([0, 0, 0, 1])
  })

  /** d=3m、density=.1、power=1，fog=1-exp(-.3)；应在线性空间混色，再曝光和映射。 */
  it('空气雾在线性合成之后、显示变换之前应用', () => {
    const pixel = probeSurface({ ...displayInput, showFog: true })
    const expected = [0.289656828963, 0.40398680341, 0.492449281547]
    for (const channel of [0, 1, 2]) expect(pixel[channel]).toBeCloseTo(expected[channel]!, 5)
  })
})
