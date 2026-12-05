import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import assemblySource from '@/shaders/water/fftOcean/compute/packedAssembly/fragment.frag?raw'

/**
 * 类型：真实 WebGL1 GPU 集成测试。
 * 范围：正式 Assembly 的梯度输出与 GPU mip 生成，不复制一份 CPU Assembly。
 * 契约：平均值相同的平面与细波仍能借助二阶矩区分，且位移/泡沫输出保持原含义。
 */
describe('FFT slope moments real WebGL1', () => {
  let gl: WebGLRenderingContext
  let mrt: WEBGL_draw_buffers
  let program: WebGLProgram
  let buffer: WebGLBuffer

  beforeAll(() => {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('webgl', { antialias: false, depth: false })
    if (context === null) throw new Error('WebGL1 is required')
    gl = context
    const extension = gl.getExtension('WEBGL_draw_buffers')
    if (extension === null) throw new Error('WEBGL_draw_buffers is required')
    mrt = extension
    for (const name of [
      'OES_texture_float',
      'OES_texture_float_linear',
      'WEBGL_color_buffer_float',
      'OES_fbo_render_mipmap'
    ])
      if (gl.getExtension(name) === null) throw new Error('Missing extension: ' + name)

    const shaders: WebGLShader[] = []
    const linked = gl.createProgram()
    if (linked === null) throw new Error('Cannot create Assembly program')
    try {
      for (const [type, source] of [
        [
          gl.VERTEX_SHADER,
          'attribute vec2 position; varying vec2 vTexCoord; void main(){vTexCoord=position*0.5+0.5;gl_Position=vec4(position,0.0,1.0);}'
        ],
        [gl.FRAGMENT_SHADER, assemblySource]
      ] as const) {
        const shader = gl.createShader(type)
        if (shader === null) throw new Error('Cannot create Assembly shader')
        shaders.push(shader)
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
          throw new Error(gl.getShaderInfoLog(shader) ?? 'Assembly compilation failed')
        gl.attachShader(linked, shader)
      }
      gl.linkProgram(linked)
      if (!gl.getProgramParameter(linked, gl.LINK_STATUS))
        throw new Error(gl.getProgramInfoLog(linked) ?? 'Assembly link failed')
      program = linked
    } catch (error) {
      gl.deleteProgram(linked)
      throw error
    } finally {
      for (const shader of shaders) gl.deleteShader(shader)
    }
    const vertices = gl.createBuffer()
    if (vertices === null) throw new Error('Cannot create fullscreen triangle')
    buffer = vertices
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  })

  afterAll(() => {
    if (gl === undefined) return
    gl.deleteBuffer(buffer)
    gl.deleteProgram(program)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  })

  /**
   * 真实执行 2×2 Assembly，再由 gl.generateMipmap 将梯度平均到 1×1。
   * 禁用水平位移放大，令受控 packed slope 就是输出斜率；上一帧泡沫固定为 0.4。
   */
  function render(slopes: readonly (readonly [number, number])[]) {
    const textures: WebGLTexture[] = []
    const framebuffers: WebGLFramebuffer[] = []
    const texture = (unit: number, data: Float32Array | null): WebGLTexture => {
      const value = gl.createTexture()
      if (value === null) throw new Error('Cannot allocate probe texture')
      textures.push(value)
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, value)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 2, 2, 0, gl.RGBA, gl.FLOAT, data)
      return value
    }
    const framebuffer = (): WebGLFramebuffer => {
      const value = gl.createFramebuffer()
      if (value === null) throw new Error('Cannot allocate probe framebuffer')
      framebuffers.push(value)
      return value
    }
    const read = (fbo: WebGLFramebuffer, image: WebGLTexture, level: number): Float32Array => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image, level)
      mrt.drawBuffersWEBGL([gl.COLOR_ATTACHMENT0])
      expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE)
      const result = new Float32Array(4)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, result)
      return result
    }
    try {
      gl.useProgram(program)
      for (let unit = 0; unit < 5; unit++) {
        const data = new Float32Array(16)
        if (unit === 2)
          slopes.forEach(([x, z], index) => {
            data[index * 4] = x
            data[index * 4 + 1] = z
          })
        if (unit === 4) for (let index = 3; index < 16; index += 4) data[index] = 0.4
        texture(unit, data)
        gl.uniform1i(
          gl.getUniformLocation(program, unit === 4 ? 'uPrevDisplacement' : 'uPacked' + unit),
          unit
        )
      }
      gl.uniform2f(gl.getUniformLocation(program, 'uChoppiness'), 0, 0)
      for (const name of ['uFoamDecayRate', 'uFoamAdd', 'uFoamBias'])
        gl.uniform1f(gl.getUniformLocation(program, name), 0)
      gl.uniform1f(gl.getUniformLocation(program, 'uFoamPower'), 1)
      const outputs = [texture(5, null), texture(6, null), texture(7, null)]
      const draw = framebuffer()
      gl.bindFramebuffer(gl.FRAMEBUFFER, draw)
      outputs.forEach((image, index) =>
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0 + index,
          gl.TEXTURE_2D,
          image,
          0
        )
      )
      mrt.drawBuffersWEBGL([
        gl.COLOR_ATTACHMENT0,
        gl.COLOR_ATTACHMENT0 + 1,
        gl.COLOR_ATTACHMENT0 + 2
      ])
      expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      const position = gl.getAttribLocation(program, 'position')
      gl.enableVertexAttribArray(position)
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
      gl.viewport(0, 0, 2, 2)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      expect(gl.getError()).toBe(gl.NO_ERROR)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.activeTexture(gl.TEXTURE6)
      gl.bindTexture(gl.TEXTURE_2D, outputs[1]!)
      gl.generateMipmap(gl.TEXTURE_2D)
      expect(gl.getError()).toBe(gl.NO_ERROR)
      const reading = framebuffer()
      const base = read(reading, outputs[1]!, 0)
      const mip = read(reading, outputs[1]!, 1)
      const displacement = read(reading, outputs[0]!, 0)
      expect(gl.getError()).toBe(gl.NO_ERROR)
      return { base, mip, displacement }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      for (const value of framebuffers) gl.deleteFramebuffer(value)
      for (const value of textures) gl.deleteTexture(value)
    }
  }

  it('正负细波平均斜率为零时，mip 仍保留 0.3125 的斜率能量', () => {
    const { base, mip } = render([
      [-0.5, -0.25],
      [0.5, -0.25],
      [-0.5, 0.25],
      [0.5, 0.25]
    ])
    expect(base[2]).toBeCloseTo(0.3125, 6)
    expect(mip[0]).toBeCloseTo(0, 6)
    expect(mip[1]).toBeCloseTo(0, 6)
    expect(mip[2]).toBeCloseTo(0.3125, 6)
  })

  it('整体倾斜的平面具有非零二阶矩，但方差为零，不能被误判为粗糙', () => {
    const { mip } = render(Array.from({ length: 4 }, () => [0.5, 0.25] as const))
    expect(mip[2]! - mip[0]! ** 2 - mip[1]! ** 2).toBeCloseTo(0, 6)
  })

  it('加入梯度矩信息不改变位移及原有泡沫历史通道', () => {
    const { displacement } = render(Array.from({ length: 4 }, () => [0, 0] as const))
    expect([...displacement.slice(0, 3)]).toEqual([0, 0, 0])
    expect(displacement[3]).toBeCloseTo(0.4, 6)
  })
})
