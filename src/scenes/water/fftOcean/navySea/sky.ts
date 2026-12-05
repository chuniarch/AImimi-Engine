import { navySeaAppearance } from './appearance'

// A low warm sun, with a cool cloud shelf outside the opening.
// Inputs are unit world directions. The result is linear radiance for both the sky and its reflection.
const azimuth = (navySeaAppearance.sunAzimuthDegrees * Math.PI) / 180
const elevation = (navySeaAppearance.sunElevationDegrees * Math.PI) / 180
export const navySeaSunDirection: [number, number, number] = [
  Math.sin(azimuth) * Math.cos(elevation),
  Math.sin(elevation),
  -Math.cos(azimuth) * Math.cos(elevation)
]

function smooth(low: number, high: number, value: number) {
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)))
  return t * t * (3 - 2 * t)
}

function hash(x: number, z: number) {
  let h = Math.imul(x, 1597334677) ^ Math.imul(z, 3812015801)
  h = Math.imul(h ^ (h >>> 16), 2246822507)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}

function noise(x: number, z: number) {
  const ix = Math.floor(x),
    iz = Math.floor(z)
  const dx = x - ix,
    dz = z - iz
  const fx = dx * dx * (3 - 2 * dx),
    fz = dz * dz * (3 - 2 * dz)
  const a = hash(ix, iz),
    b = hash(ix + 1, iz)
  const c = hash(ix, iz + 1),
    d = hash(ix + 1, iz + 1)
  return (a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz
}

// Project onto a gently curved deck so the pattern stays finite at the horizon.
// Two tilted octaves break up the edge and the shaded underside of the shelf.
function cloudDepth(x: number, z: number) {
  return (
    0.53 * noise(x, z) +
    0.28 * noise(2.17 * x + 0.7 * z + 8.4, -0.65 * x + 2.13 * z - 4.2) +
    0.14 * noise(4.2 * x - 1.5 * z - 5.1, 1.35 * x + 4.3 * z + 9.3) +
    0.05 * noise(10.3 * x, 10.3 * z)
  )
}

export function sampleNavySeaSky(x: number, y: number, z: number): [number, number, number] {
  const [lx, ly, lz] = navySeaSunDirection
  const { skyZenithTint } = navySeaAppearance
  const h = Math.max(0, y)
  const towardSun = Math.max(0, (x * lx + z * lz) / Math.max(0.001, Math.hypot(x, z)))
  const horizon = Math.exp(-5.3 * h)
  const towardOpening = towardSun ** 5
  const projection = 1 / (0.16 + h)
  const field = cloudDepth(
    (0.89 * x + 0.45 * z) * projection * 2.15 + 15.1,
    (-0.45 * x + 0.89 * z) * projection * 2.75 - 9.6
  )
  const opening = towardOpening * Math.exp(-((h - ly) ** 2) / 0.019)
  const opacity = 0.74 * smooth(0.32, 0.73, field + 0.09 - 0.42 * opening)
  const cloudLight = 1 - 0.51 * smooth(0.3, 0.78, field)
  const warmHaze = towardOpening * horizon
  const alignment = Math.min(1, x * lx + y * ly + z * lz)
  // The cube contains the extended aureole; the directional light supplies the
  // compact solar source in the water BRDF so its energy is counted once.
  const glow =
    (1 - opacity) *
    (0.73 * Math.exp(-15 * (1 - alignment)) + 1.54 * Math.exp(-190 * (1 - alignment)))
  // The lower hemisphere stands in for indirect reflection off neighbouring wave faces.
  const lowerHorizon = Math.exp(5 * Math.min(0, y))
  const mixSky = (clear: number, cloud: number, below: number) =>
    below + lowerHorizon * ((1 - opacity) * clear + opacity * cloud * cloudLight - below)
  return [
    mixSky(
      skyZenithTint[0] + 0.34 * horizon + 0.56 * warmHaze + 1.12 * glow,
      0.32 + 0.68 * warmHaze,
      0.06
    ),
    mixSky(
      skyZenithTint[1] + 0.27 * horizon + 0.26 * warmHaze + 0.76 * glow,
      0.4 + 0.35 * warmHaze,
      0.084
    ),
    mixSky(
      skyZenithTint[2] + 0.14 * horizon + 0.04 * warmHaze + 0.38 * glow,
      0.52 + 0.11 * warmHaze,
      0.112
    )
  ]
}
