import { swellSeaAppearance } from './appearance'

// Linear radiance shared by the visible cube and the water's environment bake.
// The narrow disc provides the visible sun. Its reflection is integrated by the water BRDF.
const elevation = (swellSeaAppearance.sunElevationDegrees * Math.PI) / 180
const azimuth = (swellSeaAppearance.sunAzimuthDegrees * Math.PI) / 180
export const swellSeaSunDirection: [number, number, number] = [
  Math.sin(azimuth) * Math.cos(elevation),
  Math.sin(elevation),
  -Math.cos(azimuth) * Math.cos(elevation)
]

export function sampleSwellSeaSky(x: number, y: number, z: number): [number, number, number] {
  const [lx, ly, lz] = swellSeaSunDirection
  const { skyZenithTint, sunDiskRadiance } = swellSeaAppearance
  const alignment = Math.min(1, Math.max(-1, x * lx + y * ly + z * lz))
  const sunward = Math.max(0, (x * lx + z * lz) / Math.max(0.001, Math.hypot(x, z)))
  const height = Math.max(0, y)
  const dust = Math.exp(-7.4 * height)
  const haze = Math.exp(-2.5 * height)
  const aureole = Math.exp(-14 * (1 - alignment))
  const innerGlow = Math.exp(-112 * (1 - alignment))
  const diskAngle = Math.acos(alignment)
  const disk = Math.max(0, Math.min(1, (0.011 - diskAngle) / 0.005))
  const air = Math.exp(12 * Math.min(0, y))
  return [
    air *
      (skyZenithTint[0] +
        0.2 * haze +
        (0.18 + 0.46 * sunward) * dust +
        1.17 * aureole +
        1.8 * innerGlow +
        sunDiskRadiance[0] * disk),
    air *
      (skyZenithTint[1] +
        0.2 * haze +
        (0.07 + 0.2 * sunward) * dust +
        0.62 * aureole +
        1.48 * innerGlow +
        sunDiskRadiance[1] * disk),
    air *
      (skyZenithTint[2] +
        0.22 * haze -
        (0.13 + 0.22 * sunward) * dust +
        0.2 * aureole +
        0.87 * innerGlow +
        sunDiskRadiance[2] * disk)
  ]
}
