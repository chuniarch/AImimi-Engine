/** 单个交错速度分量的格面布局。索引沿 x 最快增长；位置输入为相对网格原点的格宽单位。 */
export class FaceField {
  public readonly axis: number
  public readonly nx: number
  public readonly ny: number
  public readonly nz: number
  public readonly data: Float64Array
  public readonly old: Float64Array
  public readonly valid: Uint8Array
  private readonly next: Uint8Array

  constructor(axis: number, nx: number, ny: number, nz: number, data: Float64Array) {
    this.axis = axis
    this.nx = nx
    this.ny = ny
    this.nz = nz
    this.data = data
    this.old = new Float64Array(data.length)
    this.valid = new Uint8Array(data.length)
    this.next = new Uint8Array(data.length)
  }

  /** 固壁格面为已知法向零速度。投影后，液体邻面上的速度可用来扩展自由表面附近的插值带。 */
  markFaces(liquid: Uint8Array, afterProjection: boolean) {
    const { nx, ny, nz, axis } = this
    const cx = nx - Number(axis === 0),
      cy = ny - Number(axis === 1)
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const n = i + nx * (j + ny * k)
          const wall =
            (axis === 0 && (i === 0 || i === nx - 1)) ||
            (axis === 1 && (j === 0 || j === ny - 1)) ||
            (axis === 2 && (k === 0 || k === nz - 1))
          if (wall) {
            this.data[n] = 0
            this.valid[n] = 1
          } else if (afterProjection) {
            const hi = i + cx * (j + cy * k)
            const lo = hi - (axis === 0 ? 1 : axis === 1 ? cx : cx * cy)
            this.valid[n] = Number(liquid[hi] === 1 || liquid[lo] === 1)
          }
        }
  }

  extend() {
    const { nx, ny, nz, data, valid, next } = this
    for (let layer = 0; layer < 2; layer++) {
      next.set(valid)
      for (let k = 0; k < nz; k++)
        for (let j = 0; j < ny; j++)
          for (let i = 0; i < nx; i++) {
            const n = i + nx * (j + ny * k)
            if (valid[n]) continue
            let sum = 0,
              count = 0
            for (let axis = 0; axis < 3; axis++) {
              const s = axis === 0 ? 1 : axis === 1 ? nx : nx * ny
              const t = axis === 0 ? i : axis === 1 ? j : k
              const limit = axis === 0 ? nx : axis === 1 ? ny : nz
              if (t > 0 && valid[n - s]) {
                sum += data[n - s]!
                count++
              }
              if (t + 1 < limit && valid[n + s]) {
                sum += data[n + s]!
                count++
              }
            }
            if (count) {
              data[n] = sum / count
              next[n] = 1
            }
          }
      valid.set(next)
    }
  }

  sample(values: Float64Array, x: number, y: number, z: number) {
    const { nx, ny, nz, axis } = this
    const gx = Math.max(0, Math.min(nx - 1, x - (axis === 0 ? 0 : 0.5)))
    const gy = Math.max(0, Math.min(ny - 1, y - (axis === 1 ? 0 : 0.5)))
    const gz = Math.max(0, Math.min(nz - 1, z - (axis === 2 ? 0 : 0.5)))
    const i = Math.floor(gx),
      j = Math.floor(gy),
      k = Math.floor(gz)
    const fx = gx - i,
      fy = gy - j,
      fz = gz - k
    let value = 0
    for (let dz = 0; dz <= 1; dz++)
      for (let dy = 0; dy <= 1; dy++)
        for (let dx = 0; dx <= 1; dx++) {
          const n =
            Math.min(nx - 1, i + dx) +
            nx * (Math.min(ny - 1, j + dy) + ny * Math.min(nz - 1, k + dz))
          value += values[n]! * (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz)
        }
    return value
  }
}
