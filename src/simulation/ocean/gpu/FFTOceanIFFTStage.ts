import { Resource } from '@/rendering/core/Resource'
import { CleanupFailureError, RenderTargetUnavailableError } from '@/rendering/core/errors'
import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import type { RenderTexture } from '@/rendering/resources/RenderTexture'
import type { FFTSpectrumEvolutionConfig } from '../fft/types/FFTSpectrumEvolutionConfig'
import {
  RealtimeSpectrumGPU,
  type InitialSpectrumInput,
  type OceanSpectrumGains
} from './RealtimeSpectrumGPU'
import { StockhamIFFT2D } from './StockhamIFFT2D'

// The brand is type-only. Runtime authenticity comes from the private WeakMap.
declare const frameBrand: unique symbol
export interface FFTOceanIFFTFrame {
  readonly [frameBrand]: true
  readonly timeSeconds: number
}
export type FFTOceanIFFTTextures = readonly [
  RenderTexture,
  RenderTexture,
  RenderTexture,
  RenderTexture
]
const readers = new WeakMap<FFTOceanIFFTFrame, (backend: RenderBackend) => FFTOceanIFFTTextures>()
const LABEL = 'ocean/ifft-stage'

/**
 * Borrow pack0..pack3 immediately before consumption. Do not write/dispose them or
 * retain these raw textures across generate/rebuild/dispose/context changes.
 * A frame certifies a complete submission, not GPU completion or pixel rollback.
 */
export function readFFTOceanIFFTFrame(
  backend: RenderBackend,
  frame: FFTOceanIFFTFrame
): FFTOceanIFFTTextures {
  const read = readers.get(frame)
  if (!read) throw new TypeError('unrecognized FFT ocean IFFT frame')
  return read(backend)
}

/** One spectrum evolution followed by four independent IFFTs; publishes only a complete frame. */
export class FFTOceanIFFTStage extends Resource {
  protected readonly resourceType = 'FFTOceanIFFTStage'
  private readonly spectrum: RealtimeSpectrumGPU
  private readonly size: number
  private readonly transforms: StockhamIFFT2D[] = []
  private running = false
  private frame: FFTOceanIFFTFrame | null = null

  constructor(config: FFTSpectrumEvolutionConfig, initial: InitialSpectrumInput) {
    super()
    const captured = {
      size: config.size,
      fftResolution: config.fftResolution,
      gravity: config.gravity,
      loopSeconds: config.loopSeconds
    }
    this.spectrum = new RealtimeSpectrumGPU(captured, initial)
    this.size = captured.fftResolution
    // Revoke before external listeners, even if their failure defers child cleanup.
    this.onDispose(() => {
      this.frame = null
    })
  }

  private assertIdle(): void {
    this.assertUsable()
    if (this.running) throw new RenderTargetUnavailableError(LABEL, 'production is running')
  }

  generateAtTime(
    backend: RenderBackend,
    time: number,
    gains?: OceanSpectrumGains
  ): FFTOceanIFFTFrame {
    this.assertIdle()
    this.running = true
    this.frame = null
    try {
      const epoch = backend.resourceEpoch
      const current = () => {
        this.assertUsable()
        if (!backend.ready || epoch === null || backend.resourceEpoch !== epoch)
          throw new RenderTargetUnavailableError(LABEL, 'backend epoch unavailable')
      }
      current()
      const inputs = this.spectrum.generateAtTime(backend, time, gains)
      for (let i = 0; i < 4; i++) {
        current()
        this.transforms[i] ??= new StockhamIFFT2D({ size: this.size, label: LABEL + '/pack-' + i })
        this.transforms[i]!.execute(backend, inputs[i]!)
        current()
      }
      const textures: FFTOceanIFFTTextures = Object.freeze([
        this.transforms[0]!.getResult(backend),
        this.transforms[1]!.getResult(backend),
        this.transforms[2]!.getResult(backend),
        this.transforms[3]!.getResult(backend)
      ])
      current()
      const frame = Object.freeze({ timeSeconds: time }) as FFTOceanIFFTFrame
      readers.set(frame, (consumer) => {
        this.assertIdle()
        if (consumer !== backend || this.frame !== frame)
          throw new RenderTargetUnavailableError(LABEL, 'frame is not current')
        current()
        for (let i = 0; i < 4; i++)
          if (this.transforms[i]!.getResult(backend) !== textures[i])
            throw new RenderTargetUnavailableError(LABEL, 'frame output changed')
        return textures
      })
      this.frame = frame
      return frame
    } finally {
      this.running = false
    }
  }

  /** Failed validation keeps the previous frame; successful replacement revokes it. */
  rebuildFromInitialSpectrum(initial: InitialSpectrumInput): void {
    this.assertIdle()
    this.running = true
    try {
      this.spectrum.rebuildFromInitialSpectrum(initial)
      this.frame = null
    } finally {
      this.running = false
    }
  }

  protected disposeCPUData(): void {
    this.frame = null
    if (this.running)
      throw new RenderTargetUnavailableError(LABEL, 'cleanup deferred while running')
    // Keep every owner reference until cleanup succeeds; disposed is not complete.
    for (const child of [...this.transforms, this.spectrum])
      if (!child.tryDispose())
        throw new CleanupFailureError(LABEL, [
          { phase: 'owner-child', label: LABEL, cause: new Error('child cleanup pending') }
        ])
  }
}
