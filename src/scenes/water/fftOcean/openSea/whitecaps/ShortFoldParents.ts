import { size } from './CompressionGroups'
const cells = size * size

interface Groups {
  labels: Int32Array
  values: Uint8Array
  count: number
}
interface Parent {
  id: number
  x: number
  z: number
  age: number
  missing: number
  decision: 'waiting' | 'open' | 'closed'
  gain: number
}
interface Fold {
  id: number
  x: number
  z: number
  score: number
  mass: number
  peak: number
  parent?: Parent
}

// The shader can emit a narrow lip only where real wave geometry also passes
// its test. This component grants permission to a whole parent without
// controlling strength along any one of its individual folds.
export class ShortFoldParents {
  public readonly gate = new Uint8Array(cells)
  private readonly prior = new Int32Array(cells)
  private parents: Parent[] = []
  private id = 0
  private credit = 0

  update(groups: Groups, dt: number) {
    const { labels, values, count } = groups
    const sx = new Float32Array(count + 1),
      sz = new Float32Array(count + 1),
      mass = new Float32Array(count + 1)
    const peak = new Float32Array(count + 1),
      active = new Int32Array(count + 1)
    const stride = count + 1,
      common = new Map<number, number>()
    for (let z = 2; z < size - 2; z++)
      for (let x = 2; x < size - 2; x++) {
        const i = z * size + x,
          l = labels[i]
        if (!l) continue
        const pre = this.prior[i]
        if (pre) {
          const key = pre * stride + l
          common.set(key, (common.get(key) ?? 0) + 1)
        }
        const a = values[i]!
        if (a < 19) continue
        // Find an actual narrow local fold: clear shoulders on both sides
        // across it and a continuation along it. Four directions approximate
        // the physically oriented continuous normal used by the GPU later.
        let best = 0
        for (const [across, along] of directions) {
          const gap = a - Math.max(values[i - across]!, values[i + across]!)
          if (gap <= 8) continue
          const continuity = Math.max(values[i - along]!, values[i + along]!)
          const end = a - Math.min(values[i - along]!, values[i + along]!)
          best = Math.max(
            best,
            Math.min(1, gap / 59) *
              Math.min(1, continuity / 68) *
              (0.45 + 0.55 * Math.max(0, Math.min(1, end / 76)))
          )
        }
        const supply = (a / 255) * best
        if (supply < 0.025) continue
        sx[l] = sx[l]! + x * supply
        sz[l] = sz[l]! + z * supply
        mass[l] = mass[l]! + supply
        peak[l] = Math.max(peak[l]!, supply)
        active[l] = active[l]! + 1
      }
    const folds: Fold[] = [],
      byLabel = new Array<Fold | undefined>(count + 1)
    for (let i = 1; i <= count; i++) {
      // A single concentrated tip can qualify. Integrated area does not set
      // the priority and a long ridge does not obtain extra lottery tickets.
      if (mass[i]! < 0.2 || peak[i]! < 0.095) continue
      const f: Fold = {
        id: i,
        x: sx[i]! / mass[i]!,
        z: sz[i]! / mass[i]!,
        mass: mass[i]!,
        peak: peak[i]!,
        score:
          0.5 * Math.min(1, mass[i]! / Math.max(1, active[i]!) / 0.32) +
          0.5 * Math.min(1, peak[i]! / 0.74)
      }
      byLabel[i] = f
      folds.push(f)
    }
    const byId = new Map(this.parents.map((p) => [p.id, p])),
      used = new Set<number>()
    const links: Array<{ f: Fold; p: Parent; overlap: number }> = []
    for (const [key, overlap] of common) {
      const f = byLabel[key % stride],
        p = byId.get(Math.floor(key / stride))
      if (!f || !p) continue
      links.push({ f, p, overlap })
    }
    links.sort((a, b) => b.overlap - a.overlap)
    for (const { f, p } of links) {
      if (f.parent || used.has(p.id)) continue
      f.parent = p
      used.add(p.id)
    }
    for (const f of folds) {
      if (f.parent) continue
      let best = 3.3,
        nearest: Parent | undefined
      for (const p of this.parents) {
        if (used.has(p.id) || p.missing > 0.24) continue
        const d = Math.hypot(f.x - p.x, f.z - p.z)
        if (d < best) {
          nearest = p
          best = d
        }
      }
      if (nearest) {
        f.parent = nearest
        used.add(nearest.id)
      }
    }
    for (const p of this.parents) p.missing += dt
    for (const f of folds) {
      if (!f.parent) {
        f.parent = {
          id: ++this.id,
          x: f.x,
          z: f.z,
          age: 0,
          missing: 0,
          decision: 'waiting',
          gain: 0
        }
        this.parents.push(f.parent)
      }
      const p = f.parent
      p.x = f.x
      p.z = f.z
      p.missing = 0
      p.age += dt
    }
    const waiting = folds.filter(
      (f) => f.parent!.decision === 'waiting' && (f.parent!.age >= 0.17 || f.peak > 0.48)
    )
    this.credit = Math.min(12, this.credit + 0.3 * waiting.length)
    // Older open parents have priority throughout their life. Prefer the clearest
    // local fold among simultaneous neighbours; the ceiling prevents a surge of
    // globally distant but individually eligible crests from all breaking at once.
    waiting.sort((a, b) => b.score - a.score)
    const open = this.parents.filter((p) => p.decision === 'open' && p.missing < 0.46)
    for (const f of waiting) {
      const p = f.parent!
      const nearby = open.some((o) => Math.hypot(o.x - f.x, o.z - f.z) < 10)
      if (this.credit >= 1 && !nearby) {
        p.decision = 'open'
        this.credit -= 1
        open.push(p)
      } else p.decision = 'closed'
    }
    const valueByLabel = new Uint8Array(count + 1)
    for (const f of folds) {
      const p = f.parent!
      if (p.decision === 'open') p.gain = Math.min(1, p.gain + dt / 0.16)
      valueByLabel[f.id] = Math.round(255 * p.gain)
    }
    this.parents = this.parents.filter((p) => p.missing < 0.52)
    this.prior.fill(0)
    this.gate.fill(0)
    for (let i = 0; i < cells; i++) {
      const id = labels[i]!,
        p = byLabel[id]?.parent
      if (p) {
        this.prior[i] = p.id
        this.gate[i] = valueByLabel[id]!
      }
    }
  }
}
const directions = [
  [2, 2 * size],
  [2 * size, 2],
  [size + 1, size - 1],
  [size - 1, size + 1]
] as const
