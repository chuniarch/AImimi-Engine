import type { Engine } from '@/engine'

export interface SceneContext {
  readonly canvas: HTMLCanvasElement
  readonly engine: Engine
}
