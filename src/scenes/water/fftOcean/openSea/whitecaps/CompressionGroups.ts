// The field is a 128 m square sampled every 0.5 m. One group is an eight-connected
// component of the measured compressive source. A group owns one air reservoir.
export const size = 256
const count = size * size
function soft(lo: number, hi: number, x: number) {
  const u = Math.min(1, Math.max(0, (x - lo) / (hi - lo)))
  return u * u * (3 - 2 * u)
}

// Compare opposite sides so a sloping but locally flat patch is not read as
// a narrow compression ridge. The directional probes are fixed in metres.
function crossRidge(source: Uint8Array, index: number, offset: number) {
  return source[index]! - 0.5 * (source[index - offset]! + source[index + offset]!)
}

// A connected wave can feed a small fold from its whole air supply, or a
// major breaker from its advancing part. Both use the same labels and motion.
class AirReservoirs {
  private previousAir = new Float32Array(count)
  private previousGain = new Float32Array(count)
  private previousOn = new Uint8Array(count)
  public air = new Float32Array(count)
  public gain = new Float32Array(count)
  public on = new Uint8Array(count)

  begin(groups: number) {
    this.air.fill(0, 0, groups + 1)
    this.gain.fill(0, 0, groups + 1)
    this.on.fill(0, 0, groups + 1)
  }

  inherit(id: number, parent: number, share: number) {
    this.air[id] = Math.max(this.air[id]!, share * this.previousAir[parent]!)
    this.gain[id] = Math.max(this.gain[id]!, share ** 0.32 * this.previousGain[parent]!)
    if (share > 0.32 && this.previousOn[parent]) this.on[id] = 1
  }

  set(id: number, air: number, active: boolean, recovery: number, release: number) {
    this.air[id] = air
    this.on[id] = Number(active)
    const gain = this.gain[id]!
    this.gain[id] = active ? gain + (1 - gain) * recovery : gain * release
  }

  finish() {
    ;[this.air, this.previousAir] = [this.previousAir, this.air]
    ;[this.gain, this.previousGain] = [this.previousGain, this.gain]
    ;[this.on, this.previousOn] = [this.previousOn, this.on]
  }
}

export class CompressionGroups {
  private previous = new Int32Array(count)
  private labels = new Int32Array(count)
  private source = new Uint8Array(count)
  private smooth = new Uint8Array(count)
  private lastSource = new Uint8Array(count)
  private growing = new Float32Array(count)
  private activeArea = new Float32Array(count)
  private front = new Float32Array(count)
  private queue = new Int32Array(count)
  private area = new Int32Array(count)
  private mass = new Float32Array(count)
  private oldArea = new Int32Array(count)
  private readonly advancingAir = new AirReservoirs()
  private readonly wholeAir = new AirReservoirs()
  public readonly groupGate = new Uint8Array(count)
  private previousCount = 0
  public readonly gate = new Uint8Array(count)
  public components = 0

  // These borrowed arrays describe the latest completed water-domain update.
  // An independent birth model can share the exact connected source labels.
  get sourceGroups() {
    return { labels: this.previous, values: this.source, count: this.components }
  }

  update(packed: Uint8Array, dt: number) {
    for (let z = 0; z < size; z++)
      for (let x = 0; x < size; x++) {
        const tile = (z >> 1) * (size / 2) + (x >> 1)
        this.source[z * size + x] = packed[tile * 4 + (z % 2) * 2 + (x % 2)]!
      }
    this.labels.fill(0)
    this.area.fill(0, 0, this.components + 1)
    this.mass.fill(0, 0, this.components + 1)
    const source = this.source,
      smooth = this.smooth
    smooth.set(source)
    for (let z = 1; z < size - 1; z++)
      for (let x = 1; x < size - 1; x++) {
        const i = z * size + x
        smooth[i] =
          (12 * source[i]! +
            source[i - 1]! +
            source[i + 1]! +
            source[i - size]! +
            source[i + size]! +
            8) >>
          4
      }
    // Keep the recent increase in compression at the same water coordinate.
    // An advancing packet sweeps this signal along one flank; the interior of
    // yesterday's wide white patch does not qualify merely by staying high.
    const growIn = 1 - Math.exp(-dt / 0.15)
    const growOut = 1 - Math.exp(-dt / 0.34)
    for (let i = 0; i < count; i++) {
      const growth = Math.min(
        1,
        Math.max(0, (source[i]! - this.lastSource[i]!) / (255 * Math.max(0.025, dt)))
      )
      const previous = this.growing[i]!
      this.growing[i] = previous + (growth - previous) * (growth > previous ? growIn : growOut)
    }
    // Compression ridges can fork, turn and widen within the same event.
    // Measure the best opposing shoulder difference over a metre and the
    // truly advancing portion, then keep a little width in their overlap.
    this.front.fill(0)
    for (let z = 2; z < size - 2; z++)
      for (let x = 2; x < size - 2; x++) {
        const i = z * size + x
        if (smooth[i]! < 8) continue
        const a = smooth[i]!
        const ridge =
          Math.max(
            0,
            crossRidge(smooth, i, 2),
            crossRidge(smooth, i, 2 * size),
            crossRidge(smooth, i, size + 1),
            crossRidge(smooth, i, size - 1)
          ) / 255
        const growth = this.growing[i]!
        const edge = soft(0.055, 0.4, growth) * soft(0.075, 0.36, a / 255)
        const spine = soft(0.085, 0.53, ridge) * soft(0.065, 0.32, growth + 0.15 * ridge)
        this.front[i] = Math.min(1, edge * (0.45 + 0.55 * soft(0.025, 0.29, ridge)) + 0.43 * spine)
      }
    let groups = 0
    for (let i = 0; i < count; i++) {
      if (smooth[i]! < 13 || this.labels[i]) continue
      const id = ++groups
      let read = 0,
        write = 1,
        air = 0,
        advancing = 0
      this.labels[i] = id
      this.queue[0] = i
      while (read < write) {
        const j = this.queue[read++]!,
          x = j % size,
          z = Math.floor(j / size)
        air += source[j]!
        advancing += source[j]! * this.front[j]!
        for (let nz = Math.max(0, z - 1); nz <= Math.min(size - 1, z + 1); nz++) {
          for (let nx = Math.max(0, x - 1); nx <= Math.min(size - 1, x + 1); nx++) {
            const k = nz * size + nx
            if (this.labels[k] || smooth[k]! < 13) continue
            this.labels[k] = id
            this.queue[write++] = k
          }
        }
      }
      this.area[id] = write
      this.mass[id] = (air * 0.25) / 255
      this.activeArea[id] = (advancing * 0.25) / 255
    }
    // Estimate the backwards translation of 16x16 tiles by matching their actual
    // previous injection pattern. Small offsets are preferred in smooth water.
    const tiles = size / 16
    const dx = new Int8Array(tiles * tiles),
      dz = new Int8Array(tiles * tiles)
    for (let bz = 0; bz < tiles; bz++)
      for (let bx = 0; bx < tiles; bx++) {
        const x0 = bx * 16,
          z0 = bz * 16
        let activity = 0
        for (let z = 2; z < 14; z += 3)
          for (let x = 2; x < 14; x += 3) activity += source[(z + z0) * size + x + x0]!
        if (activity < 35) continue
        let best = Infinity
        for (let v = -2; v <= 2; v++)
          for (let u = -2; u <= 2; u++) {
            let score = (Math.abs(u) + Math.abs(v)) * 4
            for (let z = 2; z < 14; z += 3)
              for (let x = 2; x < 14; x += 3) {
                const i = (z + z0) * size + x + x0
                score += Math.abs(source[i]! - this.lastSource[i + v * size + u]!)
              }
            if (score < best) {
              best = score
              dx[bz * tiles + bx] = u
              dz[bz * tiles + bx] = v
            }
          }
      }
    const pairs = new Map<number, number>(),
      stride = this.previousCount + 1
    for (let i = 0; i < count; i++) {
      const id = this.labels[i]
      if (!id) continue
      const x = i % size,
        z = Math.floor(i / size),
        tile = (z >> 4) * tiles + (x >> 4)
      const ox = x + dx[tile]!,
        oz = z + dz[tile]!
      if (ox < 0 || oz < 0 || ox >= size || oz >= size) continue
      const parent = this.previous[oz * size + ox]
      if (!parent) continue
      const key = id * stride + parent
      pairs.set(key, (pairs.get(key) ?? 0) + 1)
    }
    const front = this.advancingAir,
      whole = this.wholeAir
    whole.begin(groups)
    front.begin(groups)
    for (const [key, overlap] of pairs) {
      const id = Math.floor(key / stride),
        parent = key % stride
      if (overlap < 2 || overlap < 0.22 * Math.min(this.area[id]!, this.oldArea[parent]!)) continue
      const share = Math.min(1, overlap / Math.max(2, this.oldArea[parent]!)) ** 0.6
      front.inherit(id, parent, share)
      whole.inherit(id, parent, share)
    }
    const recovery = 1 - Math.exp(-dt / 0.18),
      release = Math.exp(-dt / 0.33),
      retention = 0.855 ** (dt / 0.1)
    for (let id = 1; id <= groups; id++) {
      const weighted = this.mass[id]!,
        mean = weighted / (this.area[id]! * 0.25)
      const frontMass = this.activeArea[id]!
      const air = front.air[id]! * retention + dt * (0.42 * weighted + 0.58 * frontMass)
      const inject =
        (air > 1.22 && weighted > 2.3 && frontMass > 1.1 && mean > 0.24) ||
        (frontMass > 6.4 && mean > 0.31)
      const active = inject || !!(front.on[id] && air > 0.53 && weighted > 0.83 && frontMass > 0.28)
      front.set(id, air, active, recovery, release)
      const volume = whole.air[id]! * retention + dt * weighted
      const feeds =
        (volume > 0.58 && weighted > 0.87 && mean > 0.19) || (weighted > 7.5 && mean > 0.28)
      whole.set(
        id,
        volume,
        feeds || !!(whole.on[id] && volume > 0.21 && weighted > 0.19),
        recovery,
        release
      )
    }
    for (let i = 0; i < count; i++) {
      let g = front.gain[this.labels[i]!]!
      let groupGain = whole.gain[this.labels[i]!]!
      if (!this.labels[i] && smooth[i]) {
        const x = i % size,
          z = Math.floor(i / size)
        for (let nz = Math.max(0, z - 1); nz <= Math.min(size - 1, z + 1); nz++)
          for (let nx = Math.max(0, x - 1); nx <= Math.min(size - 1, x + 1); nx++) {
            const label = this.labels[nz * size + nx]!
            g = Math.max(g, front.gain[label]!)
            groupGain = Math.max(groupGain, whole.gain[label]!)
          }
        const margin = Math.min(1, smooth[i]! / 13)
        g *= margin
        groupGain *= margin
      }
      this.gate[i] = Math.round(255 * g * this.front[i]!)
      this.groupGate[i] = Math.round(255 * groupGain)
    }
    this.components = groups
    this.previousCount = groups
    ;[this.labels, this.previous] = [this.previous, this.labels]
    front.finish()
    whole.finish()
    ;[this.area, this.oldArea] = [this.oldArea, this.area]
    this.lastSource.set(source)
  }
}
