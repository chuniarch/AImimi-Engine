import { expect, it, vi, afterEach } from 'vitest'
import { StockhamIFFT2D } from '@/simulation/ocean/gpu/StockhamIFFT2D'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { RecordingBackend } from '../../../rendering/helpers/createRenderFixture'
import type { DrawSubmission } from '@/rendering/backend/RenderBackend'
const source = (n: number, data = new Float32Array(n * n * 4)) =>
  new DataTexture2D({
    label: 'test/ifft',
    storage: { format: 'rgba', type: 'float32' },
    colorSpace: 'data',
    sampler: { minFilter: 'nearest', magFilter: 'nearest' },
    source: { width: n, height: n, data }
  })
class Recorder extends RecordingBackend {
  override withRenderSurface(
    descriptor: Parameters<RecordingBackend['withRenderSurface']>[0],
    callback: () => undefined
  ): void {
    super.withRenderSurface(descriptor, () => {
      const result = callback()
      expect(result).toBeUndefined()
      return result
    })
  }
  public trace: unknown[][] = []
  override draw(s: DrawSubmission): void {
    this.trace.push(
      ['uDirection', 'uSubtransformSize', 'uTransformSize'].map(
        (k) => s.item.material.getParameter(k)?.value
      )
    )
    super.draw(s)
  }
}
it.each([2, 4, 8, 16, 32, 64, 128, 256, 512])('[U01] accepts %i', (size) => {
  const f = new StockhamIFFT2D({ size })
  expect(f.size).toBe(size)
  f.dispose()
})
it.each([0, 1, -2, 3, 6, 2.5, NaN, Infinity, 1024])('[U01] rejects %s', (size) =>
  expect(() => new StockhamIFFT2D({ size })).toThrow(RangeError)
)
it('[U05] executes the hand-written N=4 schedule and reuses output', () => {
  const f = new StockhamIFFT2D({ size: 4 })
  const b = new Recorder()
  const i = source(4)
  try {
    expect(() => f.getResult(b)).toThrow()
    f.execute(b, i)
    expect(b.trace).toEqual([
      [0, 2, 4],
      [0, 4, 4],
      [1, 2, 4],
      [1, 4, 4]
    ])
    expect(b.events).toEqual(Array.from({ length: 4 }, () => ['enter', 'draw', 'leave']).flat())
    const out = f.getResult(b)
    f.execute(b, i)
    expect(f.getResult(b)).toBe(out)
    expect(out.descriptor.storage).toEqual({ format: 'rgba', type: 'float32' })
  } finally {
    f.dispose()
    i.dispose()
  }
})
it('[U10][L02] rejects nonfinite unused channels before drawing and withdraws output', () => {
  const f = new StockhamIFFT2D({ size: 4 })
  const b = new Recorder()
  const a = source(4)
  const raw = new Float32Array(64)
  raw[2] = NaN
  const bad = source(4, raw)
  try {
    f.execute(b, a)
    expect(() => f.execute(b, bad)).toThrow(RangeError)
    expect(b.trace).toHaveLength(4)
    expect(() => f.getResult(b)).toThrow()
  } finally {
    f.dispose()
    a.dispose()
    bad.dispose()
  }
})

it('[U02] captures option getters once', () => {
  let reads = 0
  const f = new StockhamIFFT2D({
    get size() {
      reads++
      return reads === 1 ? 4 : 3
    }
  })
  expect(reads).toBe(1)
  expect(f.label).toBe('ocean/ifft2d')
  f.dispose()
})
it.each([
  null,
  { arrayOptions: true },
  { size: 4, extra: true },
  { size: 4, label: '' },
  { size: 4, label: '  ' },
  { size: 4, label: 2 }
])('[U02] rejects malformed options %j', (options) => {
  expect(
    () => new StockhamIFFT2D((options && 'arrayOptions' in options ? [] : options) as never)
  ).toThrow(TypeError)
})
it('[U01] rejects string size', () =>
  expect(() => new StockhamIFFT2D({ size: '4' as never })).toThrow(RangeError))
it.each([
  { colorSpace: 'linear' },
  {
    storage: { format: 'rgb', type: 'float32' },
    source: { width: 4, height: 4, data: new Float32Array(48) }
  },
  {
    storage: { format: 'rgba', type: 'uint8' },
    source: { width: 4, height: 4, data: new Uint8Array(64) }
  },
  { source: { width: 2, height: 4, data: new Float32Array(32) } },
  { mipmapPolicy: 'generate' },
  { sampler: { minFilter: 'linear', magFilter: 'nearest' } },
  { sampler: { minFilter: 'nearest', magFilter: 'linear' } },
  { sampler: { minFilter: 'nearest', magFilter: 'nearest', wrapS: 'repeat' } },
  { sampler: { minFilter: 'nearest', magFilter: 'nearest', wrapT: 'repeat' } },
  {
    mipmapPolicy: 'generate',
    sampler: { minFilter: 'nearest-mipmap-nearest', magFilter: 'nearest' }
  }
])('[U03][U04][U10] rejects layout/sampler case %j before scope', (override) => {
  const f = new StockhamIFFT2D({ size: 4 })
  const b = new Recorder()
  const input = new DataTexture2D({
    label: 'bad',
    storage: { format: 'rgba', type: 'float32' },
    colorSpace: 'data',
    sampler: { minFilter: 'nearest', magFilter: 'nearest' },
    source: { width: 4, height: 4, data: new Float32Array(64) },
    ...override
  } as ConstructorParameters<typeof DataTexture2D>[0])
  try {
    expect(() => f.execute(b, input)).toThrow(RangeError)
    expect(b.scopes).toHaveLength(0)
    expect(b.submissions).toHaveLength(0)
  } finally {
    f.dispose()
    input.dispose()
  }
})
it.each([0, 1, 2, 3])('[U03] rejects nonfinite channel %i', (channel) => {
  const f = new StockhamIFFT2D({ size: 4 })
  const b = new Recorder()
  const data = new Float32Array(64)
  data[channel] = Infinity
  const input = source(4, data)
  try {
    expect(() => f.execute(b, input)).toThrow(RangeError)
    expect(b.scopes).toHaveLength(0)
  } finally {
    f.dispose()
    input.dispose()
  }
})
it('[U03] rejects nontexture and disposed input', () => {
  const f = new StockhamIFFT2D({ size: 4 })
  const b = new Recorder()
  const input = source(4)
  input.dispose()
  try {
    expect(() => f.execute(b, {} as never)).toThrow(TypeError)
    expect(() => f.execute(b, input)).toThrow()
    expect(b.scopes).toHaveLength(0)
  } finally {
    f.dispose()
  }
})
it.each([
  [
    2,
    [
      [0, 2, 2],
      [1, 2, 2]
    ]
  ],
  [
    8,
    [
      [0, 2, 8],
      [0, 4, 8],
      [0, 8, 8],
      [1, 2, 8],
      [1, 4, 8],
      [1, 8, 8]
    ]
  ]
] as const)('[U05] hand-written complete schedule N=%i', (size, expected) => {
  const f = new StockhamIFFT2D({ size })
  const b = new Recorder()
  const input = source(size)
  try {
    f.execute(b, input)
    expect(b.trace).toEqual(expected)
  } finally {
    f.dispose()
    input.dispose()
  }
})
it('[U05] N=512 submits 18 stages', () => {
  const f = new StockhamIFFT2D({ size: 512 })
  const b = new Recorder()
  const input = source(512)
  try {
    f.execute(b, input)
    expect(b.trace).toHaveLength(18)
    expect(b.trace[17]).toEqual([1, 512, 512])
  } finally {
    f.dispose()
    input.dispose()
  }
})
it('[U06][U07][U08][U09] snapshots each binding and target with explicit draw state', () => {
  const f = new StockhamIFFT2D({ size: 4 })
  const b = new Recorder()
  const input = source(4)
  const reads: unknown[] = []
  const writes: unknown[] = []
  const targets: unknown[] = []
  const materials: unknown[] = []
  const geometries: unknown[] = []
  const original = b.draw.bind(b)
  vi.spyOn(b, 'draw').mockImplementation((s) => {
    const binding = s.item.material.getParameter('uInputTexture')
    if (binding?.type !== 'texture2D') throw new Error('missing sampling binding')
    if (!('texture' in binding.value)) throw new Error('expected binding wrapper')
    reads.push(binding.value.texture)
    const surface = b.scopes.at(-1)!.surface
    if (surface.kind !== 'render-target') throw new Error('wrong surface')
    targets.push(surface.target)
    writes.push(surface.target.attachments.colors[0]!.texture)
    expect(surface.target.attachments.depth).toBeUndefined()
    expect(surface.target.attachments.colors).toHaveLength(1)
    const texture = surface.target.attachments.colors[0]!.texture
    expect(texture.descriptor).toMatchObject({
      dimension: '2d',
      width: 4,
      height: 4,
      mipLevelCount: 1,
      colorSpace: 'data',
      storage: { format: 'rgba', type: 'float32' }
    })
    expect('production' in texture && texture.production).toBe('manual')
    expect(texture.defaultSampler).toEqual({
      minFilter: 'nearest',
      magFilter: 'nearest',
      wrapS: 'clamp-to-edge',
      wrapT: 'clamp-to-edge'
    })
    expect(s.item.material.state).toMatchObject({
      depthTest: false,
      depthWrite: false,
      cullMode: 'none',
      dither: false
    })
    // GLSL ES 1.00 texture fetch precision follows the sampler, not highp float.
    // Check the submitted shader so drivers using full precision cannot hide this defect.
    const fragment = s.item.material.shaderModule.fragmentSource.replace(
      /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
      ''
    )
    expect(fragment).toMatch(/uniform\s+highp\s+sampler2D\s+uInputTexture\s*;/)
    expect(s.item.worldMatrix).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
    expect(s.view.viewMatrix).toEqual(s.item.worldMatrix)
    expect(s.view.projectionMatrix).toEqual(s.item.worldMatrix)
    expect(s.view.cameraWorldPosition).toEqual([0, 0, 0])
    expect(s.errorLabel).toContain('ocean/ifft2d/')
    expect(s.item.geometry.getAttributeNames()).toEqual(['position'])
    expect(Array.from(s.item.geometry.getAttribute('position')!.copyData())).toEqual([
      -1, -1, 0, 3, -1, 0, -1, 3, 0
    ])
    materials.push(s.item.material)
    geometries.push(s.item.geometry)
    original(s)
  })
  try {
    f.execute(b, input)
    const output = f.getResult(b)
    f.execute(b, input)
    expect(reads[0]).toBe(input)
    for (let i = 0; i < 8; i++) {
      expect(reads[i]).not.toBe(writes[i])
      if (i % 4 !== 0) expect(reads[i]).toBe(writes[i - 1])
    }
    expect(writes[3]).toBe(output)
    expect(writes[7]).toBe(output)
    expect(new Set(writes).size).toBe(3)
    expect(new Set(targets).size).toBe(3)
    expect(new Set(materials).size).toBe(1)
    expect(new Set(geometries).size).toBe(1)
    expect(b.events.filter((e) => e === 'resize')).toHaveLength(0)
  } finally {
    f.dispose()
    expect(input.disposed).toBe(false)
    input.dispose()
  }
})

it('[U09] different input starts the full chain while preserving output', () => {
  const f = new StockhamIFFT2D({ size: 4 })
  const b = new Recorder()
  const a = source(4)
  const next = source(4)
  try {
    f.execute(b, a)
    const out = f.getResult(b)
    const reads: unknown[] = []
    const draw = b.draw.bind(b)
    vi.spyOn(b, 'draw').mockImplementation((submission) => {
      const binding = submission.item.material.getParameter('uInputTexture')
      if (binding?.type !== 'texture2D' || !('texture' in binding.value)) throw Error('binding')
      reads.push(binding.value.texture)
      draw(submission)
    })
    f.execute(b, next)
    expect(reads[0]).toBe(next)
    expect(b.trace).toHaveLength(8)
    expect(f.getResult(b)).toBe(out)
  } finally {
    f.dispose()
    a.dispose()
    next.dispose()
  }
})

afterEach(() => vi.restoreAllMocks())
it('[U02] captures label once and rejects symbol keys', () => {
  let reads = 0
  const f = new StockhamIFFT2D({
    size: 4,
    get label() {
      reads++
      return reads === 1 ? 'captured' : 'changed'
    }
  })
  expect(f.label).toBe('captured')
  expect(reads).toBe(1)
  f.dispose()
  expect(() => new StockhamIFFT2D({ size: 4, [Symbol('unknown')]: true })).toThrow(TypeError)
})
it('[U03][U10] reports the offending descriptor field', () => {
  const f = new StockhamIFFT2D({ size: 4 })
  const b = new Recorder()
  const i = source(2)
  try {
    expect(() => f.execute(b, i)).toThrow(/width/)
    expect(b.scopes).toHaveLength(0)
  } finally {
    f.dispose()
    i.dispose()
  }
})
it('[U04] rejection preserves source pixels and default sampler', () => {
  const data = new Float32Array(64)
  data[0] = 0.1
  const i = new DataTexture2D({
    label: 'linear',
    storage: { format: 'rgba', type: 'float32' },
    colorSpace: 'data',
    source: { width: 4, height: 4, data }
  })
  const snapshot = i.copySource()
  const sampler = { ...i.defaultSampler }
  const f = new StockhamIFFT2D({ size: 4 })
  try {
    expect(() => f.execute(new Recorder(), i)).toThrow(/minFilter|magFilter/)
    expect(i.copySource()).toEqual(snapshot)
    expect(i.defaultSampler).toEqual(sampler)
    expect(data).toEqual(snapshot.data)
  } finally {
    f.dispose()
    i.dispose()
  }
})

import { Resource } from '@/rendering/core/Resource'
import {
  CleanupFailureError,
  RenderTargetUnavailableError,
  ResourceDisposedError
} from '@/rendering/core/errors'
import { Scene } from '@/rendering/scene/Scene'
import type { RenderTarget } from '@/rendering/resources/RenderTarget'

function captureFailure(action: () => void): { thrown: boolean; cause: unknown } {
  try {
    action()
    return { thrown: false, cause: undefined }
  } catch (cause) {
    return { thrown: true, cause }
  }
}
class FaultBackend extends Recorder {
  public epochValue: object | null = {}
  public enter: (index: number) => void = () => {}
  public leave: (index: number) => void = () => {}
  public duringDraw: (index: number) => void = () => {}
  override get resourceEpoch(): object | null {
    return this.epochValue
  }
  override draw(s: DrawSubmission): void {
    super.draw(s)
    this.duringDraw(this.trace.length - 1)
  }
  override withRenderSurface(
    d: Parameters<Recorder['withRenderSurface']>[0],
    cb: () => undefined
  ): void {
    const index = this.scopes.length
    this.enter(index)
    try {
      super.withRenderSurface(d, cb)
    } finally {
      this.leave(index)
    }
  }
  resetTrace(): void {
    this.trace.length = 0
    this.scopes.length = 0
    this.submissions.length = 0
    this.events.length = 0
  }
}
function lifecycleFixture() {
  const f = new StockhamIFFT2D({ size: 4 })
  const b = new FaultBackend()
  const input = source(4)
  return {
    f,
    b,
    input,
    close() {
      f.dispose()
      input.dispose()
    }
  }
}
function children(b: FaultBackend): Resource[] {
  const targets = [
    ...new Set(
      b.scopes.map((s) => {
        if (s.surface.kind !== 'render-target') throw Error('target')
        return s.surface.target
      })
    )
  ]
  const submission = b.submissions[0]!
  return [
    ...targets,
    submission.item.material,
    submission.item.geometry,
    submission.item.material.shaderModule,
    ...targets.map((t) => t.attachments.colors[0]!.texture)
  ]
}
it('[L01] publishes only after final leave', () => {
  const x = lifecycleFixture()
  let checked = 0
  try {
    expect(() => x.f.getResult(x.b)).toThrow(RenderTargetUnavailableError)
    const check = () => {
      checked++
      expect(() => x.f.getResult(x.b)).toThrow(RenderTargetUnavailableError)
    }
    x.b.duringDraw = check
    x.b.leave = check
    x.f.execute(x.b, x.input)
    expect(checked).toBe(8)
    expect(x.f.getResult(x.b)).toBeDefined()
  } finally {
    x.close()
  }
})
it.each(['sampler', 'ready', 'epoch'] as const)(
  '[L02][RF3] failed preflight withdraws prior output: %s',
  (mode) => {
    const x = lifecycleFixture()
    const bad = new DataTexture2D({
      label: 'bad',
      storage: { format: 'rgba', type: 'float32' },
      colorSpace: 'data',
      source: { width: 4, height: 4, data: new Float32Array(64) }
    })
    try {
      const originalEpoch = x.b.epochValue
      x.f.execute(x.b, x.input)
      x.b.resetTrace()
      if (mode === 'ready') x.b.ready = false
      if (mode === 'epoch') x.b.epochValue = null
      expect(() => x.f.execute(x.b, mode === 'sampler' ? bad : x.input)).toThrow()
      expect(x.b.scopes).toHaveLength(0)
      expect(x.b.trace).toHaveLength(0)
      x.b.ready = true
      x.b.epochValue = originalEpoch
      expect(() => x.f.getResult(x.b)).toThrow(RenderTargetUnavailableError)
      x.f.execute(x.b, x.input)
      expect(x.b.trace).toHaveLength(4)
    } finally {
      bad.dispose()
      x.close()
    }
  }
)
it.each([true, false])('[L03] synchronous reentry caught=%s', (caught) => {
  const x = lifecycleFixture()
  try {
    x.b.duringDraw = () => {
      if (caught) expect(() => x.f.execute(x.b, x.input)).toThrow(RenderTargetUnavailableError)
      else x.f.execute(x.b, x.input)
    }
    if (caught) {
      x.f.execute(x.b, x.input)
      expect(x.b.trace).toHaveLength(4)
      expect(x.f.getResult(x.b)).toBeDefined()
    } else {
      expect(() => x.f.execute(x.b, x.input)).toThrow(RenderTargetUnavailableError)
      expect(x.b.trace).toHaveLength(1)
      expect(() => x.f.getResult(x.b)).toThrow()
    }
    x.b.duringDraw = () => {}
    x.b.resetTrace()
    x.f.execute(x.b, x.input)
    expect(x.b.trace).toHaveLength(4)
  } finally {
    x.close()
  }
})
it.each([0, 2, 3])('[L04] retries all stages after draw failure %i', (failAt) => {
  const x = lifecycleFixture()
  const error = new Error('draw')
  try {
    x.b.duringDraw = (i) => {
      if (i === failAt) throw error
    }
    expect(captureFailure(() => x.f.execute(x.b, x.input))).toEqual({ thrown: true, cause: error })
    expect(x.b.trace).toHaveLength(failAt + 1)
    expect(() => x.f.getResult(x.b)).toThrow(RenderTargetUnavailableError)
    x.b.duringDraw = () => {}
    x.b.resetTrace()
    x.f.execute(x.b, x.input)
    expect(x.b.trace).toEqual([
      [0, 2, 4],
      [0, 4, 4],
      [1, 2, 4],
      [1, 4, 4]
    ])
  } finally {
    x.close()
  }
})
it.each(['restore', 'aggregate', 'undefined'] as const)(
  '[L05] preserves scope cause: %s',
  (kind) => {
    const x = lifecycleFixture()
    const operation = new Error('operation')
    const restore = new Error('restore')
    const cause =
      kind === 'aggregate'
        ? new AggregateError([operation, restore])
        : kind === 'restore'
          ? restore
          : undefined
    try {
      x.b.duringDraw = (i) => {
        if (kind === 'aggregate' && i === 3) throw operation
      }
      x.b.leave = (i) => {
        if (i === 3) throw cause
      }
      const failure = captureFailure(() => x.f.execute(x.b, x.input))
      expect(failure.thrown).toBe(true)
      expect(failure.cause).toBe(cause)
      if (cause instanceof AggregateError) expect(cause.errors).toEqual([operation, restore])
      expect(() => x.f.getResult(x.b)).toThrow(RenderTargetUnavailableError)
      x.b.duringDraw = () => {}
      x.b.leave = () => {}
      x.b.resetTrace()
      x.f.execute(x.b, x.input)
      expect(x.b.trace).toHaveLength(4)
    } finally {
      x.close()
    }
  }
)
it.each(['entry', 'draw', 'last-leave'] as const)('[L06] detects epoch change at %s', (where) => {
  const x = lifecycleFixture()
  try {
    if (where === 'entry')
      x.b.enter = (i) => {
        if (i === 0) x.b.epochValue = {}
      }
    if (where === 'draw')
      x.b.duringDraw = (i) => {
        if (i === 0) x.b.epochValue = {}
      }
    if (where === 'last-leave')
      x.b.leave = (i) => {
        if (i === 3) x.b.epochValue = {}
      }
    expect(() => x.f.execute(x.b, x.input)).toThrow(RenderTargetUnavailableError)
    expect(x.b.trace).toHaveLength(where === 'entry' ? 0 : where === 'draw' ? 1 : 4)
    expect(() => x.f.getResult(x.b)).toThrow()
    x.b.enter = () => {}
    x.b.duringDraw = () => {}
    x.b.leave = () => {}
    x.b.resetTrace()
    x.f.execute(x.b, x.input)
    expect(x.b.trace).toHaveLength(4)
  } finally {
    x.close()
  }
})
it('[L07][RF2] foreign getter is read-only even for identical epochs', () => {
  const x = lifecycleFixture()
  const other = new FaultBackend()
  other.epochValue = x.b.epochValue
  try {
    x.f.execute(x.b, x.input)
    const out = x.f.getResult(x.b)
    expect(() => x.f.getResult(other)).toThrow(RenderTargetUnavailableError)
    expect(x.f.getResult(x.b)).toBe(out)
    x.f.execute(other, x.input)
    expect(x.f.getResult(other)).toBe(out)
    expect(() => x.f.getResult(x.b)).toThrow(RenderTargetUnavailableError)
  } finally {
    x.close()
  }
})
it('[L08] input may close after execute but not during it', () => {
  const x = lifecycleFixture()
  const next = source(4)
  try {
    x.f.execute(x.b, x.input)
    x.input.dispose()
    expect(x.f.getResult(x.b)).toBeDefined()
    x.b.resetTrace()
    x.b.duringDraw = () => next.dispose()
    expect(() => x.f.execute(x.b, next)).toThrow(ResourceDisposedError)
    expect(x.b.trace).toHaveLength(1)
    expect(() => x.f.getResult(x.b)).toThrow()
  } finally {
    next.dispose()
    x.close()
  }
})
it('[L09] disposal during execute defers child cleanup until explicit retry', () => {
  const x = lifecycleFixture()
  try {
    x.f.execute(x.b, x.input)
    const owned = children(x.b)
    const deleted: Resource[] = []
    owned.forEach((r) =>
      r.onDispose(() => {
        deleted.push(r)
      })
    )
    x.b.resetTrace()
    x.b.duringDraw = () => {
      expect(() => x.f.dispose()).toThrow(CleanupFailureError)
      expect(deleted).toHaveLength(0)
    }
    expect(() => x.f.execute(x.b, x.input)).toThrow(ResourceDisposedError)
    expect(x.b.trace).toHaveLength(1)
    expect(x.f.cleanupState).toBe('failed')
    expect(() => x.f.getResult(x.b)).toThrow(ResourceDisposedError)
    x.f.dispose()
    expect(x.f.cleanupState).toBe('complete')
    expect(deleted).toEqual(owned)
  } finally {
    x.close()
  }
})
it.each([0, 3, 6])(
  '[L10][L11] retries failed child %i without replaying completed cleanup',
  (fault) => {
    const x = lifecycleFixture()
    const scene = new Scene()
    try {
      scene.retain(x.f)
      x.f.execute(x.b, x.input)
      const owned = children(x.b)
      expect(x.f.sceneReferenceCount).toBe(1)
      expect(x.input.sceneReferenceCount).toBe(0)
      owned.forEach((r) => expect(r.sceneReferenceCount).toBe(0))
      const attempts = owned.map(() => 0)
      const deleted: Resource[] = []
      owned.forEach((r, i) =>
        r.onDispose(() => {
          attempts[i]!++
          if (i === fault && attempts[i] === 1) throw Error('injected cleanup')
          deleted.push(r)
        })
      )
      expect(() => scene.release(x.f)).toThrow(CleanupFailureError)
      expect(x.f.cleanupState).toBe('failed')
      expect(x.f.sceneReferenceCount).toBe(0)
      expect(deleted).toEqual(owned.slice(0, fault))
      expect(owned[fault]!.cleanupState).toBe('failed')
      for (const r of owned.slice(fault + 1)) expect(r.cleanupState).toBe('not-started')
      x.f.dispose()
      expect(deleted).toEqual(owned)
      expect(attempts).toEqual(owned.map((_, i) => (i === fault ? 2 : 1)))
      x.f.dispose()
      expect(deleted).toHaveLength(9)
      expect(x.input.disposed).toBe(false)
    } finally {
      scene.dispose()
      x.close()
    }
  }
)
it('[L13] closed output cannot be silently replaced', () => {
  const x = lifecycleFixture()
  try {
    x.f.execute(x.b, x.input)
    const out = x.f.getResult(x.b)
    out.dispose()
    x.b.resetTrace()
    expect(() => x.f.getResult(x.b)).toThrow(RenderTargetUnavailableError)
    expect(() => x.f.execute(x.b, x.input)).toThrow(ResourceDisposedError)
    expect(x.b.scopes).toHaveLength(0)
  } finally {
    x.close()
  }
})
it('[L14] unused closed owner rejects both entry points and repeated dispose completes', () => {
  const x = lifecycleFixture()
  x.f.dispose()
  x.f.dispose()
  try {
    expect(x.f.cleanupState).toBe('complete')
    expect(() => x.f.execute(x.b, x.input)).toThrow(ResourceDisposedError)
    expect(() => x.f.getResult(x.b)).toThrow(ResourceDisposedError)
  } finally {
    x.close()
  }
})

it.each([false, true])(
  '[L12] resumes partial CPU construction or disposes half-group; retry=%s',
  async (retry) => {
    vi.resetModules()
    const textures: Resource[] = []
    const targets: RenderTarget[] = []
    let attempts = 0
    vi.doMock('@/rendering/resources/RenderTexture', async () => {
      const actual = await vi.importActual<typeof import('@/rendering/resources/RenderTexture')>(
        '@/rendering/resources/RenderTexture'
      )
      return {
        ...actual,
        RenderTexture: class extends actual.RenderTexture {
          constructor(...args: ConstructorParameters<typeof actual.RenderTexture>) {
            super(...args)
            textures.push(this)
          }
        }
      }
    })
    vi.doMock('@/rendering/resources/RenderTarget', async () => {
      const actual = await vi.importActual<typeof import('@/rendering/resources/RenderTarget')>(
        '@/rendering/resources/RenderTarget'
      )
      return {
        ...actual,
        RenderTarget: class extends actual.RenderTarget {
          constructor(...args: ConstructorParameters<typeof actual.RenderTarget>) {
            if (++attempts === 2) throw Error('second target')
            super(...args)
            targets.push(this)
          }
        }
      }
    })
    let f: StockhamIFFT2D | undefined
    let input: DataTexture2D | undefined
    try {
      const { StockhamIFFT2D: FreshOwner } = await import('@/simulation/ocean/gpu/StockhamIFFT2D')
      const { DataTexture2D: FreshInput } = await import('@/rendering/resources/Texture2D')
      expect(() => new FreshOwner({ size: 3 })).toThrow(RangeError)
      expect(textures).toHaveLength(0)
      expect(targets).toHaveLength(0)
      f = new FreshOwner({ size: 4 })
      const b = new FaultBackend()
      input = new FreshInput({
        label: 'partial/input',
        storage: { format: 'rgba', type: 'float32' },
        colorSpace: 'data',
        sampler: { minFilter: 'nearest', magFilter: 'nearest' },
        source: { width: 4, height: 4, data: new Float32Array(64) }
      })
      expect(() => f!.execute(b, input!)).toThrow('second target')
      expect(b.scopes).toHaveLength(0)
      expect(textures).toHaveLength(2)
      expect(targets).toHaveLength(1)
      const firstTexture = textures[0]
      const firstTarget = targets[0]
      expect(() => f!.getResult(b)).toThrow()
      if (retry) {
        b.enter = () => {
          expect(textures).toHaveLength(3)
          expect(targets).toHaveLength(3)
        }
        f.execute(b, input)
        expect(b.trace).toHaveLength(4)
        expect(attempts).toBe(4)
        const first = b.scopes[0]!.surface
        if (first.kind !== 'render-target') throw Error('target required')
        expect(first.target).toBe(firstTarget)
        expect(first.target.attachments.colors[0]!.texture).toBe(firstTexture)
        expect(f.getResult(b)).toBe(textures[2])
      }
      f.dispose()
      expect([...targets, ...textures].every((r) => r.cleanupState === 'complete')).toBe(true)
      expect(input.disposed).toBe(false)
    } finally {
      f?.dispose()
      input?.dispose()
      vi.doUnmock('@/rendering/resources/RenderTexture')
      vi.doUnmock('@/rendering/resources/RenderTarget')
      vi.resetModules()
    }
  }
)

it('[U05] vertical stage reads the horizontal endpoint, not the original input', () => {
  const f = new StockhamIFFT2D({ size: 4 }),
    b = new Recorder(),
    input = source(4)
  const draw = b.draw.bind(b)
  let horizontalEnd: unknown
  vi.spyOn(b, 'draw').mockImplementation((s) => {
    const count = b.trace.length
    const surface = b.scopes.at(-1)!.surface
    if (surface.kind !== 'render-target') throw Error('target required')
    if (count === 1) horizontalEnd = surface.target.attachments.colors[0]!.texture
    if (count === 2) {
      const binding = s.item.material.getParameter('uInputTexture')
      if (binding?.type !== 'texture2D' || !('texture' in binding.value))
        throw Error('binding required')
      expect(binding.value.texture).toBe(horizontalEnd)
      expect(binding.value.texture).not.toBe(input)
    }
    draw(s)
  })
  try {
    f.execute(b, input)
    expect(b.trace).toHaveLength(4)
  } finally {
    f.dispose()
    input.dispose()
  }
})

import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { UnsupportedRenderFeatureError, IncompleteFramebufferError } from '@/rendering/core/errors'
import { createFakeWebGL1BackendContext } from '../../../rendering/backend/fakes/createFakeWebGL1BackendContext'

function protocolFixture(N = 4, missing?: string, maxTextureSize = 4096) {
  const fake = createFakeWebGL1BackendContext()
  Object.assign(fake.gl, { INT: 0x1404 })
  fake.vertex.uniforms.splice(
    0,
    fake.vertex.uniforms.length,
    ...['uInputTexture', 'uTransformSize', 'uSubtransformSize', 'uDirection'].map((name, i) => ({
      name,
      type: i === 0 ? fake.gl.SAMPLER_2D : fake.gl.INT,
      size: 1,
      location: { id: name }
    }))
  )
  fake.calls.getExtension.mockImplementation((name) =>
    ['OES_texture_float', 'WEBGL_color_buffer_float'].includes(name) && name !== missing ? {} : null
  )
  fake.texture.parameters.set(fake.gl.MAX_TEXTURE_SIZE, maxTextureSize)
  const backend = new WebGL1Backend(fake.canvas, 'ifft/protocol'),
    ifft = new StockhamIFFT2D({ size: N }),
    input = source(N)
  function assertReleased() {
    const pairs = [
      [fake.texture.api.createTexture, fake.texture.api.deleteTexture],
      [fake.calls.createFramebuffer, fake.calls.deleteFramebuffer],
      [fake.vertex.calls.createBuffer, fake.vertex.calls.deleteBuffer],
      [fake.vertex.calls.createProgram, fake.vertex.calls.deleteProgram],
      [fake.vertex.calls.createShader, fake.vertex.calls.deleteShader]
    ] as const
    for (const [create, remove] of pairs) {
      const created = create.mock.results
        .filter((r) => r.type === 'return' && r.value !== null)
        .map((r) => r.value)
      const deleted = remove.mock.calls.map((args) => args[0])
      expect(deleted.length).toBe(created.length)
      expect(new Set(deleted).size).toBe(deleted.length)
      expect(new Set(deleted)).toEqual(new Set(created))
    }
  }
  return {
    fake,
    backend,
    ifft,
    input,
    assertReleased,
    close() {
      ifft.dispose()
      input.dispose()
      backend.dispose()
    }
  }
}
it('[G04][M06] nearest single-target succeeds with optional extensions absent', () => {
  const x = protocolFixture()
  try {
    try {
      x.ifft.execute(x.backend, x.input)
    } catch (error) {
      // M06 must be rejected by the active sampler feedback guard before native draw.
      expect(error).toBeInstanceOf(RenderTargetUnavailableError)
      expect((error as Error).message).toContain(
        'uniform uInputTexture cannot sample the current render target'
      )
      expect(x.fake.calls.drawArrays).not.toHaveBeenCalled()
      throw error
    }
    expect(x.fake.calls.drawArrays).toHaveBeenCalledTimes(4)
    expect(x.fake.calls.uniform1i).toHaveBeenCalled()
    expect(x.ifft.getResult(x.backend)).toBeDefined()
    for (const optional of [
      'OES_texture_float_linear',
      'WEBGL_draw_buffers',
      'EXT_shader_texture_lod',
      'OES_standard_derivatives'
    ])
      expect(x.fake.gl.getExtension(optional)).toBeNull()
  } finally {
    x.close()
    x.assertReleased()
  }
})
it.each(['OES_texture_float', 'WEBGL_color_buffer_float'])(
  '[G04] rejects missing required capability %s',
  (extension) => {
    const x = protocolFixture(4, extension)
    try {
      expect(() => x.ifft.execute(x.backend, x.input)).toThrow(UnsupportedRenderFeatureError)
      expect(() => x.ifft.getResult(x.backend)).toThrow(RenderTargetUnavailableError)
      expect(x.fake.calls.drawArrays).not.toHaveBeenCalled()
    } finally {
      x.close()
      x.assertReleased()
    }
  }
)
it.each(['size', 'incomplete'] as const)(
  '[G05] rejects unsupported allocation %s without leaking',
  (failure) => {
    const x = protocolFixture(4, undefined, failure === 'size' ? 2 : 4096)
    if (failure === 'incomplete') x.fake.texture.api.checkFramebufferStatus.mockReturnValue(0x8cd6)
    try {
      if (failure === 'incomplete')
        expect(() => x.ifft.execute(x.backend, x.input)).toThrow(IncompleteFramebufferError)
      else expect(() => x.ifft.execute(x.backend, x.input)).toThrow(/size|limit|MAX_TEXTURE_SIZE/i)
      expect(() => x.ifft.getResult(x.backend)).toThrow(RenderTargetUnavailableError)
      expect(x.fake.calls.drawArrays).not.toHaveBeenCalled()
    } finally {
      x.close()
      x.assertReleased()
    }
  }
)
it.each(['texture', 'framebuffer'] as const)(
  '[RF5] initial output allocation failure retains logical identities: %s',
  (kind) => {
    const x = protocolFixture(),
      seen: RenderTarget[] = []
    const scope = x.backend.withRenderSurface.bind(x.backend)
    let inject = true
    vi.spyOn(x.backend, 'withRenderSurface').mockImplementation((d, cb) => {
      if (d.surface.kind !== 'render-target') throw Error('target required')
      seen.push(d.surface.target)
      if (inject && d.surface.target.label.endsWith('/output')) {
        inject = false
        if (kind === 'texture') x.fake.texture.api.createTexture.mockReturnValueOnce(null)
        else x.fake.calls.createFramebuffer.mockReturnValueOnce(null)
      }
      scope(d, cb)
    })
    try {
      expect(() => x.ifft.execute(x.backend, x.input)).toThrow()
      expect(() => x.ifft.getResult(x.backend)).toThrow(RenderTargetUnavailableError)
      expect(seen).toHaveLength(4)
      const targets = seen.slice(),
        output = targets[3]!.attachments.colors[0]!.texture
      const draws = x.fake.calls.drawArrays.mock.calls.length
      x.ifft.execute(x.backend, x.input)
      expect(x.fake.calls.drawArrays.mock.calls.length - draws).toBe(4)
      expect(seen.slice(4)).toHaveLength(targets.length)
      seen.slice(4).forEach((target, i) => expect(target).toBe(targets[i]))
      expect(x.ifft.getResult(x.backend)).toBe(output)
    } finally {
      x.close()
      x.assertReleased()
    }
  }
)
it.each([4, 8])('[G08] repeated N=%i execution releases each live GPU handle exactly once', (N) => {
  const x = protocolFixture(N)
  try {
    for (let i = 0; i < 3; i++) x.ifft.execute(x.backend, x.input)
    expect(x.fake.calls.drawArrays).toHaveBeenCalledTimes(6 * Math.log2(N))
    expect(x.fake.texture.api.createTexture).toHaveBeenCalledTimes(4)
    expect(x.fake.calls.createFramebuffer).toHaveBeenCalledTimes(3)
    x.ifft.dispose()
    expect(x.input.disposed).toBe(false)
    x.close()
    x.close()
    x.assertReleased()
  } finally {
    x.close()
  }
})
