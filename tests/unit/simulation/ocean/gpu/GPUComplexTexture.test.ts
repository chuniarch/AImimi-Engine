import { afterEach, expect, it, vi } from 'vitest'
import type { Resource } from '@/rendering/core/Resource'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { StockhamIFFT2D } from '@/simulation/ocean/gpu/StockhamIFFT2D'
import {
  produceGPUComplexTextures,
  readGPUComplexTexture
} from '@/simulation/ocean/gpu/GPUComplexTexture'
import { RecordingBackend } from '../../../rendering/helpers/createRenderFixture'

const owned: Resource[] = []
function own<T extends Resource>(resource: T): T {
  owned.push(resource)
  return resource
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const resource of owned.splice(0).reverse()) resource.dispose()
})
function texture(
  size = 4,
  overrides: Partial<ConstructorParameters<typeof RenderTexture>[0]> = {}
) {
  return own(
    new RenderTexture({
      label: 'gpu-complex/input',
      production: 'manual',
      descriptor: {
        dimension: '2d',
        width: size,
        height: size,
        mipLevelCount: 1,
        storage: { format: 'rgba', type: 'float32' },
        colorSpace: 'data'
      },
      defaultSampler: {
        minFilter: 'nearest',
        magFilter: 'nearest',
        wrapS: 'clamp-to-edge',
        wrapT: 'clamp-to-edge'
      },
      ...overrides
    })
  )
}
const publish = (backend: RecordingBackend, input: RenderTexture) =>
  produceGPUComplexTextures(backend, [input], () => undefined)[0]!

it('GPU01 publishes an immutable borrowed receipt only after the whole batch returns', () => {
  const b = new RecordingBackend(),
    t = texture(),
    old = publish(b, t)
  const next = produceGPUComplexTextures(b, [t], () => {
    expect(() => readGPUComplexTexture(b, old)).toThrow()
  })
  expect(Object.isFrozen(next)).toBe(true)
  expect(Object.isFrozen(next[0])).toBe(true)
  expect(readGPUComplexTexture(b, next[0]!)).toBe(t)
  expect(() => readGPUComplexTexture(b, old)).toThrow()
})
it('GPU02 consumes GPU input without copying a CPU source and keeps producer ownership', () => {
  const b = new RecordingBackend(),
    t = texture(),
    f = own(new StockhamIFFT2D({ size: 4 }))
  const copy = vi.spyOn(DataTexture2D.prototype, 'copySource')
  f.execute(b, publish(b, t))
  expect(b.submissions).toHaveLength(4)
  expect(f.getResult(b).descriptor.width).toBe(4)
  expect(copy).not.toHaveBeenCalled()
  f.dispose()
  expect(t.disposed).toBe(false)
})
it('GPU03 rejects raw textures and forged or cloned receipts before any IFFT draw', () => {
  const b = new RecordingBackend(),
    t = texture(),
    receipt = publish(b, t),
    f = own(new StockhamIFFT2D({ size: 4 }))
  for (const bad of [
    t,
    {},
    null,
    { ...receipt },
    { texture: t, backend: b, epoch: b.resourceEpoch }
  ]) {
    expect(() => f.execute(b, bad as never)).toThrow(TypeError)
  }
  expect(b.submissions).toHaveLength(0)
})
it('GPU04 rejects another backend even if its epoch is the same object', () => {
  const a = new RecordingBackend(),
    b = new RecordingBackend(),
    t = texture(),
    receipt = publish(a, t)
  Object.defineProperty(b, 'resourceEpoch', { value: a.resourceEpoch })
  const f = own(new StockhamIFFT2D({ size: 4 }))
  expect(() => f.execute(b, receipt)).toThrow()
  expect(b.submissions).toHaveLength(0)
})
it('GPU05 requires production again after context restoration', () => {
  const b = new RecordingBackend(),
    t = texture(),
    receipt = publish(b, t),
    f = own(new StockhamIFFT2D({ size: 4 }))
  b.ready = false
  expect(() => f.execute(b, receipt)).toThrow()
  b.ready = true
  expect(() => f.execute(b, receipt)).toThrow()
  f.execute(b, publish(b, t))
  expect(b.submissions).toHaveLength(4)
})
it.each(['throw', 'epoch', 'dispose', 'promise'] as const)(
  'GPU06 failed %s production invalidates the old batch',
  (failure) => {
    const b = new RecordingBackend(),
      t = texture(),
      old = publish(b, t)
    expect(() =>
      produceGPUComplexTextures(b, [t], (() => {
        if (failure === 'throw') throw Error('submission failed')
        if (failure === 'epoch') {
          b.ready = false
          b.ready = true
        }
        if (failure === 'dispose') t.dispose()
        if (failure === 'promise') return Promise.resolve()
      }) as never)
    ).toThrow()
    expect(() => readGPUComplexTexture(b, old)).toThrow()
    if (!t.disposed) expect(readGPUComplexTexture(b, publish(b, t))).toBe(t)
  }
)
it('GPU07 invalidates all four receipts when any one texture is overwritten', () => {
  const b = new RecordingBackend(),
    textures = [texture(), texture(), texture(), texture()]
  const old = produceGPUComplexTextures(b, textures, () => undefined)
  const next = publish(b, textures[2]!)
  for (const receipt of old) expect(() => readGPUComplexTexture(b, receipt)).toThrow()
  expect(readGPUComplexTexture(b, next)).toBe(textures[2])
})
it('GPU08 rejects overlapping reentry before the nested producer writes', () => {
  const b = new RecordingBackend(),
    t = texture(),
    other = texture(),
    nested = vi.fn()
  const result = produceGPUComplexTextures(b, [t], () => {
    expect(() => produceGPUComplexTextures(b, [other, t], nested)).toThrow()
  })
  expect(nested).not.toHaveBeenCalled()
  expect(readGPUComplexTexture(b, result[0]!)).toBe(t)
  expect(readGPUComplexTexture(b, publish(b, other))).toBe(other)
})
it('GPU09 rejects empty/duplicate/dead batches or unavailable backend without calling producer', () => {
  const b = new RecordingBackend(),
    t = texture(),
    dead = texture(),
    submit = vi.fn()
  dead.dispose()
  for (const textures of [[], [t, t], [dead], [{} as RenderTexture]])
    expect(() => produceGPUComplexTextures(b, textures, submit)).toThrow()
  b.ready = false
  expect(() => produceGPUComplexTextures(b, [t], submit)).toThrow()
  expect(submit).not.toHaveBeenCalled()
})
it('GPU10 rejects a disposed member of a published batch', () => {
  const b = new RecordingBackend(),
    t = texture(),
    other = texture()
  const result = produceGPUComplexTextures(b, [t, other], () => undefined)
  other.dispose()
  expect(() => readGPUComplexTexture(b, result[0]!)).toThrow()
})
it('GPU11 rejects mismatched GPU dimensions before allocating IFFT surfaces', () => {
  const b = new RecordingBackend(),
    f = own(new StockhamIFFT2D({ size: 4 }))
  expect(() => f.execute(b, publish(b, texture(8)))).toThrow(RangeError)
  expect(b.scopes).toHaveLength(0)
})
it.each(['colorSpace', 'type', 'mips', 'sampler'] as const)(
  'GPU12 rejects incompatible GPU %s',
  (field) => {
    const b = new RecordingBackend(),
      f = own(new StockhamIFFT2D({ size: 4 }))
    const d = {
      dimension: '2d',
      width: 4,
      height: 4,
      mipLevelCount: field === 'mips' ? 3 : 1,
      storage: { format: 'rgba', type: field === 'type' ? 'uint8' : 'float32' },
      colorSpace: field === 'colorSpace' ? 'linear' : 'data'
    } as const
    const t = texture(4, {
      descriptor: d,
      ...(field === 'sampler'
        ? { defaultSampler: { minFilter: 'linear', magFilter: 'nearest' } }
        : {})
    })
    expect(() => f.execute(b, publish(b, t))).toThrow(RangeError)
    expect(b.scopes).toHaveLength(0)
  }
)
it('GPU13 aborts if input is overwritten during an IFFT stage and never publishes partial output', () => {
  const b = new RecordingBackend(),
    t = texture(),
    receipt = publish(b, t),
    f = own(new StockhamIFFT2D({ size: 4 }))
  const draw = b.draw.bind(b)
  const spy = vi.spyOn(b, 'draw').mockImplementation((s) => {
    draw(s)
    publish(b, t)
  })
  expect(() => f.execute(b, receipt)).toThrow()
  expect(b.submissions).toHaveLength(1)
  expect(() => f.getResult(b)).toThrow()
  spy.mockRestore()
  f.execute(b, publish(b, t))
  expect(f.getResult(b)).toBeDefined()
})
it('GPU14 rejects its own borrowed output as feedback before a new draw', () => {
  const b = new RecordingBackend(),
    t = texture(),
    f = own(new StockhamIFFT2D({ size: 4 }))
  f.execute(b, publish(b, t))
  const alias = publish(b, f.getResult(b)),
    before = b.submissions.length
  expect(() => f.execute(b, alias)).toThrow()
  expect(b.submissions).toHaveLength(before)
  expect(() => f.getResult(b)).toThrow()
})
it('GPU15 snapshots the texture list before callback mutation', () => {
  const b = new RecordingBackend(),
    t = texture(),
    other = texture(),
    list = [t]
  const result = produceGPUComplexTextures(b, list, () => {
    list[0] = other
  })
  expect(readGPUComplexTexture(b, result[0]!)).toBe(t)
})
