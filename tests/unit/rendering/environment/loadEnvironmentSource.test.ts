import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DataTexture,
  FloatType,
  LinearSRGBColorSpace,
  RedFormat,
  RGBFormat,
  RGBAFormat,
  SRGBColorSpace
} from 'three'
import { loadHDR } from '@/loaders/loadHDR'
import { loadEnvironmentSource } from '@/rendering/environment/loadEnvironmentSource'
import { InvalidTextureSourceError } from '@/rendering/core/errors'

vi.mock('@/loaders/loadHDR', () => ({ loadHDR: vi.fn() }))

const decode = vi.mocked(loadHDR)
const config = {
  basePath: 'environment.exr',
  extension: '.exr',
  inputColorSpace: 'linear-srgb'
} as const

function rgba(data = new Float32Array([4, -0.25, 0.5, 1])): DataTexture {
  const texture = new DataTexture(data, 1, 1, RGBAFormat, FloatType)
  texture.colorSpace = LinearSRGBColorSpace
  return texture
}

beforeEach(() => decode.mockReset())

describe('HDR environment source adaptation', () => {
  it('normalizes an RGB decode to bottom-first RGBA and copies the source', async () => {
    const data = new Float32Array([2, 0.75, 0.125, 4, -0.25, 0.5])
    const decoded = new DataTexture(data, 1, 2, RGBFormat, FloatType)
    decoded.colorSpace = LinearSRGBColorSpace
    decoded.flipY = true
    decode.mockResolvedValueOnce(decoded)
    const dispose = vi.spyOn(decoded, 'dispose')

    const texture = await loadEnvironmentSource(config)
    try {
      data.fill(0)
      expect(texture.descriptor).toMatchObject({
        width: 1,
        height: 2,
        storage: { format: 'rgba', type: 'float32' },
        colorSpace: 'linear',
        mipLevelCount: 1
      })
      expect(Array.from(texture.copySource().data)).toEqual([4, -0.25, 0.5, 1, 2, 0.75, 0.125, 1])
      expect(dispose).toHaveBeenCalledOnce()
    } finally {
      texture.dispose()
    }
  })

  it('scales linear RGB once without scaling alpha or mutating decoded pixels', async () => {
    const data = new Float32Array([8, 4, 2, 0.5])
    const decoded = rgba(data)
    decode.mockResolvedValueOnce(decoded)
    const texture = await loadEnvironmentSource({ ...config, radianceScale: 0.25 })
    try {
      expect(Array.from(texture.copySource().data)).toEqual([2, 1, 0.5, 0.5])
      expect(Array.from(data)).toEqual([8, 4, 2, 0.5])
    } finally {
      texture.dispose()
    }
  })

  it.each([-1, NaN, Infinity])(
    'rejects invalid source gain %s before loading',
    async (radianceScale) => {
      await expect(loadEnvironmentSource({ ...config, radianceScale })).rejects.toThrow(
        'radianceScale'
      )
      expect(decode).not.toHaveBeenCalled()
    }
  )

  it('releases decoder output if a finite gain overflows float32 pixels', async () => {
    const decoded = rgba(new Float32Array([1e30, 1, 1, 1]))
    decode.mockResolvedValueOnce(decoded)
    const dispose = vi.spyOn(decoded, 'dispose')
    await expect(loadEnvironmentSource({ ...config, radianceScale: 1e20 })).rejects.toThrow(
      'scaled pixels must be finite'
    )
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('requires the caller to declare linear sRGB before decode', async () => {
    const invalid = { ...config, inputColorSpace: 'acescg' } as unknown as typeof config
    await expect(loadEnvironmentSource(invalid)).rejects.toThrow(InvalidTextureSourceError)
    expect(decode).not.toHaveBeenCalled()
  })

  it.each([
    ['dimensions', () => new DataTexture(new Float32Array(4), 0, 1, RGBAFormat, FloatType)],
    ['matching decoded dimensions', () => rgba(new Float32Array(3))],
    ['finite', () => rgba(new Float32Array([NaN, 0, 0, 1]))],
    ['finite', () => rgba(new Float32Array([Infinity, 0, 0, 1]))],
    ['RGB or RGBA', () => new DataTexture(new Float32Array(1), 1, 1, RedFormat, FloatType)],
    ['Float32Array', () => new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat, FloatType)]
  ] as const)('rejects invalid %s and releases decoder output', async (message, make) => {
    const decoded = make()
    decoded.colorSpace = LinearSRGBColorSpace
    decode.mockResolvedValueOnce(decoded)
    const dispose = vi.spyOn(decoded, 'dispose')
    await expect(loadEnvironmentSource(config)).rejects.toThrow(message)
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('rejects an encoded decoder color space', async () => {
    const decoded = rgba()
    decoded.colorSpace = SRGBColorSpace
    decode.mockResolvedValueOnce(decoded)
    const dispose = vi.spyOn(decoded, 'dispose')
    await expect(loadEnvironmentSource(config)).rejects.toThrow('linear sRGB FloatType')
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('does not start a decode for an already cancelled request', async () => {
    const reason = new Error('superseded')
    await expect(loadEnvironmentSource(config, AbortSignal.abort(reason))).rejects.toBe(reason)
    expect(decode).not.toHaveBeenCalled()
  })

  it('releases a late decode when the request is cancelled during loading', async () => {
    const decoded = rgba()
    const dispose = vi.spyOn(decoded, 'dispose')
    let finish!: (value: DataTexture) => void
    decode.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    const controller = new AbortController()
    const reason = new Error('superseded while decoding')
    const loading = loadEnvironmentSource(config, controller.signal)

    controller.abort(reason)
    finish(decoded)
    await expect(loading).rejects.toBe(reason)
    expect(dispose).toHaveBeenCalledOnce()
  })
})
