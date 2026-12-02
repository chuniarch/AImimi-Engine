import { MacGrid3D } from './MacGrid3D'

/** 箱外视为静止固壁，箱内无粒子格为空气。压力势 q=dt*p/rho，空气取零。 */
export class PressureProjection {
  private readonly grid: MacGrid3D
  public readonly liquid: Uint8Array
  public readonly potential: Float64Array
  private readonly divergence: Float64Array
  private readonly active: number[] = []
  private readonly neighbors: Int32Array
  private readonly diagonal: Uint8Array
  public beforeRms = 0
  public afterRms = 0

  constructor(grid: MacGrid3D) {
    this.grid = grid

    const { nx, ny, nz, cellCount } = grid
    this.liquid = new Uint8Array(cellCount)
    this.potential = new Float64Array(cellCount)
    this.divergence = new Float64Array(cellCount)
    this.neighbors = new Int32Array(cellCount * 6).fill(-1)
    this.diagonal = new Uint8Array(cellCount)
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const c = i + nx * (j + ny * k)
          const ids = [
            i > 0 ? c - 1 : -1,
            i + 1 < nx ? c + 1 : -1,
            j > 0 ? c - nx : -1,
            j + 1 < ny ? c + nx : -1,
            k > 0 ? c - nx * ny : -1,
            k + 1 < nz ? c + nx * ny : -1
          ]
          this.neighbors.set(ids, c * 6)
          this.diagonal[c] = ids.filter((n) => n >= 0).length
        }
  }

  mark(positions: Float32Array) {
    const { nx, ny, cellSize: h, origin } = this.grid
    this.liquid.fill(0)
    this.active.length = 0
    for (let r = 0; r < positions.length; r += 3) {
      const i = Math.floor((positions[r]! - origin[0]) / h)
      const j = Math.floor((positions[r + 1]! - origin[1]) / h)
      const k = Math.floor((positions[r + 2]! - origin[2]) / h)
      const c = i + nx * (j + ny * k)
      if (!this.liquid[c]) {
        this.liquid[c] = 1
        this.active.push(c)
      }
    }
  }

  private measure() {
    const { nx, ny, u, v, w, cellSize: h } = this.grid
    let sum = 0
    for (const c of this.active) {
      const i = c % nx,
        j = Math.floor(c / nx) % ny,
        k = Math.floor(c / (nx * ny))
      const a = i + (nx + 1) * (j + ny * k),
        b = i + nx * (j + (ny + 1) * k)
      const div = (u[a + 1]! - u[a]! + v[b + nx]! - v[b]! + w[c + nx * ny]! - w[c]!) / h
      this.divergence[c] = div
      sum += div * div
    }
    return Math.sqrt(sum / Math.max(1, this.active.length))
  }

  /** 固壁面速度在调用前已置零。以每个格子的正向面为唯一所有者，避免减两次梯度。 */
  project() {
    const { nx, ny, nz, cellSize: h, u, v, w } = this.grid
    const q = this.potential
    q.fill(0)
    this.beforeRms = this.measure()
    for (let iteration = 0; iteration < 80; iteration++) {
      let maxChange = 0
      for (const c of this.active) {
        let adjacent = 0
        for (let side = 0; side < 6; side++) {
          const n = this.neighbors[6 * c + side]!
          if (n >= 0) adjacent += q[n]!
        }
        const next = (adjacent - h * h * this.divergence[c]!) / this.diagonal[c]!
        const change = 1.55 * (next - q[c]!)
        q[c] = q[c]! + change
        maxChange = Math.max(maxChange, Math.abs(change))
      }
      if (maxChange < 1e-7) break
    }
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const c = i + nx * (j + ny * k)
          if (i + 1 < nx) {
            const face = i + 1 + (nx + 1) * (j + ny * k)
            u[face] = u[face]! - (q[c + 1]! - q[c]!) / h
          }
          if (j + 1 < ny) {
            const face = i + nx * (j + 1 + (ny + 1) * k)
            v[face] = v[face]! - (q[c + nx]! - q[c]!) / h
          }
          if (k + 1 < nz) {
            const face = c + nx * ny
            w[face] = w[face]! - (q[face]! - q[c]!) / h
          }
        }
    this.afterRms = this.measure()
  }
}
