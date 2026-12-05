import type { RenderPass } from '@/rendering/passes/RenderPass'
import { OceanWavePlayback, type OceanWavePlaybackSettings } from '../OceanWavePlayback'
import type { OceanSimulationPass } from '../rendering/OceanSimulationPass'

export type { OceanWavePlaybackSettings as SwellSeaPlaybackSettings } from '../OceanWavePlayback'

/** 低日照涌浪跳转时，按 0.125 秒间隔重建最多 12 步白沫历史。 */
export class SwellSeaPlayback extends OceanWavePlayback {
  public override readonly name = 'SwellSeaPlayback'

  constructor(
    simulation: OceanSimulationPass,
    foam: (RenderPass & { reset(): void }) | undefined,
    settings: OceanWavePlaybackSettings,
    publishTime?: (time: number) => void
  ) {
    super(simulation, settings, {
      history: foam && { pass: foam, stepSeconds: 0.125, maxSteps: 12 },
      publishTime
    })
  }
}
