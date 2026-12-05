import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'

/** 共享粗网格边界顶点，将细网格第一圈内点缝合到中央缺口。 */
export function createStitchedOceanGeometry(
  size: number,
  outerResolution: number,
  patchSize: number,
  patchResolution: number
): Geometry {
  if (
    !Number.isFinite(Math.fround(size)) ||
    size <= 0 ||
    !Number.isSafeInteger(outerResolution) ||
    outerResolution < 1 ||
    !Number.isFinite(Math.fround(patchSize)) ||
    patchSize <= 0 ||
    patchSize >= size ||
    !Number.isSafeInteger(patchResolution) ||
    patchResolution < 2
  ) {
    throw new RangeError(
      'Ocean grids require positive sizes and integer resolutions with an interior patch'
    )
  }

  const coarseSpacing = size / outerResolution
  const fineSpacing = patchSize / patchResolution
  const inset = (size - patchSize) / (2 * coarseSpacing)
  const first = Math.round(inset)
  const last = outerResolution - first
  const patchCells = last - first
  if (
    first < 1 ||
    patchCells < 1 ||
    Math.abs(inset - first) > Number.EPSILON * outerResolution ||
    patchResolution < patchCells
  ) {
    throw new RangeError(
      'Ocean patch edges must align to the coarse grid, with at least the coarse resolution'
    )
  }
  // A one-step gap can round to the same Float32 value at both ties.
  if (
    coarseSpacing <= Math.max(2 ** -149, (size / 2) * 2 ** -23) ||
    fineSpacing <= Math.max(2 ** -149, (patchSize / 2) * 2 ** -23) ||
    Math.fround(patchSize / 2) === Math.fround(patchSize / 2 - fineSpacing)
  ) {
    throw new RangeError('Ocean grid spacing must produce distinct Float32 coordinates')
  }

  const coarseSide = outerResolution + 1
  const omittedSide = patchCells - 1
  const fineSide = patchResolution - 1
  const coarseCount = (coarseSide - omittedSide) * (coarseSide + omittedSide)
  const count = coarseCount + fineSide * fineSide
  // Every interior edge joins two triangles and the outer boundary has 4*outerResolution edges.
  const indexCount = 3 * (2 * count - 4 * outerResolution - 2)
  if (
    !Number.isSafeInteger(count) ||
    count > 0xffffffff ||
    !Number.isSafeInteger(indexCount) ||
    indexCount > 0xffffffff
  ) {
    throw new RangeError('Ocean grid exceeds uint32 index range')
  }

  const positions = new Float32Array(count * 3)
  const uv = new Float32Array(count * 2)
  const indices = count <= 65536 ? new Uint16Array(indexCount) : new Uint32Array(indexCount)
  const coarseRows = new Uint32Array(coarseSide)
  let vertex = 0
  const writeVertex = (x: number, z: number) => {
    positions[3 * vertex] = x
    positions[3 * vertex + 2] = z
    uv[2 * vertex] = x / size + 0.5
    uv[2 * vertex + 1] = z / size + 0.5
    vertex++
  }
  const isInterior = (i: number) => i > first && i < last
  const coarsePosition = (i: number) => (i - first) * coarseSpacing - patchSize / 2
  for (let x = 0; x < coarseSide; x++) {
    coarseRows[x] = vertex
    const skip = isInterior(x)
    const px = coarsePosition(x)
    for (let z = 0; z < coarseSide; z++) {
      if (skip && z === first + 1 && omittedSide > 0) z = last
      writeVertex(px, coarsePosition(z))
    }
  }
  for (let x = 1; x < patchResolution; x++) {
    const px = x * fineSpacing - patchSize / 2
    for (let z = 1; z < patchResolution; z++) writeVertex(px, z * fineSpacing - patchSize / 2)
  }

  const coarse = (x: number, z: number) =>
    coarseRows[x]! + z - (isInterior(x) && z >= last ? omittedSide : 0)
  const fine = (x: number, z: number) => coarseCount + (x - 1) * fineSide + z - 1

  let offset = 0
  const triangle = (a: number, b: number, c: number) => {
    indices[offset++] = a
    indices[offset++] = b
    indices[offset++] = c
  }
  // Both grids use the same diagonal and winding as the legacy surface grid.
  const cell = (a: number, b: number, c: number, d: number) => {
    triangle(a, b, c)
    triangle(c, b, d)
  }
  for (let x = 0; x < outerResolution; x++) {
    for (let z = 0; z < outerResolution; z++) {
      if (x >= first && x < last && z === first) z = last
      if (z < outerResolution) {
        cell(coarse(x, z), coarse(x + 1, z), coarse(x, z + 1), coarse(x + 1, z + 1))
      }
    }
  }
  for (let x = 1; x < fineSide; x++) {
    for (let z = 1; z < fineSide; z++) {
      cell(fine(x, z), fine(x + 1, z), fine(x, z + 1), fine(x + 1, z + 1))
    }
  }

  // Both sides advance in the same direction. Neighboring strips share a corner edge.
  const stitch = (outer: (i: number) => number, inner: (j: number) => number) => {
    let i = 0
    let j = 1
    while (i < patchCells || j < fineSide) {
      if (j === fineSide || (i < patchCells && (i + 1) * patchResolution <= (j + 1) * patchCells)) {
        triangle(outer(i), outer(i + 1), inner(j))
        i++
      } else {
        triangle(outer(i), inner(j + 1), inner(j))
        j++
      }
    }
  }
  stitch(
    (i) => coarse(first + i, first),
    (j) => fine(j, 1)
  )
  stitch(
    (i) => coarse(last, first + i),
    (j) => fine(fineSide, j)
  )
  stitch(
    (i) => coarse(last - i, last),
    (j) => fine(patchResolution - j, fineSide)
  )
  stitch(
    (i) => coarse(first, last - i),
    (j) => fine(1, patchResolution - j)
  )

  return new Geometry({
    attributes: {
      position: new VertexAttribute({ itemSize: 3, data: positions }),
      uv: new VertexAttribute({ itemSize: 2, data: uv })
    },
    indices
  })
}
