import type { SceneContext } from '@/scenes/types/SceneContext'
import type { ReportOceanPreparation } from '../rendering/createOceanPresentation'
import { openFFTOceanScene, readOceanFFTResolutionLimit } from '../openFFTOceanScene'
import { mountNavySeaControls } from './mountControls'
import { readNavySeaSettings } from './settings'

export async function loadNavySeaScene(
  { engine, gl }: SceneContext,
  onPreparationChange?: ReportOceanPreparation
) {
  const query = new URLSearchParams(window.location.search)
  const settings = readNavySeaSettings(query)
  const session = openFFTOceanScene(engine, gl.canvas as HTMLCanvasElement, {
    onPreparationChange,
    fftResolutionLimit: readOceanFFTResolutionLimit(query),
    appearance: 'navy-sea',
    navySea: settings,
    mountGUI: (setup, canvas) => mountNavySeaControls(setup, canvas, settings)
  })
  await session.ready
  return () => session.dispose()
}
