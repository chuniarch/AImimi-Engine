import type { Engine } from '@/engine'

/** 作业菜单与 Deferred/Lambert 共用的会话操作和轨道输入目标。 */
export interface Games202SessionContext {
  readonly engine: Pick<
    Engine,
    | 'assertSessionClosed'
    | 'enterRenderMode'
    | 'setScene'
    | 'clearScene'
    | 'currentSceneBinding'
    | 'onLoopFailure'
  >
  readonly canvas: HTMLCanvasElement
}
