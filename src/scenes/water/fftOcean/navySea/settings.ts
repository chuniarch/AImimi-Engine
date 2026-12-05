import type { NavySeaPreset } from './waves'

export const navySeaView = {
  x: 1.5,
  z: 4,
  height: 4.75,
  yaw: 2.35,
  pitch: -0.165,
  fov: 52
} as const
export const navySeaStartTime = 12
export const sideLightFrame = {
  time: 24,
  view: { ...navySeaView, yaw: -0.32, pitch: -0.245 }
} as const
export const overheadView = { height: 34, pitch: -1.32, yaw: 0, fov: 59 } as const

export const navySeaStages = [
  { id: 'both', label: '全部四层', slots: [0, 1, 2, 3] },
  { id: 'broad', label: '仅 256 米层', slots: [0] },
  { id: 'main', label: '256 + 64 米层', slots: [0, 1] },
  { id: 'crossing', label: '256 + 64 + 16 米层', slots: [0, 1, 2] },
  { id: 'wind', label: '仅 64 米层', slots: [1] },
  { id: 'chop', label: '仅 16 米层', slots: [2] },
  { id: 'ripples', label: '仅 4 米层', slots: [3] }
]
export const navySeaModes = [
  { id: '0', label: '水面 + 稀疏白沫' },
  { id: '2', label: '原水面 · 无沫' },
  { id: '1', label: '几何灰模' },
  { id: '5', label: '太阳高光' },
  { id: '6', label: '关透青' },
  { id: '7', label: '透青分布' },
  { id: '8', label: '仅看白沫分布' }
]

export function readNavySeaSettings(query: URLSearchParams) {
  function number(key: string, fallback: number, min = -Infinity, max = Infinity) {
    const input = query.get(key)?.trim()
    if (!input) return fallback
    const n = Number(input)
    if (!Number.isFinite(n)) return fallback
    const bounded = Math.max(min, Math.min(n, max))
    return Number.isFinite(Math.fround(bounded)) ? bounded : fallback
  }
  const preset: NavySeaPreset = query.get('sea') === 'storm' ? 'storm' : 'june'
  return {
    preset,
    startTime: number('t', navySeaStartTime, 0, 1e8),
    paused: query.has('still'),
    stage: navySeaStages.find((stage) => stage.id === query.get('stage'))?.id ?? 'both',
    mode: navySeaModes.find((mode) => mode.id === query.get('mode'))?.id ?? '0',
    view: {
      x: number('x', navySeaView.x),
      z: number('z', navySeaView.z),
      yaw: number('yaw', navySeaView.yaw, -1e8, 1e8),
      pitch: number('pitch', navySeaView.pitch, -1.35, 0.85),
      fov: number('fov', navySeaView.fov, 32, 86),
      height: number('eye', navySeaView.height, 2, 38)
    }
  }
}
