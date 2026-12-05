import { openSeaAppearance } from './appearance'

export const openSeaView = {
  x: -6,
  z: -3,
  yaw: -0.35,
  pitch: -0.43,
  height: 4.55,
  fov: 63
} as const

export interface OpenSeaView {
  x?: number
  z?: number
  yaw: number
  pitch: number
  height: number
  fov: number
}

export function readOpenSeaSettings(query: URLSearchParams) {
  function number(name: string, fallback: number, min = -Infinity, max = Infinity) {
    const raw = query.get(name)?.trim()
    if (!raw) return fallback
    const value = Number(raw)
    if (!Number.isFinite(value)) return fallback
    const bounded = Math.min(max, Math.max(min, value))
    return Number.isFinite(Math.fround(bounded)) ? bounded : fallback
  }
  const view = {
    x: number('x', openSeaView.x),
    z: number('z', openSeaView.z),
    yaw: number('yaw', openSeaView.yaw, -2 * Math.PI, 2 * Math.PI),
    pitch: number('pitch', openSeaView.pitch, -1.25, 0.88),
    height: number('height', openSeaView.height, 2.4, 8),
    fov: number('fov', openSeaView.fov, 35, 83)
  }
  return {
    view,
    mode: query.get('mode'),
    seed: query.has('seed') ? Number(query.get('seed')) : undefined,
    startTime: number('t', 29, 1.2, 3600),
    paused: query.has('still'),
    riseMeters: number('riseCm', openSeaAppearance.localRiseMeters * 100, 0.5, 10) / 100
  }
}
