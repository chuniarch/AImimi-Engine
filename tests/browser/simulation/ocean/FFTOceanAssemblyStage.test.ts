import { expect, it, vi } from 'vitest'
import { FFTOceanAssemblyStage } from '@/simulation/ocean/gpu/FFTOceanAssemblyStage'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { FFTOceanIFFTStage } from '@/simulation/ocean/gpu/FFTOceanIFFTStage'
import {
  spectrumInput,
  referencePackedSpectrum
} from '../../../helpers/simulation/ocean/referencePackedSpectrum'
import { computeReferenceIDFT2D } from '../../../helpers/simulation/ocean/computeReferenceIDFT2D'
function fixture(N: number, sparse = false, layout?: 'corrected' | 'raw') {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'spectrum/test'),
    gl = canvas.getContext('webgl')!
  const config = { size: 256, fftResolution: N, gravity: 9.81 },
    initial = spectrumInput(N, sparse)
  const assembly = new FFTOceanAssemblyStage(N, layout)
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
    assembly.dispose()
    owner.dispose()
    backend.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.remove()
  }
  return { N, canvas, backend, gl, config, initial, owner, assembly, read, dispose }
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
const runtime = {
  choppiness: [1.5, 0.8] as [number, number],
  foamBias: 1.2,
  foamAdd: 0.4,
  foamDecayRate: 0.3,
  foamPower: 1.5
}
it('assembles all three attachments, accumulates, rolls back failed mip production, and resets only foam', () => {
  const f = fixture(8)
  try {
    const frame = f.owner.generateAtTime(f.backend, 1)
    const packed = referencePackedSpectrum(f.config, f.initial, 1).map(computeReferenceIDFT2D)
    const first = f.assembly.assemble(f.backend, frame, runtime)
    const pixels = f.read(first.displacement),
      gradients = f.read(first.gradient),
      derivatives = f.read(first.derivatives)
    for (let i = 0; i < 64; i++) {
      const a = 1 + runtime.choppiness[0] * packed[3]!.real[i]!,
        b = 1 + runtime.choppiness[1] * packed[3]!.imag[i]!
      const cross = packed[0]!.imag[i]!,
        j = a * b - runtime.choppiness[0] * runtime.choppiness[1] * cross * cross
      const sx = packed[2]!.real[i]! / Math.max(a, 0.3),
        sz = packed[2]!.imag[i]! / Math.max(b, 0.3)
      const foam = Math.min(1, 0.4 * Math.max(0, 1.2 - Math.pow(Math.max(0, Math.min(1, j)), 1.5)))
      const expected = [
        [packed[1]!.real[i]! * 1.5, packed[0]!.real[i]!, packed[1]!.imag[i]! * 0.8, foam],
        [sx, sz, sx * sx + sz * sz, 0],
        [packed[3]!.real[i]!, packed[3]!.imag[i]!, cross, j]
      ]
      ;[pixels, gradients, derivatives].forEach((image, k) =>
        expected[k]!.forEach((v, c) => expect(image[4 * i + c]).toBeCloseTo(v, 4))
      )
    }
    const second = f.assembly.assemble(f.backend, frame, runtime)
    expect(second.displacement).not.toBe(first.displacement)
    const secondPixels = f.read(second.displacement)
    for (let i = 3; i < pixels.length; i += 4)
      expect(secondPixels[i]).toBeCloseTo(Math.min(1, pixels[i]! * (1 + Math.exp(-0.3))), 5)
    const mip = vi.spyOn(f.backend, 'generateMipmaps').mockImplementationOnce(() => {
      throw Error('mip failure')
    })
    try {
      expect(() => f.assembly.assemble(f.backend, frame, runtime)).toThrow('mip failure')
    } finally {
      mip.mockRestore()
    }
    expect(f.assembly.getResult(f.backend)).toBe(second)
    const decay = { ...runtime, foamAdd: 0 }
    const retry = f.assembly.assemble(f.backend, frame, decay)
    expect(retry).toBe(first)
    const retriedPixels = f.read(retry.displacement)
    for (let i = 3; i < pixels.length; i += 4)
      expect(retriedPixels[i]).toBeCloseTo(secondPixels[i]! * Math.exp(-0.3), 5)
    f.assembly.resetFoamHistory(f.backend)
    const reset = f.assembly.getResult(f.backend),
      clean = f.read(reset.displacement)
    clean.forEach((v, i) => expect(v).toBe(i % 4 === 3 ? 0 : retriedPixels[i]))
    expect(f.read(reset.gradient)).toEqual(gradients)
    expect(f.read(reset.derivatives)).toEqual(derivatives)
    expect(f.read(f.assembly.assemble(f.backend, frame, decay).displacement)).toEqual(clean)
    const next = f.owner.generateAtTime(f.backend, 2)
    expect(() => f.assembly.assemble(f.backend, frame, runtime)).toThrow()
    expect(f.read(f.assembly.assemble(f.backend, next, runtime).displacement)).not.toEqual(pixels)
  } finally {
    f.dispose()
  }
})
it('restores from zero history after real device loss and releases owned output textures', async () => {
  const f = fixture(4)
  try {
    const frame = f.owner.generateAtTime(f.backend, 1),
      first = f.assembly.assemble(f.backend, frame, runtime)
    const firstPixels = f.read(first.displacement)
    f.assembly.assemble(f.backend, frame, runtime)
    const loss = f.gl.getExtension('WEBGL_lose_context')!
    await event(f.canvas, 'webglcontextlost', () => loss.loseContext())
    expect(() => f.assembly.getResult(f.backend)).toThrow()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    await event(f.canvas, 'webglcontextrestored', () => loss.restoreContext())
    const restored = f.owner.generateAtTime(f.backend, 1)
    expect(f.read(f.assembly.assemble(f.backend, restored, runtime).displacement)).toEqual(
      firstPixels
    )
    f.assembly.dispose()
    expect(first.displacement.cleanupState).toBe('complete')
    expect(() => f.assembly.getResult(f.backend)).toThrow()
  } finally {
    f.dispose()
  }
}, 15000)
it('does not double-count first-layer foam on retry when a later surface layer fails', () => {
  const f = fixture(4),
    other = new FFTOceanAssemblyStage(4)
  try {
    const input = { frame: f.owner.generateAtTime(f.backend, 1), config: runtime }
    const updates = [f.assembly, other].map((assembly) => ({ assembly, input }))
    const publish = vi.fn()
    const step = () => FFTOceanAssemblyStage.updateSurfaceLayers(f.backend, updates, publish)
    step()
    const previous = updates.map((u) => u.assembly.getResult(f.backend))
    const fault = vi.spyOn(other, 'assemble').mockImplementationOnce(() => {
      throw Error('last layer failed')
    })
    try {
      expect(step).toThrow('last layer failed')
    } finally {
      fault.mockRestore()
    }
    expect(publish).toHaveBeenCalledTimes(1)
    updates.forEach((u, i) => expect(u.assembly.getResult(f.backend)).toBe(previous[i]))
    step()
    expect(f.read(f.assembly.getResult(f.backend).displacement)).toEqual(
      f.read(other.getResult(f.backend).displacement)
    )
  } finally {
    other.dispose()
    f.dispose()
  }
})

it('publishes raw slopes, per-axis moments and the cross moment, and resets only foam', () => {
  const f = fixture(8, false, 'raw')
  try {
    const t = 1
    const frame = f.owner.generateAtTime(f.backend, t)
    const [heightCross, , slopes, diagonal] = referencePackedSpectrum(f.config, f.initial, t).map(
      computeReferenceIDFT2D
    )
    const output = f.assembly.assemble(f.backend, frame, runtime)
    const gradients = f.read(output.gradient)
    const derivatives = f.read(output.derivatives)
    const corrected = new FFTOceanAssemblyStage(f.N)
    try {
      const legacy = corrected.assemble(f.backend, frame, runtime)
      const displacement = f.read(output.displacement)
      expect(displacement).toEqual(f.read(legacy.displacement))

      for (let i = 0; i < f.N * f.N; i++) {
        const sx = slopes!.real[i]!
        const sz = slopes!.imag[i]!
        const expected = [
          sx,
          sz,
          sx * sx,
          sz * sz,
          diagonal!.real[i]!,
          diagonal!.imag[i]!,
          heightCross!.imag[i]!,
          sx * sz
        ]
        const actual = [
          ...gradients.subarray(4 * i, 4 * i + 4),
          ...derivatives.subarray(4 * i, 4 * i + 4)
        ]
        for (let c = 0; c < expected.length; c++) {
          expect(actual[c]).toBeCloseTo(expected[c]!, c === 2 || c === 3 || c === 7 ? 8 : 6)
        }
      }

      f.assembly.resetFoamHistory(f.backend)
      const reset = f.assembly.getResult(f.backend)
      expect(f.read(reset.gradient)).toEqual(gradients)
      expect(f.read(reset.derivatives)).toEqual(derivatives)
      f.read(reset.displacement).forEach((value, i) =>
        expect(value).toBe(i % 4 === 3 ? 0 : displacement[i])
      )
    } finally {
      corrected.dispose()
    }
  } finally {
    f.dispose()
  }
})
