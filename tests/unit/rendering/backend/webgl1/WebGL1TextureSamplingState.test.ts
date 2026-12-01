import { describe, expect, it } from 'vitest'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import {
  UnsupportedRenderFeatureError,
  WebGLContextLostError,
  WebGLOperationError
} from '@/rendering/core/errors'
import { withTextureSamplingState } from '@/rendering/backend/webgl1/WebGL1TextureSamplingSupport'
import { fixture, texture, caught, causes } from '../fakes/createFramebufferFixture'

function ready(cube = false) {
  const f = fixture()
  const p = texture(64, 'uint8', cube)
  const record = f.textures.get(p)
  const previous = f.gl.createTexture()!
  f.gl.activeTexture(f.gl.TEXTURE0 + 3)
  f.gl.bindTexture(record.target, previous)
  f.gl.pixelStorei(f.gl.UNPACK_ALIGNMENT, 8)
  f.gl.pixelStorei(f.gl.UNPACK_FLIP_Y_WEBGL, true)
  f.gl.pixelStorei(f.gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  f.gl.pixelStorei(f.gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, f.gl.NONE)
  f.clearCommands()
  const sample = () => f.textures.sample(createTextureSamplingBinding(p, { minFilter: 'linear' }))
  const binding = cube ? f.gl.TEXTURE_BINDING_CUBE_MAP : f.gl.TEXTURE_BINDING_2D
  const restored = () => {
    expect(f.gl.getParameter(f.gl.ACTIVE_TEXTURE)).toBe(f.gl.TEXTURE0 + 3)
    expect(f.gl.getParameter(binding)).toBe(previous)
    expect(f.gl.getParameter(f.gl.UNPACK_ALIGNMENT)).toBe(8)
    expect(f.gl.getParameter(f.gl.UNPACK_FLIP_Y_WEBGL)).toBe(true)
    expect(f.gl.getParameter(f.gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)).toBe(true)
    expect(f.gl.getParameter(f.gl.UNPACK_COLORSPACE_CONVERSION_WEBGL)).toBe(f.gl.NONE)
  }
  return { ...f, p, record, previous, sample, restored }
}

describe('texture sampling state without upload state', () => {
  it.each([false, true])(
    'warm sampling restores unit/binding and never touches UNPACK, cube=%s',
    (cube) => {
      const f = ready(cube)
      expect(f.sample()).toBe(f.record)
      const names = f.commands.map((c) => c.operation)
      expect(names.filter((n) => n === 'getError')).toHaveLength(4)
      expect(
        f.commands.filter((c) => c.operation === 'getParameter').map((c) => c.args[0])
      ).toEqual([
        f.gl.ACTIVE_TEXTURE,
        cube ? f.gl.TEXTURE_BINDING_CUBE_MAP : f.gl.TEXTURE_BINDING_2D
      ])
      expect(names).not.toContain('pixelStorei')
      expect(names).not.toContain('texImage2D')
      expect(names).not.toContain('createTexture')
      expect(names.filter((n) => n === 'texParameteri')).toHaveLength(4)
      f.restored()
    }
  )

  it.each([false, true])(
    'equal sampler values skip state capture and error polling, cube=%s',
    (cube) => {
      const f = ready(cube)
      f.sample()
      f.clearCommands()
      expect(f.sample()).toBe(f.record)
      const names = f.commands.map((c) => c.operation)
      for (const name of [
        'getError',
        'texParameteri',
        'activeTexture',
        'bindTexture',
        'pixelStorei'
      ])
        expect(names).not.toContain(name)
      expect(f.commands.some((c) => c.operation === 'getParameter')).toBe(false)
      f.restored()
    }
  )

  it('successful allocation already establishes the default sampler', () => {
    const f = ready()
    expect(f.textures.sample(createTextureSamplingBinding(f.p))).toBe(f.record)
    expect(
      f.commands.some((c) => c.operation === 'getError' || c.operation === 'texParameteri')
    ).toBe(false)
    f.restored()
  })

  it('all four sampler fields participate in the value cache', () => {
    const f = ready()
    for (const overrides of [
      { wrapS: 'repeat' },
      { wrapT: 'mirrored-repeat' },
      { minFilter: 'linear' },
      { magFilter: 'linear' }
    ] as const) {
      f.clearCommands()
      f.textures.sample(createTextureSamplingBinding(f.p, overrides))
      expect(f.commands.filter((c) => c.operation === 'texParameteri')).toHaveLength(4)
      f.clearCommands()
      f.textures.sample(createTextureSamplingBinding(f.p, overrides))
      expect(f.commands.some((c) => c.operation === 'texParameteri')).toBe(false)
    }
  })

  it('sampler cache belongs to each storage, independent of active texture unit', () => {
    const f = ready()
    const other = texture()
    f.textures.get(other)
    f.sample()
    f.textures.sample(createTextureSamplingBinding(other))
    f.gl.activeTexture(f.gl.TEXTURE0 + 1)
    f.clearCommands()
    f.sample()
    f.textures.sample(createTextureSamplingBinding(other))
    expect(
      f.commands.some((c) => c.operation === 'texParameteri' || c.operation === 'getError')
    ).toBe(false)
    expect(f.gl.getParameter(f.gl.ACTIVE_TEXTURE)).toBe(f.gl.TEXTURE0 + 1)
  })

  it('explicit legacy invalidation forces a checked application on the next sample', () => {
    const f = ready()
    f.sample()
    f.textures.invalidateSamplerCache()
    f.clearCommands()
    f.sample()
    expect(f.commands.filter((c) => c.operation === 'getError')).toHaveLength(4)
    expect(f.commands.filter((c) => c.operation === 'texParameteri')).toHaveLength(4)
    f.clearCommands()
    f.sample()
    expect(f.commands.some((c) => c.operation === 'getError')).toBe(false)
  })

  it('escaped legacy handles remain uncached across repeated uses', () => {
    const f = ready()
    expect(f.textures.borrowForLegacySampling(f.p)).toBe(f.record.handle)
    for (let i = 0; i < 2; i++) {
      f.clearCommands()
      f.textures.sample(createTextureSamplingBinding(f.p))
      expect(f.commands.filter((c) => c.operation === 'texParameteri')).toHaveLength(4)
      expect(f.commands.filter((c) => c.operation === 'getError')).toHaveLength(4)
    }
  })

  it('partial sampler failure invalidates the previously successful values', () => {
    const f = ready()
    f.sample()
    f.injectOnce('texParameteri', { kind: 'error', code: 0x0502 })
    expect(() => f.textures.sample(createTextureSamplingBinding(f.p))).toThrow(WebGLOperationError)
    f.clearCommands()
    f.sample()
    expect(f.commands.filter((c) => c.operation === 'texParameteri')).toHaveLength(4)
    f.clearCommands()
    f.sample()
    expect(f.commands.some((c) => c.operation === 'getError')).toBe(false)
  })

  it('restoration failure never publishes a sampler cache hit', () => {
    const f = ready()
    f.injectOnce('activeTexture', { kind: 'error', code: 0x0502 })
    expect(() => f.sample()).toThrow()
    // Failed unit restoration deliberately skipped the saved binding. A retry must
    // preserve its own entry binding, not invent recovery of the earlier snapshot.
    const retryBinding = f.gl.getParameter(f.gl.TEXTURE_BINDING_2D)
    f.clearCommands()
    f.sample()
    expect(f.commands.filter((c) => c.operation === 'texParameteri')).toHaveLength(4)
    expect(f.gl.getParameter(f.gl.TEXTURE_BINDING_2D)).toBe(retryBinding)
  })

  it('cache hits still reject disposed resources and a lost generation', () => {
    const f = ready()
    const binding = createTextureSamplingBinding(f.p, { minFilter: 'linear' })
    f.sample()
    f.generation.invalidate()
    expect(() => f.textures.sample(binding)).toThrow(WebGLContextLostError)
    const g = ready()
    const disposed = createTextureSamplingBinding(g.p, { minFilter: 'linear' })
    g.sample()
    g.p.dispose()
    expect(() => g.textures.sample(disposed)).toThrow()
  })

  it('released storage cannot transfer its sampler cache to a new handle', () => {
    const f = ready()
    f.sample()
    f.textures.release(f.p)
    f.clearCommands()
    const next = f.sample()
    expect(next.handle).not.toBe(f.record.handle)
    expect(f.commands.filter((c) => c.operation === 'texParameteri')).toHaveLength(8)
  })

  it('still applies sampler changes on the same storage', () => {
    const f = ready()
    for (const minFilter of ['linear', 'nearest', 'linear'] as const) {
      f.textures.sample(createTextureSamplingBinding(f.p, { minFilter }))
      expect(f.api.texParameteri).toHaveBeenCalledWith(
        f.gl.TEXTURE_2D,
        f.gl.TEXTURE_MIN_FILTER,
        minFilter === 'linear' ? f.gl.LINEAR : f.gl.NEAREST
      )
    }
    expect(f.commands.some((c) => c.operation === 'createTexture')).toBe(false)
    f.restored()
  })

  it('sampler GL failure restores bindings and permits retry', () => {
    const f = ready()
    f.injectOnce('texParameteri', { kind: 'error', code: 0x0502 })
    expect(() => f.sample()).toThrow(WebGLOperationError)
    f.restored()
    expect(f.sample()).toBe(f.record)
  })

  it('snapshot error prevents sampler mutation', () => {
    const f = ready()
    f.setError(0x0502)
    expect(() => f.sample()).toThrow(WebGLOperationError)
    expect(
      f.commands.some((c) => c.operation === 'bindTexture' || c.operation === 'texParameteri')
    ).toBe(false)
  })

  it('failed active-unit restoration never binds the saved texture to an unconfirmed unit', () => {
    const f = ready()
    f.injectOnce('activeTexture', { kind: 'error', code: 0x0502 })
    expect(() => f.sample()).toThrow(/restore sampling texture unit/)
    expect(f.commands.filter((c) => c.operation === 'bindTexture').map((c) => c.args[1])).toEqual([
      f.record.handle
    ])
  })

  it('preserves both sampler failure and restoration failure', () => {
    const f = ready()
    const original = f.api.bindTexture.getMockImplementation()!
    let calls = 0
    f.api.bindTexture.mockImplementation((target, handle) => {
      if (++calls === 2) throw new Error('restore failed')
      original(target, handle)
    })
    f.injectOnce('texParameteri', { kind: 'throw', cause: new Error('sampler failed') })
    const error = caught(f.sample)
    expect(error).toBeInstanceOf(AggregateError)
    expect(causes(error).map((c) => (c instanceof Error ? c.message : c))).toEqual(
      expect.arrayContaining(['sampler failed', 'restore failed'])
    )
  })

  it('throw undefined still fails after successful restoration', () => {
    const f = ready()
    f.injectOnce('texParameteri', { kind: 'throw', cause: undefined })
    expect(caught(f.sample)).toBeUndefined()
    f.restored()
  })

  it.each(['getParameter', 'bindTexture', 'texParameteri', 'activeTexture'] as const)(
    'loss in %s stops commands and cannot revive the old generation',
    (operation) => {
      const f = ready()
      f.injectOnce(operation, { kind: 'lost' })
      expect(() => f.sample()).toThrow(WebGLContextLostError)
      const relevant = f.commands.filter((c) => c.operation !== 'isContextLost')
      expect(relevant.at(-1)?.operation).toBe(operation)
      f.restore()
      f.clearCommands()
      expect(() => f.sample()).toThrow(WebGLContextLostError)
      expect(f.commands).toHaveLength(0)
    }
  )

  it('resource disposal inside texParameteri prevents remaining sampler commands', () => {
    const f = ready()
    const original = f.api.texParameteri.getMockImplementation()!
    f.api.texParameteri.mockImplementationOnce((target, name, value) => {
      original(target, name, value)
      f.p.dispose()
    })
    expect(() => f.sample()).toThrow()
    expect(f.commands.filter((c) => c.operation === 'texParameteri')).toHaveLength(1)
    f.restored()
  })

  it('logical generation invalidation while physically ready prevents restoration', () => {
    const f = ready()
    expect(() =>
      withTextureSamplingState(f.gl, f.record.target, f.generation, f.p.label, () => {
        f.generation.invalidate()
      })
    ).toThrow(WebGLContextLostError)
    expect(
      f.commands.some((c) => c.operation === 'activeTexture' || c.operation === 'bindTexture')
    ).toBe(false)
  })
})

it('sampling and allocation use the distinct cached 2D/cube limits without querying GL', () => {
  const f = fixture({ maxTextureSize: 64, maxCubeMapTextureSize: 32 })
  const query = f.api.getParameter.getMockImplementation()!
  f.api.getParameter.mockImplementation((name) => {
    if (name === f.gl.MAX_TEXTURE_SIZE || name === f.gl.MAX_CUBE_MAP_TEXTURE_SIZE)
      throw new Error('texture size limit queried outside capability detection')
    return query(name)
  })
  for (const resource of [texture(64), texture(32, 'uint8', true)]) {
    const binding = createTextureSamplingBinding(resource)
    f.textures.validateSampling(binding)
    const first = f.textures.sample(binding)
    expect(f.textures.sample(binding)).toBe(first)
  }
  for (const resource of [texture(128), texture(64, 'uint8', true)]) {
    f.clearCommands()
    expect(() => f.textures.sample(createTextureSamplingBinding(resource))).toThrow(
      UnsupportedRenderFeatureError
    )
    expect(f.commands.some((c) => c.operation === 'createTexture')).toBe(false)
  }
})
