import { expect, it } from 'vitest'
import { StockhamIFFT2D } from '@/simulation/ocean/gpu/StockhamIFFT2D'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
it('[N02] DC 2-3i survives N=4', () => {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'ifft-test')
  const gl = canvas.getContext('webgl')!
  const f = new StockhamIFFT2D({ size: 4 })
  const data = new Float32Array(64)
  data.set([2, -3, 0, 1])
  const input = new DataTexture2D({
    label: 'ifft-input',
    storage: { format: 'rgba', type: 'float32' },
    colorSpace: 'data',
    sampler: { minFilter: 'nearest', magFilter: 'nearest' },
    source: { width: 4, height: 4, data }
  })
  let target: RenderTarget | undefined
  try {
    data.fill(99) // [RF1] caller mutation cannot change the captured source
    f.execute(backend, input)
    target = new RenderTarget(
      { colors: [{ kind: '2d', mipLevel: 0, texture: f.getResult(backend) }] },
      { label: 'ifft-readback' }
    )
    const pixels = new Float32Array(64)
    backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
      gl.readPixels(0, 0, 4, 4, gl.RGBA, gl.FLOAT, pixels)
      expect(gl.getError()).toBe(gl.NO_ERROR)
    })
    for (let i = 0; i < 16; i++)
      expect(Array.from(pixels.slice(4 * i, 4 * i + 4))).toEqual([2, -3, 0, 1])
  } finally {
    target?.dispose()
    f.dispose()
    input.dispose()
    backend.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.remove()
  }
})

import { vi } from 'vitest'
import { commands } from 'vitest/browser'
import { createSeededRandom } from '@/math/createSeededRandom'
import {
  computeReferenceIDFT2D,
  type ReferenceIDFTResult
} from '../../../helpers/simulation/ocean/computeReferenceIDFT2D'

function gpuFixture(N: number, owner?: StockhamIFFT2D) {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'ifft/numerics', { preserveDrawingBuffer: true })
  const gl = canvas.getContext('webgl')!
  if (!gl) throw Error('WebGL1 is required')
  const ifft = owner ?? new StockhamIFFT2D({ size: N })
  const draw = vi.spyOn(backend, 'draw')
  const debug = gl.getExtension('WEBGL_debug_renderer_info')
  const environment = {
    userAgent: navigator.userAgent,
    renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    vendor: gl.getParameter(gl.VENDOR),
    buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
    textureFloat: !!gl.getExtension('OES_texture_float'),
    colorBufferFloat: !!gl.getExtension('WEBGL_color_buffer_float')
  }
  function execute(pixels: Float32Array) {
    const input = new DataTexture2D({
      label: 'ifft/numerics/input',
      storage: { format: 'rgba', type: 'float32' },
      colorSpace: 'data',
      sampler: { minFilter: 'nearest', magFilter: 'nearest' },
      source: { width: N, height: N, data: pixels }
    })
    let target: RenderTarget | undefined
    try {
      draw.mockClear()
      ifft.execute(backend, input)
      const output = ifft.getResult(backend)
      target = new RenderTarget(
        { colors: [{ kind: '2d', mipLevel: 0, texture: output }] },
        { label: 'ifft/numerics/read' }
      )
      const actual = new Float32Array(N * N * 4)
      backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
        expect(gl.checkFramebufferStatus(gl.FRAMEBUFFER)).toBe(gl.FRAMEBUFFER_COMPLETE)
        gl.readPixels(0, 0, N, N, gl.RGBA, gl.FLOAT, actual)
        expect(gl.getError()).toBe(gl.NO_ERROR)
      })
      expect(draw).toHaveBeenCalledTimes(2 * Math.log2(N))
      return { actual, output, draws: draw.mock.calls.length }
    } finally {
      target?.dispose()
      input.dispose()
    }
  }
  return {
    N,
    backend,
    gl,
    ifft,
    canvas,
    environment,
    execute,
    dispose() {
      draw.mockRestore()
      try {
        ifft.dispose()
      } finally {
        backend.dispose()
        gl.getExtension('WEBGL_lose_context')?.loseContext()
        canvas.remove()
      }
    }
  }
}
function referenceInput(N: number, pixels: Float32Array) {
  const real = new Float64Array(N * N),
    imag = new Float64Array(N * N)
  for (let i = 0; i < N * N; i++) {
    real[i] = pixels[4 * i]!
    imag[i] = pixels[4 * i + 1]!
  }
  return { N, real, imag }
}
function spectrum(N: number, id: string, seed = 20261106) {
  const p = new Float32Array(N * N * 4)
  for (let i = 0; i < N * N; i++) p[4 * i + 3] = 1
  const set = (x: number, z: number, a: number, b = 0) => p.set([a, b, 0, 1], 4 * (z * N + x))
  if (id === 'N02') set(0, 0, 2, -3)
  if (id === 'N03') for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) set(x, z, 1)
  if (id === 'N04') set(1, 0, 1)
  if (id === 'N05') set(0, 1, 1)
  if (id === 'N06') {
    set(1, 2, 0.5, -0.25)
    set(N - 1, 1, -0.3, 0.7)
  }
  if (id === 'N07') {
    const random = createSeededRandom(seed)
    for (let i = 0; i < N * N; i++) {
      p[4 * i] = 2 * random() - 1
      p[4 * i + 1] = 2 * random() - 1
    }
  }
  if (id === 'N08') {
    set(0, 0, 0.25)
    set(1, 2, 0.5, 0.25)
    set(N - 1, N - 2, 0.5, -0.25)
  }
  return p
}
async function binaryEvidence(path: string, pixels: Float32Array) {
  const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength)
  let text = ''
  for (let i = 0; i < bytes.length; i += 32768)
    text += String.fromCharCode(...bytes.subarray(i, i + 32768))
  await commands.writeFile(path, btoa(text), 'base64')
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
}
async function compare(
  f: ReturnType<typeof gpuFixture>,
  name: string,
  pixels: Float32Array,
  expected: ReferenceIDFTResult,
  parameters: Record<string, unknown> = {},
  measured?: ReturnType<ReturnType<typeof gpuFixture>['execute']>
) {
  const result = measured ?? f.execute(pixels)
  const { actual } = result
  let maxAbs = 0,
    sumSquare = 0,
    maxRatio = 0,
    bad = 0,
    worstIndex = 0,
    nonfinite = 0,
    badBA = 0
  for (let i = 0; i < f.N * f.N; i++) {
    for (const channel of [0, 1] as const) {
      const value = actual[4 * i + channel]!,
        reference = channel === 0 ? expected.real[i]! : expected.imag[i]!
      if (!Number.isFinite(value)) {
        nonfinite++
        continue
      }
      const error = Math.abs(value - reference),
        ratio = error / (1e-4 + 1e-5 * Math.abs(reference))
      if (error > maxAbs) maxAbs = error
      sumSquare += error * error
      if (ratio > maxRatio) {
        maxRatio = ratio
        worstIndex = 4 * i + channel
      }
      if (ratio > 1) bad++
    }
    if (actual[4 * i + 2] !== 0 || actual[4 * i + 3] !== 1) badBA++
  }
  const index = Math.floor(worstIndex / 4),
    channel = worstIndex % 4
  const metrics = {
    maxAbs,
    rms: Math.sqrt(sumSquare / (2 * f.N * f.N)),
    maxRatio,
    bad,
    nonfinite,
    badBA,
    worst: {
      x: index % f.N,
      z: Math.floor(index / f.N),
      channel,
      actual: actual[worstIndex],
      reference: channel === 0 ? expected.real[index] : expected.imag[index]
    }
  }
  const directory: unknown = import.meta.env.VITE_IFFT_EVIDENCE_DIR
  if (typeof directory === 'string' && directory.startsWith('/')) {
    const metadata = {
      name,
      N: f.N,
      parameters,
      draws: result.draws,
      threshold: { absolute: 1e-4, relative: 1e-5 },
      metrics,
      environment: f.environment
    }
    if (f.N <= 16) {
      await commands.writeFile(
        directory + '/' + name + '.json',
        JSON.stringify({
          ...metadata,
          input: Array.from(pixels),
          actual: Array.from(actual),
          reference: { real: Array.from(expected.real), imag: Array.from(expected.imag) }
        })
      )
    } else {
      const inputSha256 = await binaryEvidence(directory + '/' + name + '-input.f32', pixels)
      const outputSha256 = await binaryEvidence(directory + '/' + name + '-output.f32', actual)
      const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1
      await commands.writeFile(
        directory + '/' + name + '.json',
        JSON.stringify({
          ...metadata,
          inputSha256,
          outputSha256,
          byteLength: actual.byteLength,
          layout: 'RGBA float32; row z=0 first; index z*N+x',
          byteOrder: littleEndian ? 'little-endian' : 'big-endian'
        })
      )
    }
  }
  expect(nonfinite, name + ' finite RG').toBe(0)
  expect(badBA, name + ' exact B=0/A=1').toBe(0)
  expect(bad, name + ' per-component tolerance ' + JSON.stringify(metrics.worst)).toBe(0)
  return result
}
const smallCases: Array<{ id: string; N: number; seed: number }> = []
for (const id of ['N01', 'N02', 'N03', 'N04', 'N05', 'N06', 'N07', 'N08']) {
  for (const N of ['N04', 'N05', 'N06', 'N08'].includes(id) ? [4, 8, 16] : [2, 4, 8, 16]) {
    for (const seed of id === 'N07' ? [0, 20261106, 4294967295] : [20261106])
      smallCases.push({ id, N, seed })
  }
}
it.each(smallCases)('[$id] full-grid N=$N seed=$seed', async ({ id, N, seed }) => {
  const f = gpuFixture(N)
  try {
    const input = spectrum(N, id, seed),
      reference = computeReferenceIDFT2D(referenceInput(N, input))
    const { actual } = await compare(f, id + '-N' + N + '-seed' + seed, input, reference, { seed })
    if (id === 'N08')
      for (let i = 0; i < N * N; i++) expect(Math.abs(actual[4 * i + 1]!)).toBeLessThanOrEqual(1e-4)
  } finally {
    f.dispose()
  }
})
it.each([4, 8])('[N09] unused BA does not alter RG N=%i', async (N) => {
  const f = gpuFixture(N)
  try {
    const input = spectrum(N, 'N07'),
      reference = computeReferenceIDFT2D(referenceInput(N, input))
    const a = await compare(f, 'N09-N' + N + '-a', input, reference)
    for (let i = 0; i < N * N; i++) {
      input[4 * i + 2] = 23
      input[4 * i + 3] = -7
    }
    const b = await compare(f, 'N09-N' + N + '-b', input, reference)
    expect(b.actual).toEqual(a.actual)
  } finally {
    f.dispose()
  }
})
it.each([4, 8])('[N10] A-B-A retains identity and reproduces A N=%i', async (N) => {
  const f = gpuFixture(N)
  try {
    const a = spectrum(N, 'N02'),
      b = spectrum(N, 'N07')
    const first = await compare(
      f,
      'N10-N' + N + '-a1',
      a,
      computeReferenceIDFT2D(referenceInput(N, a))
    )
    const middle = await compare(
      f,
      'N10-N' + N + '-b',
      b,
      computeReferenceIDFT2D(referenceInput(N, b)),
      { seed: 20261106 }
    )
    const last = await compare(
      f,
      'N10-N' + N + '-a2',
      a,
      computeReferenceIDFT2D(referenceInput(N, a))
    )
    expect(first.output).toBe(middle.output)
    expect(last.output).toBe(first.output)
    expect(last.actual).toEqual(first.actual)
  } finally {
    f.dispose()
  }
})
it('[RF4] oracle uses quantized upload values', async () => {
  const f = gpuFixture(4)
  try {
    const pixels = spectrum(4, 'N01')
    pixels[0] = 0.1
    pixels[1] = -0.3
    const input = referenceInput(4, pixels)
    expect(input.real[0]).toBe(pixels[0])
    expect(input.real[0]).not.toBe(0.1)
    expect(input.imag[0]).toBe(pixels[1])
    expect(input.imag[0]).not.toBe(-0.3)
    await compare(f, 'RF4-N4', pixels, computeReferenceIDFT2D(input))
  } finally {
    f.dispose()
  }
})
it.each([
  { kx: 0, kz: 0, a: 2, b: -3 },
  { kx: 3, kz: 5, a: 0.5, b: -0.25 },
  { kx: 257, kz: 1, a: 0.5, b: -0.25 }
])(
  '[N11] N=512 analytic k=($kx,$kz)',
  async (parameters) => {
    const N = 512,
      f = gpuFixture(N),
      { kx, kz, a, b } = parameters
    try {
      const input = spectrum(N, 'N01')
      input.set([a, b, 0, 1], 4 * (kz * N + kx))
      const real = new Float64Array(N * N),
        imag = new Float64Array(N * N)
      for (let z = 0; z < N; z++)
        for (let x = 0; x < N; x++) {
          const theta = (2 * Math.PI * (kx * x + kz * z)) / N
          real[z * N + x] = a * Math.cos(theta) - b * Math.sin(theta)
          imag[z * N + x] = a * Math.sin(theta) + b * Math.cos(theta)
        }
      await compare(f, 'N11-N512-k' + kx + '-' + kz, input, { N, real, imag }, parameters)
    } finally {
      f.dispose()
    }
  },
  30000
)

import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { RenderTargetUnavailableError } from '@/rendering/core/errors'
async function lifecycleEvidence(name: string, data: Record<string, unknown>) {
  const directory: unknown = import.meta.env.VITE_IFFT_EVIDENCE_DIR
  if (typeof directory === 'string' && directory.startsWith('/'))
    await commands.writeFile(directory + '/' + name + '.json', JSON.stringify(data))
}
it('[G02] nested IFFT restores outer framebuffer and viewport without touching sentinels', async () => {
  const f = gpuFixture(4)
  const texture = new RenderTexture({
    label: 'outer',
    production: 'manual',
    descriptor: {
      dimension: '2d',
      width: 41,
      height: 37,
      mipLevelCount: 1,
      storage: { format: 'rgba', type: 'uint8' },
      colorSpace: 'data'
    },
    defaultSampler: { minFilter: 'nearest', magFilter: 'nearest' }
  })
  const target = new RenderTarget(
    { colors: [{ kind: '2d', mipLevel: 0, texture }] },
    { label: 'outer' }
  )
  const pixels = spectrum(4, 'N07')
  let measured: ReturnType<typeof f.execute> | undefined
  const sentinels: number[][] = []
  try {
    f.backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
      const gl = f.gl
      gl.disable(gl.SCISSOR_TEST)
      gl.colorMask(true, true, true, true)
      gl.clearColor(1, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.viewport(3, 4, 11, 13)
      const framebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING)
      measured = f.execute(pixels)
      expect(gl.getParameter(gl.FRAMEBUFFER_BINDING)).toBe(framebuffer)
      expect(Array.from(gl.getParameter(gl.VIEWPORT) as Int32Array)).toEqual([3, 4, 11, 13])
      for (const [x, y] of [
        [0, 0],
        [40, 36]
      ]) {
        const p = new Uint8Array(4)
        gl.readPixels(x!, y!, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p)
        sentinels.push(Array.from(p))
        expect(Array.from(p)).toEqual([255, 0, 0, 255])
      }
      expect(gl.getError()).toBe(gl.NO_ERROR)
    })
    expect(measured).toBeDefined()
    await compare(
      f,
      'G02-grid',
      pixels,
      computeReferenceIDFT2D(referenceInput(4, pixels)),
      {},
      measured!
    )
    await lifecycleEvidence('G02-scope', {
      viewport: [3, 4, 11, 13],
      framebufferRestored: true,
      sentinels,
      environment: f.environment
    })
  } finally {
    target.dispose()
    texture.dispose()
    f.dispose()
  }
})
it('[G03] stale scissor color mask and blend cannot clip or corrupt the transform', async () => {
  const f = gpuFixture(4),
    pixels = spectrum(4, 'N07')
  try {
    f.gl.enable(f.gl.SCISSOR_TEST)
    f.gl.scissor(0, 0, 1, 1)
    f.gl.colorMask(false, true, false, false)
    f.gl.enable(f.gl.BLEND)
    f.gl.blendFunc(f.gl.ONE, f.gl.ONE)
    await compare(f, 'G03-grid', pixels, computeReferenceIDFT2D(referenceInput(4, pixels)), {
      incomingScissor: [0, 0, 1, 1],
      incomingMask: [false, true, false, false],
      incomingBlend: 'ONE/ONE'
    })
  } finally {
    f.dispose()
  }
})
function contextEvent(canvas: HTMLCanvasElement, name: string, trigger: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      canvas.removeEventListener(name, listener)
    }
    const listener = () => {
      cleanup()
      resolve()
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(Error('Timed out: ' + name))
    }, 5000)
    canvas.addEventListener(name, listener, { once: true })
    try {
      trigger()
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}
it('[G06] real loss and restoration require complete regeneration under a new epoch', async () => {
  const f = gpuFixture(4),
    pixels = spectrum(4, 'N07'),
    reference = computeReferenceIDFT2D(referenceInput(4, pixels))
  try {
    const before = await compare(f, 'G06-before', pixels, reference),
      epoch = f.backend.resourceEpoch
    const extension = f.gl.getExtension('WEBGL_lose_context')
    if (!extension) throw Error('WEBGL_lose_context is required')
    await contextEvent(f.canvas, 'webglcontextlost', () => extension.loseContext())
    expect(f.backend.ready).toBe(false)
    expect(f.backend.resourceEpoch).toBeNull()
    expect(() => f.ifft.getResult(f.backend)).toThrow(RenderTargetUnavailableError)
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    await contextEvent(f.canvas, 'webglcontextrestored', () => extension.restoreContext())
    expect(f.backend.ready).toBe(true)
    expect(f.backend.resourceEpoch).not.toBe(epoch)
    expect(() => f.ifft.getResult(f.backend)).toThrow(RenderTargetUnavailableError)
    const after = await compare(f, 'G06-after', pixels, reference)
    expect(after.output).toBe(before.output)
    expect(after.actual).toEqual(before.actual)
    await lifecycleEvidence('G06-context', {
      lostRejected: true,
      restoredBeforeExecuteRejected: true,
      epochChanged: true,
      draws: after.draws,
      stableLogicalOutput: true,
      environment: f.environment
    })
  } finally {
    f.dispose()
  }
}, 15000)
it('[G07][G08] one owner switches devices and disposes both GPU representations', async () => {
  const owner = new StockhamIFFT2D({ size: 4 }),
    a = gpuFixture(4, owner),
    b = gpuFixture(4, owner),
    pixels = spectrum(4, 'N07')
  const da = vi.spyOn(a.gl, 'deleteTexture'),
    db = vi.spyOn(b.gl, 'deleteTexture')
  try {
    const reference = computeReferenceIDFT2D(referenceInput(4, pixels))
    const first = await compare(a, 'G07-device-a', pixels, reference),
      second = await compare(b, 'G07-device-b', pixels, reference)
    expect(first.output).toBe(second.output)
    expect(() => owner.getResult(a.backend)).toThrow(RenderTargetUnavailableError)
    expect(owner.getResult(b.backend)).toBe(second.output)
    const beforeA = da.mock.calls.length,
      beforeB = db.mock.calls.length
    owner.dispose()
    expect(da.mock.calls.length - beforeA).toBe(3)
    expect(db.mock.calls.length - beforeB).toBe(3)
    a.dispose()
    b.dispose()
    expect(owner.cleanupState).toBe('complete')
    expect(a.backend.ready).toBe(false)
    expect(b.backend.ready).toBe(false)
    expect(a.canvas.isConnected).toBe(false)
    expect(b.canvas.isConnected).toBe(false)
    await lifecycleEvidence('G07-G08-release', {
      ownerCleanup: owner.cleanupState,
      deviceTextureDeletes: [da.mock.calls.length - beforeA, db.mock.calls.length - beforeB],
      canvasesRemoved: true
    })
  } finally {
    a.dispose()
    b.dispose()
    da.mockRestore()
    db.mockRestore()
  }
})
