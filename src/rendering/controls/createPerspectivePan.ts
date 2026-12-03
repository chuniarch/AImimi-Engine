import type { Vec3Tuple } from '@/rendering/core/math/tuples'
import type { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'

/** 用相机的右、上方向和参考深度，把画布上的拖动换算成父节点空间中的新位置。 */
export function createPerspectivePan(canvas: HTMLCanvasElement, speed: number) {
  const matrix = new Float32Array(16)

  return function panPosition(
    camera: PerspectiveCamera,
    dx: number,
    dy: number,
    depth: number,
    heightRange?: readonly [number, number]
  ): Vec3Tuple | undefined {
    const unitsPerPixel =
      (2 * depth * Math.tan(camera.fovY / 2) * speed) / Math.max(1, canvas.clientHeight)
    if (!Number.isFinite(unitsPerPixel) || unitsPerPixel <= 0) return

    camera.transform.copyLocalMatrixTo(matrix)
    const rightLength = Math.hypot(matrix[0]!, matrix[1]!, matrix[2]!)
    const upLength = Math.hypot(matrix[4]!, matrix[5]!, matrix[6]!)
    if (!Number.isFinite(rightLength) || !Number.isFinite(upLength) || !rightLength || !upLength)
      return

    const [x, y, z] = camera.transform.position
    const horizontal = (-dx * unitsPerPixel) / rightLength
    let vertical = (dy * unitsPerPixel) / upLength
    const baseY = y + horizontal * matrix[1]!
    if (heightRange && matrix[5] !== 0) {
      // 达到眼高边界时，整段竖向拖动一起截短，水平拖动仍然有效。
      const newY = baseY + vertical * matrix[5]!
      const clampedY = Math.max(heightRange[0], Math.min(heightRange[1], newY))
      if (clampedY !== newY) vertical = (clampedY - baseY) / matrix[5]!
    }
    const position: Vec3Tuple = [
      Math.fround(x + horizontal * matrix[0]! + vertical * matrix[4]!),
      Math.fround(baseY + vertical * matrix[5]!),
      Math.fround(z + horizontal * matrix[2]! + vertical * matrix[6]!)
    ]
    return position.every(Number.isFinite) ? position : undefined
  }
}
