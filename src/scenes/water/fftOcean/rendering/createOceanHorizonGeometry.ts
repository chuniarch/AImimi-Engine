import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'

/** The first ring shares the central grid's border, the outer rings widen towards the horizon. */
export function createOceanHorizonGeometry(
  surfaceSize: number,
  resolution: number,
  ringGrowth = 1.045
): Geometry {
  if (!Number.isFinite(ringGrowth) || ringGrowth <= 1)
    throw new RangeError('Horizon ring growth must exceed 1')
  const radii = [surfaceSize / 2]
  let spacing = surfaceSize / resolution
  while (radii[radii.length - 1]! < 1640) {
    radii.push(radii[radii.length - 1]! + spacing)
    spacing = Math.min(spacing * ringGrowth, 12)
  }
  const count = 4 * resolution
  const positions = new Float32Array(count * radii.length * 3),
    uv = new Float32Array(count * radii.length * 2)
  const indices = new Uint32Array(count * (radii.length - 1) * 6)
  for (const [row, r] of radii.entries()) {
    for (let side = 0; side < 4; side++) {
      for (let j = 0; j < resolution; j++) {
        const f = (2 * j) / resolution - 1,
          i = row * count + side * resolution + j
        const x = side === 0 ? r * f : side === 1 ? r : side === 2 ? -r * f : -r
        const z = side === 0 ? -r : side === 1 ? r * f : side === 2 ? r : -r * f
        positions[3 * i] = x
        positions[3 * i + 2] = z
        uv[2 * i] = x / surfaceSize + 0.5
        uv[2 * i + 1] = z / surfaceSize + 0.5
        if (row + 1 < radii.length) {
          const next = row * count + ((side * resolution + j + 1) % count)
          indices.set([i, next, i + count, i + count, next, next + count], 6 * i)
        }
      }
    }
  }
  return new Geometry({
    attributes: {
      position: new VertexAttribute({ itemSize: 3, data: positions }),
      uv: new VertexAttribute({ itemSize: 2, data: uv })
    },
    indices
  })
}
