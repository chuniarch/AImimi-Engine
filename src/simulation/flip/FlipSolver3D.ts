import { ParticlePool } from '@/rendering/particles/ParticlePool'
import { MacGrid3D } from './MacGrid3D'
import { ParticleToGridTransfer } from './ParticleToGridTransfer'
import { PressureProjection } from './PressureProjection'
import { FaceField } from './FaceField'

/** Single-threaded CPU solver with a fixed time step. The working grid is reusable. The particle pool retains particle identities and persistent motion state. */
export class FlipSolver3D {
  public readonly grid: MacGrid3D
  private readonly pool: ParticlePool
  public readonly projection: PressureProjection
  private readonly transfer: ParticleToGridTransfer
  private readonly faces: FaceField[]
  public time = 0

  constructor(grid: MacGrid3D, pool: ParticlePool) {
    this.grid = grid
    this.pool = pool

    const { nx, ny, nz, u, v, w } = grid
    this.projection = new PressureProjection(grid)
    this.transfer = new ParticleToGridTransfer(grid)
    this.faces = [
      new FaceField(0, nx + 1, ny, nz, u),
      new FaceField(1, nx, ny + 1, nz, v),
      new FaceField(2, nx, ny, nz + 1, w)
    ]
  }
  /** Advance by 1/120 second. The scene controls the publication rate and only needs to publish the final result after multiple substeps. */
  step() {
    const dt = 1 / 120
    const batch = this.pool.readKinematics()
    this.transfer.transfer(batch)
    this.projection.mark(batch.positions)
    const masks = [this.transfer.u.valid, this.transfer.v.valid, this.transfer.w.valid]
    for (const f of this.faces) {
      f.valid.set(masks[f.axis]!)
      f.markFaces(this.projection.liquid, false)
      f.extend()
      f.old.set(f.data)
      if (f.axis === 1) for (let n = 0; n < f.data.length; n++) f.data[n] = f.data[n]! - 9.81 * dt
      f.markFaces(this.projection.liquid, false)
    }
    this.projection.project()
    for (const f of this.faces) {
      f.markFaces(this.projection.liquid, true)
      f.extend()
    }
    const { cellSize: h, origin, nx, ny, nz } = this.grid
    const extent = [nx * h, ny * h, nz * h]
    const gridVelocity = [0, 0, 0]
    for (let n = 0; n < batch.positions.length; n += 3) {
      const x = (batch.positions[n]! - origin[0]) / h
      const y = (batch.positions[n + 1]! - origin[1]) / h
      const z = (batch.positions[n + 2]! - origin[2]) / h
      for (const f of this.faces) {
        const v = f.sample(f.data, x, y, z)
        const delta = v - f.sample(f.old, x, y, z)
        const flip = batch.velocities[n + f.axis]! + delta
        batch.velocities[n + f.axis] = 0.95 * flip + 0.05 * v
        gridVelocity[f.axis] = v
      }
      // Advect particles using midpoint samples from the projected velocity field. The velocity increment still uses the old and new grids at the same position.
      const mx = x + (0.5 * dt * gridVelocity[0]!) / h
      const my = y + (0.5 * dt * gridVelocity[1]!) / h
      const mz = z + (0.5 * dt * gridVelocity[2]!) / h
      for (const f of this.faces) {
        const axis = f.axis,
          at = n + axis
        const trial = batch.positions[at]! + dt * f.sample(f.data, mx, my, mz)
        const lo = origin[axis]! + 0.1 * h,
          hi = origin[axis]! + extent[axis]! - 0.1 * h
        batch.positions[at] = Math.min(hi, Math.max(lo, trial))
        if (
          (trial <= lo && batch.velocities[at]! < 0) ||
          (trial >= hi && batch.velocities[at]! > 0)
        )
          batch.velocities[at] = 0
      }
    }
    this.pool.commitKinematics(batch)
    this.time += dt
  }
}
