/** Linear radiance for both the visible sky and the sea reflection. The broad low
 * cloud bank lies above a darker, nearly neutral marine horizon. */
export function sampleWaterlineSky(x: number, y: number, z: number): [number, number, number] {
  const azimuthLength = Math.max(0.001, Math.hypot(x, z))
  const west = Math.pow(Math.max(0, (-0.98 * x - 0.2 * z) / azimuthLength), 1.15)
  const elevation = Math.max(y, 0)
  const air = Math.exp(-5 * elevation)
  const cloudBank = air - Math.exp(-15 * elevation)
  const below = Math.exp(3 * Math.min(0, y))
  const veil = 0.008 * Math.sin(5.2 * x + 3.5 * y - 2.9 * z) * Math.sin(3.1 * z - 2.3 * y)
  function radiance(zenith: number, horizon: number, cloud: number) {
    return below * (zenith + (horizon - zenith) * air + cloud * cloudBank + veil)
  }
  return [
    radiance(0.044 + 0.244 * west, 0.196 + 0.201 * west, 0.395 + 0.058 * west),
    radiance(0.121 + 0.277 * west, 0.201 + 0.176 * west, 0.467 - 0.006 * west),
    radiance(0.268 + 0.315 * west, 0.227 + 0.139 * west, 0.332 - 0.101 * west)
  ]
}
