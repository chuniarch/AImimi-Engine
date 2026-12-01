import { CleanupFailureError } from '@/rendering/core/errors/CleanupFailureError'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebGL1ResourceManager } from '@/rendering/backend/webgl1/WebGL1ResourceManager'
import type { WebGL1Capabilities } from '@/rendering/backend/webgl1/WebGL1Capabilities'
import {
  WebGLBackendDisposedError,
  WebGLContextLostError,
  IncompleteFramebufferError
} from '@/rendering/core/errors'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { CubeTexture } from '@/rendering/resources/CubeTexture'
import { Geometry } from '@/rendering/resources/Geometry'
import {
  texture as renderTexture,
  depth as depthBuffer,
  target as renderTarget,
  caught,
  causes
} from '../fakes/createFramebufferFixture'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { createFakeWebGL1TextureContext } from '../fakes/createFakeWebGL1TextureContext'
import { createFakeWebGL1VertexInputContext } from '../fakes/createFakeWebGL1VertexInputContext'

/**
 * 合并前两批协议 fake，向真实 Managers 提供同一个测试 context。
 *
 * @remarks
 * [DESIGN-WEIGHT:2][fake-webgl-state-versus-gpu]
 *
 * 顶点状态和纹理状态分别保存在各自 fake 内；共享 lost/error 查询入口。
 * getParameter 必须按 pname 分派，不能用对象展开覆盖其中一类查询。
 * 着色器执行与光栅化结果由浏览器测试验证。
 */
function setup(withOES = true) {
  const vertex = createFakeWebGL1VertexInputContext(withOES)
  const texture = createFakeWebGL1TextureContext()
  const vertexParameters: readonly number[] = [
    vertex.gl.CURRENT_PROGRAM,
    vertex.gl.ARRAY_BUFFER_BINDING,
    vertex.gl.ELEMENT_ARRAY_BUFFER_BINDING,
    vertex.oes.VERTEX_ARRAY_BINDING_OES
  ]

  const gl = {
    ...vertex.gl,
    ...texture.gl,
    isContextLost: () => vertex.gl.isContextLost() || texture.gl.isContextLost(),
    getError: () => {
      const error = vertex.gl.getError()
      return error !== vertex.gl.NO_ERROR ? error : texture.gl.getError()
    },
    getParameter: (name: number): unknown =>
      vertexParameters.includes(name) ? vertex.gl.getParameter(name) : texture.gl.getParameter(name)
  } as WebGLRenderingContext

  const capabilities: WebGL1Capabilities = {
    ...vertex.capabilities,
    drawBuffers: null,
    depthTexture: null,
    textureFloat: null,
    textureFloatLinear: null,
    colorBufferFloat: null,
    fboRenderMipmap: null,
    maxVertexTextureUnits: 0,
    maxCombinedTextureUnits: 8,
    standardDerivatives: null,
    shaderTextureLod: null,
    maxTextureSize: 4096,
    maxCubeMapTextureSize: 4096,
    maxTextureUnits: 8
  }
  const invalidateState = vi.fn(() => undefined)
  const resources = new WebGL1ResourceManager(gl, capabilities, { invalidateState })

  // 生命周期测试需要观察关闭后已有子 Manager 的状态，故预先借用引用。
  const members = {
    vertexInputs: resources.vertexInputs,
    renderTargets: resources.renderTargets,
    textures: resources.textures,
    depthBuffers: resources.depthBuffers,
    geometries: resources.geometries,
    programs: resources.programs
  }

  return { vertex, texture, gl, capabilities, invalidateState, resources, members }
}

/** 同名 ShaderModule 故意使用相同源码，检查缓存是否误用 name 或源码字符串。 */
function shader(): ShaderModule {
  return new ShaderModule({
    name: 'same-name',
    language: 'glsl-es-100',
    vertexSource: 'attribute vec3 position; void main() { gl_Position = vec4(position, 1.0); }',
    fragmentSource: 'precision mediump float; void main() { gl_FragColor = vec4(1.0); }'
  })
}

/** 一个 position VBO 和一个 EBO；删除时应恰好出现两次 deleteBuffer。 */
function geometry(): Geometry {
  return new Geometry({
    attributes: {
      position: new VertexAttribute({ data: new Float32Array(9), itemSize: 3 })
    },
    indices: new Uint16Array([0, 1, 2])
  })
}

/** 一个像素的六面数据，不依赖 DOM 图片加载或 sRGB 扩展。 */
function cube(): CubeTexture {
  const face = () => ({ width: 1, height: 1, data: new Uint8Array([1, 2, 3, 255]) })
  return new CubeTexture({
    label: 'same-label',
    storage: { format: 'rgba', type: 'uint8' },
    colorSpace: 'linear',
    source: { kind: 'data', faces: [face(), face(), face(), face(), face(), face()] }
  })
}

/** 让六个 Manager 都真正拥有或借用资源，避免空缓存让释放测试虚假通过。 */
function populate(f: ReturnType<typeof setup>) {
  const color = renderTexture(4),
    depth = depthBuffer(4)
  const cpu = {
    color,
    depth,
    geometry: geometry(),
    shader: shader(),
    cube: cube(),
    texture2D: new DataTexture2D({
      label: 'manager-2d',
      storage: { format: 'rgba', type: 'uint8' },
      colorSpace: 'linear',
      source: { width: 1, height: 1, data: new Uint8Array([1, 2, 3, 255]) }
    }),
    target: renderTarget([color], depth)
  }
  const gpu = {
    geometry: f.members.geometries.get(cpu.geometry),
    program: f.members.programs.get(cpu.shader),
    cube: f.members.textures.get(cpu.cube),
    texture2D: f.members.textures.get(cpu.texture2D),
    target: f.members.renderTargets.get(cpu.target)
  }
  f.members.vertexInputs.bind(cpu.geometry, gpu.geometry, gpu.program)
  return { cpu, gpu }
}

afterEach(() => vi.restoreAllMocks())

describe('WebGL1ResourceManager coordination', () => {
  /**
   * @remarks
   * [DESIGN-WEIGHT:3][webgl-before-delete-order]
   *
   * 普通 listener 可以早于或晚于 Manager 注册；删除屏障必须来自 beforeDelete 接线，
   * 不能依靠“先注册一个 VAO listener”碰巧得到正确顺序。
   */
  it.each(['before', 'after'] as const)(
    'Geometry listener 在 %s 时仍先删 VAO 再删 buffers',
    (when) => {
      const f = setup()
      const cpu = geometry()
      const observer = () => f.vertex.events.push('observer')
      if (when === 'before') cpu.onDispose(observer)

      const gpu = f.members.geometries.get(cpu)
      const program = f.members.programs.get(shader())
      f.members.vertexInputs.bind(cpu, gpu, program)
      if (when === 'after') cpu.onDispose(observer)
      f.vertex.events.length = 0

      cpu.dispose()

      expect(f.vertex.events).toEqual(
        when === 'before'
          ? ['observer', 'delete-vao', 'delete-buffer', 'delete-buffer']
          : ['delete-vao', 'delete-buffer', 'delete-buffer', 'observer']
      )
      expect(f.vertex.readCurrent().vao).toBeNull()
      expect(f.vertex.calls.deleteProgram).not.toHaveBeenCalled()
      f.resources.dispose()
    }
  )

  /** Program 删除必须先清理所有与真实 program 关联的 VAO，但不删除 Geometry。 */
  it('ShaderModule 释放时先删 VAO 再删 program', () => {
    const f = setup()
    const { cpu, gpu } = populate(f)
    f.gl.useProgram(gpu.program.program)
    f.vertex.events.length = 0

    cpu.shader.dispose()

    expect(f.vertex.events).toEqual(['delete-vao', 'delete-program'])
    expect(f.gl.getParameter(f.gl.CURRENT_PROGRAM)).toBeNull()
    expect(f.vertex.calls.deleteBuffer).not.toHaveBeenCalled()
    expect(cpu.geometry.disposed).toBe(false)
    f.resources.dispose()
  })

  /** manual 路径没有 VAO；同一个删除屏障必须先禁用输入并解除 EBO。 */
  it('无 OES 扩展时先解除手动顶点输入，再删除 Geometry buffers', () => {
    const f = setup(false)
    const { cpu } = populate(f)
    const originalDelete = f.vertex.calls.deleteBuffer.getMockImplementation()!
    f.vertex.calls.deleteBuffer.mockImplementation((buffer) => {
      expect(f.vertex.readCurrent().enabled).toEqual([])
      expect(f.vertex.readCurrent().indexBuffer).toBeNull()
      originalDelete(buffer)
    })

    cpu.geometry.dispose()

    expect(f.vertex.calls.deleteBuffer).toHaveBeenCalledTimes(2)
    expect(f.vertex.oes.createVertexArrayOES).not.toHaveBeenCalled()
    f.resources.dispose()
  })

  /**
   * @remarks
   * [DESIGN-WEIGHT:3][webgl-before-delete-order]
   *
   * 故意让依赖清理在执行前失败；少接 beforeDelete 或忽略异常都必须使本测试失败。
   * 直接调用 Manager.release，不借此更改 Resource listener 的异常传播契约。
   */
  it.each(['geometry', 'program'] as const)('%s 删除屏障失败时保留 GPU 资源供重试', (kind) => {
    const f = setup()
    const { cpu } = populate(f)
    const failure = new Error('injected VAO cleanup failure')
    f.vertex.oes.deleteVertexArrayOES.mockImplementationOnce(() => {
      throw failure
    })
    const release = () => {
      if (kind === 'geometry') f.members.geometries.release(cpu.geometry)
      else f.members.programs.release(cpu.shader)
    }

    expectCleanupCause(release, failure)
    expect(f.vertex.calls.deleteBuffer).not.toHaveBeenCalled()
    expect(f.vertex.calls.deleteProgram).not.toHaveBeenCalled()

    release()

    expect(f.vertex.calls.deleteBuffer).toHaveBeenCalledTimes(kind === 'geometry' ? 2 : 0)
    expect(f.vertex.calls.deleteProgram).toHaveBeenCalledTimes(kind === 'program' ? 1 : 0)
    f.resources.dispose()
  })

  /**
   * @remarks
   * [DESIGN-WEIGHT:3][vao-geometry-program-key]
   *
   * 相同 name、相同源码、不同 CPU 对象不合并；同一 Geometry 的两个实际 program
   * 也不能复用同一个 VAO。删除其中一个 program 不应驱逐另一个 program 的布局。
   */
  it('保留对象身份及 Geometry 与真实 program 的组合键', () => {
    const f = setup()
    const a = geometry()
    const b = geometry()
    const shaderA = shader()
    const shaderB = shader()
    const ga = f.members.geometries.get(a)
    const gb = f.members.geometries.get(b)
    const pa = f.members.programs.get(shaderA)
    const pb = f.members.programs.get(shaderB)
    expect(ga).not.toBe(gb)
    expect(pa.program).not.toBe(pb.program)
    expect(f.members.programs.get(shaderA)).toBe(pa)

    f.members.vertexInputs.bind(a, ga, pa)
    f.members.vertexInputs.bind(a, ga, pb)
    const retainedVAO = f.vertex.readCurrent().vao
    f.members.vertexInputs.bind(b, gb, pa)
    expect(f.vertex.oes.createVertexArrayOES).toHaveBeenCalledTimes(3)

    f.members.programs.release(shaderA)
    expect(f.vertex.oes.deleteVertexArrayOES).toHaveBeenCalledTimes(2)
    f.members.vertexInputs.bind(a, ga, pb)
    expect(f.vertex.readCurrent().vao).toBe(retainedVAO)
    expect(f.vertex.oes.createVertexArrayOES).toHaveBeenCalledTimes(3)
    f.resources.dispose()
  })

  /**
   * @remarks
   * [DESIGN-WEIGHT:3][webgl-resource-manager-disposal]
   *
   * spy 保留真实 dispose；既检查协调顺序，也检查真实 GPU 删除和 CPU 所有权。
   * 将顺序改成 geometries 在 vertexInputs 前，或重复释放，都应失败。
   */
  it('固定顺序关闭六个 Manager，重复 dispose 不再删除，不释放 CPU 资源', () => {
    const f = setup()
    const { cpu } = populate(f)
    const order: string[] = []
    for (const [name, member] of Object.entries(f.members)) {
      const original = member.dispose.bind(member)
      vi.spyOn(member, 'dispose').mockImplementation(() => {
        order.push(name)
        original()
      })
    }

    f.resources.dispose()
    f.resources.dispose()

    expect(order).toEqual([
      'vertexInputs',
      'renderTargets',
      'textures',
      'depthBuffers',
      'geometries',
      'programs'
    ])
    expect(f.vertex.oes.deleteVertexArrayOES).toHaveBeenCalledTimes(1)
    expect(f.vertex.calls.deleteBuffer).toHaveBeenCalledTimes(2)
    expect(f.vertex.calls.deleteProgram).toHaveBeenCalledTimes(1)
    expect(f.texture.api.deleteFramebuffer).toHaveBeenCalledTimes(1)
    expect(f.texture.api.deleteRenderbuffer).toHaveBeenCalledTimes(1)
    expect(f.texture.api.deleteTexture).toHaveBeenCalledTimes(3)
    for (const resource of Object.values(cpu)) expect(resource.disposed).toBe(false)

    // 关闭后 CPU 再释放，不应再次回调这些已经取消订阅的 Managers。
    const releases = [
      vi.spyOn(f.members.geometries, 'release'),
      vi.spyOn(f.members.programs, 'release'),
      vi.spyOn(f.members.textures, 'release'),
      vi.spyOn(f.members.depthBuffers, 'release'),
      vi.spyOn(f.members.renderTargets, 'release')
    ]
    for (const resource of Object.values(cpu)) resource.dispose()
    for (const release of releases) expect(release).not.toHaveBeenCalled()
    expect(() => f.resources.geometries).toThrow(WebGLBackendDisposedError)
    expect(() => f.resources.textures).toThrow(WebGLBackendDisposedError)
  })

  /**
   * @remarks
   * [DESIGN-WEIGHT:3][webgl-resource-manager-disposal]
   *
   * 注入“进入该步骤前抛错”，验证协调层停止、关闭入口并从失败步骤重试。
   * 不声称这可以回滚任意子 Manager 内部已经执行的 GL 操作。
   */
  it('中途清理失败不越过屏障，重试不重复已完成步骤', () => {
    const f = setup()
    populate(f)
    const vertexDispose = vi.spyOn(f.members.vertexInputs, 'dispose')
    const failure = new Error('injected render target cleanup failure')
    vi.spyOn(f.members.renderTargets, 'dispose').mockImplementationOnce(() => {
      throw failure
    })

    expect(() => f.resources.dispose()).toThrow(failure)
    expect(vertexDispose).toHaveBeenCalledTimes(1)
    expect(f.texture.api.deleteTexture).not.toHaveBeenCalled()
    expect(f.vertex.calls.deleteBuffer).not.toHaveBeenCalled()
    expect(f.vertex.calls.deleteProgram).not.toHaveBeenCalled()
    expect(() => f.resources.programs).toThrow(WebGLBackendDisposedError)

    f.resources.dispose()

    expect(vertexDispose).toHaveBeenCalledTimes(1)
    expect(f.texture.api.deleteTexture).toHaveBeenCalledTimes(3)
    expect(f.vertex.calls.deleteBuffer).toHaveBeenCalledTimes(2)
    expect(f.vertex.calls.deleteProgram).toHaveBeenCalledTimes(1)
  })

  /** 同步重入外层 dispose 时不能重新进入当前步骤；这不是异步并发锁。 */
  it('dispose 同步重入报告未完成，显式重试不重复删除', () => {
    const f = setup()
    populate(f)
    const original = f.members.vertexInputs.dispose.bind(f.members.vertexInputs)
    vi.spyOn(f.members.vertexInputs, 'dispose').mockImplementation(() => {
      f.resources.dispose()
      original()
    })

    expect(() => f.resources.dispose()).toThrow(CleanupFailureError)
    expect(f.vertex.oes.deleteVertexArrayOES).not.toHaveBeenCalled()
    vi.restoreAllMocks()
    f.resources.dispose()
    expect(f.vertex.oes.deleteVertexArrayOES).toHaveBeenCalledTimes(1)
    expect(f.vertex.calls.deleteBuffer).toHaveBeenCalledTimes(2)
    expect(f.vertex.calls.deleteProgram).toHaveBeenCalledTimes(1)
  })

  /**
   * @remarks
   * [DESIGN-WEIGHT:3][webgl-manager-context-ownership]
   *
   * 全部失效必须取消全部 CPU 订阅，且没有 GL delete。
   * 即使 gl.isContextLost() 后来变回 false，旧一代入口也不能复活。
   */
  it.each([true, false])('context lost 使六个 Manager 全部失效，OES=%s', (withOES) => {
    const f = setup(withOES)
    const { cpu, gpu } = populate(f)
    const invalidations = Object.values(f.members).map((member) =>
      vi.spyOn(member, 'invalidateForContextLoss')
    )
    const releases = [
      vi.spyOn(f.members.geometries, 'release'),
      vi.spyOn(f.members.programs, 'release'),
      vi.spyOn(f.members.textures, 'release'),
      vi.spyOn(f.members.depthBuffers, 'release'),
      vi.spyOn(f.members.renderTargets, 'release')
    ]
    f.vertex.setLost(true)
    f.texture.setLost(true)

    f.resources.invalidateForContextLoss()
    f.resources.invalidateForContextLoss()
    for (const invalidate of invalidations) expect(invalidate).toHaveBeenCalledTimes(1)

    f.vertex.setLost(false)
    f.texture.setLost(false)
    expect(() => f.resources.programs).toThrow(WebGLContextLostError)
    expect(() => f.members.programs.get(cpu.shader)).toThrow(WebGLContextLostError)
    expect(() => f.members.geometries.get(cpu.geometry)).toThrow(WebGLContextLostError)
    expect(() => f.members.textures.get(cpu.cube)).toThrow(WebGLContextLostError)
    expect(() => f.resources.textures).toThrow(WebGLContextLostError)
    expect(() => f.members.textures.get(cpu.texture2D)).toThrow(WebGLContextLostError)
    expect(() => f.members.renderTargets.get(cpu.target)).toThrow(WebGLContextLostError)
    expect(() => f.members.vertexInputs.bind(cpu.geometry, gpu.geometry, gpu.program)).toThrow(
      WebGLContextLostError
    )

    for (const resource of Object.values(cpu)) resource.dispose()
    for (const release of releases) expect(release).not.toHaveBeenCalled()
    f.resources.dispose()
    expect(f.vertex.oes.deleteVertexArrayOES).not.toHaveBeenCalled()
    expect(f.vertex.calls.deleteBuffer).not.toHaveBeenCalled()
    expect(f.vertex.calls.deleteProgram).not.toHaveBeenCalled()
    expect(f.texture.deleted).toEqual([])
  })

  /** DOM lost 事件可能尚未到达；入口发现物理 lost 时也应失效整个 Manager 集合。 */
  it('无需等待 DOM 事件，访问入口时发现 lost 就整体失效', () => {
    const f = setup()
    populate(f)
    const invalidate = vi.spyOn(f.members.renderTargets, 'invalidateForContextLoss')
    f.vertex.setLost(true)

    expect(() => f.resources.geometries).toThrow(WebGLContextLostError)

    expect(invalidate).toHaveBeenCalledTimes(1)
    f.resources.dispose()
    expect(f.texture.deleted).toEqual([])
  })

  /** State 回调仅传播失效信号；协调层不偷偷创建第二份 State 缓存。 */
  it('所有 Manager 的状态失效都到达同一个 State 回调', () => {
    const f = setup()
    for (const member of Object.values(f.members)) {
      f.invalidateState.mockClear()
      member.invalidateForContextLoss()
      expect(f.invalidateState).toHaveBeenCalledTimes(1)
    }
    f.resources.dispose()
  })

  /** 同一 CPU 资源可供两个 context 使用；关闭 A 不能删除 B 的 GPU 表示。 */
  it('两个协调器不通过静态注册表共享 GPU 资源或生命周期', () => {
    const a = setup()
    const b = setup()
    const { cpu, gpu } = populate(a)
    const bGeometry = b.members.geometries.get(cpu.geometry)
    const bProgram = b.members.programs.get(cpu.shader)
    const bCube = b.members.textures.get(cpu.cube)
    const b2D = b.members.textures.get(cpu.texture2D)
    expect(b2D.handle).not.toBe(gpu.texture2D.handle)
    const bTarget = b.members.renderTargets.get(cpu.target)
    b.members.vertexInputs.bind(cpu.geometry, bGeometry, bProgram)
    expect(bGeometry).not.toBe(gpu.geometry)
    expect(bProgram.program).not.toBe(gpu.program.program)
    expect(bCube.handle).not.toBe(gpu.cube.handle)
    expect(bTarget.framebuffer).not.toBe(gpu.target.framebuffer)

    a.resources.dispose()

    expect(b.members.geometries.get(cpu.geometry)).toBe(bGeometry)
    expect(b.members.programs.get(cpu.shader)).toBe(bProgram)
    expect(b.members.textures.get(cpu.cube)).toBe(bCube)
    expect(b.members.textures.get(cpu.texture2D)).toBe(b2D)
    expect(b.members.renderTargets.get(cpu.target)).toBe(bTarget)
    expect(b.vertex.calls.deleteBuffer).not.toHaveBeenCalled()
    expect(b.texture.deleted).toEqual([])
    for (const resource of Object.values(cpu)) expect(resource.disposed).toBe(false)
    b.resources.dispose()
  })

  /** 构造只组装对象，不提前创建 GPU 资源；已经 lost 的 context 则应直接拒绝。 */
  it('懒创建 GPU 资源，并拒绝在已丢失的 context 上组装新实例', () => {
    const f = setup()
    expect(f.vertex.calls.createProgram).not.toHaveBeenCalled()
    expect(f.vertex.calls.createBuffer).not.toHaveBeenCalled()
    expect(f.vertex.oes.createVertexArrayOES).not.toHaveBeenCalled()
    expect(f.texture.api.createTexture).not.toHaveBeenCalled()
    expect(f.texture.api.createFramebuffer).not.toHaveBeenCalled()
    expect(f.texture.api.createRenderbuffer).not.toHaveBeenCalled()
    f.vertex.setLost(true)

    expect(
      () =>
        new WebGL1ResourceManager(f.gl, f.capabilities, {
          invalidateState: f.invalidateState
        })
    ).toThrow(WebGLContextLostError)

    f.resources.dispose()
  })

  /**
   * 恢复后不复活旧 Managers，而是用新的能力快照组装新一代。
   * 此用例检查按需重建和新旧管理器隔离。真实恢复事件与扩展探测由浏览器测试覆盖。
   */
  it('新一代可从仍存活的 CPU 数据重建，旧一代仍拒绝工作', () => {
    const f = setup()
    const { cpu, gpu } = populate(f)
    f.vertex.setLost(true)
    f.texture.setLost(true)
    f.resources.invalidateForContextLoss()
    f.vertex.setLost(false)
    f.texture.setLost(false)
    const freshCapabilities = { ...f.capabilities }
    const next = new WebGL1ResourceManager(f.gl, freshCapabilities, {
      invalidateState: f.invalidateState
    })

    expect(() => f.resources.programs).toThrow(WebGLContextLostError)
    expect(next.programs.get(cpu.shader).program).not.toBe(gpu.program.program)
    expect(next.geometries.get(cpu.geometry)).not.toBe(gpu.geometry)
    expect(next.textures.get(cpu.cube).handle).not.toBe(gpu.cube.handle)
    expect(next.textures.get(cpu.texture2D).handle).not.toBe(gpu.texture2D.handle)
    expect(next.renderTargets.get(cpu.target).framebuffer).not.toBe(gpu.target.framebuffer)

    next.dispose()
    f.resources.dispose()
    for (const resource of Object.values(cpu)) expect(resource.disposed).toBe(false)
  })

  /** 前一步返回时 context 已 lost，后续步骤只能丢弃记录，不能继续发送 GL 删除。 */
  it('整体关闭过程中发生 lost 时，剩余资源转为无 GL 清理', () => {
    const f = setup()
    populate(f)
    const original = f.members.vertexInputs.dispose.bind(f.members.vertexInputs)
    vi.spyOn(f.members.vertexInputs, 'dispose').mockImplementation(() => {
      original()
      f.vertex.setLost(true)
      f.texture.setLost(true)
    })

    f.resources.dispose()

    expect(f.vertex.oes.deleteVertexArrayOES).toHaveBeenCalledTimes(1)
    expect(f.vertex.calls.deleteBuffer).not.toHaveBeenCalled()
    expect(f.vertex.calls.deleteProgram).not.toHaveBeenCalled()
    expect(f.texture.deleted).toEqual([])
  })
})

/**
 * @remarks
 * [DESIGN-WEIGHT:3][webgl-resource-manager-disposal]
 * Given 每个 Manager 均有实际资源；When 二维清理中断；Then 游标不越过该步。
 * spy 只注入一次故障，第二次仍调用真实 Manager.dispose，而非用 mock 代替清理。
 */
describe('WebGL1ResourceManager unified Texture cleanup', () => {
  it('统一 Texture Manager 抛错后从同一步重试，之前成功的步骤不重复', () => {
    const f = setup()
    const { cpu, gpu } = populate(f)
    expect(
      f.texture.uploads.some(
        ({ args }) => args[0] === f.gl.TEXTURE_2D && args[8] instanceof Uint8Array
      )
    ).toBe(true)
    const vao = vi.spyOn(f.members.vertexInputs, 'dispose')
    const targets = vi.spyOn(f.members.renderTargets, 'dispose')
    const geometries = vi.spyOn(f.members.geometries, 'dispose')
    const failure = new Error('2d cleanup failure')
    const textures = vi.spyOn(f.members.textures, 'dispose').mockImplementationOnce(() => {
      throw failure
    })

    expect(() => f.resources.dispose()).toThrow(failure)
    expect(geometries).not.toHaveBeenCalled()
    expect(f.texture.deleted).not.toContain(gpu.texture2D.handle)
    expect(() => f.resources.textures).toThrow(WebGLBackendDisposedError)

    f.resources.dispose()
    expect(vao).toHaveBeenCalledTimes(1)
    expect(targets).toHaveBeenCalledTimes(1)
    expect(textures).toHaveBeenCalledTimes(2)
    expect(geometries).toHaveBeenCalledTimes(1)
    expect(f.texture.deleted.filter((handle) => handle === gpu.texture2D.handle)).toHaveLength(1)
    expect(cpu.texture2D.disposed).toBe(false)
  })
})

describe('Coordinator cleanup completion barrier', () => {
  /** 外层资源正在 release 时，协调器不能越过这个尚在 running 的 Manager。 */
  it('Geometry release 中重入整体关闭，不提前清理 program，重试沿游标继续', () => {
    const f = setup()
    const { cpu } = populate(f)
    const remove = f.vertex.calls.deleteBuffer.getMockImplementation()!
    f.vertex.calls.deleteBuffer.mockImplementationOnce((buffer) => {
      expect(() => f.resources.dispose()).toThrow(CleanupFailureError)
      expect(f.vertex.calls.deleteProgram).not.toHaveBeenCalled()
      remove(buffer)
    })
    f.members.geometries.release(cpu.geometry)
    f.resources.dispose()
    expect(f.vertex.calls.deleteBuffer).toHaveBeenCalledTimes(2)
    expect(f.vertex.calls.deleteProgram).toHaveBeenCalledTimes(1)
  })
})

/** 清理错误统一包装，但最底层原始异常的身份必须完整保留。 */
function expectCleanupCause(action: () => void, expected: unknown): void {
  let failure: unknown
  try {
    action()
  } catch (error) {
    failure = error
  }
  expect(failure).toBeInstanceOf(CleanupFailureError)
  const causes: unknown[] = []
  const visit = (error: unknown): void => {
    causes.push(error)
    if (error instanceof CleanupFailureError) {
      for (const entry of error.failures) visit(entry.cause)
    }
  }
  visit(failure)
  expect(causes).toContain(expected)
}

/** [DESIGN-WEIGHT:3][webgl-manager-context-ownership] */
describe('Shared context generation across resource managers', () => {
  it('一个成员显式失效后，提前借出的其他 storage Managers 不能复用旧缓存', () => {
    const f = setup(),
      { cpu } = populate(f)
    const count = f.texture.api.createTexture.mock.calls.length
    f.members.renderTargets.invalidateForContextLoss()
    expect(f.gl.isContextLost()).toBe(false)
    expect(() => f.members.textures.get(cpu.texture2D)).toThrow(WebGLContextLostError)
    expect(() => f.members.textures.get(cpu.cube)).toThrow(WebGLContextLostError)
    expect(() => f.resources.programs).toThrow(WebGLContextLostError)
    expect(f.texture.api.createTexture).toHaveBeenCalledTimes(count)
    f.resources.dispose()
    expect(f.texture.deleted).toEqual([])
  })
  it('上传中成员失效而物理 context 仍 ready，不发布或恢复旧代句柄', () => {
    const f = setup(),
      { cpu } = populate(f)
    f.members.textures.release(cpu.texture2D)
    f.texture.api.bindTexture.mockClear()
    f.texture.api.deleteTexture.mockClear()
    f.texture.api.texImage2D.mockImplementationOnce(() => {
      f.members.textures.invalidateForContextLoss()
    })
    expect(() => f.members.textures.get(cpu.texture2D)).toThrow(WebGLContextLostError)
    expect(f.texture.api.bindTexture).toHaveBeenCalledTimes(1)
    expect(f.texture.api.deleteTexture).not.toHaveBeenCalled()
    expect(() => f.members.renderTargets.get(cpu.target)).toThrow(WebGLContextLostError)
    f.resources.dispose()
  })
})

/** [DESIGN-WEIGHT:3][webgl-manager-context-ownership] */
describe('WebGL resource access during context loss and shutdown', () => {
  function subject(kind: '2d' | 'cube' | 'target') {
    const f = setup(),
      { cpu } = populate(f)
    const get =
      kind === '2d'
        ? () => f.members.textures.get(cpu.texture2D)
        : kind === 'cube'
          ? () => f.members.textures.get(cpu.cube)
          : () => f.members.renderTargets.get(cpu.target)
    if (kind === '2d') f.members.textures.release(cpu.texture2D)
    else if (kind === 'cube') f.members.textures.release(cpu.cube)
    else {
      f.members.renderTargets.release(cpu.target)
      f.members.textures.release(cpu.color)
      f.members.depthBuffers.release(cpu.depth)
    }
    return { ...f, get }
  }
  it.each(['2d', 'cube', 'target'] as const)(
    '%s: 上传回调内失效后不继续 sampler、附件或 error 查询',
    (kind) => {
      const f = subject(kind)
      f.texture.api.texImage2D.mockClear()
      f.texture.api.texImage2D.mockImplementationOnce(() => {
        f.members.textures.invalidateForContextLoss()
        f.texture.api.texParameteri.mockClear()
        f.texture.api.framebufferTexture2D.mockClear()
        f.texture.api.getError.mockClear()
      })
      expect(f.get).toThrow(WebGLContextLostError)
      expect(f.texture.api.texImage2D).toHaveBeenCalledTimes(1)
      expect(f.texture.api.texParameteri).not.toHaveBeenCalled()
      expect(f.texture.api.framebufferTexture2D).not.toHaveBeenCalled()
      expect(f.texture.api.getError).not.toHaveBeenCalled()
    }
  )
  it.each(['2d', 'cube'] as const)('%s: 最终 getError 使另一成员失效时不发布 handle', (kind) => {
    const f = subject(kind),
      originalStore = f.texture.api.pixelStorei.getMockImplementation()!
    let restored = false,
      finalQueries = 0
    f.texture.api.pixelStorei.mockImplementation((name, value) => {
      originalStore(name, value)
      if (name === f.gl.UNPACK_COLORSPACE_CONVERSION_WEBGL && value === f.gl.BROWSER_DEFAULT_WEBGL)
        restored = true
    })
    f.texture.api.getError.mockImplementation(() => {
      if (restored && ++finalQueries === 2) f.members.renderTargets.invalidateForContextLoss()
      return f.gl.NO_ERROR
    })
    expect(f.get).toThrow(WebGLContextLostError)
    expect(finalQueries).toBe(2)
  })
  it.each(['2d', 'cube', 'target'] as const)(
    '%s: 业务错误和恢复 lost 同时发生时保留业务 cause',
    (kind) => {
      const f = subject(kind),
        a = new Error('original upload failure')
      f.texture.api.texImage2D.mockImplementationOnce(() => {
        throw a
      })
      f.texture.api.activeTexture.mockImplementationOnce(() => {
        f.members.renderTargets.invalidateForContextLoss()
      })
      let failure: unknown
      try {
        f.get()
      } catch (cause) {
        failure = cause
      }
      expect(failure).toBeInstanceOf(AggregateError)
      expect(causes(failure)).toContain(a)
      expect(causes(failure).some((cause: unknown) => cause instanceof WebGLContextLostError)).toBe(
        true
      )
    }
  )
  it('FBO 恢复 framebuffer 时失效，不能再恢复 renderbuffer', () => {
    const f = subject('target'),
      original = f.texture.api.bindFramebuffer.getMockImplementation()!
    const old = f.gl.getParameter(f.gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null
    let lost = false,
      extraRestore = false
    f.texture.api.bindFramebuffer.mockImplementation((target, value) => {
      original(target, value)
      if (value === old) {
        lost = true
        f.members.textures.invalidateForContextLoss()
      }
    })
    f.texture.api.bindRenderbuffer.mockImplementation(() => {
      if (lost) extraRestore = true
    })
    expect(f.get).toThrow(WebGLContextLostError)
    expect(extraRestore).toBe(false)
  })
  it('FBO rollback 删除第一项时失效，不继续删除颜色或 depth', () => {
    const f = subject('target')
    f.texture.api.checkFramebufferStatus.mockReturnValueOnce(0x8cd6)
    f.texture.api.deleteFramebuffer.mockImplementationOnce(() => {
      f.members.textures.invalidateForContextLoss()
      f.texture.api.deleteTexture.mockClear()
      f.texture.api.deleteRenderbuffer.mockClear()
    })
    const failure = caught(f.get)
    expect(causes(failure).some((cause) => cause instanceof IncompleteFramebufferError)).toBe(true)
    expect(causes(failure).some((cause) => cause instanceof WebGLContextLostError)).toBe(true)
    expect(f.texture.api.deleteTexture).not.toHaveBeenCalled()
    expect(f.texture.api.deleteRenderbuffer).not.toHaveBeenCalled()
  })
})

// Missing unified coordinator wiring must fail before any source allocation.
describe('unified texture coordinator entry', () => {
  it('exposes one manager for 2D and cube and closes held access at coordinator shutdown', () => {
    const f = setup()
    expect(f.members.textures).toBeDefined()
    const { cpu, gpu } = populate(f)
    expect(gpu.cube.generation).toBe(gpu.texture2D.generation)
    expect(f.members.textures.get(cpu.cube)).toBe(gpu.cube)
    vi.spyOn(f.members.renderTargets, 'dispose').mockImplementationOnce(() => {
      throw new Error('blocked')
    })
    expect(() => f.resources.dispose()).toThrow()
    expect(() => f.members.textures.get(cpu.texture2D)).toThrow(WebGLBackendDisposedError)
    f.resources.dispose()
  })
})
