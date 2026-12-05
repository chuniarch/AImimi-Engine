import { describe, expect, it } from 'vitest'
import { emeraldGaussianKernel } from '@/scenes/water/fftOcean/appearance/emeraldGaussian'
describe('emerald Gaussian filters in metres', () => {
  it.each([1, 2, 5, 6])(
    'preserves constants and matches the Fourier response for sigma=%s m',
    (sigma) => {
      const spacing = 0.5,
        weights = emeraldGaussianKernel(sigma, spacing)
      expect(weights[0]! + 2 * weights.slice(1).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 13)
      for (const wavelength of [4, 8, 16, 32, 64]) {
        const k = (2 * Math.PI) / wavelength
        const response =
          weights[0]! +
          2 * weights.slice(1).reduce((sum, w, i) => sum + w * Math.cos(k * (i + 1) * spacing), 0)
        expect(Math.abs(response - Math.exp(-0.5 * sigma * sigma * k * k))).toBeLessThan(2e-6)
      }
    }
  )
  it('defines the same physical filter at different grid spacing', () => {
    const response = (spacing: number) =>
      emeraldGaussianKernel(2, spacing).reduce(
        (sum, w, i) => sum + (i === 0 ? 1 : 2) * w * Math.cos(((2 * Math.PI) / 16) * i * spacing),
        0
      )
    expect(Math.abs(response(0.25) - response(0.5))).toBeLessThan(2e-6)
  })
  it.each([0, -1, Infinity, NaN])('rejects an invalid length %s', (v) => {
    expect(() => emeraldGaussianKernel(v, 0.5)).toThrow(RangeError)
    expect(() => emeraldGaussianKernel(1, v)).toThrow(RangeError)
  })
})
