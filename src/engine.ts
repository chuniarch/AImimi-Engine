import { EngineSceneSlot } from '@/engine/EngineSceneSlot'
import type { SceneBinding, SceneCleanupFailure } from '@/engine/EngineSceneSlot'
import type { SceneSetup } from '@/engine/SceneSetup'
import { EngineOperationError } from '@/errors/EngineError/EngineOperationError'
import { SceneHandoffError } from '@/errors/EngineError/SceneHandoffError'
import { WebGLNotSupportedError } from '@/errors/EngineError/WebGLError/WebGLNotSupportedError'
import { PerformanceMonitor } from '@/monitors/PerformanceMonitor'
import { Renderer } from '@/rendering/Renderer'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import type { WebGLContextFailure } from '@/rendering/backend/webgl1/WebGLContextLifecycle'
import { WebGLContextLostError } from '@/rendering/core/errors'
import type { FrameSnapshot } from '@/rendering/frame/FrameSnapshot'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import type { RenderPass } from '@/rendering/passes/RenderPass'
import { RenderPipeline } from '@/rendering/passes/RenderPipeline'
import { Scene } from '@/rendering/scene/Scene'
import type { SceneNode } from '@/rendering/scene/SceneNode'
import { Camera } from '@/rendering/scene/cameras/Camera'
import { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'
import type { SceneLoader } from '@/types/engine'
import { getClampedDPR } from '@/utils/platform'

/** 引擎创建时复制的诊断选项；对后续新渲染会话同样生效。 */
export interface EngineOptions {
  /** 开启 WebGL1 每次 draw 前后的同步 GL 错误检查；默认关闭。 */
  readonly debugDrawErrors?: boolean
  /** Scene-specific drawing-buffer scale, recalculated on resize. */
  readonly pixelRatio?: (viewportWidth: number) => number
}

/** 最近一次异步事件/帧边界失败；不在关键交接内调用可能抛错的用户回调。 */
export interface EngineFailure {
  readonly operation: string
  readonly cause: unknown
}

/** 帧循环因失败停止时的通知；收到时调度已经停止，failure 就是 lastFailure 记下的那一次。 */
export type EngineLoopFailureListener = (failure: EngineFailure) => void

/** 新渲染会话可选的后端种类；本批只有 WebGL1，WebGPU 以后加在这里。 */
export type RenderSessionKind = 'webgl1'

/** drawing buffer 的实际像素尺寸，不是 CSS 尺寸。 */
interface DrawingBufferSize {
  readonly width: number
  readonly height: number
}

/** Renderer owns the pipeline and the backend for this scene session. */
interface RenderSession {
  readonly kind: RenderSessionKind
  readonly canvas: HTMLCanvasElement
  readonly backend: WebGL1Backend
  readonly renderer: Renderer
  readonly readDrawingBufferSize: () => DrawingBufferSize
}

/**
 * 场景已经提交、被换下的旧 Pipeline 释放抛错的诊断。
 *
 * @remarks
 * passNames 是旧 Pipeline 安装时的 Pass 名字和顺序，只用于定位；不保存 Pass 引用。
 * cause 保留原始抛出值，不能假定总是 Error。
 * 本记录不能证明旧 Pass 的剩余资源已经清理完成（同 SceneCleanupFailure）。
 */
export interface PipelineCleanupFailure {
  readonly operation: 'replace'
  readonly passNames: readonly string[]
  readonly cause: unknown
}

/**
 * RenderPass 是接口，运行时只能按形状检查：名字是字符串，execute/dispose 是函数。
 * 方法可以来自原型（class 实例），所以读属性而不是查 own key。
 */
function isRenderPass(value: unknown): value is RenderPass {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { readonly name?: unknown; execute?: unknown; dispose?: unknown }
  return (
    typeof candidate.name === 'string' &&
    typeof candidate.execute === 'function' &&
    typeof candidate.dispose === 'function'
  )
}

/** 窗口尺寸请求与已经应用的 drawing buffer 不是同一状态。 */
interface ViewportRequest {
  readonly width: number
  readonly height: number
  readonly ratio: number
}

/** Owns the active scene and schedules its render pipeline on the browser frame clock. */
export class Engine {
  private readonly canvas: HTMLCanvasElement
  private readonly gl: WebGLRenderingContext
  private readonly startTime = performance.now()
  private lastFrameSeconds = 0
  private nextFrameNumber = 0
  private readonly perfMonitor: PerformanceMonitor
  private readonly debugDrawErrors: boolean
  private readonly pixelRatio?: (viewportWidth: number) => number
  private readonly sceneSlot = new EngineSceneSlot()
  private session: RenderSession | null = null

  /** 当前 Pipeline 里 Pass 的名字和顺序；只给提交后的清理诊断用。 */
  private installedPassNames: readonly string[] = []

  /**
   * 本 Engine 接管过的全部 Pass。WeakSet 不阻止 GC，但能拒绝再次交来的同一实例：
   * 否则新 Pipeline 接受它之后，释放旧 Pipeline 会把新 Pipeline 正在用的 Pass 也释放掉。
   * 各 Pipeline 只检查自己的登记，跨 Pipeline 的重复只能在这一层发现。
   */
  private readonly acceptedPasses = new WeakSet<RenderPass>()

  private pipelineCleanupFailureValue: PipelineCleanupFailure | null = null

  /** 帧循环因失败停止时要通知的 UI；Engine 不 import GUI，只认这个函数签名。 */
  private readonly loopFailureListeners = new Set<EngineLoopFailureListener>()

  /** Cleanup may fail after detaching the scene and must be retried before opening another session. */
  private closing = false
  private state: 'active' | 'closing' | 'disposed' = 'active'
  private transitioning = false
  private inFrame = false
  private rendering = false
  private runningValue = false
  private rafId: number | null = null
  private failureValue: EngineFailure | null = null

  private viewportRequest: ViewportRequest
  private appliedPixelRatio: number
  private resizePending = false

  /** The backend reuses this WebGL context when opening a render session. */
  static create(canvas: HTMLCanvasElement, options: EngineOptions = {}): Engine {
    const viewport = Engine.readViewport(options.pixelRatio)
    canvas.width = Math.max(1, Math.floor(viewport.width * viewport.ratio))
    canvas.height = Math.max(1, Math.floor(viewport.height * viewport.ratio))
    canvas.style.width = viewport.width + 'px'
    canvas.style.height = viewport.height + 'px'

    const gl = canvas.getContext('webgl', { alpha: false, depth: true })
    if (gl === null) throw new WebGLNotSupportedError()
    gl.drawingBufferColorSpace = 'srgb'

    return new Engine(
      canvas,
      gl,
      new PerformanceMonitor(gl),
      viewport,
      options.debugDrawErrors === true,
      options.pixelRatio
    )
  }

  /** 工厂完成平台装配后才注册可解绑的具名监听。 */
  private constructor(
    canvas: HTMLCanvasElement,
    gl: WebGLRenderingContext,
    perfMonitor: PerformanceMonitor,
    viewport: ViewportRequest,
    debugDrawErrors: boolean,
    pixelRatio?: (viewportWidth: number) => number
  ) {
    this.canvas = canvas
    this.gl = gl
    this.perfMonitor = perfMonitor
    this.debugDrawErrors = debugDrawErrors
    this.pixelRatio = pixelRatio
    this.viewportRequest = viewport
    this.appliedPixelRatio = viewport.ratio
    window.addEventListener('resize', this.handleResize)
    canvas.addEventListener('webglcontextlost', this.handleContextLost)
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored)
  }

  /** 借用当前配对；调用者不能因此取得 Scene.dispose 权限。 */
  get currentSceneBinding(): SceneBinding | null {
    return this.sceneSlot.current
  }

  /** 即使交接成功，也应单独检查旧 Scene 是否清理失败。 */
  get lastSceneCleanupFailure(): SceneCleanupFailure | null {
    return this.sceneSlot.lastCleanupFailure
  }

  /** 同上，检查被换下的旧 Pipeline；只保留最近一次，成功的交接不会把它清空。 */
  get lastPipelineCleanupFailure(): PipelineCleanupFailure | null {
    return this.pipelineCleanupFailureValue
  }

  /** rAF 是否继续被调度；不等同于 Backend.ready。 */
  get running(): boolean {
    return this.runningValue
  }

  /** 异步边界错误供 UI 观察；保留最近一次，不由成功帧自动擦除。 */
  get lastFailure(): EngineFailure | null {
    return this.failureValue
  }

  /** 恢复回调中的失败不会逃出 DOM 事件，因此需要单独暴露 Backend 的诊断。 */
  get lastBackendFailure(): WebGLContextFailure | null {
    return this.session?.backend.lastFailure ?? null
  }

  /**
   * 订阅「帧循环因失败停止」：rAF 帧里的非 context-loss 错误、会停止循环的 resize 失败。
   * Context loss during an active session is handled by its backend.
   * @remarks
   * [DESIGN-WEIGHT:3][engine-loop-failure-notice]
   * 这些失败发生在 rAF 回调和 DOM 事件里，没有调用者能接住异常；只记进 lastFailure 的话，
   * UI 不轮询就什么也看不到（HW3 → HW2 时画面停了，界面却一切正常）。
   * Engine 不 import GUI：由 UI 层订阅，自己决定怎样显示。
   * 通知在 Engine 状态一致之后同步发出：帧已经退出、调度已经停止，监听器里可以调用 Engine 的公共方法。
   * 一个监听器抛错不影响其他监听器，也不会从 rAF 回调或 DOM 事件里抛出；监听器自己负责报告自己的错误。
   * 同一个函数重复订阅只算一次。
   *
   * @returns 取消订阅的函数；重复调用没有副作用。
   */
  onLoopFailure(listener: EngineLoopFailureListener): () => void {
    this.loopFailureListeners.add(listener)
    return () => {
      this.loopFailureListeners.delete(listener)
    }
  }

  /**
   * 打开新渲染模式的设备会话；之后才能 setScene，离开时用 clearScene。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][engine-render-session-entry]
   * 会话（含 Backend）在 setScene 之前建好，setScene 才能保持同步事务，
   * 也不打乱 Controller 的「最新请求获胜」时序。
   * 返回 Promise 是给只能异步创建的后端（WebGPU 申请 adapter/device）留的形状；
   * WebGL1 在本次调用内同步建好，返回时 Promise 已经完成。
   * 设备创建失败时会话保持关闭，可以重试。
   * 会话已经打开时直接完成，不新建第二个会话。
   */
  // TODO(engine-async-session-open): 接入异步后端时，await 期间要有「打开中」状态：
  // 拒绝 setScene、处理期间到来的 clearScene/dispose（创建完成后释放迟到的 Backend）。
  // 本批只有同步的 WebGL1，不存在这段时间窗。
  async enterRenderMode(kind: RenderSessionKind = 'webgl1'): Promise<void> {
    this.assertActive('enterRenderMode')
    this.assertIdle('enterRenderMode')
    if (this.closing) {
      throw new EngineOperationError('enterRenderMode', 'render session cleanup is incomplete')
    }
    if (this.session !== null) return

    this.transitioning = true
    try {
      // 构造失败时还没有任何东西写进 Engine，无需回滚。
      this.session = this.openSession(kind)
      this.installedPassNames = []
      // 尺寸在 setScene 里或下一帧同步，入口本身不触碰 drawing buffer。
      this.resizePending = true
    } finally {
      this.transitioning = false
    }
  }

  /**
   * 在已打开的会话上同步安装一次 SceneSetup：准备 → 提交 → 清理。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][engine-scene-handoff]
   * ① 准备：校验配对和 passes，建新 Pipeline，resize，同步相机。任何一步失败：
   *   旧场景和旧 Pipeline 原样，候选 Scene 和 Pass 仍归调用者；会话不是本方法建的，不回收。
   * ② 提交：Slot 接管配对，再把新 Pipeline 换进 Renderer。可能失败的检查都已在提交前做完，
   *   replacePipeline 的四种拒绝（busy、closing、disposed、同一条）在这里都不会出现：
   *   外层锁排除了 render 和重入，closing/disposed 的 Renderer 只出现在 Engine closing 或已释放时，
   *   新 Pipeline 是本次刚建的。
   * ③ 清理：释放旧 Pipeline；失败只记 lastPipelineCleanupFailure，不对调用者抛「安装失败」。
   * 旧 Scene 的清理失败同样只由 Slot 记录。
   * 外层锁覆盖三段，防止释放回调同步调用 clearScene/dispose/setScene。
   *
   * @throws EngineOperationError 会话没打开、清理未完成、passes 不合法或 Engine 忙碌。
   * @throws SceneHandoffError scene/camera 配对不合法。
   */
  setScene(setup: SceneSetup): void {
    this.assertActive('setScene')
    this.assertIdle('setScene')
    if (this.closing) {
      throw new EngineOperationError('setScene', 'render session cleanup is incomplete')
    }
    const session = this.session
    if (session === null) {
      throw new EngineOperationError(
        'setScene',
        'render session is not open; call enterRenderMode first'
      )
    }
    const { scene, camera, passes, passNames } = this.validateSetup(setup)
    this.transitioning = true

    try {
      // ① 准备。addPass 只登记，不触碰设备；本条 Pipeline 失败时直接丢弃，不 dispose 调用者的 Pass。
      const pipeline = new RenderPipeline()
      for (const pass of passes) pipeline.addPass(pass)

      if (session.backend.ready) {
        const size = this.viewportRequest
        session.backend.resizeDrawingBuffer(size.width, size.height, size.ratio)
        this.syncCamera(session, camera)
        this.appliedPixelRatio = size.ratio
        this.resizePending = false
      } else {
        // lost 期间仍允许切换 CPU 场景；恢复后的首帧同步最新尺寸与投影。
        this.resizePending = true
      }

      // ② 提交。Slot 返回后新配对已接管（旧 Scene 也已尝试释放），之后的步骤都不能抛错。
      this.sceneSlot.setScene(scene, camera)
      const previous = session.renderer.replacePipeline(pipeline)
      const previousPassNames = this.installedPassNames
      for (const pass of passes) this.acceptedPasses.add(pass)
      this.installedPassNames = passNames

      // ③ 清理。
      this.disposeReplacedPipeline(previous, previousPassNames)
    } finally {
      this.transitioning = false
    }
  }

  /**
   * 离开新渲染模式：先摘除 CPU 场景，再释放会话的 Renderer（当前 Pipeline、Backend）。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][engine-render-mode-exit-barrier]
   * 设备释放抛错时保留会话和 closing 标记，允许显式重试。
   */
  clearScene(): void {
    this.assertActive('clearScene')
    this.assertIdle('clearScene')
    this.transitioning = true
    this.closing = true
    try {
      this.sceneSlot.clearScene()
      this.session?.renderer.dispose()
      this.session = null
      this.installedPassNames = []
      this.closing = false
      this.resizePending = true
    } finally {
      this.transitioning = false
    }
  }

  /** A new root loader may run only after the previous session released its device. */
  assertSessionClosed(): void {
    this.assertActive('load scene')
    this.assertIdle('load scene')
    if (this.session !== null || this.closing || this.gl.isContextLost()) {
      throw new EngineOperationError('load scene', 'render session or WebGL context is unavailable')
    }
  }

  /** CPU update runs before drawing the same immutable snapshot. */
  update(_frame: FrameSnapshot): void {
    this.assertActive('update')
  }

  /** 借用当前配对向新 Renderer 提交一帧；不把 Scene 长期存进 Renderer。 */
  render(frame: FrameSnapshot): void {
    this.assertActive('render')
    if (this.transitioning || this.rendering)
      throw new EngineOperationError('render', 'operation in progress')
    const binding = this.sceneSlot.current
    if (binding === null || this.session === null || this.closing) return
    this.rendering = true
    try {
      this.session.renderer.render({ ...binding, frame })
    } finally {
      this.rendering = false
    }
  }

  /** 安排唯一一条 rAF 链；重复调用不增加第二条链。 */
  start(): void {
    this.assertActive('start')
    if (this.runningValue) return
    this.runningValue = true
    this.scheduleFrame()
  }

  /** 可在帧回调中请求停止；finally 不会再次调度。 */
  stop(): void {
    this.runningValue = false
    if (this.rafId !== null) cancelAnimationFrame(this.rafId)
    this.rafId = null
  }

  /**
   * 运行根场景入口。不能在整个 await 期间锁住 enterRenderMode/setScene：
   * HW2 的加载器在等待期间通过 ctx.engine 进入渲染模式并安装场景。
   * loader 自己负责异步取消/返回的清理函数；此处不猜测 Promise<unknown> 的含义。
   */
  async loadScene(loader: SceneLoader): Promise<void> {
    this.assertSessionClosed()
    await loader({ canvas: this.canvas, engine: this })
  }

  /**
   * 永久停止 Engine；GPU 清理失败可显式重试 dispose，但不能再 start/enterRenderMode/setScene。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][engine-dispose-order]
   * 先停止调度与监听，再释放当前场景和设备。
   */
  dispose(): void {
    if (this.state === 'disposed') return
    this.assertIdle('dispose')
    this.transitioning = true
    this.state = 'closing'
    this.stop()
    window.removeEventListener('resize', this.handleResize)
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost)
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored)
    // 关闭之后循环不会再跑，也就不会再有要通知的失败；先放掉对 UI 回调的引用。
    this.loopFailureListeners.clear()
    this.perfMonitor.dispose()

    try {
      this.sceneSlot.dispose()
      this.session?.renderer.dispose()
      this.session = null
      this.installedPassNames = []
      this.state = 'disposed'
    } finally {
      this.transitioning = false
    }
  }

  /**
   * 先构造不触碰设备的部件，最后创建 Backend；后续包装构造只保存引用。
   *
   * @remarks
   * Renderer 先拿一条空 Pipeline，场景的 Pass 只经由 setScene 换进来。
   * 所以会话里从来没有调用者尚未交出的 Pass：释放会话不会误释放它们。
   */
  private openSession(kind: RenderSessionKind): RenderSession {
    const pipeline = new RenderPipeline()
    const builder = new RenderListBuilder()
    const canvas = this.selectSessionCanvas(kind)
    const backend = new WebGL1Backend(
      canvas,
      'Engine WebGL1 session',
      {},
      {
        debugDrawErrors: this.debugDrawErrors
      }
    )
    return {
      kind,
      canvas,
      backend,
      renderer: new Renderer(backend, pipeline, builder),
      readDrawingBufferSize: () => ({
        width: this.gl.drawingBufferWidth,
        height: this.gl.drawingBufferHeight
      })
    }
  }

  /** Check the requested device kind before constructing a backend. */
  private selectSessionCanvas(kind: RenderSessionKind): HTMLCanvasElement {
    // 类型上只有 webgl1；这里仍拦住来自无类型调用方的其他值，不默默退回 WebGL1。
    if (kind !== 'webgl1') {
      throw new EngineOperationError('enterRenderMode', 'unsupported render session kind')
    }
    return this.canvas
  }

  /**
   * 预检要早于建 Pipeline、resize 和改 Camera：无效输入不能先产生副作用再被拒绝。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][engine-scene-setup-ownership]
   * passes 先复制再检查，调用者之后改原数组不影响本次安装。
   * Pass 名字在这里读出并冻结，提交之后不再读调用者的对象。
   * 拒绝本 Engine 接管过的实例（见 acceptedPasses），不只是列表内的重复。
   */
  private validateSetup(setup: SceneSetup): {
    readonly scene: Scene
    readonly camera: Camera
    readonly passes: readonly RenderPass[]
    readonly passNames: readonly string[]
  } {
    const input: unknown = setup
    if (typeof input !== 'object' || input === null) {
      throw new EngineOperationError('setScene', 'setup must be an object')
    }
    const { scene, camera } = setup
    this.validatePair(scene, camera)

    const candidates: unknown = setup.passes
    if (!Array.isArray(candidates) || candidates.length === 0) {
      throw new EngineOperationError('setScene', 'passes must be a non-empty array')
    }

    const passes: RenderPass[] = []
    const passNames: string[] = []
    const seen = new Set<RenderPass>()
    for (const candidate of candidates as readonly unknown[]) {
      if (!isRenderPass(candidate)) {
        throw new EngineOperationError('setScene', 'every pass needs a name, execute and dispose')
      }
      if (seen.has(candidate)) {
        throw new EngineOperationError('setScene', 'the same pass appears twice in passes')
      }
      if (this.acceptedPasses.has(candidate)) {
        throw new EngineOperationError(
          'setScene',
          'pass "' + candidate.name + '" was already accepted; create a new instance'
        )
      }
      seen.add(candidate)
      passes.push(candidate)
      passNames.push(candidate.name)
    }

    return { scene, camera, passes, passNames: Object.freeze(passNames) }
  }

  /**
   * 释放提交后换下的旧 Pipeline，把失败保存为可观察状态。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][engine-post-commit-cleanup]
   * 这里的 catch 不是「失败等于成功」：新场景和新 Pipeline 已经接管，
   * 把清理错误抛给 Controller，它会误释放已经接管的新场景。
   * 失败的旧 Pipeline 停在 closing，剩余 Pass 不会再执行；本层不重试
   * （同 EngineSceneSlot 的 TODO(scene-dispose-failure-policy)）。
   */
  private disposeReplacedPipeline(pipeline: RenderPipeline, passNames: readonly string[]): void {
    try {
      pipeline.dispose()
    } catch (cause: unknown) {
      this.pipelineCleanupFailureValue = Object.freeze({ operation: 'replace', passNames, cause })
    }
  }

  /**
   * Slot 自己也会验证；这里的预检要提前到创建 Pipeline/调整 Camera 之前。
   * 重复的是边界保护，不是让无效配对先产生 GPU 副作用再由 Slot 拒绝。
   */
  private validatePair(scene: Scene, camera: Camera): void {
    if (!(scene instanceof Scene)) throw new SceneHandoffError('invalid-scene')
    if (!(camera instanceof Camera)) throw new SceneHandoffError('invalid-camera')
    if (scene.disposed) throw new SceneHandoffError('scene-disposed', { sceneUuid: scene.uuid })
    let ancestor: SceneNode | null = camera
    while (ancestor !== null) {
      if (ancestor === scene) return
      ancestor = ancestor.parent
    }
    throw new SceneHandoffError('camera-outside-scene', {
      sceneUuid: scene.uuid,
      cameraUuid: camera.uuid
    })
  }

  /** 保留 fov/near/far，仅把透视相机 aspect 同步到会话的实际 drawing buffer。 */
  private syncCamera(session: RenderSession, camera: Camera): void {
    if (!(camera instanceof PerspectiveCamera)) return
    const size = session.readDrawingBufferSize()
    camera.setPerspective({
      fovY: camera.fovY,
      aspect: size.width / size.height,
      near: camera.near,
      far: camera.far
    })
  }

  /** 使用具名 handler，dispose 可以准确解绑。busy/lost 时只保存尺寸请求。 */
  private readonly handleResize = (): void => {
    if (this.state !== 'active') return
    this.viewportRequest = Engine.readViewport(this.pixelRatio)
    this.canvas.style.width = this.viewportRequest.width + 'px'
    this.canvas.style.height = this.viewportRequest.height + 'px'
    this.resizePending = true
    if (this.inFrame || this.transitioning || this.rendering) return
    try {
      this.applyResize()
    } catch (cause: unknown) {
      const failure = this.recordFailure('resize', cause)
      // ready 检查与实际 resize 之间仍可能发生物理 loss。
      // 新模式保留原有帧链与 resizePending，恢复后下一帧重试；
      // 其他错误仍停止循环，不能把任意失败都当作可恢复的 context loss。
      if (this.session === null || !(cause instanceof WebGLContextLostError)) {
        this.stop()
        this.notifyLoopFailure(failure)
      }
    }
  }

  /** During a session the backend owns device recovery. */
  private readonly handleContextLost = (event: Event): void => {
    this.resizePending = true
    if (this.session !== null) return
    event.preventDefault()
    this.stop()
    const failure = this.recordFailure('context lost', new WebGLContextLostError('scene loading'))
    this.notifyLoopFailure(failure)
  }

  /** Backend 自己重建 GPU generation；Engine 不抢先 draw，只标记需要重新同步尺寸。 */
  private readonly handleContextRestored = (): void => {
    this.resizePending = true
  }

  /** Apply pending dimensions outside rendering scopes. */
  private applyResize(): void {
    if (!this.resizePending || this.closing) return
    const size = this.viewportRequest
    const session = this.session
    if (session !== null) {
      if (!session.backend.ready) return
      session.backend.resizeDrawingBuffer(size.width, size.height, size.ratio)
      const binding = this.sceneSlot.current
      if (binding !== null) this.syncCamera(session, binding.camera)
    } else {
      if (this.gl.isContextLost()) return
      const width = Math.max(1, Math.floor(size.width * size.ratio))
      const height = Math.max(1, Math.floor(size.height * size.ratio))
      if (this.canvas.width !== width) this.canvas.width = width
      if (this.canvas.height !== height) this.canvas.height = height
      this.gl.viewport(0, 0, this.gl.drawingBufferWidth, this.gl.drawingBufferHeight)
    }
    this.appliedPixelRatio = size.ratio
    this.resizePending = false
  }

  /** Capture one timestamp and the actual drawing buffer size for the whole frame. */
  private readonly loop = (): void => {
    this.rafId = null
    if (!this.runningValue || this.state !== 'active') return
    this.inFrame = true
    let stoppedBy: EngineFailure | null = null
    try {
      this.applyResize()
      const timeSeconds = (performance.now() - this.startTime) / 1000
      const deltaSeconds = timeSeconds - this.lastFrameSeconds
      this.lastFrameSeconds = timeSeconds
      const frameNumber = this.nextFrameNumber++
      const session = this.session
      if (session !== null && !this.closing) {
        const size = session.readDrawingBufferSize()
        const frame: FrameSnapshot = Object.freeze({
          frameNumber,
          timeSeconds,
          deltaSeconds,
          drawingBufferWidth: size.width,
          drawingBufferHeight: size.height,
          pixelRatio: this.appliedPixelRatio
        })
        this.update(frame)
        this.render(frame)
      }
      this.perfMonitor.update()
    } catch (cause: unknown) {
      const failure = this.recordFailure('frame', cause)
      // context lost 等待浏览器恢复；其他错误停止循环，避免每帧重放相同故障。
      if (!(cause instanceof WebGLContextLostError)) {
        this.stop()
        stoppedBy = failure
      }
    } finally {
      this.inFrame = false
      this.scheduleFrame()
    }
    // 帧已经退出、不会再调度之后才通知：监听器看到的是一致的 Engine，可以调用 clearScene 等。
    if (stoppedBy !== null) this.notifyLoopFailure(stoppedBy)
  }

  /** stop 在当前帧内发生时，不再安排下一次回调。 */
  private scheduleFrame(): void {
    if (this.runningValue && this.rafId === null) this.rafId = requestAnimationFrame(this.loop)
  }

  /** 有界诊断，不调用外部 Logger/UI，因此不会把二次异常混进交接协议。 */
  private recordFailure(operation: string, cause: unknown): EngineFailure {
    const failure: EngineFailure = Object.freeze({ operation, cause })
    this.failureValue = failure
    return failure
  }

  /**
   * 帧循环因失败停止后通知订阅方。调用前失败已经记进 lastFailure、调度已经停止。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][engine-loop-failure-notice]
   * 遍历副本：监听器在通知中订阅或取消订阅，不影响这一轮。
   * 监听器抛错时接住并继续下一个：rAF 回调和 DOM 事件里没有调用者能处理它，
   * 一个坏的监听器也不能挡住其他监听器。原始失败仍在 lastFailure 里。
   */
  private notifyLoopFailure(failure: EngineFailure): void {
    for (const listener of [...this.loopFailureListeners]) {
      try {
        listener(failure)
      } catch {
        // 监听器自己负责报告自己的错误（setup.ts 的 reportFailure 已兜住日志失败）。
      }
    }
  }

  /** 全窗口策略与当前入口一致；以后嵌入容器再单独引入 ResizeObserver。 */
  private static readViewport(
    pixelRatio: (width: number) => number = getClampedDPR
  ): ViewportRequest {
    const width = window.innerWidth
    const ratio = pixelRatio(width)
    if (!Number.isFinite(ratio) || ratio <= 0) throw new RangeError('Invalid viewport pixel ratio')
    return { width, height: window.innerHeight, ratio }
  }

  private assertActive(operation: string): void {
    if (this.state !== 'active')
      throw new EngineOperationError(operation, 'Engine is ' + this.state)
  }

  /** Guard scene handoff and frame scopes against reentrancy. */
  private assertIdle(operation: string): void {
    if (this.transitioning || this.inFrame || this.rendering) {
      throw new EngineOperationError(operation, 'operation in progress')
    }
  }
}
