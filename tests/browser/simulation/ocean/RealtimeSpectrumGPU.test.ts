import { expect, it, vi } from 'vitest'
import { commands } from 'vitest/browser'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { RealtimeSpectrumGPU } from '@/simulation/ocean/gpu/RealtimeSpectrumGPU'
import { StockhamIFFT2D } from '@/simulation/ocean/gpu/StockhamIFFT2D'
import { readGPUComplexTexture } from '@/simulation/ocean/gpu/GPUComplexTexture'
import {
  spectrumInput,
  referencePackedSpectrum
} from '../../../helpers/simulation/ocean/referencePackedSpectrum'
import {
  computeReferenceIDFT2D,
  type ReferenceComplexGrid
} from '../../../helpers/simulation/ocean/computeReferenceIDFT2D'
import { RealtimeSpectrumGPU as LegacySpectrum } from '@/simulation/ocean/fft/RealtimeSpectrumGPU'
import { FullScreenQuad } from '@/objects/FullScreenQuad'
import { Shader } from '@/shaders/Shader'
import { initCapabilities } from '@/_config/glCapabilities'
import legacyVS from '@/shaders/water/fftOcean/compute/realtimeSpectrum/vertex.vert?raw'
import legacyFS from '@/shaders/water/fftOcean/compute/realtimeSpectrum/fragment.frag?raw'

function fixture(N: number, sparse = false, loopSeconds?: number) {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'spectrum/test'),
    gl = canvas.getContext('webgl')!
  const config = { size: 256, fftResolution: N, gravity: 9.81, loopSeconds },
    initial = spectrumInput(N, sparse)
  const owner = new RealtimeSpectrumGPU(config, initial)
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
function compare(actual: Float32Array, expected: ReferenceComplexGrid, alpha = 0) {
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
    '.evidence/spectrum/' + name + '.json',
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
it.each([
  [4, 0],
  [4, 0.125],
  [8, -2],
  [16, 5],
  [512, 0.25]
])('SP-B01 N=%i time=%s matches all four independent complex fields', async (N, time) => {
  const f = fixture(N!, N === 512),
    draw = vi.spyOn(f.backend, 'draw')
  try {
    const result = f.owner.generateAtTime(f.backend, time!),
      expected = referencePackedSpectrum(f.config, f.initial, time!)
    expect(draw).toHaveBeenCalledTimes(1)
    const errors = result.map((input, i) =>
      compare(f.read(readGPUComplexTexture(f.backend, input)), expected[i]!)
    )
    await evidence(f, `packed-N${N}-t${time}`, { N, time, errors, draws: 1 })
  } finally {
    draw.mockRestore()
    f.dispose()
  }
})
it('repeats every packed field after one configured wave cycle while moving within it', () => {
  const f = fixture(8, false, 64)
  const sample = (time: number) =>
    f.owner
      .generateAtTime(f.backend, time)
      .map((tex) => f.read(readGPUComplexTexture(f.backend, tex)))
  try {
    const first = sample(18)
    expect(sample(19)[0]).not.toEqual(first[0])
    expect(sample(82)).toEqual(first)
  } finally {
    f.dispose()
  }
})
it.each([4, 8])('SP-B02 actual evolution feeds four IFFTs N=%i without CPU staging', async (N) => {
  const f = fixture(N),
    owners = Array.from({ length: 4 }, () => new StockhamIFFT2D({ size: N })),
    draw = vi.spyOn(f.backend, 'draw')
  try {
    const input = f.owner.generateAtTime(f.backend, 1.5),
      expected = referencePackedSpectrum(f.config, f.initial, 1.5).map(computeReferenceIDFT2D)
    for (let i = 0; i < 4; i++) owners[i]!.execute(f.backend, input[i]!)
    expect(draw).toHaveBeenCalledTimes(1 + 4 * 2 * Math.log2(N))
    const errors = owners.map((owner, i) =>
      compare(f.read(owner.getResult(f.backend)), expected[i]!, 1)
    )
    await evidence(f, 'ifft-N' + N, { errors, draws: draw.mock.calls.length })
  } finally {
    draw.mockRestore()
    for (const owner of owners) owner.dispose()
    f.dispose()
  }
})
it('SP-B03 N=512 sparse evolution feeds IFFT and matches analytic two-mode sum', async () => {
  const f = fixture(512, true),
    ifft = new StockhamIFFT2D({ size: 512 })
  try {
    const input = f.owner.generateAtTime(f.backend, 0.25),
      fields = referencePackedSpectrum(f.config, f.initial, 0.25)
    const modes = [
        [3, 5],
        [509, 507]
      ],
      errors: number[] = []
    for (let signal = 0; signal < 4; signal++) {
      ifft.execute(f.backend, input[signal]!)
      const expected = {
        N: 512,
        real: new Float64Array(512 * 512),
        imag: new Float64Array(512 * 512)
      }
      for (let z = 0; z < 512; z++)
        for (let x = 0; x < 512; x++) {
          let real = 0,
            imag = 0
          for (const [kx, kz] of modes) {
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
      errors.push(compare(f.read(ifft.getResult(f.backend)), expected, 1))
    }
    await evidence(f, 'ifft-512-analytic', { errors })
  } finally {
    ifft.dispose()
    f.dispose()
  }
}, 20000)
it('SP-B04 legacy GPU and new backend agree at the same initial data and time', async () => {
  const f = fixture(8),
    canvas = document.createElement('canvas'),
    gl = canvas.getContext('webgl')!
  const urls = [legacyVS, legacyFS].map((code) =>
    URL.createObjectURL(new Blob([code], { type: 'text/plain' }))
  )
  let shader: Shader | undefined,
    quad: FullScreenQuad | undefined,
    legacy: LegacySpectrum | undefined
  const framebuffer = gl.createFramebuffer()!
  try {
    initCapabilities(gl)
    shader = await Shader.createShader(gl, urls[0]!, urls[1]!)
    quad = new FullScreenQuad(gl, 'legacy/test')
    quad.createVBOs(gl)
    legacy = new LegacySpectrum(gl, f.config, f.initial, quad, shader)
    const errors: number[] = []
    for (const time of [0, 0.125, 5]) {
      gl.viewport(0, 0, 8, 8)
      gl.disable(gl.DEPTH_TEST)
      gl.disable(gl.DITHER)
      const old = legacy.generateAtTime(time),
        fresh = f.owner.generateAtTime(f.backend, time)
      for (let i = 0; i < 4; i++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, old[i]!, 0)
        const pixels = new Float32Array(8 * 8 * 4)
        gl.readPixels(0, 0, 8, 8, gl.RGBA, gl.FLOAT, pixels)
        expect(gl.getError()).toBe(gl.NO_ERROR)
        const reference = { N: 8, real: new Float64Array(64), imag: new Float64Array(64) }
        for (let k = 0; k < 64; k++) {
          reference.real[k] = pixels[4 * k]!
          reference.imag[k] = pixels[4 * k + 1]!
        }
        errors.push(compare(f.read(readGPUComplexTexture(f.backend, fresh[i]!)), reference))
      }
    }
    await evidence(f, 'legacy-compare', { errors })
  } finally {
    legacy?.dispose()
    quad?.dispose()
    shader?.dispose()
    gl.deleteFramebuffer(framebuffer)
    for (const url of urls) URL.revokeObjectURL(url)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    f.dispose()
  }
})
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
it('SP-B05 rebuild and real context restoration regenerate sources and invalidate retained results', async () => {
  const f = fixture(4)
  try {
    const old = f.owner.generateAtTime(f.backend, 1),
      identity = readGPUComplexTexture(f.backend, old[0]!)
    const next = spectrumInput(4)
    next.getH0().real[1] = 1
    f.owner.rebuildFromInitialSpectrum(next)
    expect(() => readGPUComplexTexture(f.backend, old[0]!)).toThrow()
    const result = f.owner.generateAtTime(f.backend, 1),
      before = result.map((r) => f.read(readGPUComplexTexture(f.backend, r)))
    const expected = referencePackedSpectrum(f.config, next, 1)
    before.forEach((p, i) => compare(p, expected[i]!))
    const loss = f.gl.getExtension('WEBGL_lose_context')!
    await event(f.canvas, 'webglcontextlost', () => loss.loseContext())
    expect(() => f.owner.generateAtTime(f.backend, 1)).toThrow()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    await event(f.canvas, 'webglcontextrestored', () => loss.restoreContext())
    expect(() => readGPUComplexTexture(f.backend, result[0]!)).toThrow()
    const restored = f.owner.generateAtTime(f.backend, 1)
    expect(readGPUComplexTexture(f.backend, restored[0]!)).toBe(identity)
    restored.forEach((r, i) =>
      expect(f.read(readGPUComplexTexture(f.backend, r))).toEqual(before[i])
    )
  } finally {
    f.dispose()
  }
}, 15000)
it('SP-B06 preserves outer framebuffer/viewport and deletes all native resources on owner disposal', () => {
  const f = fixture(4)
  const spies = [
    vi.spyOn(f.gl, 'createTexture'),
    vi.spyOn(f.gl, 'createFramebuffer'),
    vi.spyOn(f.gl, 'createBuffer'),
    vi.spyOn(f.gl, 'createProgram')
  ]
  const deletes = [
    vi.spyOn(f.gl, 'deleteTexture'),
    vi.spyOn(f.gl, 'deleteFramebuffer'),
    vi.spyOn(f.gl, 'deleteBuffer'),
    vi.spyOn(f.gl, 'deleteProgram')
  ]
  try {
    f.backend.withRenderSurface({ surface: { kind: 'default-framebuffer' } }, () => {
      f.gl.viewport(2, 3, 23, 19)
      const before = f.gl.getParameter(f.gl.FRAMEBUFFER_BINDING) as unknown
      f.owner.generateAtTime(f.backend, 2)
      expect(f.gl.getParameter(f.gl.FRAMEBUFFER_BINDING)).toBe(before)
      expect(Array.from(f.gl.getParameter(f.gl.VIEWPORT) as Int32Array)).toEqual([2, 3, 23, 19])
    })
    f.owner.dispose()
    for (let i = 0; i < spies.length; i++) {
      const created = spies[i]!.mock.results.filter(
        (r) => r.type === 'return' && r.value !== null
      ).map((r) => r.value)
      expect(created.length).toBeGreaterThan(0)
      expect(new Set(deletes[i]!.mock.calls.map((x) => x[0]))).toEqual(new Set(created))
      expect(deletes[i]!.mock.calls.length).toBe(created.length)
    }
  } finally {
    spies.forEach((s) => s.mockRestore())
    deletes.forEach((s) => s.mockRestore())
    f.dispose()
  }
})
