import { WavePackets, type Breaker, type Front, type FrontTreatment } from './WavePackets'
import { size } from './CompressionGroups'
import { ShortFoldParents } from './ShortFoldParents'

interface ShortLip {
  x: number
  z: number
  vx: number
  vz: number
  age: number
  absent: number
  gain: number
  current?: Front
}
interface Wing {
  normalSign: number
  tangentSign: number
}

function smooth(a: number, b: number, x: number) {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return u * u * (3 - 2 * u)
}

class MixedFronts implements FrontTreatment {
  private small: ShortLip[] = []
  private gains = new Map<Front, number>()
  private wings = new WeakMap<Breaker, Wing>()

  prepare(fronts: Front[], dt: number) {
    this.gains.clear()
    // A mature wave packet keeps its existing priority. Narrow, growing short
    // lips have a separate, smaller local supply; they can break beside the
    // main wave shoulder in short runs without blocking its later arrival.
    for (const lip of this.small) {
      lip.age += dt
      lip.absent += dt
      lip.current = undefined
    }
    const small = fronts.filter(
      (f) => !f.owner && f.area >= 3 && f.area <= 46 && f.mass < 4.0 && f.width < 4.7
    )
    const claimed = new Set<Front>()
    for (const lip of this.small) {
      if (lip.age > 1.12 || lip.absent > 0.34) continue
      let best = 3.1,
        chosen: Front | undefined
      for (const f of small) {
        if (claimed.has(f)) continue
        const dist = Math.hypot(f.x - lip.x - lip.vx * dt, f.z - lip.z - lip.vz * dt)
        if (dist < best) {
          best = dist
          chosen = f
        }
      }
      if (chosen) {
        lip.current = chosen
        claimed.add(chosen)
      }
    }
    const candidates = small.filter(
      (f) =>
        !claimed.has(f) &&
        f.length >= 3.2 &&
        f.length < 12 &&
        f.width < 3.5 &&
        f.length > 1.72 * Math.max(1.0, f.width) &&
        f.mass > 0.4 &&
        f.mass < 2.9 &&
        f.rising > 0.5 * f.mass
    )
    candidates.sort((a, b) => b.rising - a.rising)
    for (const f of candidates) {
      if (this.small.some((l) => Math.hypot(f.x - l.x, f.z - l.z) < 12.5)) continue
      const touchingMain = fronts.some(
        (main) => main.owner && Math.hypot(f.x - main.x, f.z - main.z) < 4
      )
      if (touchingMain) continue
      this.small.push({ x: f.x, z: f.z, vx: 0, vz: 0, age: 0, absent: 0, gain: 0, current: f })
    }
    for (const lip of this.small) {
      const f = lip.current
      if (!f) continue
      lip.vx += 0.42 * (Math.max(-11, Math.min(11, (f.x - lip.x) / dt)) - lip.vx)
      lip.vz += 0.42 * (Math.max(-11, Math.min(11, (f.z - lip.z) / dt)) - lip.vz)
      lip.x = f.x
      lip.z = f.z
      lip.absent = 0
      lip.gain += (1 - lip.gain) * (1 - Math.exp(-dt / 0.16))
      const end = 1 - smooth(0.72, 1.12, lip.age)
      const outgrowing = 1 - smooth(2.4, 4.1, f.mass)
      this.gains.set(f, 0.88 * lip.gain * end * outgrowing)
    }
    this.small = this.small.filter((l) => l.age < 1.52 && l.absent < 0.55)
    for (const f of fronts) {
      const o = f.owner
      if (!o || this.wings.has(o) || f.mass < 2.5) continue
      // Remember which side actually started increasing. The tangent stays
      // aligned to the same sign throughout the life of this owner.
      const gx = f.birthX - f.x + 0.11 * o.vx,
        gz = f.birthZ - f.z + 0.11 * o.vz
      this.wings.set(o, {
        normalSign: gx * -o.tz + gz * o.tx < 0 ? -1 : 1,
        tangentSign: gx * o.tx + gz * o.tz < 0 ? -1 : 1
      })
    }
  }

  smallGain(f: Front) {
    return this.gains.get(f) ?? 0
  }

  largeWing(f: Front, o: Breaker, x: number, z: number, source: Uint8Array) {
    const w = this.wings.get(o)
    const controlled = smooth(2.5, 7, f.mass)
    if (!w || !controlled) return 1
    const along = ((x - f.x) * o.tx + (z - f.z) * o.tz) * w.tangentSign
    const nx = -o.tz * w.normalSign,
      nz = o.tx * w.normalSign
    // An interior cell only participates when the water just ahead is
    // measurably less compressed. This can retain a curved tip, a short
    // segment or part of a shoulder on the same large packet.
    const read = (distance: number) => {
      const u = Math.max(0, Math.min(size - 1, Math.round(x + distance * nx)))
      const v = Math.max(0, Math.min(size - 1, Math.round(z + distance * nz)))
      return source[v * size + u]! / 255
    }
    const here = source[z * size + x]! / 255
    const relief = here - 0.64 * read(2) - 0.36 * read(4)
    const exposure = smooth(-0.025, 0.4, relief)
    const wing = smooth(-0.3 * f.length, 0.025 * f.length, along)
    return 1 - controlled + controlled * wing * (0.14 + 0.86 * exposure)
  }
}

export class BreakingFronts extends WavePackets {
  private readonly shortParents = new ShortFoldParents()
  public readonly shortGate = this.shortParents.gate

  override update(packed: Uint8Array, dt: number) {
    super.update(packed, dt)
    this.shortParents.update(this.sourceGroups, dt)
  }

  constructor() {
    super(new MixedFronts())
  }
}
