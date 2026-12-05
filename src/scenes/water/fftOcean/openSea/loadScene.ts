import type { SceneContext } from '@/scenes/types/SceneContext'
import type { ReportOceanPreparation } from '../rendering/createOceanPresentation'
import { openFFTOceanScene, readOceanFFTResolutionLimit } from '../openFFTOceanScene'
import { mountOpenSeaControls } from './mountControls'
import { readOpenSeaSettings } from './settings'

export async function loadOpenSeaScene(
  { engine, gl }: SceneContext,
  onPreparationChange?: ReportOceanPreparation
) {
  const query = new URLSearchParams(window.location.search)
  const settings = readOpenSeaSettings(query)
  const session = openFFTOceanScene(engine, gl.canvas as HTMLCanvasElement, {
    onPreparationChange,
    fftResolutionLimit: readOceanFFTResolutionLimit(query),
    appearance: 'open-sea',
    seed: settings.seed,
    openSea: {
      startTime: settings.startTime,
      paused: settings.paused,
      riseMeters: settings.riseMeters
    },
    mountGUI: (setup, canvas) => mountOpenSeaControls(setup, canvas, settings.view, settings.mode)
  })
  await session.ready
  return () => session.dispose()
}
