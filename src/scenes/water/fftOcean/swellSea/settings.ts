import { crestHeightBand } from './waves'

export const swellSeaView = { x: 1.5, z: 4, height: 5.2, yaw: 0, pitch: -0.27, fov: 51 } as const
export type SwellSeaView = Record<keyof typeof swellSeaView, number>

export const markedView = { ...swellSeaView, yaw: -0.12963, pitch: -0.283, fov: 40.14 }
export const markedTime = 46.6
const distanceViews = {
  sun: { time: 25.3, view: { ...swellSeaView, yaw: -0.661854, pitch: -0.325061, fov: 40.5229 } },
  back: { time: 56.9, view: { ...swellSeaView, yaw: 0.96239, pitch: -0.316633, fov: 39.9313 } },
  crest35: { time: 35.1, view: { ...swellSeaView, yaw: -0.44833, pitch: -0.269013, fov: 35.4624 } }
}

export function readSwellSeaSettings(query: URLSearchParams) {
  const preset = query.get('distanceView')
  const distanceView =
    preset === 'sun' || preset === 'back' || preset === 'crest35'
      ? distanceViews[preset]
      : undefined
  const marked = query.has('crestFrame') || query.has('foamFrame')
  return {
    startTime: distanceView?.time ?? (marked ? markedTime : 12),
    paused: Boolean(distanceView) || marked || query.has('still'),
    view: distanceView?.view ?? (marked ? markedView : swellSeaView),
    mode: query.has('crestFrame') ? 2 : 0,
    farGain: query.has('fullHeight') ? 1 : crestHeightBand.farGain
  }
}
