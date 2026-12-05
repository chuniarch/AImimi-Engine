import type { OceanRadiance } from '../_config/oceanWeatherPresets'
import { cloudField } from '../appearance/marineSky'
import { openSeaAppearance } from './appearance'

const cloudBanks = [
  [0.08, 0.48, 0.54, 0.365],
  [-0.28, 0.34, 0.33, 0.231],
  [0.39, 0.39, 0.263, 0.242],
  [-0.44, 0.245, 0.2, 0.118],
  [-0.145, 0.246, 0.285, 0.144],
  [0.19, 0.32, 0.248, 0.229],
  [0.47, 0.27, 0.185, 0.103],
  [0.98, 0.46, 0.3, 0.255],
  [1.1, 0.23, 0.28, 0.14],
  [-1.22, 0.49, 0.32, 0.31],
  [1.82, 0.5, 0.62, 0.35],
  [2.44, 0.34, 0.48, 0.24],
  [-2.55, 0.38, 0.59, 0.25],
  [-0.78, 0.055, 0.22, 0.029],
  [0.96, 0.105, 0.18, 0.065],
  [-1.48, 0.12, 0.17, 0.08]
] as const

// Angular cloud banks form a continuous panorama for both the background and reflection.
export function openSeaSky(direction: OceanRadiance): OceanRadiance {
  const length = Math.hypot(...direction),
    x = direction[0] / length,
    y = direction[1] / length,
    z = direction[2] / length
  const mix = (a: number, b: number, t: number) => a + (b - a) * t
  const blend = (a: OceanRadiance, b: OceanRadiance, t: number): OceanRadiance => [
    mix(a[0], b[0], t),
    mix(a[1], b[1], t),
    mix(a[2], b[2], t)
  ]
  const ease = (a: number, b: number, t: number) => {
    const f = Math.max(0, Math.min(1, (t - a) / (b - a)))
    return f * f * (3 - 2 * f)
  }
  const sunward = ease(-0.51, 0.76, z)
  const horizon = blend(
      openSeaAppearance.horizonTint,
      openSeaAppearance.sunwardHorizonTint,
      sunward
    ),
    under: OceanRadiance = [0.013, 0.058, 0.086]
  if (y < 0) return blend(horizon, under, ease(0, 0.38, -y))
  const elevation = Math.asin(y),
    angle = Math.atan2(z, x)
  const high = ease(0.005, 0.41, elevation),
    clear = blend(horizon, openSeaAppearance.skyZenithTint, high)
  const warp = cloudField(x * 5.4 + z * 2.2 + 6, 9 + elevation * 7 + z * 3)
  const fine = cloudField(x * 16 - z * 7 + 4, 22 + elevation * 19 + z * 9)
  const shelves = cloudField(z * 5 + x * 3, elevation * 35 + x * 1.7 + 18)

  let outer = -4,
    weightedLight = 0,
    weight = 0
  for (const [center, alt, rw, rh] of cloudBanks) {
    const da = Math.atan2(Math.sin(angle - center), Math.cos(angle - center))
    const dx = da / rw,
      dz = (elevation - alt) / rh
    outer = Math.max(outer, 1 - Math.sqrt(dx * dx + dz * dz))
    const depth = 1 - dx * dx - dz * dz
    const w = Math.exp(Math.min(0, depth) * 18) * (0.045 + Math.max(0, depth))
    const illumination = 0.49 + 0.48 * dx + 0.37 * dz - 0.29 * Math.sqrt(Math.max(0, depth))
    weightedLight += w * illumination
    weight += w
  }
  outer += (warp - 0.5) * 0.46 + (fine - 0.5) * 0.22
  const coverage = ease(-0.06, 0.058, outer)
  const blueFloor = blend([0.065, 0.173, 0.23], [0.057, 0.127, 0.18], ease(0.035, 0.46, elevation))
  const litSide = ease(
    0.12,
    0.88,
    weightedLight / Math.max(0.0001, weight) + 0.48 * (warp - 0.47) + 0.21 * (fine - 0.5)
  )
  const bands = ease(0.36, 0.65, shelves + 0.13 * warp - 0.06)
  const cloud = blend(
    blueFloor,
    [0.61, 0.7, 0.74],
    Math.min(0.9, 0.64 * litSide + 0.17 * sunward + 0.076 * bands)
  )
  const haze = ease(0.008, 0.028, elevation) * (1 - ease(0.037, 0.115, elevation))
  const distant = cloudField(15 * z + 6 * x, 4 + 39 * elevation + 3 * x)
  const behind = blend(clear, [0.33, 0.5, 0.56], 0.22 * haze * ease(0.41, 0.62, distant))
  return blend(behind, cloud, coverage)
}
