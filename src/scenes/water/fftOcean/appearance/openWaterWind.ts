import { createSeededRandom } from '@/math/createSeededRandom'
import type { InitialSpectrum } from '@/simulation/ocean/fft/InitialSpectrum'

function addMode(
  spectrum: InitialSpectrum,
  x: number,
  z: number,
  amplitude: number,
  phase: number
) {
  const h = spectrum.getH0()
  const n = h.N
  const ix = (x + n) % n,
    iz = (z + n) % n
  const re = h.getReal(iz, ix) + amplitude * Math.cos(phase)
  const im = h.getImag(iz, ix) + amplitude * Math.sin(phase)
  h.set(iz, ix, re, im)
  spectrum.getH0Conj().set((n - iz) % n, (n - ix) % n, re, -im)
}

// Localised wave trains. Their Fourier phases focus at different places and times.
function addPackets(spectrum: InitialSpectrum, period: number, seed: number, shoulders: boolean) {
  const dk = (2 * Math.PI) / period
  const random = createSeededRandom(seed ^ (shoulders ? 0x38c37c61 : 0x548b53f1))
  for (let group = 0; group < (shoulders ? 148 : 74); group++) {
    const x0 = (random() - 0.5) * period,
      z0 = (random() - 0.5) * period
    const phase = random() * 2 * Math.PI
    const heading = shoulders ? (random() < 0.55 ? 33 : 135) : random() < 0.72 ? 104 : 32
    const angle = ((heading + (random() - 0.5) * (shoulders ? 104 : 92)) * Math.PI) / 180
    const tx = Math.cos(angle),
      tz = Math.sin(angle)
    const k0 = (2 * Math.PI) / (shoulders ? 3.7 + random() * 2.7 : 6.1 + random() * 8.5)
    const along = shoulders ? 2.1 + random() * 3.8 : 4.8 + random() * 5.5
    const across = shoulders ? 3.1 + random() * 4.5 : 6.5 + random() * 9
    const height =
      (shoulders ? 0.19 + 0.43 * random() ** 1.7 : 0.38 + 0.59 * random() ** 1.2) *
      (random() < 0.12 ? 1.38 : 1)
    const focusTime = 40 * random() - 6
    const radius = 3.5 / Math.min(along, across)
    const modes: [number, number, number, number, number][] = []
    let sum = 0
    for (
      let z = Math.floor((k0 * tz - radius) / dk);
      z <= Math.ceil((k0 * tz + radius) / dk);
      z++
    ) {
      for (
        let x = Math.floor((k0 * tx - radius) / dk);
        x <= Math.ceil((k0 * tx + radius) / dk);
        x++
      ) {
        const kx = x * dk,
          kz = z * dk,
          k = Math.hypot(kx, kz)
        if (
          Math.abs(x) >= spectrum.getH0().N / 2 ||
          Math.abs(z) >= spectrum.getH0().N / 2 ||
          k < (shoulders ? 0.75 : 0.25) ||
          k > (shoulders ? 2.18 : 1.95)
        )
          continue
        const u = (kx * tx + kz * tz - k0) * along,
          v = (-kx * tz + kz * tx) * across
        const w = Math.exp(-0.5 * (u * u + v * v))
        if (w < 0.002) continue
        modes.push([x, z, kx, kz, w])
        sum += w
      }
    }
    for (const [x, z, kx, kz, w] of modes) {
      const theta = phase - kx * x0 - kz * z0 - Math.sqrt(9.81 * Math.hypot(kx, kz)) * focusTime
      addMode(spectrum, x, z, (height * 0.5 * w) / sum, theta)
    }
  }
}

function addWindRipples(spectrum: InitialSpectrum, period: number, seed: number) {
  const random = createSeededRandom(seed ^ 0x151ab435)
  const modes: [number, number, number, number][] = []
  const dk = (2 * Math.PI) / period
  const limit = Math.min(spectrum.getH0().N / 2 - 1, Math.ceil(24 / dk))
  let slopeEnergy = 0
  for (let z = -limit; z <= limit; z++) {
    for (let x = -limit; x <= limit; x++) {
      const k = dk * Math.hypot(x, z)
      if (k < 5 || k > 24) continue
      const angle = Math.atan2(z, x)
      const spreading =
        0.72 * Math.max(0, Math.cos(angle - 1.94)) ** 4 +
        0.28 * Math.max(0, Math.cos(angle - 0.28)) ** 3
      const envelope = Math.exp(-0.5 * (Math.log(k / 11.5) / 0.4) ** 2)
      const amplitude =
        (Math.sqrt(-2 * Math.log(Math.max(1e-12, random()))) * Math.sqrt(spreading) * envelope) / k
      const phase = 2 * Math.PI * random()
      slopeEnergy += 2 * k * k * amplitude * amplitude
      modes.push([x, z, amplitude, phase])
    }
  }
  const scale = 0.29 / Math.sqrt(slopeEnergy || 1)
  for (const [x, z, amplitude, phase] of modes) addMode(spectrum, x, z, amplitude * scale, phase)
}

export function addOpenWaterWaves(
  spectrum: InitialSpectrum,
  layer: number,
  period: number,
  seed: number
) {
  if (layer === 0) {
    addPackets(spectrum, period, seed, false)
    addPackets(spectrum, period, seed, true)
  }
  if (layer === 2) addWindRipples(spectrum, period, seed)
}
