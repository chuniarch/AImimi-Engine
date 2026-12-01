import {
  loadDeferredScene,
  type DeferredSceneHost
} from '@/scenes/games202/deferred/loadDeferredScene'
import { createHW3Scene } from './createHW3Scene'

export function loadHW3BackendScene(host: DeferredSceneHost) {
  return loadDeferredScene(host, createHW3Scene)
}
