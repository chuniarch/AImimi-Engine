import type { SceneContext } from '@/scenes/types/SceneContext'
import type { ReportOceanPreparation } from '../rendering/createOceanPresentation'
import { openFFTOceanScene, readOceanFFTResolutionLimit } from '../openFFTOceanScene'
import { mountSwellSeaControls } from './mountControls'
import { readSwellSeaSettings } from './settings'

/** 低日照涌浪与开阔海面共用 Engine 的画布、渲染会话和场景生命周期。 */
export async function loadSwellSeaScene(
  { engine, gl }: SceneContext,
  onPreparationChange?: ReportOceanPreparation
) {
  const query = new URLSearchParams(window.location.search)
  const settings = readSwellSeaSettings(query)
  const session = openFFTOceanScene(engine, gl.canvas as HTMLCanvasElement, {
    onPreparationChange,
    fftResolutionLimit: readOceanFFTResolutionLimit(query),
    appearance: 'swell-sea',
    swellSeaPlayback: { startTime: settings.startTime, paused: settings.paused },
    mountGUI: (setup, canvas) => mountSwellSeaControls(setup, canvas, settings)
  })
  await session.ready
  return () => session.dispose()
}
