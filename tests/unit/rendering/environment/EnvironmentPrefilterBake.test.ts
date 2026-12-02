import { expect, it, onTestFinished } from 'vitest'
import type { DrawSubmission } from '@/rendering/backend/RenderBackend'
import type { RenderSurfaceScopeDescriptor } from '@/rendering/backend/RenderSurface'
import { RenderTargetUnavailableError } from '@/rendering/core/errors'
import { EnvironmentBaseBake } from '@/rendering/environment/EnvironmentBaseBake'
import { EnvironmentPrefilterBake } from '@/rendering/environment/EnvironmentPrefilterBake'
import type { RenderTexture } from '@/rendering/resources/RenderTexture'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import type { TextureResource } from '@/rendering/resources/TextureResource'
import type { CubeFace } from '@/rendering/resources/textureTypes'
import { RecordingBackend } from '../helpers/createRenderFixture'

class PrefilterBackend extends RecordingBackend {
  public readonly generated: RenderTexture[] = []
  public readonly draws: {
    label: string | undefined
    source: TextureResource
    destination: RenderTexture
    face: CubeFace
    mipLevel: number
    roughness: number | undefined
    sampleCount: number | undefined
  }[] = []
  public afterScope: (() => void) | undefined

  override generateMipmaps(texture?: RenderTexture): void {
    if (!texture) throw new Error('expected a render texture')
    this.generated.push(texture)
  }

  override withRenderSurface(
    descriptor: RenderSurfaceScopeDescriptor,
    callback: () => undefined
  ): void {
    super.withRenderSurface(descriptor, callback)
    this.afterScope?.()
  }

  override draw(submission: DrawSubmission): void {
    super.draw(submission)
    const { material } = submission.item
    const source = material.getParameter('uSrcCubemap')
    const roughness = material.getParameter('uRoughness')
    const sampleCount = material.getParameter('uSampleCount')
    if (source?.type !== 'cubeTexture') return
    const surface = this.scopes.at(-1)?.surface
    const view =
      surface?.kind === 'render-target' ? surface.target.attachments.colors[0] : undefined
    if (view?.kind !== 'cube-face') throw new Error('expected a cube face')
    this.draws.push({
      label: submission.errorLabel,
      source: 'texture' in source.value ? source.value.texture : source.value,
      destination: view.texture,
      face: view.face,
      mipLevel: view.mipLevel,
      roughness: roughness?.type === 'float' ? roughness.value : undefined,
      sampleCount: sampleCount?.type === 'int' ? sampleCount.value : undefined
    })
  }
}

function fixture(faceSize = 4) {
  const input = new DataTexture2D({
    label: 'test/environment',
    storage: { format: 'rgba', type: 'float32' },
    colorSpace: 'linear',
    source: { width: 1, height: 1, data: new Float32Array([4, -0.25, 0.5, 1]) }
  })
  const backend = new PrefilterBackend()
  const base = new EnvironmentBaseBake(input, 4)
  const prefilter = new EnvironmentPrefilterBake(base, { faceSize, sampleCount: 16 })
  onTestFinished(() => {
    prefilter.dispose()
    base.dispose()
    input.dispose()
  })
  return { backend, base, prefilter }
}

it('writes 54 face levels to a separate manual cube and publishes after the final exit', () => {
  const { backend, base, prefilter } = fixture(256)
  base.execute(backend)
  const source = base.getResult(backend)
  backend.afterScope = () =>
    expect(() => prefilter.getResult(backend)).toThrow(RenderTargetUnavailableError)
  prefilter.execute(backend)

  const result = prefilter.getResult(backend)
  expect(result).not.toBe(source)
  expect(result.production).toBe('manual')
  expect(result.descriptor).toMatchObject({ width: 256, height: 256, mipLevelCount: 9 })
  expect(prefilter.maxReflectionLod).toBe(6)
  expect(backend.generated).toEqual([source])
  const faces = ['positive-x', 'negative-x', 'positive-y', 'negative-y', 'positive-z', 'negative-z']
  const roughness = [0, 1 / 6, 1 / 3, 0.5, 2 / 3, 5 / 6, 1, 1, 1]
  expect(backend.draws).toEqual(
    roughness.flatMap((value, mip) =>
      faces.map((face) => ({
        label: `environment/prefilter/${face}/mip${mip}`,
        source,
        destination: result,
        face,
        mipLevel: mip,
        roughness: value,
        sampleCount: mip === 0 ? 1 : 16
      }))
    )
  )

  prefilter.dispose()
  expect(result.disposed).toBe(true)
  expect(source.disposed).toBe(false)
})

it('requires a completed base bake from the same backend epoch before writing faces', () => {
  const { backend, base, prefilter } = fixture()
  expect(() => prefilter.execute(backend)).toThrow(RenderTargetUnavailableError)
  base.execute(backend)
  backend.ready = false
  backend.ready = true
  expect(() => prefilter.execute(backend)).toThrow(RenderTargetUnavailableError)
  expect(backend.draws).toHaveLength(0)
  expect(() => prefilter.getResult(backend)).toThrow(RenderTargetUnavailableError)
})

it('restarts from mip 0 after a nonzero mip scope exit fails', () => {
  const { backend, base, prefilter } = fixture()
  base.execute(backend)
  const failure = new Error('failed to restore the ninth face level')
  backend.afterScope = () => {
    if (backend.draws.length === 9) throw failure
  }
  expect(() => prefilter.execute(backend)).toThrow(failure)
  expect(backend.draws).toHaveLength(9)
  expect(() => prefilter.getResult(backend)).toThrow(RenderTargetUnavailableError)

  backend.afterScope = undefined
  prefilter.execute(backend)
  expect(backend.draws[9]?.label).toBe('environment/prefilter/positive-x/mip0')
  expect(backend.draws).toHaveLength(27)
  expect(prefilter.getResult(backend).disposed).toBe(false)
})

it('rejects an epoch change during the final scope exit before publishing', () => {
  const { backend, base, prefilter } = fixture(1)
  base.execute(backend)
  backend.afterScope = () => {
    if (backend.draws.length === 6) {
      backend.ready = false
      backend.ready = true
    }
  }
  expect(() => prefilter.execute(backend)).toThrow(/epoch changed/)
  expect(prefilter.maxReflectionLod).toBe(0)
  expect(() => prefilter.getResult(backend)).toThrow(RenderTargetUnavailableError)
})

it('stops submitting faces when cancelled between scopes', () => {
  const { backend, base, prefilter } = fixture()
  base.execute(backend)
  const controller = new AbortController()
  const reason = new Error('superseded')
  backend.afterScope = () => {
    if (backend.draws.length === 7) controller.abort(reason)
  }
  expect(() => prefilter.execute(backend, controller.signal)).toThrow(reason)
  expect(backend.draws).toHaveLength(7)
  expect(() => prefilter.getResult(backend)).toThrow(RenderTargetUnavailableError)
})

it('rejects invalid mip, sample count and clamp options before baking', () => {
  const { base } = fixture()
  expect(() => new EnvironmentPrefilterBake(base, { faceSize: 4, maxReflectionLod: 3 })).toThrow(
    /maxReflectionLod/
  )
  expect(() => new EnvironmentPrefilterBake(base, { faceSize: 4, sampleCount: 1025 })).toThrow(
    /sampleCount/
  )
  expect(() => new EnvironmentPrefilterBake(base, { faceSize: 4, fireflyClamp: NaN })).toThrow(
    /fireflyClamp/
  )
})
