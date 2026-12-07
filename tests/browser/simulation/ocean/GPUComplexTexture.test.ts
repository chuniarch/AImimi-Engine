import { expect, it, vi } from 'vitest'
import { commands } from 'vitest/browser'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import type { Mat4Tuple } from '@/rendering/core/math/tuples'
import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { Material } from '@/rendering/resources/Material'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { StockhamIFFT2D } from '@/simulation/ocean/gpu/StockhamIFFT2D'
import {
  produceGPUComplexTextures,
  readGPUComplexTexture
} from '@/simulation/ocean/gpu/GPUComplexTexture'
import { computeReferenceIDFT2D } from '../../../helpers/simulation/ocean/computeReferenceIDFT2D'

const identity: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
function fixture(N: number) {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'gpu-complex/test')
  const gl = canvas.getContext('webgl')!
  const textures = Array.from(
    { length: 4 },
    (_, i) =>
      new RenderTexture({
        label: 'gpu-complex/' + i,
        production: 'manual',
        descriptor: {
          dimension: '2d',
          width: N,
          height: N,
          mipLevelCount: 1,
          storage: { format: 'rgba', type: 'float32' },
          colorSpace: 'data'
        },
        defaultSampler: {
          minFilter: 'nearest',
          magFilter: 'nearest',
          wrapS: 'clamp-to-edge',
          wrapT: 'clamp-to-edge'
        }
      })
  )
  const target = new RenderTarget(
    { colors: textures.map((texture) => ({ kind: '2d', mipLevel: 0, texture })) },
    { label: 'gpu-complex/producer' }
  )
  const geometry = new Geometry({
    attributes: {
      position: new VertexAttribute({
        data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]),
        itemSize: 3
      })
    }
  })
  const shader = new ShaderModule({
    name: 'gpu-complex/producer',
    language: 'glsl-es-100',
    vertexSource: 'attribute vec3 position; void main() { gl_Position = vec4(position, 1.0); }',
    fragmentSource: `#extension GL_EXT_draw_buffers : require
precision highp float;
uniform int uMode;
uniform float uOffset;
void main() {
  vec2 p = floor(gl_FragCoord.xy);
  vec2 v = uMode == 0 ? (p.x == 0.0 && p.y == 0.0 ? vec2(2.0 + uOffset, -3.0) : vec2(0.0))
    : vec2((p.x - p.y) * 0.125 + uOffset, (p.x + 2.0 * p.y) * 0.0625);
  gl_FragData[0] = vec4(v, 0.0, 1.0);
  gl_FragData[1] = vec4(v * 2.0, 0.0, 1.0);
  gl_FragData[2] = vec4(v * 3.0, 0.0, 1.0);
  gl_FragData[3] = vec4(v * 4.0, 0.0, 1.0);
}`
  })
  const material = new Material({
    shaderModule: shader,
    state: { depthTest: false, depthWrite: false, cullMode: 'none', dither: false }
  })
  const iffts = Array.from({ length: 4 }, () => new StockhamIFFT2D({ size: N }))
  function produce(mode = 0, offset = 0, failAfterScope = false) {
    material.setParameter('uMode', { type: 'int', value: mode })
    material.setParameter('uOffset', { type: 'float', value: offset })
    return produceGPUComplexTextures(backend, textures, () => {
      backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
        backend.draw({
          item: { geometry, material, worldMatrix: identity, castShadow: false },
          view: {
            viewMatrix: identity,
            projectionMatrix: identity,
            cameraWorldPosition: [0, 0, 0]
          },
          errorLabel: 'gpu-complex/producer'
        })
      })
      if (failAfterScope) throw Error('producer failed after writing all attachments')
    })
  }
  function read(texture: RenderTexture) {
    const target = new RenderTarget(
      { colors: [{ kind: '2d', mipLevel: 0, texture }] },
      { label: 'gpu-complex/read' }
    )
    try {
      const result = new Float32Array(N * N * 4)
      backend.withRenderSurface({ surface: { kind: 'render-target', target } }, () => {
        gl.readPixels(0, 0, N, N, gl.RGBA, gl.FLOAT, result)
        expect(gl.getError()).toBe(gl.NO_ERROR)
      })
      return result
    } finally {
      target.dispose()
    }
  }
  function dispose() {
    for (const owner of iffts) owner.dispose()
    target.dispose()
    material.dispose()
    geometry.dispose()
    shader.dispose()
    for (const texture of textures) texture.dispose()
    backend.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.remove()
  }
  return { N, canvas, backend, gl, textures, iffts, produce, read, dispose }
}

it.each([
  [4, 0],
  [4, 1],
  [16, 1],
  [512, 0]
])(
  'GPU-B01 N=%i mode=%i four MRT outputs go directly into four IFFTs',
  async (N, mode) => {
    const f = fixture(N!),
      draw = vi.spyOn(f.backend, 'draw')
    try {
      const receipts = f.produce(mode)
      for (let signal = 0; signal < 4; signal++)
        f.iffts[signal]!.execute(f.backend, receipts[signal]!)
      expect(draw).toHaveBeenCalledTimes(1 + 4 * 2 * Math.log2(f.N))
      // Read only after all four transforms: catches output aliasing and accidental CPU round trips.
      const outputs = f.iffts.map((ifft) => ifft.getResult(f.backend))
      expect(new Set(outputs).size).toBe(4)
      let maxError = 0
      // Keep the complete readback check, but only construct a Vitest assertion on a mismatch.
      for (let signal = 0; signal < 4; signal++) {
        const factor = signal + 1
        const real = new Float64Array(f.N * f.N),
          imag = new Float64Array(f.N * f.N)
        if (mode === 0) {
          real[0] = 2 * factor
          imag[0] = -3 * factor
        } else
          for (let z = 0; z < f.N; z++)
            for (let x = 0; x < f.N; x++) {
              real[z * f.N + x] = (factor * (x - z)) / 8
              imag[z * f.N + x] = (factor * (x + 2 * z)) / 16
            }
        const expected = mode === 0 ? null : computeReferenceIDFT2D({ N: f.N, real, imag })
        const actual = f.read(outputs[signal]!)
        for (let i = 0; i < f.N * f.N; i++) {
          for (const channel of [0, 1] as const) {
            const want = expected
              ? channel === 0
                ? expected.real[i]!
                : expected.imag[i]!
              : (channel === 0 ? 2 : -3) * factor
            const value = actual[4 * i + channel]!
            const error = Math.abs(value - want)
            maxError = Math.max(maxError, error)
            const tolerance = 1e-4 + 1e-5 * Math.abs(want)
            if (!Number.isFinite(value) || !(error <= tolerance)) {
              expect.fail(
                `signal ${signal}, pixel ${i}, channel ${channel}: expected ${want} ± ${tolerance}, got ${value}`
              )
            }
          }
          const blue = actual[4 * i + 2]
          const alpha = actual[4 * i + 3]
          if (!Object.is(blue, 0) || alpha !== 1) {
            expect.fail(`signal ${signal}, pixel ${i}: expected BA (0, 1), got (${blue}, ${alpha})`)
          }
        }
      }
      const debug = f.gl.getExtension('WEBGL_debug_renderer_info')
      await commands.writeFile(
        `.evidence/gpu-input/N${N}-mode${mode}.json`,
        JSON.stringify(
          {
            N,
            mode,
            signals: 4,
            maxError,
            draws: draw.mock.calls.length,
            userAgent: navigator.userAgent,
            renderer: debug
              ? f.gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
              : f.gl.getParameter(f.gl.RENDERER)
          },
          null,
          2
        )
      )
    } finally {
      draw.mockRestore()
      f.dispose()
    }
  },
  30000
)

it('GPU-B02 successful and failed rewrites retire old receipts; retry uses newly written pixels', () => {
  const f = fixture(4)
  try {
    const old = f.produce()
    expect(() => f.produce(0, 5, true)).toThrow('producer failed')
    for (const receipt of old) expect(() => readGPUComplexTexture(f.backend, receipt)).toThrow()
    const next = f.produce(0, 7)
    f.iffts[0]!.execute(f.backend, next[0]!)
    const actual = f.read(f.iffts[0]!.getResult(f.backend))
    for (let i = 0; i < 16; i++)
      expect(Array.from(actual.slice(4 * i, 4 * i + 4))).toEqual([9, -3, 0, 1])
    const final = f.produce(0, 8)
    expect(() => f.iffts[0]!.execute(f.backend, next[0]!)).toThrow()
    f.iffts[0]!.execute(f.backend, final[0]!)
    expect(f.read(f.iffts[0]!.getResult(f.backend))[0]).toBe(10)
  } finally {
    f.dispose()
  }
})

function contextEvent(canvas: HTMLCanvasElement, name: string, trigger: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const listener = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      canvas.removeEventListener(name, listener)
      reject(Error('timeout: ' + name))
    }, 5000)
    canvas.addEventListener(name, listener, { once: true })
    trigger()
  })
}
it('GPU-B03 real context restore rejects retained input and output until producer and IFFT rerun', async () => {
  const f = fixture(4)
  try {
    const old = f.produce()
    f.iffts[0]!.execute(f.backend, old[0]!)
    const before = f.read(f.iffts[0]!.getResult(f.backend))
    const loss = f.gl.getExtension('WEBGL_lose_context')!
    expect(loss).toBeTruthy()
    await contextEvent(f.canvas, 'webglcontextlost', () => loss.loseContext())
    expect(() => readGPUComplexTexture(f.backend, old[0]!)).toThrow()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    await contextEvent(f.canvas, 'webglcontextrestored', () => loss.restoreContext())
    expect(f.backend.ready).toBe(true)
    expect(() => f.iffts[0]!.execute(f.backend, old[0]!)).toThrow()
    expect(() => f.iffts[0]!.getResult(f.backend)).toThrow()
    const fresh = f.produce()
    f.iffts[0]!.execute(f.backend, fresh[0]!)
    expect(f.read(f.iffts[0]!.getResult(f.backend))).toEqual(before)
  } finally {
    f.dispose()
  }
}, 15000)
