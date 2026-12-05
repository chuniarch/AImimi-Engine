import type { RenderPass } from '@/rendering/passes/RenderPass'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import type { OceanSimulationPass } from '../rendering/OceanSimulationPass'
import { openSeaAppearance } from './appearance'

export interface OpenSeaSettings {
  readonly startTime?: number
  readonly paused?: boolean
  readonly riseMeters?: number
}

/** The release starts with 8 s of reproducible foam history. Publish each individual
 * FFT step so the whitecap pass always sees the corresponding crest and elapsed time. */
export class OpenSeaPlayback implements RenderPass {
  private readonly simulation: OceanSimulationPass
  public readonly name = 'OpenSeaWaves'
  public readonly riseMeters: number
  public readonly startTime: number
  public paused: boolean
  private warmStep = 0
  private warmTarget: number
  private epoch: object | null = null

  constructor(simulation: OceanSimulationPass, settings: OpenSeaSettings = {}) {
    this.simulation = simulation
    this.startTime = settings.startTime ?? 29
    this.warmTarget = this.startTime
    this.riseMeters = settings.riseMeters ?? openSeaAppearance.localRiseMeters
    this.paused = settings.paused ?? false
  }

  get ready(): boolean {
    return this.warmStep > 80
  }

  /** Rebuild whitecap history up to the same water time, including after a second click during warmup. */
  replayHistory(): void {
    if (this.ready) this.warmTarget = this.simulation.time
    this.warmStep = 0
    this.epoch = null
  }

  execute(context: RenderPassContext): undefined {
    if (this.epoch !== null && this.epoch !== context.backend.resourceEpoch) this.replayHistory()
    let delta = Math.max(0, Math.min(0.12, context.frame.deltaSeconds))
    let time = this.simulation.time + delta
    if (!this.ready) {
      time = Math.max(
        0,
        this.warmStep === 80 ? this.warmTarget : this.warmTarget - 8 + this.warmStep / 10
      )
      delta = Math.max(0, time - this.simulation.time)
    } else if (this.paused) {
      if (context.backend.resourceEpoch === this.epoch) return
      time = this.simulation.time
      delta = 0
    }
    this.simulation.execute({
      ...context,
      frame: { ...context.frame, timeSeconds: time, deltaSeconds: delta }
    })
    this.epoch = context.backend.resourceEpoch
    if (!this.ready) this.warmStep++
  }

  dispose(): void {
    this.simulation.dispose()
  }
}
