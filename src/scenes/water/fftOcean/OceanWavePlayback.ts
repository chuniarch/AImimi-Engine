import type { RenderPass } from '@/rendering/passes/RenderPass'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import type { OceanSimulationPass } from './rendering/OceanSimulationPass'

export interface OceanWavePlaybackSettings {
  readonly startTime: number
  readonly paused: boolean
}

interface OceanWavePlaybackOptions {
  readonly history?: {
    readonly pass: RenderPass & { reset(): void }
    readonly stepSeconds: number
    readonly maxSteps: number
  }
  readonly publishTime?: (time: number) => void
}

/** One simulation clock for FFT displacement, optional foam history and surface lighting. */
export class OceanWavePlayback implements RenderPass {
  public readonly name: string = 'OceanWavePlayback'
  public paused: boolean
  private readonly simulation: OceanSimulationPass
  private readonly history: OceanWavePlaybackOptions['history']
  private readonly publishTime?: (time: number) => void
  private currentTime = 0
  private frameNumber = 0
  private epoch: object | null = null

  constructor(
    simulation: OceanSimulationPass,
    settings: OceanWavePlaybackSettings,
    options: OceanWavePlaybackOptions = {}
  ) {
    this.simulation = simulation
    this.history = options.history
    this.publishTime = options.publishTime
    this.paused = settings.paused
    this.seek(settings.startTime)
  }

  get time(): number {
    return this.currentTime
  }

  seek(time: number): void {
    if (!Number.isFinite(time) || time < 0) throw new RangeError('Invalid ocean wave time')
    this.currentTime = time
    this.epoch = null
  }

  execute(context: RenderPassContext): undefined {
    const epoch = context.backend.resourceEpoch
    const warm = !this.epoch || this.epoch !== epoch
    const delta = context.frame.deltaSeconds
    if (!warm && (this.paused || delta === 0)) return

    // A failed pair of updates must rebuild history before its next publication.
    this.epoch = null
    if (warm) {
      this.history?.pass.reset()
      this.simulation.resume()
      const historyStep = this.history?.stepSeconds ?? 0
      const count = this.history
        ? Math.min(this.history.maxSteps, Math.floor(this.currentTime / historyStep))
        : 0
      for (let i = count; i >= 0; i--) {
        this.step(context, this.currentTime - i * historyStep, i === count ? 0 : historyStep)
      }
    } else {
      const time = this.currentTime + delta
      this.step(context, time, delta)
      this.currentTime = time
    }
    this.epoch = epoch
  }

  private step(context: RenderPassContext, timeSeconds: number, deltaSeconds: number): void {
    const frame = { ...context.frame, timeSeconds, deltaSeconds, frameNumber: ++this.frameNumber }
    const step = { ...context, frame }
    this.simulation.execute(step)
    this.history?.pass.execute(step)
    this.publishTime?.(timeSeconds)
  }

  dispose(): void {
    this.simulation.dispose()
    this.history?.pass.dispose()
  }
}
