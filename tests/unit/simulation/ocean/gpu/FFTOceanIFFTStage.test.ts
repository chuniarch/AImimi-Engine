import { afterEach, expect, it, vi } from 'vitest'
import type { DrawSubmission } from '@/rendering/backend/RenderBackend'
import type { Resource } from '@/rendering/core/Resource'
import type { TextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import {
  FFTOceanIFFTStage,
  readFFTOceanIFFTFrame,
  type FFTOceanIFFTFrame
} from '@/simulation/ocean/gpu/FFTOceanIFFTStage'
import { spectrumInput } from '../../../../helpers/simulation/ocean/referencePackedSpectrum'
import { RecordingBackend } from '../../../rendering/helpers/createRenderFixture'

const config = { size: 256, fftResolution: 4, gravity: 9.81 }
const owners: Resource[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const owner of owners.splice(0)) owner.dispose()
})
class Backend extends RecordingBackend {
  public duringDraw: () => void = () => {}
  public afterScope: () => void = () => {}
  public readonly inputs: unknown[] = []
  override draw(s: DrawSubmission): void {
    this.inputs.push(s.item.material.getParameter('uInputTexture')?.value)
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
function fixture() {
  const initial = spectrumInput(4),
    b = new Backend(),
    owner = new FFTOceanIFFTStage(config, initial)
  owners.push(owner)
  return { initial, b, owner }
}
it('F01 orders spectrum and four independent IFFTs, freezes receipt and reuses all output identities', () => {
  const { b, owner } = fixture()
  expect(b.submissions).toHaveLength(0)
  const frame = owner.generateAtTime(b, 1.5),
    textures = readFFTOceanIFFTFrame(b, frame)
  expect(Object.isFrozen(frame)).toBe(true)
  expect(Object.isFrozen(textures)).toBe(true)
  expect(frame.timeSeconds).toBe(1.5)
  expect(new Set(textures).size).toBe(4)
  expect(b.submissions.map((s) => s.errorLabel)).toEqual([
    'ocean/spectrum',
    ...[0, 1, 2, 3].flatMap((i) =>
      ['0/horizontal/2', '1/horizontal/4', '2/vertical/2', '3/vertical/4'].map(
        (s) => 'ocean/ifft-stage/pack-' + i + '/' + s
      )
    )
  ])
  const surface = b.scopes[0]!.surface
  if (surface.kind !== 'render-target') throw Error('target')
  for (let i = 0; i < 4; i++)
    expect((b.inputs[1 + i * 4] as TextureSamplingBinding).texture).toBe(
      surface.target.attachments.colors[i]!.texture
    )
  const next = owner.generateAtTime(b, 2)
  expect(readFFTOceanIFFTFrame(b, next)).toEqual(textures)
  expect(() => readFFTOceanIFFTFrame(b, frame)).toThrow()
})
it.each([0, 1, 5, 9, 13, 16])(
  'F02 draw %s failure revokes the entire frame and retry starts at spectrum',
  (index) => {
    const { b, owner } = fixture(),
      old = owner.generateAtTime(b, 0)
    b.submissions.length = 0
    b.duringDraw = () => {
      expect(() => readFFTOceanIFFTFrame(b, old)).toThrow()
      if (b.submissions.length === index + 1) throw Error('native draw failure')
    }
    expect(() => owner.generateAtTime(b, 1)).toThrow('native draw failure')
    expect(b.submissions).toHaveLength(index + 1)
    expect(() => readFFTOceanIFFTFrame(b, old)).toThrow()
    b.duringDraw = () => {}
    b.submissions.length = 0
    expect(readFFTOceanIFFTFrame(b, owner.generateAtTime(b, 1))).toHaveLength(4)
    expect(b.submissions).toHaveLength(17)
    expect(b.submissions[0]!.errorLabel).toBe('ocean/spectrum')
  }
)
it('F03 last scope exit must succeed before publication', () => {
  const { b, owner } = fixture(),
    old = owner.generateAtTime(b, 0)
  b.submissions.length = 0
  b.afterScope = () => {
    if (b.submissions.length === 17) throw Error('scope exit')
  }
  expect(() => owner.generateAtTime(b, 1)).toThrow('scope exit')
  expect(() => readFFTOceanIFFTFrame(b, old)).toThrow()
  b.afterScope = () => {}
  expect(readFFTOceanIFFTFrame(b, owner.generateAtTime(b, 1))).toHaveLength(4)
})
it.each([NaN, Infinity, 1e40])('F04 invalid time %s retires old frame without drawing', (time) => {
  const { b, owner } = fixture(),
    old = owner.generateAtTime(b, 0)
  expect(() => owner.generateAtTime(b, time)).toThrow(RangeError)
  expect(b.submissions).toHaveLength(17)
  expect(() => readFFTOceanIFFTFrame(b, old)).toThrow()
})
it('F05 rejects forged receipts, another backend and stale context generations', () => {
  const { b, owner } = fixture(),
    frame = owner.generateAtTime(b, 0)
  for (const fake of [{}, { ...frame }, null])
    expect(() => readFFTOceanIFFTFrame(b, fake as FFTOceanIFFTFrame)).toThrow(TypeError)
  expect(() => readFFTOceanIFFTFrame(new Backend(), frame)).toThrow()
  b.ready = false
  expect(() => readFFTOceanIFFTFrame(b, frame)).toThrow()
  b.ready = true
  expect(() => readFFTOceanIFFTFrame(b, frame)).toThrow()
  expect(readFFTOceanIFFTFrame(b, owner.generateAtTime(b, 0))).toHaveLength(4)
})
it.each([1, 9, 16])('F06 epoch change inside draw %s prevents publication', (index) => {
  const { b, owner } = fixture()
  b.duringDraw = () => {
    if (b.submissions.length === index + 1) {
      b.ready = false
      b.ready = true
    }
  }
  expect(() => owner.generateAtTime(b, 0)).toThrow()
  b.duringDraw = () => {}
  expect(readFFTOceanIFFTFrame(b, owner.generateAtTime(b, 0))).toHaveLength(4)
})
it.each([false, true])(
  'F07 caught=%s synchronous reentry never changes outer batch state',
  (caught) => {
    const { b, owner, initial } = fixture()
    b.duringDraw = () => {
      if (caught) {
        expect(() => owner.generateAtTime(b, 3)).toThrow()
        expect(() => owner.rebuildFromInitialSpectrum(initial)).toThrow()
      } else owner.generateAtTime(b, 3)
    }
    if (caught) expect(readFFTOceanIFFTFrame(b, owner.generateAtTime(b, 0))).toHaveLength(4)
    else expect(() => owner.generateAtTime(b, 0)).toThrow()
  }
)
it('F08 failed rebuild preserves old frame, valid rebuild snapshots new data and revokes frame', () => {
  const { b, owner } = fixture(),
    old = owner.generateAtTime(b, 0),
    identities = readFFTOceanIFFTFrame(b, old)
  const invalid = spectrumInput(4)
  invalid.getH0Conj().imag[1] = NaN
  for (const input of [spectrumInput(8), invalid]) {
    expect(() => owner.rebuildFromInitialSpectrum(input)).toThrow(RangeError)
    expect(readFFTOceanIFFTFrame(b, old)).toEqual(identities)
  }
  const next = spectrumInput(4)
  next.getH0().real[1] = 0.75
  owner.rebuildFromInitialSpectrum(next)
  next.getH0().real[1] = 99
  expect(b.submissions).toHaveLength(17)
  expect(() => readFFTOceanIFFTFrame(b, old)).toThrow()
  const fresh = owner.generateAtTime(b, 2)
  const source = (
    b.submissions[17]!.item.material.getParameter('uH0')!.value as TextureSamplingBinding
  ).texture as DataTexture2D
  expect(source.copySource().data[4]).toBe(0.75)
  expect(readFFTOceanIFFTFrame(b, fresh)).toEqual(identities)
})
it('F09 rejects reentry from a rebuild input getter and preserves failed rebuild frame', () => {
  const { b, owner } = fixture(),
    old = owner.generateAtTime(b, 0),
    next = spectrumInput(4)
  vi.spyOn(next, 'getH0').mockImplementation(() => {
    owner.generateAtTime(b, 1)
    throw Error('unreachable')
  })
  expect(() => owner.rebuildFromInitialSpectrum(next)).toThrow()
  expect(readFFTOceanIFFTFrame(b, old)).toHaveLength(4)
  expect(b.submissions).toHaveLength(17)
})
it.each([0, 1, 2, 3])('F10 disposed output %s invalidates the entire frame', (index) => {
  const { b, owner } = fixture(),
    frame = owner.generateAtTime(b, 0)
  readFFTOceanIFFTFrame(b, frame)[index]!.dispose()
  expect(() => readFFTOceanIFFTFrame(b, frame)).toThrow()
})
it('F11 owner closes before failing external listeners; retry releases children', () => {
  const { b, owner } = fixture(),
    frame = owner.generateAtTime(b, 0),
    textures = readFFTOceanIFFTFrame(b, frame)
  let fail = true
  owner.onDispose(() => {
    expect(() => readFFTOceanIFFTFrame(b, frame)).toThrow()
    if (fail) throw Error('listener failure')
  })
  try {
    expect(() => owner.dispose()).toThrow()
    expect(() => readFFTOceanIFFTFrame(b, frame)).toThrow()
  } finally {
    fail = false
    owner.dispose()
  }
  expect(owner.cleanupState).toBe('complete')
  textures.forEach((t) => expect(t.cleanupState).toBe('complete'))
})
it('F12 child cleanup failure retains responsibility and leaves backend and initial arrays intact', () => {
  const { b, owner, initial } = fixture(),
    original = initial.getH0().real.slice(),
    frame = owner.generateAtTime(b, 0)
  const children = new Set<Resource>(readFFTOceanIFFTFrame(b, frame))
  for (const s of b.submissions) {
    children.add(s.item.material)
    children.add(s.item.geometry)
    children.add(s.item.material.shaderModule)
  }
  for (const s of b.scopes)
    if (s.surface.kind === 'render-target') {
      children.add(s.surface.target)
      s.surface.target.attachments.colors.forEach((c) => children.add(c.texture))
    }
  let fail = true
  b.submissions[9]!.item.material.onDispose(() => {
    if (fail) throw Error('child failure')
  })
  try {
    expect(() => owner.dispose()).toThrow()
    expect(() => readFFTOceanIFFTFrame(b, frame)).toThrow()
  } finally {
    fail = false
    owner.dispose()
  }
  children.forEach((c) => expect(c.cleanupState).toBe('complete'))
  expect(b.ready).toBe(true)
  expect(initial.getH0().real).toEqual(original)
})
it('F13 disposal during execution prevents publication and finishes after unwinding', () => {
  const { b, owner } = fixture()
  b.duringDraw = () => {
    if (b.submissions.length === 10) expect(() => owner.dispose()).toThrow()
  }
  expect(() => owner.generateAtTime(b, 0)).toThrow()
  owner.dispose()
  expect(owner.cleanupState).toBe('complete')
})
it('F14 captures configuration once and rejects invalid dimensions before drawing', () => {
  const cfg = { ...config },
    initial = spectrumInput(4),
    b = new Backend()
  const owner = new FFTOceanIFFTStage(cfg, initial)
  owners.push(owner)
  cfg.fftResolution = 8
  initial.getH0().real.fill(999)
  expect(readFFTOceanIFFTFrame(b, owner.generateAtTime(b, 0))[0].descriptor.width).toBe(4)
  expect(b.submissions).toHaveLength(17)
  for (const fftResolution of [0, 3, 1024])
    expect(() => new FFTOceanIFFTStage({ ...config, fftResolution }, spectrumInput(4))).toThrow()
})
