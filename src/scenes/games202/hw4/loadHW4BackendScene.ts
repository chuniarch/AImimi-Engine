import type { SceneSetup } from '@/engine/SceneSetup'
import { createHW4Scene } from './createHW4Scene'

interface SceneHost {
  setScene(setup: SceneSetup): void
  clearScene(): void
}

export function loadHW4BackendScene(
  host: SceneHost,
  build: (signal: AbortSignal) => Promise<SceneSetup> = createHW4Scene
) {
  const controller = new AbortController()
  const { signal } = controller
  let installing = false
  let cleared = false
  let clearing = false

  function dispose() {
    if (clearing || cleared) return
    clearing = true
    try {
      controller.abort()
      if (!installing) {
        host.clearScene()
        cleared = true
      }
    } finally {
      clearing = false
    }
  }

  async function install() {
    let candidate: SceneSetup
    try {
      candidate = await build(signal)
    } catch (error) {
      if (signal.aborted && error === signal.reason) return
      throw error
    }

    let transferred = false
    installing = true
    try {
      if (!signal.aborted) {
        host.setScene(candidate)
        transferred = true
      }
    } finally {
      installing = false
      if (!transferred) {
        // ForwardPass borrows its inputs. The candidate still owns the scene on rejection.
        try {
          for (const pass of candidate.passes) pass.dispose()
        } finally {
          candidate.scene.dispose()
        }
      }
      if (signal.aborted) dispose()
    }
  }
  return { ready: install(), dispose }
}
