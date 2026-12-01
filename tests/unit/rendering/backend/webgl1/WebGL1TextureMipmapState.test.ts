import { describe, expect, it } from 'vitest'
import { createRenderTexture } from '@/rendering/resources/RenderTexture'
import { WebGLContextLostError, WebGLOperationError } from '@/rendering/core/errors'
import { fixture, caught, causes } from '../fakes/createFramebufferFixture'

function ready(cube = false) {
  const f = fixture()
  const p = createRenderTexture({
    label: 'mipmap-state',
    production: 'generated-from-base',
    descriptor: {
      dimension: cube ? 'cube' : '2d',
      width: 8,
      height: 8,
      mipLevelCount: 4,
      storage: { format: 'rgba', type: 'uint8' },
      colorSpace: 'linear'
    },
    defaultSampler: { minFilter: 'nearest', magFilter: 'nearest' }
  })
  const record = f.textures.get(p)
  const previous = f.gl.createTexture()!
  f.gl.activeTexture(f.gl.TEXTURE0 + 3)
  f.gl.bindTexture(record.target, previous)
  f.gl.pixelStorei(f.gl.UNPACK_ALIGNMENT, 8)
  f.gl.pixelStorei(f.gl.UNPACK_FLIP_Y_WEBGL, true)
  f.gl.pixelStorei(f.gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  f.gl.pixelStorei(f.gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, f.gl.NONE)
  f.clearCommands()
  f.hooks.invalidateState.mockClear()
  const generate = () => f.textures.generateMipmaps(p)
  const restored = () => {
    expect(f.gl.getParameter(f.gl.ACTIVE_TEXTURE)).toBe(f.gl.TEXTURE0 + 3)
    expect(f.gl.getParameter(cube ? f.gl.TEXTURE_BINDING_CUBE_MAP : f.gl.TEXTURE_BINDING_2D)).toBe(
      previous
    )
    expect(f.gl.getParameter(f.gl.UNPACK_ALIGNMENT)).toBe(8)
    expect(f.gl.getParameter(f.gl.UNPACK_FLIP_Y_WEBGL)).toBe(true)
    expect(f.gl.getParameter(f.gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL)).toBe(true)
    expect(f.gl.getParameter(f.gl.UNPACK_COLORSPACE_CONVERSION_WEBGL)).toBe(f.gl.NONE)
  }
  return { ...f, p, record, previous, generate, restored }
}

describe('mipmap binding state', () => {
  it.each([false, true])('warm generation preserves bindings and UNPACK, cube=%s', (cube) => {
    const f = ready(cube)
    f.generate()
    expect(f.commands.filter((c) => c.operation === 'getError')).toHaveLength(5)
    expect(f.commands.filter((c) => c.operation === 'getParameter').map((c) => c.args[0])).toEqual([
      f.gl.ACTIVE_TEXTURE,
      cube ? f.gl.TEXTURE_BINDING_CUBE_MAP : f.gl.TEXTURE_BINDING_2D
    ])
    for (const name of ['pixelStorei', 'texImage2D', 'texParameteri', 'createTexture'])
      expect(f.commands.some((c) => c.operation === name)).toBe(false)
    expect(f.commands.filter((c) => c.operation === 'generateMipmap')).toHaveLength(1)
    expect(f.hooks.invalidateState).toHaveBeenCalledOnce()
    f.restored()
  })

  it('snapshot errors prevent mutation and invalidate backend state', () => {
    const f = ready()
    f.setError(0x0502)
    expect(() => f.generate()).toThrow(WebGLOperationError)
    expect(f.commands.some((c) => ['bindTexture', 'generateMipmap'].includes(c.operation))).toBe(
      false
    )
    expect(f.hooks.invalidateState).toHaveBeenCalledOnce()
    f.restored()
  })

  it('binding GL error prevents generating mips on the previous texture', () => {
    const f = ready()
    f.injectOnce('bindTexture', { kind: 'error', code: 0x0502 })
    expect(() => f.generate()).toThrow(WebGLOperationError)
    expect(f.commands.some((c) => c.operation === 'generateMipmap')).toBe(false)
    f.restored()
    expect(() => f.generate()).not.toThrow()
  })

  it('generation error retains the resource label, restores state and allows retry', () => {
    const f = ready()
    f.injectOnce('generateMipmap', { kind: 'error', code: 0x0502 })
    expect(() => f.generate()).toThrow(/mipmap-state/)
    f.restored()
    expect(f.hooks.invalidateState).toHaveBeenCalledOnce()
    expect(() => f.generate()).not.toThrow()
  })

  it('failed unit restoration never restores a binding to an unconfirmed unit', () => {
    const f = ready()
    f.injectOnce('activeTexture', { kind: 'error', code: 0x0502 })
    expect(() => f.generate()).toThrow(WebGLOperationError)
    expect(f.commands.filter((c) => c.operation === 'bindTexture').map((c) => c.args[1])).toEqual([
      f.record.handle
    ])
  })

  it('binding restoration GL failure fails the operation even after generation succeeds', () => {
    const f = ready()
    const original = f.api.generateMipmap.getMockImplementation()!
    f.api.generateMipmap.mockImplementationOnce((target) => {
      original(target)
      f.injectOnce('bindTexture', { kind: 'error', code: 0x0502 })
    })
    expect(() => f.generate()).toThrow(WebGLOperationError)
    expect(f.hooks.invalidateState).toHaveBeenCalledOnce()
  })

  it('retains generation and restoration exceptions together', () => {
    const f = ready()
    f.api.generateMipmap.mockImplementationOnce(() => {
      f.injectOnce('bindTexture', { kind: 'throw', cause: new Error('restore failed') })
      throw new Error('generation failed')
    })
    const error = caught(f.generate)
    expect(error).toBeInstanceOf(AggregateError)
    expect(causes(error).map((c) => (c instanceof Error ? c.message : c))).toEqual(
      expect.arrayContaining(['generation failed', 'restore failed'])
    )
  })

  it('throw undefined still fails after restoration', () => {
    const f = ready()
    f.injectOnce('generateMipmap', { kind: 'throw', cause: undefined })
    expect(caught(f.generate)).toBeUndefined()
    f.restored()
  })

  it.each(['getParameter', 'bindTexture', 'generateMipmap', 'activeTexture'] as const)(
    'loss in %s stops GL commands and physical restore cannot revive old records',
    (operation) => {
      const f = ready()
      f.injectOnce(operation, { kind: 'lost' })
      expect(() => f.generate()).toThrow(WebGLContextLostError)
      expect(f.commands.filter((c) => c.operation !== 'isContextLost').at(-1)?.operation).toBe(
        operation
      )
      f.restore()
      f.clearCommands()
      expect(() => f.generate()).toThrow(WebGLContextLostError)
      expect(f.commands).toHaveLength(0)
    }
  )

  it('logical invalidation with a physically ready context prevents generation and restoration', () => {
    const f = ready()
    f.api.bindTexture.mockImplementationOnce(() => f.generation.invalidate())
    expect(() => f.generate()).toThrow(WebGLContextLostError)
    expect(f.commands.some((c) => ['activeTexture', 'generateMipmap'].includes(c.operation))).toBe(
      false
    )
  })

  it.each(['bindTexture', 'generateMipmap'] as const)(
    'disposal inside %s aborts and restores state',
    (operation) => {
      const f = ready()
      f.api[operation].mockImplementationOnce(() => f.p.dispose())
      expect(() => f.generate()).toThrow()
      if (operation === 'bindTexture')
        expect(f.commands.some((c) => c.operation === 'generateMipmap')).toBe(false)
      f.restored()
    }
  )
})
