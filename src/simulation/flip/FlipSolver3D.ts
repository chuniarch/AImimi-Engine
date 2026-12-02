import { ParticlePool } from '@/rendering/particles/ParticlePool'
import { MacGrid3D } from './MacGrid3D'
import { ParticleToGridTransfer } from './ParticleToGridTransfer'
import { PressureProjection } from './PressureProjection'
import { FaceField } from './FaceField'

/** 单线程固定步长 CPU 求解器。工作网格可复用；粒子的身份与持久运动状态归原池所有。 */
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
  /** 每次推进 1/120 秒。发布频率由场景决定，多次子步只需发布最后一个结果。 */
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
      // 用投影速度场的中点样本搬运粒子。速度增量仍取自同一位置的新旧网格。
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
