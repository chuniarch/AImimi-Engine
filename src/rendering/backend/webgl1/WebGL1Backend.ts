import type { RenderTarget } from '@/rendering/resources/RenderTarget'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import type { DrawSubmission, RenderBackend } from '@/rendering/backend/RenderBackend'
import type { RenderSurfaceScopeDescriptor } from '@/rendering/backend/RenderSurface'
import {
  InvalidMaterialError,
  UnsupportedRenderFeatureError,
  WebGLBackendDisposedError,
  WebGLContextCreationError,
  WebGLContextLostError,
  WebGLOperationError
} from '@/rendering/core/errors'
import { Geometry } from '@/rendering/resources/Geometry'
import type { TextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import { Material } from '@/rendering/resources/Material'
import { detectWebGL1Capabilities, type WebGL1Capabilities } from './WebGL1Capabilities'
import {
  WebGLContextLifecycle,
  type WebGLContextFailure,
  type WebGLContextSuppressedError
} from './WebGLContextLifecycle'
import { WebGL1ResourceManager } from './WebGL1ResourceManager'
import { WebGL1State } from './WebGL1State'
import { WebGL1Uniforms } from './WebGL1Uniforms'
import { WebGL1SurfaceScope } from './WebGL1SurfaceScope'
import { assertTextureOperation } from './WebGL1TextureUploadSupport'

/** WebGL1 的诊断策略；不改变资源创建、反馈别名和 context 生命周期检查。 */
export interface WebGL1BackendOptions {
  /** 每次 draw 前后同步查询 GL error。默认关闭；开启会显著影响提交性能。 */
  readonly debugDrawErrors?: boolean
}

interface Generation {
  readonly capabilities: WebGL1Capabilities
  readonly commands: WebGLRenderingContext
  readonly token: object
  readonly state: WebGL1State
  readonly resources: WebGL1ResourceManager
  readonly uniforms: WebGL1Uniforms
  readonly scope: WebGL1SurfaceScope
  /** 每代查询一次，恢复后重新检测；不会拖慢三角形路径。 */
  pointSizeRange: readonly [number, number] | null
  valid: boolean
}

/**
 * 将 DrawSubmission 转换成当前 WebGL1 context 的真实绘制命令。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][webgl-backend-command-ownership]
 * 上层决定画什么、画到哪里、先后顺序；本类负责如何执行 gl.*。
 * 不遍历 Scene，不给 Material 写 modelMatrix，不拥有 CPU Resource。
 * canvas/context 应由本 Backend 独占管理，应用不能在 draw 中途插入原生 GL 调用。
 */
export class WebGL1Backend implements RenderBackend {
  private readonly canvas: HTMLCanvasElement
  private readonly gl: WebGLRenderingContext
  private readonly lifecycle: WebGLContextLifecycle
  private readonly debugDrawErrors: boolean

  private generation: Generation
  private disposedValue = false
  private cleanupComplete = false

  /** 对象身份令牌，不是会不断增长的计数器。 */
  private epoch: object = {}

  private suppressedValue: WebGLContextSuppressedError | null = null

  /**
   * 创建 context 和当前代的 CPU 管理对象；GPU 资源仍在首次使用时创建。
   * label 仅用于诊断，不以 canvas.id 或 constructor.name 充当稳定身份。
   */
  constructor(
    canvas: HTMLCanvasElement,
    label = 'WebGL1Backend',
    attributes: WebGLContextAttributes = {},
    options: WebGL1BackendOptions = {}
  ) {
    this.canvas = canvas
    this.debugDrawErrors = options.debugDrawErrors === true
    const gl = canvas.getContext('webgl', {
      alpha: false,
      depth: true,
      ...attributes
    })

    if (gl === null) throw new WebGLContextCreationError(label)

    this.gl = gl
    this.generation = this.createGeneration()

    this.lifecycle = new WebGLContextLifecycle(canvas, {
      onLost: () => {
        this.invalidateGeneration()
      },

      restore: () => {
        const epoch = this.epoch
        const candidate = this.createGeneration()

        if (this.disposedValue || epoch !== this.epoch || this.gl.isContextLost()) {
          candidate.resources.invalidateForContextLoss()
          candidate.resources.dispose()

          throw new WebGLContextLostError('publish restored backend')
        }

        this.generation = candidate
      },

      onReady: () => {
        if (this.gl.isContextLost()) {
          throw new WebGLContextLostError('finish restoration')
        }
      },

      onRestoreFailed: () => {
        // 原始错误由 lifecycle.lastFailure 保存，不在 DOM listener 中继续抛出。
      },

      onSuppressedError: (error) => {
        this.suppressedValue = error
      }
    })
  }

  /** 物理 lost 可能早于事件；一旦观察到，旧代即永久失效。 */
  get ready(): boolean {
    if (this.disposedValue) return false

    if (this.gl.isContextLost()) this.invalidateGeneration()

    return this.lifecycle.isReady && this.generation.valid && this.generation.resources.available
  }

  get resourceEpoch(): object | null {
    return this.ready ? this.generation.token : null
  }

  /** 恢复失败是可观察状态，不会被转换成静默的 draw no-op。 */
  get lastFailure(): WebGLContextFailure | null {
    return this.lifecycle.lastFailure
  }

  /** 旧调用栈的错误供诊断使用，不覆盖当前生命周期失败。 */
  get lastSuppressedError(): WebGLContextSuppressedError | null {
    return this.suppressedValue
  }

  /**
   * 把 CSS 尺寸和像素比转换成 drawing-buffer 尺寸；不修改 canvas.style。
   *
   * @remarks
   * [DESIGN-WEIGHT:2][drawing-buffer-resize-boundary]
   * 隐藏元素允许传 0，实际缓冲至少 1×1。先验证两个维度再赋值，避免参数
   * 无效时只修改一半；这不承诺浏览器 GPU 分配失败时能够回滚。
   */
  resizeDrawingBuffer(cssWidth: number, cssHeight: number, pixelRatio: number): void {
    const generation = this.requireGeneration('resize drawing buffer')
    this.assertOutsideScope(generation, 'resize drawing buffer')

    if (
      !Number.isFinite(cssWidth) ||
      cssWidth < 0 ||
      !Number.isFinite(cssHeight) ||
      cssHeight < 0 ||
      !Number.isFinite(pixelRatio) ||
      pixelRatio <= 0
    ) {
      throw new WebGLOperationError('resize', 'drawing buffer', 'invalid dimensions or pixel ratio')
    }

    const width = Math.max(1, Math.floor(cssWidth * pixelRatio))
    const height = Math.max(1, Math.floor(cssHeight * pixelRatio))
    const limits: unknown = this.gl.getParameter(this.gl.MAX_VIEWPORT_DIMS)

    this.requireGeneration('validate drawing-buffer size')

    if (
      !(limits instanceof Int32Array) ||
      limits.length !== 2 ||
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width > limits[0]! ||
      height > limits[1]!
    ) {
      throw new UnsupportedRenderFeatureError('drawing-buffer size', 'exceeds viewport limits')
    }

    if (this.canvas.width !== width) this.canvas.width = width
    if (this.canvas.height !== height) this.canvas.height = height

    generation.state.invalidate()
    this.requireGeneration('finish drawing-buffer resize')
  }

  readTargetRGBA8(target: RenderTarget, pixels: Uint8Array): void {
    const { width, height, attachments } = target
    const storage = attachments.colors[0]?.texture.descriptor.storage
    if (
      storage?.format !== 'rgba' ||
      storage.type !== 'uint8' ||
      pixels.length !== width * height * 4
    )
      throw new RangeError('readTargetRGBA8 requires an RGBA8 target and a matching byte buffer')
    this.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
      const gl = this.requireGeneration('read colour attachment').commands
      const alignment = gl.getParameter(gl.PACK_ALIGNMENT) as number
      try {
        if (alignment !== 1) gl.pixelStorei(gl.PACK_ALIGNMENT, 1)
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
        if (this.debugDrawErrors) assertTextureOperation(gl, 'readPixels', target.label)
      } finally {
        if (alignment !== 1 && !gl.isContextLost()) gl.pixelStorei(gl.PACK_ALIGNMENT, alignment)
      }
    })
  }

  generateMipmaps(texture: RenderTexture): void {
    const generation = this.requireGeneration('generate mipmaps')
    this.assertOutsideScope(generation, 'generate mipmaps')
    if (!(texture instanceof RenderTexture)) {
      throw new UnsupportedRenderFeatureError('generate mipmaps', 'requires a RenderTexture')
    }
    texture.assertUsable()
    if (
      texture.descriptor.storage.type === 'float32' &&
      (generation.capabilities.colorBufferFloat === null ||
        generation.capabilities.textureFloatLinear === null)
    ) {
      throw new UnsupportedRenderFeatureError(
        'generate mipmaps',
        'float32 requires colorBufferFloat and textureFloatLinear'
      )
    }
    generation.resources.textures.generateMipmaps(texture)
    this.requireGeneration('finish mipmaps')
  }

  /** Boundary used when the legacy forward renderer shares this context between compute steps. */
  beginLegacyCompute(): void {
    const generation = this.requireGeneration('begin legacy compute')
    this.assertOutsideScope(generation, 'begin legacy compute')
    generation.resources.textures.invalidateSamplerCache()
    generation.state.invalidate()
  }

  endLegacyCompute(): void {
    const generation = this.requireGeneration('end legacy compute')
    this.assertOutsideScope(generation, 'end legacy compute')
    generation.resources.textures.invalidateSamplerCache()
    generation.resources.vertexInputs.unbind()
    generation.state.invalidate()
  }

  /** Borrow for a legacy sampler. Restore the surface sampler after base-level history reads. */
  borrowSurfaceTexture(texture: RenderTexture): WebGLTexture {
    const generation = this.requireGeneration('borrow surface texture')
    this.assertOutsideScope(generation, 'borrow surface texture')
    return generation.resources.textures.borrowForLegacySampling(texture)
  }

  /** Scope 负责目标绑定、入口清除，以及正常/异常/嵌套退出时的 surface 恢复。 */
  withRenderSurface(descriptor: RenderSurfaceScopeDescriptor, callback: () => undefined): void {
    this.requireGeneration('enter render surface').scope.run(descriptor, callback)
  }

  /**
   * 执行一次完整 draw；不把成功提交解释成 GPU 已经执行完成。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][webgl-draw-order]
   * 资源解析 → uniform 预检 → program/state → uniforms/textures → vertex input → draw。
   * 资源冷路径可能使 State 缓存失效，所以必须先解析，再应用本次 draw 的状态。
   * VertexInputManager 最后绑定 VAO/EBO，避免先前的 buffer 上传扰乱索引来源。
   */
  draw(submission: DrawSubmission): void {
    const generation = this.requireGeneration('draw')
    generation.scope.assertDrawable()

    if (
      !(submission?.item?.geometry instanceof Geometry) ||
      !(submission?.item?.material instanceof Material) ||
      submission.view === null ||
      typeof submission.view !== 'object'
    ) {
      throw new InvalidMaterialError('submission', 'invalid draw submission')
    }

    const { geometry, material } = submission.item
    // 空范围不分配资源、不发 GL draw；ForwardPass 的 clear 仍执行。
    geometry.assertUsable()
    material.assertUsable()
    if (geometry.drawCount === 0) return
    if (geometry.topology === 'points') this.validatePointSize(generation, material)
    const errorLabel = submission.errorLabel ?? material.shaderModule.name
    if (this.debugDrawErrors) {
      assertTextureOperation(generation.commands, 'before draw', errorLabel)
    }

    if (
      material.shaderModule.requiresShaderTextureLod &&
      generation.capabilities.shaderTextureLod === null
    ) {
      throw new UnsupportedRenderFeatureError('shader LOD', 'EXT_shader_texture_lod is required')
    }
    if (
      material.shaderModule.requiresStandardDerivatives &&
      generation.capabilities.standardDerivatives === null
    ) {
      throw new UnsupportedRenderFeatureError(
        'shader derivatives',
        'OES_standard_derivatives is required'
      )
    }
    const program = generation.resources.programs.get(material.shaderModule)
    const buffers = generation.resources.geometries.get(geometry)
    const commands = generation.uniforms.prepare(program, submission)

    this.assertCurrentDraw(generation)

    generation.state.useProgram(program.program)
    this.applyDrawState(material, generation.state, generation.commands)
    generation.uniforms.upload(commands)
    generation.resources.vertexInputs.bind(geometry, buffers, program)

    this.assertCurrentDraw(generation)

    if (buffers.indexBuffer === null) {
      generation.commands.drawArrays(buffers.primitiveMode, buffers.drawFirst, buffers.drawCount)
    } else {
      if (buffers.indexType === null) {
        throw new WebGLOperationError('draw', 'Geometry', 'index buffer has no index type')
      }

      generation.commands.drawElements(
        buffers.primitiveMode,
        buffers.drawCount,
        buffers.indexType,
        // 按实际 GPU 类型换算；Uint32 降成 Uint16 后必须乘 2。
        buffers.drawFirst *
          (buffers.indexType === generation.commands.UNSIGNED_BYTE
            ? 1
            : buffers.indexType === generation.commands.UNSIGNED_SHORT
              ? 2
              : 4)
      )
    }

    this.assertCurrentDraw(generation)
    if (this.debugDrawErrors) {
      assertTextureOperation(generation.commands, 'draw', errorLabel)
    }
  }

  /**
   * 将像素尺寸承诺落到设备能力上。
   * [DESIGN-WEIGHT:3][point-size-device-contract]
   *
   * 尺寸大于设备上限时明确报错；billboard 是后续显式绘制方案，不静默改变本次几何。
   * 该契约要求 shader 使用声明的 pointSizePixels 写 gl_PointSize；不能证明任意用户 GLSL
   * 的数值语义，因此本批工厂给出正确写法，用户自定义 shader 负责遵守该语义。
   */
  private validatePointSize(generation: Generation, material: Material): void {
    const size = material.pointSizePixels
    if (size === undefined || material.shaderModule.builtInUniforms.pointSizePixels === undefined) {
      throw new InvalidMaterialError(
        'pointSizePixels',
        'points require size and shader built-in binding'
      )
    }
    if (generation.pointSizeRange === null) {
      const range: unknown = generation.commands.getParameter(
        generation.commands.ALIASED_POINT_SIZE_RANGE
      )
      if (
        !(range instanceof Float32Array) ||
        range.length !== 2 ||
        !Number.isFinite(range[0]) ||
        !Number.isFinite(range[1]) ||
        range[0]! <= 0 ||
        range[1]! < range[0]!
      ) {
        throw new UnsupportedRenderFeatureError('point size', 'invalid device point size range')
      }
      generation.pointSizeRange = Object.freeze([range[0]!, range[1]!])
    }
    if (size < generation.pointSizeRange[0] || size > generation.pointSizeRange[1]) {
      throw new UnsupportedRenderFeatureError(
        'point size',
        `${size} pixels exceeds device range ${generation.pointSizeRange.join('..')}`
      )
    }
  }

  /**
   * 结束 Backend 的 GPU 生命周期，不释放 Geometry/Material/Texture 等 CPU 对象。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][webgl-backend-disposal]
   * 活动 scope 中拒绝 dispose，避免删除退出时仍需恢复的 FBO。
   * 清理失败后仍禁止新 draw；再次显式 dispose 交给 ResourceManager 继续清理。
   */
  dispose(): void {
    if (this.cleanupComplete) return

    this.assertOutsideScope(this.generation, 'dispose backend')

    this.disposedValue = true
    this.epoch = {}
    this.lifecycle.dispose()

    this.generation.valid = false
    this.generation.state.invalidate()
    this.generation.resources.dispose()

    this.cleanupComplete = true
  }

  /** 创建一代独立 Manager；恢复不复活旧 handles，也不立即上传全部 CPU 资源。 */
  private createGeneration(): Generation {
    const capabilities = detectWebGL1Capabilities(this.gl)
    const token = {}
    const check = () => {
      if (this.requireGeneration('execute generation command').token !== token)
        throw new WebGLContextLostError('execute stale generation command')
    }
    const commands = new Proxy(this.gl, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target)
        if (typeof value !== 'function') return value
        return (...args: unknown[]): unknown => {
          if (key !== 'isContextLost') check()
          const result: unknown = Reflect.apply(value, target, args)
          if (key !== 'isContextLost') check()
          return result
        }
      }
    })
    const state = new WebGL1State(commands)

    const resources = new WebGL1ResourceManager(this.gl, capabilities, {
      invalidateState: () => {
        state.invalidate()
      }
    })

    const scope = new WebGL1SurfaceScope(commands, state, {
      assertReady: () => {
        this.requireGeneration('use render surface')
      },

      isCurrent: () =>
        !this.disposedValue &&
        this.generation?.token === token &&
        this.generation.valid &&
        resources.available,

      resolveTarget: (target) => resources.renderTargets.get(target),
      assertTargetUsable: (record) => resources.renderTargets.assertRecordUsable(record)
    })

    // Capture the complete CPU sampling plan before any sampler allocation/binding.
    const samples = new Map<string, TextureSamplingBinding>()
    const resolve = (name: string) => {
      const binding = samples.get(name)
      if (!binding) throw new InvalidMaterialError(name, 'missing sampling preflight')
      scope.assertCanSample(binding.texture, name)
      return resources.textures.sample(binding)
    }
    const uniforms = new WebGL1Uniforms(
      this.gl,
      capabilities.maxTextureUnits,
      (_source, name) => resolve(name),
      (_source, name) => resolve(name).handle,
      (requests) => {
        samples.clear()
        for (const { name, binding } of requests) {
          scope.assertCanSample(binding.texture, name)
          resources.textures.validateSampling(binding)
          samples.set(name, binding)
        }
      },
      () => scope.assertDrawable(),
      capabilities
    )

    return {
      capabilities,
      commands,
      token,
      state,
      resources,
      uniforms,
      scope,
      pointSizeRange: null,
      valid: true
    }
  }

  /**
   * 应用本次绘制的完整固定状态。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][draw-dither-state]
   *
   * 未支持的 blend/stencil/scissor 等固定关闭。DITHER 由 Material 明确选择：
   * 编码深度的 draw 关闭，后续普通颜色 draw 可以重新开启。
   * 不承诺 scope 退出恢复所有 GL 状态；下一笔 draw 重新应用自己的状态。
   */
  private applyDrawState(material: Material, state: WebGL1State, gl: WebGLRenderingContext): void {
    for (const capability of [
      gl.STENCIL_TEST,
      gl.SCISSOR_TEST,
      gl.POLYGON_OFFSET_FILL,
      gl.SAMPLE_ALPHA_TO_COVERAGE,
      gl.SAMPLE_COVERAGE
    ]) {
      gl.disable(capability)
    }

    // 不能只在 shader 写 alpha：显式设置合成方程与因子，并在普通 draw 关闭。
    // ONE 对应已预乘的源 RGB；alpha 使用相同覆盖公式，不将源 alpha 再平方。
    if (material.state.blend === 'premultiplied-alpha') {
      gl.enable(gl.BLEND)
      gl.blendEquationSeparate(gl.FUNC_ADD, gl.FUNC_ADD)
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    } else {
      gl.disable(gl.BLEND)
    }

    // 每笔 draw 显式提交；冷路径、clear 或前一笔数据绘制都不决定本次值。
    if (material.state.dither) gl.enable(gl.DITHER)
    else gl.disable(gl.DITHER)

    gl.colorMask(true, true, true, true)
    gl.depthRange(0, 1)
    gl.frontFace(gl.CCW)
    gl.lineWidth(1)

    state.setDepthState(material.state)
    state.setCullMode(material.state.cullMode)
  }

  private invalidateGeneration(): void {
    this.epoch = {}
    this.generation.valid = false
    this.generation.state.invalidate()
    this.generation.resources.invalidateForContextLoss()
  }

  private requireGeneration(operation: string): Generation {
    if (this.disposedValue) throw new WebGLBackendDisposedError(operation)

    if (this.gl.isContextLost()) {
      this.invalidateGeneration()
      throw new WebGLContextLostError(operation)
    }

    if (this.lifecycle.state === 'restoring' || this.lifecycle.state === 'restore-failed') {
      throw new WebGLOperationError(operation, 'WebGL1Backend', this.lifecycle.state)
    }

    if (!this.generation.resources.available) {
      this.invalidateGeneration()
      throw new WebGLContextLostError(operation)
    }

    if (!this.generation.valid || !this.lifecycle.isReady) {
      throw new WebGLContextLostError(operation)
    }

    return this.generation
  }

  private assertCurrentDraw(generation: Generation): void {
    if (this.requireGeneration('continue draw') !== generation) {
      throw new WebGLContextLostError('continue draw from an old generation')
    }

    generation.scope.assertDrawable()
  }

  private assertOutsideScope(generation: Generation, operation: string): void {
    if (generation.scope.active) {
      throw new WebGLOperationError(operation, 'WebGL1Backend', 'render surface is active')
    }
  }
}
