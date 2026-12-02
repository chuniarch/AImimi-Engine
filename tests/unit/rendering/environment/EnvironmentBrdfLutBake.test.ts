import { expect, it, onTestFinished } from 'vitest'
import type { RenderSurfaceScopeDescriptor } from '@/rendering/backend/RenderSurface'
import { RenderTargetUnavailableError } from '@/rendering/core/errors'
import { EnvironmentBrdfLutBake } from '@/rendering/environment/EnvironmentBrdfLutBake'
import { RecordingBackend } from '../helpers/createRenderFixture'

class LutBackend extends RecordingBackend {
  public afterScope: (() => void) | undefined

  override withRenderSurface(
    descriptor: RenderSurfaceScopeDescriptor,
    callback: () => undefined
  ): void {
    super.withRenderSurface(descriptor, callback)
    this.afterScope?.()
  }
}

function fixture() {
  const bake = new EnvironmentBrdfLutBake({ resolution: 3, sampleCount: 32 })
  const backend = new LutBackend()
  onTestFinished(() => bake.dispose())
  return { bake, backend }
}

it('writes a single RGBA32F 2D attachment and publishes only after scope exit', () => {
  const { bake, backend } = fixture()
  expect(() => bake.getResult(backend)).toThrow(RenderTargetUnavailableError)
  backend.afterScope = () =>
    expect(() => bake.getResult(backend)).toThrow(RenderTargetUnavailableError)
  bake.execute(backend)

  const result = bake.getResult(backend)
  expect(result.production).toBe('manual')
  expect(result.descriptor).toMatchObject({
    dimension: '2d',
    width: 3,
    height: 3,
    mipLevelCount: 1,
    storage: { format: 'rgba', type: 'float32' },
    colorSpace: 'data'
  })
  expect(result.defaultSampler).toMatchObject({
    minFilter: 'linear',
    magFilter: 'linear',
    wrapS: 'clamp-to-edge',
    wrapT: 'clamp-to-edge'
  })
  expect(backend.events).toEqual(['enter', 'draw', 'leave'])
  const surface = backend.scopes[0]?.surface
  if (surface?.kind !== 'render-target') throw new Error('expected a render target')
  expect(surface.target.attachments.colors).toEqual([{ kind: '2d', mipLevel: 0, texture: result }])
  const draw = backend.submissions[0]!
  expect(draw.errorLabel).toBe('environment/brdf-lut/mip0')
  expect(draw.item.material.getParameter('uSampleCount')).toEqual({ type: 'int', value: 32 })
  expect(() => bake.getResult(new LutBackend())).toThrow(RenderTargetUnavailableError)

  bake.dispose()
  expect(result.disposed).toBe(true)
  expect(surface.target.disposed).toBe(true)
})

it('withdraws a result after a scope exit failure and rebakes on retry', () => {
  const { bake, backend } = fixture()
  bake.execute(backend)
  const failure = new Error('failed to restore BRDF LUT surface')
  backend.afterScope = () => {
    throw failure
  }
  expect(() => bake.execute(backend)).toThrow(failure)
  expect(() => bake.getResult(backend)).toThrow(RenderTargetUnavailableError)

  backend.afterScope = undefined
  bake.execute(backend)
  expect(backend.submissions).toHaveLength(3)
  expect(bake.getResult(backend).disposed).toBe(false)
})

it('rejects a new epoch during scope exit and needs a new draw after recovery', () => {
  const { bake, backend } = fixture()
  backend.afterScope = () => {
    backend.ready = false
    backend.ready = true
  }
  expect(() => bake.execute(backend)).toThrow(/epoch changed/)
  expect(() => bake.getResult(backend)).toThrow(RenderTargetUnavailableError)

  backend.afterScope = undefined
  bake.execute(backend)
  expect(backend.submissions).toHaveLength(2)
  expect(bake.getResult(backend).disposed).toBe(false)
})

it('checks cancellation after the draw and before publishing', () => {
  const { bake, backend } = fixture()
  const controller = new AbortController()
  const reason = new Error('superseded')
  backend.afterScope = () => controller.abort(reason)
  expect(() => bake.execute(backend, controller.signal)).toThrow(reason)
  expect(backend.submissions).toHaveLength(1)
  expect(() => bake.getResult(backend)).toThrow(RenderTargetUnavailableError)
})

it('rejects invalid resolution and sample count', () => {
  expect(() => new EnvironmentBrdfLutBake({ resolution: 0 })).toThrow(/resolution/)
  expect(() => new EnvironmentBrdfLutBake({ sampleCount: 1025 })).toThrow(/sampleCount/)
  expect(() => new EnvironmentBrdfLutBake({ sampleCount: 1.5 })).toThrow(/sampleCount/)
})
