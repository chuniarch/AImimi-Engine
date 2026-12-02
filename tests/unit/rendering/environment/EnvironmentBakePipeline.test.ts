import { expect, it, onTestFinished, vi } from 'vitest'
import type { DrawSubmission } from '@/rendering/backend/RenderBackend'
import type { RenderSurfaceScopeDescriptor } from '@/rendering/backend/RenderSurface'
import { CleanupFailureError } from '@/rendering/core/errors'
import {
  EnvironmentBakePipeline,
  type EnvironmentBakeLease
} from '@/rendering/environment/EnvironmentBakePipeline'
import { loadEnvironmentSource } from '@/rendering/environment/loadEnvironmentSource'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { RecordingBackend } from '../helpers/createRenderFixture'

vi.mock('@/rendering/environment/loadEnvironmentSource', () => ({ loadEnvironmentSource: vi.fn() }))

const file = {
  basePath: 'environment.exr',
  extension: '.exr',
  inputColorSpace: 'linear-srgb'
} as const

class PipelineBackend extends RecordingBackend {
  public onDraw: ((submission: DrawSubmission) => void) | undefined
  public afterScope: (() => void) | undefined

  override generateMipmaps(): void {
    this.events.push('mipmaps')
  }

  override draw(submission: DrawSubmission): void {
    super.draw(submission)
    this.onDraw?.(submission)
  }

  override withRenderSurface(
    descriptor: RenderSurfaceScopeDescriptor,
    callback: () => undefined
  ): void {
    super.withRenderSurface(descriptor, callback)
    this.afterScope?.()
  }
}

function fixture() {
  const backend = new PipelineBackend()
  const pipeline = new EnvironmentBakePipeline({
    skyboxFaceSize: 4,
    prefilter: { faceSize: 4, sampleCount: 8 },
    brdfLut: { resolution: 4, sampleCount: 8 }
  })
  const leases: EnvironmentBakeLease[] = []
  const sources: DataTexture2D[] = []
  const decode = vi.mocked(loadEnvironmentSource)
  decode.mockReset()
  onTestFinished(() => {
    for (const lease of leases) lease.release()
    pipeline.dispose()
    for (const source of sources) source.dispose()
  })
  return {
    backend,
    pipeline,
    decode,
    source(red = 4) {
      const texture = new DataTexture2D({
        label: 'test/environment',
        storage: { format: 'rgba', type: 'float32' },
        colorSpace: 'linear',
        source: { width: 1, height: 1, data: new Float32Array([red, -0.25, 0.5, 1]) }
      })
      sources.push(texture)
      return texture
    },
    acquire(from = backend) {
      const lease = pipeline.acquireResult(from)
      if (!lease) throw new Error('expected a published bake')
      leases.push(lease)
      return lease
    }
  }
}

function deferDecode() {
  let finish!: (source: DataTexture2D) => void
  const promise = new Promise<DataTexture2D>((resolve) => {
    finish = resolve
  })
  return { promise, finish }
}

it('publishes only after all three producers finish and owns only decoded input', async () => {
  const f = fixture()
  const decoded = f.source()
  f.decode.mockResolvedValueOnce(decoded)
  f.backend.afterScope = () => expect(f.pipeline.acquireResult(f.backend)).toBeNull()
  await f.pipeline.bake(f.backend, file)
  f.backend.afterScope = undefined
  const group = f.acquire().getResult()!
  expect(group.skybox.production).toBe('generated-from-base')
  expect(group.prefilteredEnvironment.production).toBe('manual')
  expect(group.brdfLUT.descriptor.dimension).toBe('2d')
  expect(group.maxReflectionLod).toBe(2)
  expect(decoded.cleanupState).toBe('complete')
  expect(f.backend.submissions).toHaveLength(25)
  expect(f.backend.submissions.at(-1)?.errorLabel).toBe('environment/brdf-lut/mip0')

  const borrowed = f.source(7)
  await f.pipeline.bake(f.backend, borrowed)
  expect(borrowed.disposed).toBe(false)
})

it.each([
  ['fourth face draw', 'environment/base/negative-y/mip0', 'draw'],
  ['nonzero mip scope exit', 'environment/prefilter/positive-x/mip1', 'scope'],
  ['last LUT scope exit', 'environment/brdf-lut/mip0', 'scope']
] as const)('keeps the old group current after %s fails', async (_name, label, phase) => {
  const f = fixture()
  const source = f.source()
  await f.pipeline.bake(f.backend, source)
  const oldLease = f.acquire()
  const previous = oldLease.getResult()
  const failure = new Error('injected bake failure')
  const fail = (submission: DrawSubmission | undefined) => {
    if (submission?.errorLabel === label) throw failure
  }
  if (phase === 'draw') f.backend.onDraw = fail
  else f.backend.afterScope = () => fail(f.backend.submissions.at(-1))
  await expect(f.pipeline.bake(f.backend, source)).rejects.toBe(failure)
  expect(f.acquire().getResult()).toBe(previous)
  expect(oldLease.getResult()).toBe(previous)
  expect(previous?.skybox.disposed).toBe(false)
})

it('drops a late decode when a request on another backend wins', async () => {
  const f = fixture()
  const delayed = deferDecode()
  f.decode.mockReturnValueOnce(delayed.promise)
  const stale = f.pipeline.bake(f.backend, file)
  const rejected = expect(stale).rejects.toThrow(/superseded/)
  const other = new PipelineBackend()
  const winner = f.pipeline.bake(other, f.source(8))
  const late = f.source()
  delayed.finish(late)
  await rejected
  expect(late.cleanupState).toBe('complete')
  expect(f.backend.submissions).toHaveLength(0)
  expect(f.pipeline.acquireResult(f.backend)).toBeNull()
  expect(f.pipeline.acquireResult(other)).toBeNull()
  await winner
  expect(f.acquire(other).getResult()?.maxReflectionLod).toBe(2)
})

it('cancels between base and prefilter without replacing the old group', async () => {
  const f = fixture()
  const source = f.source()
  await f.pipeline.bake(f.backend, source)
  const current = f.acquire().getResult()
  const controller = new AbortController()
  const reason = new Error('cancelled by consumer')
  const start = f.backend.submissions.length
  const pending = f.pipeline.bake(f.backend, source, controller.signal)
  const rejected = expect(pending).rejects.toBe(reason)
  controller.abort(reason)
  await rejected
  expect(f.backend.submissions.slice(start)).toHaveLength(6)
  expect(f.acquire().getResult()).toBe(current)
})

it('requires another complete bake after the backend epoch changes', async () => {
  const f = fixture()
  const source = f.source()
  await f.pipeline.bake(f.backend, source)
  const previous = f.acquire()
  const initial = previous.getResult()
  const pending = f.pipeline.bake(f.backend, source)
  const rejected = expect(pending).rejects.toThrow(/epoch changed/)
  f.backend.ready = false
  expect(previous.getResult()).toBeNull()
  f.backend.ready = true
  await rejected
  expect(f.pipeline.acquireResult(f.backend)).toBeNull()
  await f.pipeline.bake(f.backend, source)
  expect(f.acquire().getResult()).not.toBe(initial)
  expect(previous.getResult()).toBeNull()
})

it('waits for every old lease and retries a failed retirement without unpublishing the new group', async () => {
  const f = fixture()
  const source = f.source()
  await f.pipeline.bake(f.backend, source)
  const first = f.acquire()
  const second = f.acquire()
  const old = first.getResult()!
  const cleanup = vi.fn().mockImplementationOnce(() => {
    throw new Error('temporary deletion failure')
  })
  old.brdfLUT.onDispose(cleanup)
  await f.pipeline.bake(f.backend, source)
  const current = f.acquire().getResult()
  first.release()
  first.release()
  f.pipeline.collectRetired()
  expect(first.getResult()).toBeNull()
  expect(second.getResult()).toBe(old)
  expect(cleanup).not.toHaveBeenCalled()

  second.release()
  expect(() => f.pipeline.collectRetired()).toThrow(CleanupFailureError)
  expect(old.brdfLUT.cleanupState).toBe('failed')
  expect(f.acquire().getResult()).toBe(current)
  f.pipeline.collectRetired()
  expect(cleanup).toHaveBeenCalledTimes(2)
  expect([old.skybox, old.prefilteredEnvironment, old.brdfLUT].map((t) => t.cleanupState)).toEqual([
    'complete',
    'complete',
    'complete'
  ])
})

it('retains failed candidate cleanup and preserves both errors for the caller', async () => {
  const f = fixture()
  const decoded = f.source()
  decoded.onDispose(
    vi.fn().mockImplementationOnce(() => {
      throw new Error('temporary decoded texture cleanup failure')
    })
  )
  f.decode.mockResolvedValueOnce(decoded)
  const drawError = new Error('draw failed')
  f.backend.onDraw = () => {
    throw drawError
  }
  await expect(f.pipeline.bake(f.backend, file)).rejects.toMatchObject({
    errors: [drawError, expect.any(CleanupFailureError)]
  })
  expect(decoded.cleanupState).toBe('failed')
  f.pipeline.collectRetired()
  expect(decoded.cleanupState).toBe('complete')
})

it('keeps shutdown retryable while a decoder and a consumer still hold work', async () => {
  const f = fixture()
  await f.pipeline.bake(f.backend, f.source())
  const lease = f.acquire()
  const old = lease.getResult()!
  const delayed = deferDecode()
  f.decode.mockReturnValueOnce(delayed.promise)
  const pending = f.pipeline.bake(f.backend, file)
  const rejected = expect(pending).rejects.toThrow(/pipeline disposed/)
  expect(() => f.pipeline.dispose()).toThrow(CleanupFailureError)
  expect(lease.getResult()).toBeNull()
  expect(old.skybox.disposed).toBe(false)

  const late = f.source()
  delayed.finish(late)
  await rejected
  expect(late.cleanupState).toBe('complete')
  lease.release()
  f.pipeline.dispose()
  expect(f.pipeline.cleanupState).toBe('complete')
  expect(old.skybox.cleanupState).toBe('complete')
})
