import type { OceanRadiance, OceanSkyConfig } from '../_config/oceanWeatherPresets'
const sat = (x: number) => Math.max(0, Math.min(1, x))
const smooth = (x: number) => {
  const q = sat(x)
  return q * q * (3 - 2 * q)
}
function hash(x: number, y: number) {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263)
  n = Math.imul(n ^ (n >>> 13), 1274126177)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}
function cloudNoise(x: number, y: number) {
  const i = Math.floor(x),
    j = Math.floor(y),
    u = smooth(x - i),
    v = smooth(y - j)
  return (
    (1 - v) * ((1 - u) * hash(i, j) + u * hash(i + 1, j)) +
    v * ((1 - u) * hash(i, j + 1) + u * hash(i + 1, j + 1))
  )
}
export function cloudField(x: number, z: number) {
  const wx = cloudNoise(0.56 * x + 8, 0.56 * z + 21),
    wz = cloudNoise(0.61 * x + 27, 0.61 * z + 3)
  let px = x + 1.05 * wx,
    pz = z + 1.05 * wz,
    sum = 0,
    a = 0.54
  for (let i = 0; i < 5; i++) {
    sum += a * cloudNoise(px, pz)
    const next = 1.78 * px + 0.91 * pz + 13
    pz = -0.91 * px + 1.78 * pz + 7
    px = next
    a *= 0.48
  }
  return sum
}

/** Project the direction onto the cloud layer, foreshortening its pattern towards the horizon. */
export function sampleMarineSky(
  x: number,
  y: number,
  z: number,
  config: OceanSkyConfig
): OceanRadiance {
  const { horizon, zenith, ground, cloudLit, cloudShadow } = config
  if (y < 0) {
    const fade = smooth(-y * 5)
    return horizon.map((h, i) => h + (ground[i]! - h) * fade) as [number, number, number]
  }
  const u = 0.8 * ((2.8 * x) / (0.18 + y) + 4.3) + 2.7,
    v = 0.72 * ((2.8 * z) / (0.18 + y) - 7.6) + 1.3
  const density = cloudField(u, v),
    edge = cloudField(u + 0.19, v + 0.34)
  const cover = smooth((density - 0.29) / 0.33) * smooth(y / 0.095)
  const light = sat(0.72 - 0.71 * smooth((density - 0.4) / 0.2) + 0.95 * (density - edge))
  const rise = smooth(y / 0.32)
  const sunGlow = Math.pow(Math.max(0, -0.05 * x + 0.58 * y + 0.81 * z), 8)
  return horizon.map((h, i) => {
    const air = h + (zenith[i]! - h) * (0.9 * rise + 0.08 * y) + sunGlow * [0.1, 0.09, 0.05][i]!
    const cloud = cloudShadow[i]! + (cloudLit[i]! - cloudShadow[i]!) * light
    return air + (cloud - air) * cover
  }) as [number, number, number]
}
