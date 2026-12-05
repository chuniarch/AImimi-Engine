import type { Engine } from '@/engine'
import type { RenderPass } from '@/rendering/passes/RenderPass'
import {
  createFFTOceanScene,
  type FFTOceanSceneOptions,
  type FFTOceanScene
} from './createFFTOceanScene'
import { mountFFTOceanSceneGUI } from './mountFFTOceanSceneGUI'

type OceanHost = Pick<Engine, 'enterRenderMode' | 'setScene' | 'clearScene' | 'currentSceneBinding'>
export interface OceanSceneSessionOptions extends FFTOceanSceneOptions {
  readonly mountGUI?: typeof mountFFTOceanSceneGUI
}
/** 三个展示入口默认把 FFT 上限设为 256；?fft=512 可以复看原始分辨率。 */
export function readOceanFFTResolutionLimit(query: URLSearchParams): 256 | 512 {
  return query.get('fft') === '512' ? 512 : 256
}

/** 一个进入/退出周期。切换前 await dispose()；pending 图片和 IBL 都不能越过这个边界。 */
export function openFFTOceanScene(
  host: OceanHost,
  canvas: HTMLCanvasElement,
  options: OceanSceneSessionOptions = {}
) {
  const controller = new AbortController()
  let setup: FFTOceanScene | null = null
  let gui: ReturnType<typeof mountFFTOceanSceneGUI> | null = null
  let closed = false
  let installed = false
  let sessionOpened = false
  let needsHostCleanup = false
  let closing: Promise<void> | null = null
  // 未提交的资源仍由入口持有；逐项重试要求每个 dispose 幂等。
  async function cleanup(): Promise<void> {
    gui?.dispose()
    if (installed && host.currentSceneBinding?.scene === setup?.scene) needsHostCleanup = true
    if (sessionOpened && !installed && !host.currentSceneBinding) needsHostCleanup = true
    if (needsHostCleanup) {
      try {
        host.clearScene()
      } catch (error) {
        await setup?.environment.whenIdle()
        try {
          host.clearScene()
        } catch (retry) {
          throw new AggregateError([error, retry], 'Ocean session cleanup failed')
        }
      }
      needsHostCleanup = false
      sessionOpened = false
    }
    if (setup && !installed) {
      await setup.environment.whenIdle()
      const errors: unknown[] = []
      for (const pass of setup.passes)
        try {
          pass.dispose()
        } catch (error) {
          errors.push(error)
        }
      try {
        setup.scene.dispose()
      } catch (error) {
        errors.push(error)
      }
      if (errors.length) throw new AggregateError(errors, 'Uninstalled ocean cleanup failed')
    }
    setup = null
    gui = null
  }
  const ready = (async () => {
    try {
      setup = await createFFTOceanScene(controller.signal, options)
      controller.signal.throwIfAborted()
      await host.enterRenderMode()
      sessionOpened = true
      controller.signal.throwIfAborted()
      gui = (options.mountGUI ?? mountFFTOceanSceneGUI)(setup, canvas)
      const mountedGUI = gui
      const uiLifetime: RenderPass = {
        name: 'ocean-gui',
        execute() {
          mountedGUI.refreshStatus()
          return undefined
        },
        dispose() {
          mountedGUI.dispose()
        }
      }
      controller.signal.throwIfAborted()
      host.setScene({ ...setup, passes: [...setup.passes, uiLifetime] })
      installed = true
      return setup
    } catch (error) {
      closed = true
      controller.abort()
      try {
        await cleanup()
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Ocean entry failed')
      }
      throw error
    }
  })()
  // 调用者可先拿 session 再等待 ready；取消期间不会出现未处理的 rejection。
  void ready.catch(() => undefined)
  return {
    ready,
    async dispose(): Promise<void> {
      closed = true
      controller.abort(new DOMException('Ocean scene closed', 'AbortError'))
      if (closing) return closing
      closing = (async () => {
        await ready.catch(() => undefined)
        await cleanup()
      })().finally(() => {
        closing = null
      })
      return closing
    },
    get closed() {
      return closed
    }
  }
}
