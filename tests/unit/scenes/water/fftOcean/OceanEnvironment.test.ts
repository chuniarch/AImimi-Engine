import { expect, it } from 'vitest'
import { ParameterBlock } from '@/rendering/resources/ParameterBlock'

it('batch parameter writes validate the last entry before committing any values or version', () => {
  const b = new ParameterBlock({
    label: 'batch',
    entries: { a: { type: 'float', value: 1 }, b: { type: 'vec3', value: [1, 2, 3] } }
  })
  const before = b.getEntries()
  expect(() =>
    b.setMany({ a: { type: 'float', value: 5 }, b: { type: 'vec3', value: [NaN, 2, 3] } })
  ).toThrow()
  expect(() =>
    b.setMany({ a: { type: 'float', value: 5 }, b: { type: 'int', value: 1 } })
  ).toThrow()
  expect(() => b.setMany({ absent: { type: 'float', value: 1 } })).toThrow()
  expect(b.getEntries()).toEqual(before)
  expect(b.version).toBe(0)
  const v: [number, number, number] = [4, 5, 6]
  b.setMany({ a: { type: 'float', value: 2 }, b: { type: 'vec3', value: v } })
  v[0] = 99
  expect(b.get('b')?.value).toEqual([4, 5, 6])
  expect(b.version).toBe(1)
  b.setMany({})
  expect(b.version).toBe(1)
  b.dispose()
})
