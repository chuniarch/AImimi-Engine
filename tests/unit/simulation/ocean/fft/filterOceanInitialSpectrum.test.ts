import { describe, expect, it } from 'vitest'
import { ComplexBuffer } from '@/simulation/ocean/fft/ComplexBuffer'
import {
  filterOceanInitialSpectrum,
  geometryFrequencyWeight
} from '@/simulation/ocean/fft/filterOceanInitialSpectrum'

describe('geometryFrequencyWeight', () => {
  it('uses the larger axis frequency and a symmetric smooth taper', () => {
    expect(geometryFrequencyWeight(0, 0, 1)).toBe(1)
    expect(geometryFrequencyWeight(Math.PI / 2, -Math.PI / 2, 1)).toBe(1)
    expect(geometryFrequencyWeight(Math.PI * 0.625, 0, 1)).toBeCloseTo(0.84375, 12)
    expect(geometryFrequencyWeight(Math.PI * 0.75, -0.3, 1)).toBeCloseTo(0.5, 12)
    expect(geometryFrequencyWeight(-Math.PI * 0.75, 0.3, 1)).toBeCloseTo(0.5, 12)
    expect(geometryFrequencyWeight(0, Math.PI * 0.875, 1)).toBeCloseTo(0.15625, 12)
    expect(geometryFrequencyWeight(-Math.PI, 0, 1)).toBe(0)
    expect(geometryFrequencyWeight(0, 2 * Math.PI, 1)).toBe(0)
    expect(geometryFrequencyWeight(Math.PI * 0.375, 0, 2)).toBeCloseTo(0.5, 12)
  })

  it.each([0, -1, NaN, Infinity])('rejects invalid spacing %s', (spacing) => {
    expect(() => geometryFrequencyWeight(1, 1, spacing)).toThrow(RangeError)
  })
})

describe('filterOceanInitialSpectrum', () => {
  it('attenuates both components equally and reconstructs the wrapped conjugate independently', () => {
    const h0 = new ComplexBuffer(16)
    const h0Conj = new ComplexBuffer(16)
    h0.set(2, 2, 2, -4) // Each axis is at the start of the taper.
    h0Conj.set(14, 14, 2, 4)
    h0.set(1, 3, 8, 6) // kx = 3π/4, halfway through the taper.
    h0Conj.set(15, 13, 8, -6)
    h0.set(15, 13, -2, 10) // Distinct opposite coefficient with the same weight.
    h0Conj.set(1, 3, -2, -10)
    h0.set(4, 1, -5, 3) // kz = π.
    h0Conj.set(12, 15, -5, -3)
    h0.set(8, 0, 7, 0) // Wrapped Nyquist bin points at itself.
    h0Conj.set(8, 0, 7, 0)

    const original = [h0.real.slice(), h0.imag.slice(), h0Conj.real.slice(), h0Conj.imag.slice()]
    const result = filterOceanInitialSpectrum({ getH0: () => h0, getH0Conj: () => h0Conj }, 8, 1)
    const filtered = result.getH0()
    const filteredConj = result.getH0Conj()

    expect(result.changed).toBe(true)
    expect(filtered.N).toBe(16)
    expect(filteredConj.N).toBe(16)
    expect(filtered).not.toBe(h0)
    expect(filteredConj).not.toBe(h0Conj)
    expect(filtered.getReal(2, 2)).toBe(2)
    expect(filtered.getImag(2, 2)).toBe(-4)
    expect(filtered.getReal(1, 3)).toBe(4)
    expect(filtered.getImag(1, 3)).toBe(3)
    expect(filtered.getReal(15, 13)).toBe(-1)
    expect(filtered.getImag(15, 13)).toBe(5)
    expect(Math.hypot(filtered.getReal(4, 1), filtered.getImag(4, 1))).toBe(0)
    expect(filtered.getReal(8, 0)).toBe(0)
    expect(filteredConj.getReal(15, 13)).toBe(4)
    expect(filteredConj.getImag(15, 13)).toBe(-3)
    expect(filteredConj.getReal(1, 3)).toBe(-1)
    expect(filteredConj.getImag(1, 3)).toBe(-5)
    expect(Math.hypot(filteredConj.getReal(12, 15), filteredConj.getImag(12, 15))).toBe(0)
    expect([h0.real, h0.imag, h0Conj.real, h0Conj.imag]).toEqual(original)

    filtered.set(1, 3, 123, 456)
    filteredConj.set(15, 13, 789, 0)
    expect([h0.real, h0.imag, h0Conj.real, h0Conj.imag]).toEqual(original)
  })

  it('reports a no-op when all occupied bins are inside the pass band', () => {
    const h0 = new ComplexBuffer(16)
    const h0Conj = new ComplexBuffer(16)
    h0.set(2, 1, 2, -4)
    h0Conj.set(14, 15, 2, 4)
    const result = filterOceanInitialSpectrum({ getH0: () => h0, getH0Conj: () => h0Conj }, 8, 1)

    expect(result.changed).toBe(false)
    expect(result.getH0()).not.toBe(h0)
    expect(result.getH0Conj()).not.toBe(h0Conj)
    expect(result.getH0().getReal(2, 1)).toBe(2)
    expect(result.getH0Conj().getImag(14, 15)).toBe(4)
  })

  it('rejects mismatched buffers and invalid grid size', () => {
    const h0 = new ComplexBuffer(8)
    expect(() =>
      filterOceanInitialSpectrum({ getH0: () => h0, getH0Conj: () => new ComplexBuffer(4) }, 8, 1)
    ).toThrow(RangeError)

    const input = { getH0: () => h0, getH0Conj: () => h0 }
    for (const size of [0, NaN, Infinity]) {
      expect(() => filterOceanInitialSpectrum(input, size, 1)).toThrow(RangeError)
    }
    const invalid = new ComplexBuffer(NaN)
    expect(() =>
      filterOceanInitialSpectrum({ getH0: () => invalid, getH0Conj: () => invalid }, 8, 1)
    ).toThrow(RangeError)
  })
})
