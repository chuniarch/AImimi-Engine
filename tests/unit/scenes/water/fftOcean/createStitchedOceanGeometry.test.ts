import { expect, it } from 'vitest'
import { createStitchedOceanGeometry } from '@/scenes/water/fftOcean/rendering/createStitchedOceanGeometry'

it.each([
  [8, 8, 2, 8],
  [7, 7, 3, 10],
  [6, 6, 2, 2]
])(
  'stitches both grids into a consistently wound square (%s, %s, %s, %s)',
  (size, outer, patch, fine) => {
    const geometry = createStitchedOceanGeometry(size, outer, patch, fine)
    const position = geometry.getAttribute('position')!.copyData()
    const uv = geometry.getAttribute('uv')!.copyData()
    const index = geometry.copyIndices()!
    const x = (i: number) => position[3 * i]!
    const z = (i: number) => position[3 * i + 2]!
    const positions = new Set<string>()
    const used = new Set(index)
    const edges = new Map<string, number[]>()
    let twiceArea = 0
    for (let i = 0; i < geometry.vertexCount; i++) {
      positions.add(x(i) + ',' + z(i))
      expect(uv[2 * i]).toBeCloseTo(x(i) / size + 0.5)
      expect(uv[2 * i + 1]).toBeCloseTo(z(i) / size + 0.5)
    }
    expect(positions.size).toBe(geometry.vertexCount)
    expect(used.size).toBe(geometry.vertexCount)
    for (let i = 0; i < index.length; i += 3) {
      const [a, b, c] = [index[i]!, index[i + 1]!, index[i + 2]!]
      const area = (x(b) - x(a)) * (z(c) - z(a)) - (z(b) - z(a)) * (x(c) - x(a))
      expect(area).toBeGreaterThan(0)
      twiceArea += area
      for (const [from, to] of [
        [a, b],
        [b, c],
        [c, a]
      ] as const) {
        const key = Math.min(from, to) + ',' + Math.max(from, to)
        const incidents = edges.get(key) ?? []
        incidents.push(from < to ? 1 : -1)
        edges.set(key, incidents)
      }
    }
    expect(twiceArea / 2).toBeCloseTo(size * size)
    let boundary = 0
    for (const [key, incidents] of edges) {
      if (incidents.length === 1) {
        const [a, b] = key.split(',').map(Number) as [number, number]
        expect(
          (Math.abs(x(a)) === size / 2 && x(a) === x(b)) ||
            (Math.abs(z(a)) === size / 2 && z(a) === z(b))
        ).toBe(true)
        boundary++
      } else {
        expect(incidents).toHaveLength(2)
        expect(incidents[0]).toBe(-incidents[1]!)
      }
    }
    expect(boundary).toBe(4 * outer)
    for (let i = 0; i < geometry.vertexCount; i++) {
      if (Math.max(Math.abs(x(i)), Math.abs(z(i))) !== patch / 2) continue
      expect(((x(i) + size / 2) / (size / outer)) % 1).toBe(0)
      expect(((z(i) + size / 2) / (size / outer)) % 1).toBe(0)
    }
    geometry.dispose()
  }
)

it.each([
  [0, 8, 2, 8],
  [8, 4.5, 2, 8],
  [8, 8, 9, 8],
  [8, 8, 1, 8],
  [8, 8, 2, 1]
])('rejects invalid or misaligned grid dimensions (%s, %s, %s, %s)', (size, outer, patch, fine) => {
  expect(() => createStitchedOceanGeometry(size, outer, patch, fine)).toThrow(RangeError)
})

it('rejects a subnormal step that rounds adjacent interior coordinates to zero', () => {
  const u = 2 ** -149
  expect(() => createStitchedOceanGeometry(9 * u, 3, 3 * u, 3)).toThrow(RangeError)
})
