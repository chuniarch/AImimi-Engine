import { afterEach, expect, it, vi } from 'vitest'
import type { Resource } from '@/rendering/core/Resource'
import type { DrawSubmission } from '@/rendering/backend/RenderBackend'
import type { TextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { InitialSpectrum } from '@/simulation/ocean/fft/InitialSpectrum'
import { RealtimeSpectrumGPU } from '@/simulation/ocean/gpu/RealtimeSpectrumGPU'
import {
  readGPUComplexTexture,
  invalidateGPUComplexTextures
} from '@/simulation/ocean/gpu/GPUComplexTexture'
import { RecordingBackend } from '../../../rendering/helpers/createRenderFixture'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { createFakeWebGL1BackendContext } from '../../../rendering/backend/fakes/createFakeWebGL1BackendContext'

const config = { size: 256, fftResolution: 4, gravity: 9.81 }
const owners: Resource[] = []
const own = <T extends Resource>(r: T): T => {
  owners.push(r)
  return r
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const r of owners.splice(0).reverse()) r.dispose()
})
function initial(N = 4, value = 0.125) {
  const result = new InitialSpectrum(
    { size: 256, fftResolution: N },
    {},
    { size: 256, gravity: 9.81 },
    { calculateH0Magnitude: () => 0 },
    () => 0.5
  )
  result.getH0().set(1, 1, value, -0.25)
  result.getH0Conj().set(1, 1, 0.5, 0.75)
  return result
}
class Backend extends RecordingBackend {
  public duringDraw: () => void = () => {}
  public afterScope: () => void = () => {}
  override draw(s: DrawSubmission): void {
    super.draw(s)
    this.duringDraw()
  }
  override withRenderSurface(
    d: Parameters<RecordingBackend['withRenderSurface']>[0],
    cb: () => undefined
  ): void {
    super.withRenderSurface(d, cb)
    this.afterScope()
  }
}
function source(b: Backend, name = 'uH0'): DataTexture2D {
  return (b.submissions.at(-1)!.item.material.getParameter(name)!.value as TextureSamplingBinding)
    .texture as DataTexture2D
}
it('S01 produces four borrowed fields in one draw, reuses output and snapshots CPU input', () => {
  const input = initial(),
    cfg = { ...config },
    owner = own(new RealtimeSpectrumGPU(cfg, input)),
    b = new Backend()
  cfg.size = 1024
  input.getH0().real.fill(99)
  const first = owner.generateAtTime(b, 5),
    textures = first.map((x) => readGPUComplexTexture(b, x))
  expect(b.submissions).toHaveLength(1)
  expect(textures).toHaveLength(4)
  expect(new Set(textures).size).toBe(4)
  expect(source(b).copySource().data[20]).toBe(0.125)
  expect(b.submissions[0]!.item.material.getParameter('uL')!.value).toBe(256)
  expect(b.submissions[0]!.item.material.getParameter('uTime')!.value).toBe(5)
  const second = owner.generateAtTime(b, -2)
  expect(second.map((x) => readGPUComplexTexture(b, x))).toEqual(textures)
  for (const x of first) expect(() => readGPUComplexTexture(b, x)).toThrow()
  expect(b.submissions).toHaveLength(2)
})
it.each([0, 1, 3, 1024, NaN])('S02 rejects resolution %s', (fftResolution) => {
  expect(() => new RealtimeSpectrumGPU({ ...config, fftResolution }, initial())).toThrow(RangeError)
})
it.each([0, -1, Infinity, NaN, 1e40, 1e-50])(
  'S03 rejects invalid physical parameter %s',
  (value) => {
    for (const key of ['size', 'gravity'])
      expect(() => new RealtimeSpectrumGPU({ ...config, [key]: value }, initial())).toThrow(
        RangeError
      )
  }
)
it('S04 rejects wrong buffer size and nonfinite input before resource submission', () => {
  expect(() => new RealtimeSpectrumGPU(config, initial(8))).toThrow(RangeError)
  const i = initial()
  i.getH0Conj().imag[2] = Infinity
  expect(() => new RealtimeSpectrumGPU(config, i)).toThrow(RangeError)
})
it.each([NaN, Infinity, 1e40])(
  'S05 invalid time %s withdraws previous output before a new draw',
  (time) => {
    const owner = own(new RealtimeSpectrumGPU(config, initial())),
      b = new Backend(),
      old = owner.generateAtTime(b, 0)
    expect(() => owner.generateAtTime(b, time)).toThrow(RangeError)
    expect(b.submissions).toHaveLength(1)
    expect(() => readGPUComplexTexture(b, old[0]!)).toThrow()
  }
)
it.each(['draw', 'scope', 'epoch', 'dispose'] as const)(
  'S06 %s failure never returns a published batch and permits retry',
  (mode) => {
    const owner = own(new RealtimeSpectrumGPU(config, initial())),
      b = new Backend(),
      old = owner.generateAtTime(b, 0)
    b.duringDraw = () => {
      if (mode === 'draw') throw Error('draw failed')
      if (mode === 'epoch') {
        b.ready = false
        b.ready = true
      }
      if (mode === 'dispose') {
        expect(() => owner.dispose()).toThrow()
      }
    }
    if (mode === 'scope')
      b.afterScope = () => {
        throw Error('scope exit failed')
      }
    expect(() => owner.generateAtTime(b, 1)).toThrow()
    expect(() => readGPUComplexTexture(b, old[0]!)).toThrow()
    b.duringDraw = () => {}
    b.afterScope = () => {}
    if (mode === 'dispose') {
      owner.dispose()
      expect(owner.cleanupState).toBe('complete')
    } else expect(owner.generateAtTime(b, 1)).toHaveLength(4)
  }
)
it('S07 blocks nested execute/rebuild/invalidation without aborting an outer caught attempt', () => {
  const owner = own(new RealtimeSpectrumGPU(config, initial())),
    b = new Backend()
  b.duringDraw = () => {
    expect(() => owner.generateAtTime(b, 2)).toThrow()
    expect(() => owner.rebuildFromInitialSpectrum(initial())).toThrow()
    const target = b.scopes.at(-1)!.surface
    if (target.kind !== 'render-target') throw Error('target')
    expect(() =>
      invalidateGPUComplexTextures(target.target.attachments.colors.map((x) => x.texture) as never)
    ).toThrow()
  }
  const result = owner.generateAtTime(b, 1)
  expect(readGPUComplexTexture(b, result[0]!)).toBeDefined()
  expect(b.submissions).toHaveLength(1)
})
it('S08 successful rebuild retires both source textures and invalidates output; failed rebuild changes neither', () => {
  const owner = own(new RealtimeSpectrumGPU(config, initial())),
    b = new Backend(),
    old = owner.generateAtTime(b, 0)
  const oldSource = source(b),
    oldConj = source(b, 'uH0Conj'),
    outputs = old.map((x) => readGPUComplexTexture(b, x))
  const invalid = initial()
  invalid.getH0Conj().real[1] = NaN
  expect(() => owner.rebuildFromInitialSpectrum(invalid)).toThrow(RangeError)
  expect(readGPUComplexTexture(b, old[0]!)).toBe(outputs[0])
  const next = initial(4, 2)
  owner.rebuildFromInitialSpectrum(next)
  next.getH0().real.fill(100)
  expect(() => readGPUComplexTexture(b, old[0]!)).toThrow()
  owner.rebuildFromInitialSpectrum(initial(4, 3))
  expect(owner.generateAtTime(b, 1).map((x) => readGPUComplexTexture(b, x))).toEqual(outputs)
  expect(oldSource.cleanupState).toBe('complete')
  expect(oldConj.cleanupState).toBe('complete')
  expect(source(b).copySource().data[20]).toBe(3)
})
it('S09 source retirement failure is retained for retry without publishing a frame', () => {
  const owner = own(new RealtimeSpectrumGPU(config, initial())),
    b = new Backend(),
    old = owner.generateAtTime(b, 0),
    oldSource = source(b)
  let fail = true
  oldSource.onDispose(() => {
    if (fail) throw Error('delete failed')
  })
  owner.rebuildFromInitialSpectrum(initial(4, 2))
  expect(() => owner.generateAtTime(b, 1)).toThrow()
  expect(() => readGPUComplexTexture(b, old[0]!)).toThrow()
  fail = false
  expect(owner.generateAtTime(b, 1)).toHaveLength(4)
  expect(oldSource.cleanupState).toBe('complete')
})
it('S10 context change and switching backend require a new production', () => {
  const owner = own(new RealtimeSpectrumGPU(config, initial())),
    a = new Backend(),
    b = new Backend()
  const old = owner.generateAtTime(a, 0)
  a.ready = false
  expect(() => owner.generateAtTime(a, 1)).toThrow()
  a.ready = true
  expect(() => readGPUComplexTexture(a, old[0]!)).toThrow()
  const fresh = owner.generateAtTime(a, 1),
    other = owner.generateAtTime(b, 1)
  expect(() => readGPUComplexTexture(a, fresh[0]!)).toThrow()
  expect(() => readGPUComplexTexture(a, other[0]!)).toThrow()
  expect(readGPUComplexTexture(b, other[0]!)).toBeDefined()
})
it('S11 owner disposal releases owned resources, is retryable, and leaves backend and initial arrays usable', () => {
  const input = initial(),
    owner = own(new RealtimeSpectrumGPU(config, input)),
    b = new Backend(),
    result = owner.generateAtTime(b, 0)
  const output = result.map((x) => readGPUComplexTexture(b, x)),
    h0 = source(b),
    h0c = source(b, 'uH0Conj')
  const surface = b.scopes[0]!.surface
  if (surface.kind !== 'render-target') throw Error('target')
  const submission = b.submissions[0]!
  const children = [
    surface.target,
    submission.item.material,
    submission.item.geometry,
    submission.item.material.shaderModule,
    h0,
    h0c,
    ...output
  ]
  let fail = true
  output[1]!.onDispose(() => {
    if (fail) throw Error('cleanup failed')
  })
  expect(() => owner.dispose()).toThrow()
  expect(() => readGPUComplexTexture(b, result[0]!)).toThrow()
  fail = false
  owner.dispose()
  for (const child of children) expect(child.cleanupState).toBe('complete')
  expect(b.ready).toBe(true)
  expect(input.getH0().real[5]).toBe(0.125)
})

function protocol(missing?: string) {
  const fake = createFakeWebGL1BackendContext()
  fake.vertex.uniforms.splice(
    0,
    fake.vertex.uniforms.length,
    ...['uH0', 'uH0Conj', 'uN', 'uHalfN', 'uL', 'uGravity', 'uTime'].map((name, i) => ({
      name,
      type: i < 2 ? fake.gl.SAMPLER_2D : fake.gl.FLOAT,
      size: 1,
      location: { id: name }
    }))
  )
  fake.calls.getExtension.mockImplementation((name) => {
    if (name === missing) return null
    if (name === 'WEBGL_draw_buffers') return fake.texture.mrt
    return ['OES_texture_float', 'WEBGL_color_buffer_float'].includes(name) ? {} : null
  })
  const backend = new WebGL1Backend(fake.canvas, 'spectrum/protocol'),
    owner = own(new RealtimeSpectrumGPU(config, initial()))
  function close() {
    owner.dispose()
    backend.dispose()
    for (const [create, remove] of [
      [fake.texture.api.createTexture, fake.texture.api.deleteTexture],
      [fake.calls.createFramebuffer, fake.calls.deleteFramebuffer],
      [fake.vertex.calls.createBuffer, fake.vertex.calls.deleteBuffer],
      [fake.vertex.calls.createProgram, fake.vertex.calls.deleteProgram],
      [fake.vertex.calls.createShader, fake.vertex.calls.deleteShader]
    ] as const) {
      const created = create.mock.results
          .filter((r) => r.type === 'return' && r.value !== null)
          .map((r) => r.value),
        deleted = remove.mock.calls.map((x) => x[0])
      expect(new Set(deleted)).toEqual(new Set(created))
      expect(deleted.length).toBe(created.length)
    }
  }
  return { fake, backend, owner, close }
}

it.each([false, true])(
  'S15 closes output before external disposal listeners even when failure=%s',
  (throwFromListener) => {
    const b = new Backend(),
      owner = own(new RealtimeSpectrumGPU(config, initial())),
      result = owner.generateAtTime(b, 0)
    let fail = throwFromListener,
      readableInside = 0
    owner.onDispose(() => {
      for (const receipt of result) {
        try {
          readGPUComplexTexture(b, receipt)
          readableInside++
        } catch {
          /* expected: owner is closing */
        }
      }
      if (fail) throw Error('external disposal listener failed')
    })
    try {
      if (throwFromListener) expect(() => owner.dispose()).toThrow()
      else owner.dispose()
      expect(owner.disposed).toBe(true)
      expect(readableInside).toBe(0)
      for (const receipt of result) expect(() => readGPUComplexTexture(b, receipt)).toThrow()
    } finally {
      fail = false
      owner.dispose()
    }
    expect(owner.cleanupState).toBe('complete')
  }
)
it('S12 real Backend submits exactly four attachments without optional extensions and frees every handle', () => {
  const f = protocol()
  try {
    expect(f.fake.texture.api.createTexture).not.toHaveBeenCalled()
    const result = f.owner.generateAtTime(f.backend, 1)
    expect(result).toHaveLength(4)
    expect(f.fake.calls.drawArrays).toHaveBeenCalledTimes(1)
    expect(f.fake.texture.drawBuffers.size).toBeGreaterThan(0)
    expect(
      [...f.fake.texture.drawBuffers.values()].some(
        (v) => v.join(',') === '36064,36065,36066,36067'
      )
    ).toBe(true)
    expect(f.fake.texture.api.createTexture).toHaveBeenCalledTimes(6)
  } finally {
    f.close()
  }
})
it.each([
  'WEBGL_draw_buffers',
  'OES_texture_float',
  'WEBGL_color_buffer_float',
  'attachments',
  'draw-buffers'
])('S13 rejects unavailable %s before a native draw', (missing) => {
  const f = protocol(missing)
  try {
    if (missing === 'attachments') f.fake.texture.parameters.set(0x8cdf, 3)
    if (missing === 'draw-buffers') f.fake.texture.parameters.set(0x8824, 3)
    expect(() => f.owner.generateAtTime(f.backend, 0)).toThrow()
    expect(f.fake.calls.drawArrays).not.toHaveBeenCalled()
  } finally {
    f.close()
  }
})
it.each(['texture', 'framebuffer', 'incomplete'])(
  'S14 retries %s allocation failure and frees partial allocations',
  (failure) => {
    const f = protocol()
    try {
      if (failure === 'texture') f.fake.texture.api.createTexture.mockReturnValueOnce(null)
      if (failure === 'framebuffer') f.fake.calls.createFramebuffer.mockReturnValueOnce(null)
      if (failure === 'incomplete')
        f.fake.texture.api.checkFramebufferStatus.mockReturnValueOnce(0x8cd6)
      expect(() => f.owner.generateAtTime(f.backend, 0)).toThrow()
      expect(f.fake.calls.drawArrays).not.toHaveBeenCalled()
      expect(f.owner.generateAtTime(f.backend, 0)).toHaveLength(4)
      expect(f.fake.calls.drawArrays).toHaveBeenCalledTimes(1)
    } finally {
      f.close()
    }
  }
)

it.each([-1, NaN, Infinity, 1e40])('rejects invalid spectral gain %s before drawing', (value) => {
  const owner = own(new RealtimeSpectrumGPU(config, initial())),
    backend = new Backend()
  for (const gains of [
    { geometry: value, normal: 1 },
    { geometry: 1, normal: value }
  ])
    expect(() => owner.generateAtTime(backend, 0, gains)).toThrow(RangeError)
  expect(backend.submissions).toHaveLength(0)
})
