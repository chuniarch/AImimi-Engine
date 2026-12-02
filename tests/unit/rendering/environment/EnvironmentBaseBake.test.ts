import { expect, it, onTestFinished } from 'vitest'
import type { RenderSurfaceScopeDescriptor } from '@/rendering/backend/RenderSurface'
import { RenderTargetUnavailableError } from '@/rendering/core/errors'
import { EnvironmentBaseBake } from '@/rendering/environment/EnvironmentBaseBake'
import type { RenderTexture } from '@/rendering/resources/RenderTexture'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import type { CubeFace } from '@/rendering/resources/textureTypes'
import { RecordingBackend } from '../helpers/createRenderFixture'

class BakeBackend extends RecordingBackend {
  public readonly faces: CubeFace[] = []
  public readonly mipmaps: RenderTexture[] = []
  public afterScope: (() => void) | undefined
  public onGenerate: (() => void) | undefined

  override generateMipmaps(texture?: RenderTexture): void {
    if (!texture) throw new Error('expected a render texture')
    this.events.push('mipmaps')
    this.mipmaps.push(texture)
    this.onGenerate?.()
  }

  override withRenderSurface(
    descriptor: RenderSurfaceScopeDescriptor,
    callback: () => undefined
  ): void {
    if (descriptor.surface.kind !== 'render-target') throw new Error('expected a render target')
    const view = descriptor.surface.target.attachments.colors[0]
    if (view?.kind !== 'cube-face') throw new Error('expected a cube face')
    expect(view.mipLevel).toBe(0)
    this.faces.push(view.face)
    super.withRenderSurface(descriptor, callback)
    this.afterScope?.()
  }
}

function fixture() {
  const source = new DataTexture2D({
    label: 'test/environment',
    storage: { format: 'rgba', type: 'float32' },
    colorSpace: 'linear',
    source: { width: 1, height: 1, data: new Float32Array([4, -0.25, 0.5, 1]) }
  })
  const backend = new BakeBackend()
  const bake = new EnvironmentBaseBake(source, 4)
  onTestFinished(() => {
    bake.dispose()
    source.dispose()
  })
  return { source, backend, bake }
}

const faces = ['positive-x', 'negative-x', 'positive-y', 'negative-y', 'positive-z', 'negative-z']

/** [DESIGN-WEIGHT:3][environment-base-production] */
it('generates mips once after all six scopes exit and then publishes the cube', () => {
  const { source, backend, bake } = fixture()
  backend.afterScope = () =>
    expect(() => bake.getResult(backend)).toThrow(RenderTargetUnavailableError)
  backend.onGenerate = backend.afterScope
  bake.execute(backend)

  expect(backend.faces).toEqual(faces)
  const cube = bake.getResult(backend)
  expect(cube.production).toBe('generated-from-base')
  expect(cube.descriptor).toMatchObject({ dimension: 'cube', mipLevelCount: 3 })
  expect(cube.defaultSampler.minFilter).toBe('linear-mipmap-linear')
  expect(backend.mipmaps).toEqual([cube])
  expect(backend.events).toEqual([...faces.flatMap(() => ['enter', 'draw', 'leave']), 'mipmaps'])
  expect(() => bake.getResult(new BakeBackend())).toThrow(RenderTargetUnavailableError)

  bake.dispose()
  expect(cube.disposed).toBe(true)
  expect(source.disposed).toBe(false)
})

it('keeps partial work unpublished and restarts from +X after an exit failure', () => {
  const { backend, bake } = fixture()
  const failure = new Error('failed to restore surface')
  backend.afterScope = () => {
    if (backend.faces.length === 4) throw failure
  }
  expect(() => bake.execute(backend)).toThrow(failure)
  expect(backend.faces).toEqual(faces.slice(0, 4))
  expect(backend.mipmaps).toHaveLength(0)
  expect(() => bake.getResult(backend)).toThrow(RenderTargetUnavailableError)

  backend.afterScope = undefined
  bake.execute(backend)
  expect(backend.faces.slice(4)).toEqual(faces)
  expect(backend.mipmaps).toHaveLength(1)
  expect(bake.getResult(backend).disposed).toBe(false)
})

it('rejects a restoration during the last scope even if all six draws returned', () => {
  const { backend, bake } = fixture()
  backend.afterScope = () => {
    if (backend.faces.length === 6) {
      backend.ready = false
      backend.ready = true
    }
  }
  expect(() => bake.execute(backend)).toThrow(/epoch changed/)
  expect(backend.submissions).toHaveLength(6)
  expect(backend.mipmaps).toHaveLength(0)
  expect(() => bake.getResult(backend)).toThrow(RenderTargetUnavailableError)
})

it('stops before the next face when cancelled after the second scope', () => {
  const { backend, bake } = fixture()
  const controller = new AbortController()
  const reason = new Error('superseded')
  backend.afterScope = () => {
    if (backend.faces.length === 2) controller.abort(reason)
  }
  expect(() => bake.execute(backend, controller.signal)).toThrow(reason)
  expect(backend.faces).toEqual(faces.slice(0, 2))
  expect(backend.mipmaps).toHaveLength(0)
  expect(() => bake.getResult(backend)).toThrow(RenderTargetUnavailableError)
})

it('revokes the previous result when mip generation fails and can rebake all six faces', () => {
  const { backend, bake } = fixture()
  bake.execute(backend)
  const cube = bake.getResult(backend)
  const failure = new Error('failed to generate mips')
  backend.onGenerate = () => {
    throw failure
  }
  expect(() => bake.execute(backend)).toThrow(failure)
  expect(() => bake.getResult(backend)).toThrow(RenderTargetUnavailableError)

  backend.onGenerate = undefined
  bake.execute(backend)
  expect(backend.faces).toEqual([...faces, ...faces, ...faces])
  expect(backend.mipmaps).toEqual([cube, cube, cube])
  expect(bake.getResult(backend)).toBe(cube)
})

it('rejects an epoch change during mip generation before publishing the cube', () => {
  const { backend, bake } = fixture()
  backend.onGenerate = () => {
    backend.ready = false
    backend.ready = true
  }
  expect(() => bake.execute(backend)).toThrow(/epoch changed/)
  expect(backend.faces).toEqual(faces)
  expect(backend.mipmaps).toHaveLength(1)
  expect(() => bake.getResult(backend)).toThrow(RenderTargetUnavailableError)
})
