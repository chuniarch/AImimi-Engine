// A ridge may satisfy the local breaking conditions and still never entrain air:
// a nearby, recently breaking ridge can spend the same packet's opportunity.
import { CompressionGroups, size } from './CompressionGroups'
const cells = size * size

export interface Front {
  label: number
  area: number
  mass: number
  rising: number
  x: number
  z: number
  birthX: number
  birthZ: number
  tx: number
  tz: number
  length: number
  width: number
  owner?: Breaker
}

export interface Breaker {
  id: number
  x: number
  z: number
  vx: number
  vz: number
  anchorX: number
  anchorZ: number
  tx: number
  tz: number
  radius: number
  age: number
  absent: number
  duration: number
  gain: number
  visible: boolean
}

function smooth(low: number, high: number, n: number) {
  const u = Math.min(1, Math.max(0, (n - low) / (high - low)))
  return u * u * (3 - 2 * u)
}

export interface FrontTreatment {
  prepare(fronts: Front[], dt: number): void
  smallGain(front: Front): number
  largeWing(front: Front, owner: Breaker, x: number, z: number, source: Uint8Array): number
}

const competition = {
  radiusCells: 15,
  forceRadiusCells: 8,
  minimumBreakingSeconds: 1.35,
  forceBreakingSeconds: 1.65,
  cooldownSeconds: 1.25,
  absentSeconds: 1.34,
  wingCells: 2.3,
  wingLengthFraction: 0.45,
  forceWingCells: 2.3,
  wingCoreFraction: 0.57,
  tailStartFraction: 0.82
}

export class WavePackets {
  private readonly local = new CompressionGroups()
  private readonly strength = new Uint8Array(cells)
  private readonly previousStrength = new Uint8Array(cells)
  private readonly labels = new Int32Array(cells)
  private readonly priorOwner = new Int32Array(cells)
  private readonly queue = new Int32Array(cells)
  private owners: Breaker[] = []
  private nextId = 1
  public readonly gate = new Uint8Array(cells)

  public readonly groupGate = this.local.groupGate

  constructor(private readonly treatment: FrontTreatment) {}

  protected get sourceGroups() {
    return this.local.sourceGroups
  }

  update(packed: Uint8Array, dt: number) {
    this.local.update(packed, dt)
    // A weak bridge of compressive water between separate white lips should
    // not make them one event. Label the coherent interior first and only then
    // extend the winner into its neighbouring, less saturated shoulders.
    for (let z = 0; z < size; z++)
      for (let x = 0; x < size; x++) {
        const i = z * size + x,
          tile = (z >> 1) * (size / 2) + (x >> 1)
        const a = packed[4 * tile + 2 * (z % 2) + (x % 2)]!
        this.strength[i] = Math.round((a * this.local.gate[i]!) / 255)
      }
    this.labels.fill(0)
    const fronts: Front[] = []
    const links: { front: Front; owner: Breaker; weight: number }[] = []
    const byId = new Map(this.owners.map((owner) => [owner.id, owner]))
    for (let i = 0; i < cells; i++) {
      if (this.labels[i] || this.strength[i]! < 48) continue
      const label = fronts.length + 1,
        overlap = new Map<number, number>()
      let read = 0,
        write = 1,
        m = 0,
        mx = 0,
        mz = 0,
        mxx = 0,
        mzz = 0,
        mxz = 0,
        earlier = 0,
        ex = 0,
        ez = 0,
        growth = 0
      const x0 = i % size,
        z0 = Math.floor(i / size)
      this.labels[i] = label
      this.queue[0] = i
      while (read < write) {
        const j = this.queue[read++]!,
          x = j % size,
          z = Math.floor(j / size),
          u = x - x0,
          v = z - z0
        const a = this.strength[j]! / 255
        const old = this.previousStrength[j]! / 255
        const lead = Math.max(0, a - old)
        // The strongest *emerging* part chooses the initial attachment,
        // weighted nonlinearly so both ends of a long ridge need not light up.
        const launch = lead * lead * lead + 0.0004 * a
        m += a
        mx += a * u
        mz += a * v
        mxx += a * u * u
        mxz += a * u * v
        mzz += a * v * v
        earlier += launch
        ex += launch * u
        ez += launch * v
        growth += lead
        const oldId = this.priorOwner[j]
        if (oldId) overlap.set(oldId, (overlap.get(oldId) ?? 0) + 1)
        for (let zz = Math.max(0, z - 1); zz <= Math.min(size - 1, z + 1); zz++)
          for (let xx = Math.max(0, x - 1); xx <= Math.min(size - 1, x + 1); xx++) {
            const n = zz * size + xx
            if (this.labels[n] || this.strength[n]! < 48) continue
            this.labels[n] = label
            this.queue[write++] = n
          }
      }
      const cx = mx / m,
        cz = mz / m,
        cxx = mxx / m - cx * cx,
        czz = mzz / m - cz * cz,
        cxz = mxz / m - cx * cz
      const angle = 0.5 * Math.atan2(2 * cxz, cxx - czz)
      const lambda = 0.5 * (cxx + czz + Math.hypot(cxx - czz, 2 * cxz))
      const front: Front = {
        label,
        area: write,
        mass: m * 0.25,
        rising: (growth * 0.25) / Math.max(0.035, dt),
        x: x0 + cx,
        z: z0 + cz,
        birthX: x0 + ex / earlier,
        birthZ: z0 + ez / earlier,
        tx: Math.cos(angle),
        tz: Math.sin(angle),
        width: Math.sqrt(Math.max(0, cxx + czz - lambda)) * 4,
        length: Math.sqrt(Math.max(0, lambda)) * 4
      }
      fronts.push(front)
      for (const [id, common] of overlap) {
        const owner = byId.get(id)
        if (owner && common >= 2 && common / write > 0.12)
          links.push({ front, owner, weight: common })
      }
    }
    const claimed = new Set<number>()
    links.sort((a, b) => b.weight - a.weight)
    for (const link of links) {
      if (
        link.front.owner ||
        claimed.has(link.owner.id) ||
        link.owner.absent > 0.42 ||
        link.owner.age > link.owner.duration
      )
        continue
      link.front.owner = link.owner
      claimed.add(link.owner.id)
    }
    // A front crossing a one-cell gap gets a brief chance to reconnect at its
    // estimated next position. A neighbour several metres away gets no lease.
    for (const owner of this.owners) {
      if (claimed.has(owner.id) || owner.absent > 0.32 || owner.age > owner.duration) continue
      let nearest: Front | undefined,
        best = 3.0
      for (const f of fronts) {
        if (f.owner || f.area < 4) continue
        const d = Math.hypot(f.x - owner.x - dt * owner.vx, f.z - owner.z - dt * owner.vz)
        if (d < best) {
          best = d
          nearest = f
        }
      }
      if (nearest) {
        nearest.owner = owner
        claimed.add(owner.id)
      }
    }
    // Give already breaking neighbours priority. Large, genuinely growing
    // packets influence a longer section along their observed crest direction.
    const candidates = fronts.filter(
      (f) => !f.owner && f.mass > 0.9 && f.area >= 9 && f.rising > 0.25
    )
    candidates.sort((a, b) => b.mass + 0.2 * b.rising - (a.mass + 0.2 * a.rising))
    for (const f of candidates) {
      const blocked = this.owners.some((o) => {
        const dx = f.x - o.x,
          dz = f.z - o.z
        const along = dx * o.tx + dz * o.tz,
          cross = dz * o.tx - dx * o.tz
        const fade = 1 - 0.22 * smooth(o.duration, o.duration + 1.65, o.age)
        return (along * along) / 1.5 + cross * cross < (o.radius * fade) ** 2
      })
      if (blocked) continue
      const force = smooth(1, 9, f.mass)
      const owner: Breaker = {
        id: this.nextId++,
        x: f.x,
        z: f.z,
        vx: 0,
        vz: 0,
        anchorX: f.birthX,
        anchorZ: f.birthZ,
        tx: f.tx,
        tz: f.tz,
        radius: competition.radiusCells + competition.forceRadiusCells * force,
        age: 0,
        absent: 0,
        duration: competition.minimumBreakingSeconds + competition.forceBreakingSeconds * force,
        gain: 0,
        visible: true
      }
      this.owners.push(owner)
      f.owner = owner
      claimed.add(owner.id)
    }
    for (const o of this.owners) {
      o.age += dt
      o.visible = false
    }
    for (const f of fronts) {
      const o = f.owner
      if (!o) continue
      const dx = f.x - o.x,
        dz = f.z - o.z
      o.vx += 0.38 * (Math.max(-13, Math.min(13, dx / dt)) - o.vx)
      o.vz += 0.38 * (Math.max(-13, Math.min(13, dz / dt)) - o.vz)
      // The attachment travels with the chosen pressure pocket. Stronger
      // neighbouring cells can widen the original wing as it bends.
      o.anchorX += dx + 0.11 * (f.birthX - o.anchorX - dx)
      o.anchorZ += dz + 0.11 * (f.birthZ - o.anchorZ - dz)
      o.x = f.x
      o.z = f.z
      const sign = f.tx * o.tx + f.tz * o.tz < 0 ? -1 : 1
      const ax = 0.7 * o.tx + 0.3 * sign * f.tx,
        az = 0.7 * o.tz + 0.3 * sign * f.tz,
        norm = Math.hypot(ax, az) || 1
      o.tx = ax / norm
      o.tz = az / norm
      o.absent = 0
      o.visible = true
      o.gain += (1 - o.gain) * (1 - Math.exp(-dt / 0.22))
    }
    for (const o of this.owners)
      if (!o.visible) {
        o.absent += dt
        o.x += dt * o.vx * 0.35
        o.z += dt * o.vz * 0.35
      }
    this.owners = this.owners.filter(
      (o) =>
        o.age < o.duration + competition.cooldownSeconds && o.absent < competition.absentSeconds
    )
    this.treatment.prepare(fronts, dt)
    this.priorOwner.fill(0)
    this.gate.fill(0)
    for (let z = 1; z < size - 1; z++)
      for (let x = 1; x < size - 1; x++) {
        const i = z * size + x
        if (!this.local.gate[i] || this.strength[i]! < 4) continue
        let label = this.labels[i]!
        if (!label) {
          let best = 0
          for (let zz = z - 1; zz <= z + 1; zz++)
            for (let xx = x - 1; xx <= x + 1; xx++) {
              const j = zz * size + xx
              const l = this.labels[j]!
              if (l && this.strength[j]! > best) {
                best = this.strength[j]!
                label = l
              }
            }
        }
        if (!label) continue
        const f = fronts[label - 1]!,
          o = f.owner
        if (!o) {
          this.gate[i] = Math.round(this.local.gate[i] * this.treatment.smallGain(f))
          continue
        }
        this.priorOwner[i] = o.id
        const along = (x - o.anchorX) * o.tx + (z - o.anchorZ) * o.tz
        const supportedLength = Math.min(
          12,
          competition.wingCells +
            competition.wingLengthFraction * f.length +
            competition.forceWingCells * smooth(1, 8, f.mass)
        )
        const wing =
          1 -
          smooth(
            supportedLength * competition.wingCoreFraction,
            supportedLength * 1.3,
            Math.abs(along)
          )
        const tail =
          1 - smooth(competition.tailStartFraction * o.duration, o.duration + 0.02, o.age)
        this.gate[i] = Math.round(
          this.local.gate[i] *
            o.gain *
            tail *
            wing *
            this.treatment.largeWing(f, o, x, z, this.strength)
        )
      }
    this.previousStrength.set(this.strength)
  }
}
