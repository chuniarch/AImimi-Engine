import type { RenderPass } from '@/rendering/passes/RenderPass'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import type { OceanWavePlayback } from '../OceanWavePlayback'

const historySeconds = 8
const stepSeconds = 0.1

/** Rebuild one sample of sparse foam per frame from the same four FFTs that draw the water. */
export class NavySeaPlayback implements RenderPass {
  public readonly name = 'NavySeaWaves'
  private readonly waves: OceanWavePlayback
  private readonly whitecaps: RenderPass & { reset(): void }
  private target = 0
  private firstTime = 0
  private lastSample = 0
  private nextSample = 0
  private stepRequested = false
  private epoch: object | null = null

  constructor(waves: OceanWavePlayback, whitecaps: RenderPass & { reset(): void }) {
    this.waves = waves
    this.whitecaps = whitecaps
    this.seek(waves.time)
  }

  get ready(): boolean {
    return this.nextSample > this.lastSample
  }

  get time(): number {
    return this.ready ? this.waves.time : this.target
  }

  get paused(): boolean {
    return this.waves.paused
  }

  set paused(paused: boolean) {
    this.waves.paused = paused
  }

  seek(time: number): void {
    this.waves.seek(time)
    this.target = time
    this.firstTime = Math.max(0, time - historySeconds)
    this.lastSample = Math.ceil((time - this.firstTime) / stepSeconds - 1e-7)
    this.nextSample = 0
    this.stepRequested = false
    this.whitecaps.reset()
  }

  stepOnce(): void {
    if (!this.ready) return
    this.paused = true
    this.stepRequested = true
  }

  execute(context: RenderPassContext): undefined {
    const epoch = context.backend.resourceEpoch
    if (this.epoch !== null && this.epoch !== epoch) this.seek(this.time)
    this.epoch = epoch
    const warming = !this.ready
    const priorTime = this.time
    if (warming) {
      this.waves.seek(
        this.nextSample === this.lastSample
          ? this.target
          : this.firstTime + this.nextSample * stepSeconds
      )
    } else if (this.stepRequested) {
      this.waves.seek(priorTime + stepSeconds)
    }
    try {
      // A suspended tab must not advance past the lifetime of the existing foam in one frame.
      const frame = context.frame
      const delta = Math.min(0.12, frame.deltaSeconds)
      this.waves.execute(
        delta === frame.deltaSeconds
          ? context
          : { ...context, frame: { ...frame, deltaSeconds: delta } }
      )
      this.whitecaps.execute(context)
      if (warming) this.nextSample++
      this.stepRequested = false
    } catch (error) {
      // A failed FFT/foam pair must be replayed from the last complete water time.
      this.seek(priorTime)
      throw error
    }
  }

  dispose(): void {
    try {
      this.whitecaps.dispose()
    } finally {
      this.waves.dispose()
    }
  }
}
