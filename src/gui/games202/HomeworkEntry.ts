import type { Games202SessionContext } from './Games202SessionContext'
import type { OrbitCameraInputOptions } from '@/rendering/controls/mountOrbitCameraInput'

export interface HomeworkEntry {
  readonly orbit?: OrbitCameraInputOptions
  open(
    engine: Games202SessionContext['engine'],
    reportFailure: (error: unknown) => void
  ): {
    ready: Promise<void>
    dispose(): void
    mountControls?(): (() => void) | null
  }
}
