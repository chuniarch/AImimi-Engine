import { expect, it, vi } from 'vitest'
import { commands } from 'vitest/browser'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { FFTOceanIFFTStage, readFFTOceanIFFTFrame } from '@/simulation/ocean/gpu/FFTOceanIFFTStage'
import {
  spectrumInput,
  referencePackedSpectrum
} from '../../../helpers/simulation/ocean/referencePackedSpectrum'
import {
  computeReferenceIDFT2D,
  type ReferenceComplexGrid
} from '../../../helpers/simulation/ocean/computeReferenceIDFT2D'
function fixture(N: number, sparse = false, size = 256) {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'spectrum/test'),
    gl = canvas.getContext('webgl')!
  const config = { size, fftResolution: N, gravity: 9.81 },
    initial = spectrumInput(N, sparse)
  const owner = new FFTOceanIFFTStage(config, initial)
  function read(texture: RenderTexture) {
    const target = new RenderTarget(
      { colors: [{ kind: '2d', mipLevel: 0, texture }] },
      { label: 'spectrum/read' }
    )
    const pixels = new Float32Array(N * N * 4)
    try {
      backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
        gl.readPixels(0, 0, N, N, gl.RGBA, gl.FLOAT, pixels)
        expect(gl.getError()).toBe(gl.NO_ERROR)
      })
    } finally {
      target.dispose()
    }
    return pixels
  }
  function dispose() {
    owner.dispose()
    backend.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.remove()
  }
  return { N, canvas, backend, gl, config, initial, owner, read, dispose }
}
function compare(actual: Float32Array, expected: ReferenceComplexGrid, alpha = 1) {
  let maxError = 0,
    failures = 0
  for (let i = 0; i < expected.N * expected.N; i++) {
    for (const channel of [0, 1] as const) {
      const want = channel === 0 ? expected.real[i]! : expected.imag[i]!,
        value = actual[4 * i + channel]!,
        error = Math.abs(value - want)
      maxError = Math.max(maxError, error)
      if (!Number.isFinite(value) || error > 1e-4 + 1e-5 * Math.abs(want)) failures++
    }
    if (actual[4 * i + 2] !== 0 || actual[4 * i + 3] !== alpha) failures++
  }
  expect(failures, 'full-image component failures; maximum error=' + maxError).toBe(0)
  return maxError
}
async function evidence(f: ReturnType<typeof fixture>, name: string, result: unknown) {
  const debug = f.gl.getExtension('WEBGL_debug_renderer_info')
  await commands.writeFile(
    '.evidence/four-signal/' + name + '.json',
    JSON.stringify(
      {
        result,
        userAgent: navigator.userAgent,
        renderer: debug
          ? f.gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
          : f.gl.getParameter(f.gl.RENDERER)
      },
      null,
      2
    )
  )
}
function event(canvas: HTMLCanvasElement, name: string, trigger: () => void) {
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      canvas.removeEventListener(name, done)
      reject(Error(name + ' timeout'))
    }, 5000)
    canvas.addEventListener(name, done, { once: true })
    trigger()
  })
}
it.each([
  [4, 0],
  [4, 0.125],
  [8, -2],
  [16, 5]
])(
  'FS-B01 N=%i time=%s keeps four outputs simultaneously matching independent IDFT',
  async (N, time) => {
    const f = fixture(N!),
      draw = vi.spyOn(f.backend, 'draw'),
      readback = vi.spyOn(f.gl, 'readPixels')
    try {
      const frame = f.owner.generateAtTime(f.backend, time!)
      expect(readback).not.toHaveBeenCalled()
      expect(draw).toHaveBeenCalledTimes(1 + 8 * Math.log2(N!))
      const textures = readFFTOceanIFFTFrame(f.backend, frame)
      expect(new Set(textures).size).toBe(4)
      const expected = referencePackedSpectrum(f.config, f.initial, time!).map(
        computeReferenceIDFT2D
      )
      const errors = textures.map((t, i) => compare(f.read(t), expected[i]!))
      await evidence(f, 'full-N' + N + '-t' + time, { errors, draws: draw.mock.calls.length })
    } finally {
      draw.mockRestore()
      readback.mockRestore()
      f.dispose()
    }
  }
)
it('FS-B02 512 full-image four-signal analytic acceptance after all 73 draws', async () => {
  const f = fixture(512, true),
    draw = vi.spyOn(f.backend, 'draw')
  try {
    const frame = f.owner.generateAtTime(f.backend, 0.25),
      textures = readFFTOceanIFFTFrame(f.backend, frame)
    expect(draw).toHaveBeenCalledTimes(73)
    expect(new Set(textures).size).toBe(4)
    const fields = referencePackedSpectrum(f.config, f.initial, 0.25),
      errors: number[] = []
    for (let signal = 0; signal < 4; signal++) {
      const expected = {
        N: 512,
        real: new Float64Array(512 * 512),
        imag: new Float64Array(512 * 512)
      }
      for (let z = 0; z < 512; z++)
        for (let x = 0; x < 512; x++) {
          let real = 0,
            imag = 0
          for (const [kx, kz] of [
            [3, 5],
            [509, 507]
          ]) {
            const index = kz! * 512 + kx!,
              angle = (2 * Math.PI * (kx! * x + kz! * z)) / 512
            const a = fields[signal]!.real[index]!,
              b = fields[signal]!.imag[index]!
            real += a * Math.cos(angle) - b * Math.sin(angle)
            imag += a * Math.sin(angle) + b * Math.cos(angle)
          }
          expected.real[z * 512 + x] = real
          expected.imag[z * 512 + x] = imag
        }
      errors.push(compare(f.read(textures[signal]!), expected))
    }
    await evidence(f, '512-analytic', { errors, draws: draw.mock.calls.length })
  } finally {
    draw.mockRestore()
    f.dispose()
  }
}, 20000)
it('FS-B03 updates complete frames and retries from spectrum after third-signal native failure', async () => {
  const f = fixture(4)
  const native = f.gl.drawArrays.bind(f.gl),
    draw = vi.spyOn(f.gl, 'drawArrays')
  try {
    const old = f.owner.generateAtTime(f.backend, 0),
      identities = readFFTOceanIFFTFrame(f.backend, old)
    const first = identities.map((t) => f.read(t)),
      next = f.owner.generateAtTime(f.backend, 1)
    const expected = referencePackedSpectrum(f.config, f.initial, 1).map(computeReferenceIDFT2D)
    readFFTOceanIFFTFrame(f.backend, next).forEach((t, i) => compare(f.read(t), expected[i]!))
    expect(f.read(identities[0])).not.toEqual(first[0])
    expect(() => readFFTOceanIFFTFrame(f.backend, old)).toThrow()
    let count = 0
    draw.mockImplementation((...args) => {
      if (++count === 10) throw Error('native third-signal failure')
      native(...args)
    })
    expect(() => f.owner.generateAtTime(f.backend, 2)).toThrow('native third-signal failure')
    expect(count).toBe(10)
    expect(() => readFFTOceanIFFTFrame(f.backend, next)).toThrow()
    draw.mockImplementation(native)
    draw.mockClear()
    const retry = f.owner.generateAtTime(f.backend, 2),
      expectedRetry = referencePackedSpectrum(f.config, f.initial, 2).map(computeReferenceIDFT2D)
    expect(draw).toHaveBeenCalledTimes(17)
    expect(readFFTOceanIFFTFrame(f.backend, retry)).toEqual(identities)
    const errors = identities.map((t, i) => compare(f.read(t), expectedRetry[i]!))
    await evidence(f, 'native-failure-retry', { failedDraw: 10, retryDraws: 17, errors })
  } finally {
    draw.mockRestore()
    f.dispose()
  }
})
it('FS-B04 successful rebuild and real context restoration require fresh full frames', async () => {
  const f = fixture(4)
  try {
    const old = f.owner.generateAtTime(f.backend, 1),
      identity = readFFTOceanIFFTFrame(f.backend, old)
    const next = spectrumInput(4)
    next.getH0().real[1] = 0.75
    f.owner.rebuildFromInitialSpectrum(next)
    expect(() => readFFTOceanIFFTFrame(f.backend, old)).toThrow()
    const frame = f.owner.generateAtTime(f.backend, 1),
      expected = referencePackedSpectrum(f.config, next, 1).map(computeReferenceIDFT2D)
    readFFTOceanIFFTFrame(f.backend, frame).forEach((t, i) => compare(f.read(t), expected[i]!))
    const epoch = f.backend.resourceEpoch,
      loss = f.gl.getExtension('WEBGL_lose_context')!
    await event(f.canvas, 'webglcontextlost', () => loss.loseContext())
    expect(() => readFFTOceanIFFTFrame(f.backend, frame)).toThrow()
    expect(() => f.owner.generateAtTime(f.backend, 1)).toThrow()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    await event(f.canvas, 'webglcontextrestored', () => loss.restoreContext())
    expect(f.backend.resourceEpoch).not.toBe(epoch)
    expect(() => readFFTOceanIFFTFrame(f.backend, frame)).toThrow()
    const restored = f.owner.generateAtTime(f.backend, 1)
    expect(readFFTOceanIFFTFrame(f.backend, restored)).toEqual(identity)
    const errors = identity.map((t, i) => compare(f.read(t), expected[i]!))
    await evidence(f, 'real-context-restoration', {
      errors,
      oldFrameRejected: true,
      identitiesPreserved: true
    })
  } finally {
    f.dispose()
  }
}, 15000)
it('FS-B05 preserves outer surface and frees every native resource before backend disposal', async () => {
  const f = fixture(4)
  const creates = [
    vi.spyOn(f.gl, 'createTexture'),
    vi.spyOn(f.gl, 'createFramebuffer'),
    vi.spyOn(f.gl, 'createBuffer'),
    vi.spyOn(f.gl, 'createProgram'),
    vi.spyOn(f.gl, 'createShader')
  ]
  const deletes = [
    vi.spyOn(f.gl, 'deleteTexture'),
    vi.spyOn(f.gl, 'deleteFramebuffer'),
    vi.spyOn(f.gl, 'deleteBuffer'),
    vi.spyOn(f.gl, 'deleteProgram'),
    vi.spyOn(f.gl, 'deleteShader')
  ]
  try {
    f.backend.withRenderSurface({ surface: { kind: 'default-framebuffer' } }, () => {
      f.gl.clearColor(1, 0, 0, 1)
      f.gl.clear(f.gl.COLOR_BUFFER_BIT)
      f.gl.viewport(2, 3, 23, 19)
      const framebuffer = f.gl.getParameter(f.gl.FRAMEBUFFER_BINDING) as unknown
      f.owner.generateAtTime(f.backend, 2)
      expect(f.gl.getParameter(f.gl.FRAMEBUFFER_BINDING)).toBe(framebuffer)
      expect(Array.from(f.gl.getParameter(f.gl.VIEWPORT) as Int32Array)).toEqual([2, 3, 23, 19])
      const sentinel = new Uint8Array(4)
      f.gl.readPixels(10, 10, 1, 1, f.gl.RGBA, f.gl.UNSIGNED_BYTE, sentinel)
      expect(Array.from(sentinel)).toEqual([255, 0, 0, 255])
      expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
    })
    f.owner.dispose()
    const counts: number[] = []
    for (let i = 0; i < creates.length; i++) {
      const created = creates[i]!.mock.results.filter(
        (r) => r.type === 'return' && r.value !== null
      ).map((r) => r.value)
      expect(created.length).toBeGreaterThan(0)
      expect(new Set(deletes[i]!.mock.calls.map((c) => c[0]))).toEqual(new Set(created))
      expect(deletes[i]!.mock.calls).toHaveLength(created.length)
      counts.push(created.length)
    }
    expect(f.backend.ready).toBe(true)
    await evidence(f, 'native-cleanup', {
      textureFramebufferBufferProgramShader: counts,
      sentinel: [255, 0, 0, 255]
    })
  } finally {
    creates.forEach((s) => s.mockRestore())
    deletes.forEach((s) => s.mockRestore())
    f.dispose()
  }
})

// N=16, L=8 includes unaffected, transition and fully attenuated frequencies.
it.each([
  { geometry: 0.25, normal: 0.5 },
  { geometry: 1, normal: 0.5 },
  { geometry: 0.25, normal: 1 },
  { geometry: 0, normal: 0 }
])('routes geometry and complete derivatives independently before IFFT: %j', (gains) => {
  const f = fixture(16, false, 8)
  const draws = vi.spyOn(f.backend, 'draw')
  try {
    const frame = f.owner.generateAtTime(f.backend, 0.25, gains)
    const expected = referencePackedSpectrum(f.config, f.initial, 0.25, gains).map(
      computeReferenceIDFT2D
    )
    readFFTOceanIFFTFrame(f.backend, frame).forEach((texture, i) =>
      compare(f.read(texture), expected[i]!)
    )
    expect(draws).toHaveBeenCalledTimes(33)
    const plain = f.owner.generateAtTime(f.backend, 0.25)
    const baseline = referencePackedSpectrum(f.config, f.initial, 0.25).map(computeReferenceIDFT2D)
    readFFTOceanIFFTFrame(f.backend, plain).forEach((texture, i) =>
      compare(f.read(texture), baseline[i]!)
    )
  } finally {
    draws.mockRestore()
    f.dispose()
  }
})
