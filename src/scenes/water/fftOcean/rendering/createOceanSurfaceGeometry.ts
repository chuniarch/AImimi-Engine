import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'

/**
 * 纯 CPU 网格：resolution 是每边格子数，顶点数为 (resolution + 1)^2。
 * 保留现有海面的 X/Z 排列、UV 和绕序；海面材质采用双面绘制。
 * 调用者拥有返回的 Geometry，可交给 Scene.retain 管理。
 */
export function createOceanSurfaceGeometry(size: number, resolution: number): Geometry {
  if (
    !Number.isFinite(size) ||
    !Number.isFinite(Math.fround(size)) ||
    size <= 0 ||
    !Number.isSafeInteger(resolution) ||
    resolution < 1
  ) {
    throw new RangeError('Ocean grid requires positive size and positive integer resolution')
  }
  const side = resolution + 1
  const count = side * side
  if (!Number.isSafeInteger(count) || count > 0xffffffff) {
    throw new RangeError('Ocean grid exceeds uint32 index range')
  }
  const positions = new Float32Array(count * 3)
  const uvs = new Float32Array(count * 2)
  const indices =
    count <= 65536
      ? new Uint16Array(resolution * resolution * 6)
      : new Uint32Array(resolution * resolution * 6)
  for (let x = 0; x < side; x++) {
    for (let z = 0; z < side; z++) {
      const index = x * side + z
      positions[index * 3] = (x / resolution - 0.5) * size
      positions[index * 3 + 2] = (z / resolution - 0.5) * size
      uvs[index * 2] = x / resolution
      uvs[index * 2 + 1] = z / resolution
      if (x < resolution && z < resolution) {
        const offset = (x * resolution + z) * 6
        indices[offset] = index
        indices[offset + 1] = index + side
        indices[offset + 2] = index + 1
        indices[offset + 3] = index + 1
        indices[offset + 4] = index + side
        indices[offset + 5] = index + side + 1
      }
    }
  }
  return new Geometry({
    attributes: {
      position: new VertexAttribute({ itemSize: 3, data: positions }),
      uv: new VertexAttribute({ itemSize: 2, data: uvs })
    },
    indices
  })
}
