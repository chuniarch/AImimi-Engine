import { ForwardPass } from '@/rendering/passes/ForwardPass'
import type { RenderPass } from '@/rendering/passes/RenderPass'
import type { OceanEnvironment } from './OceanEnvironment'

export type OceanPreparationStage = 'sky-and-foam' | 'sky' | 'foam' | 'ready'
export type ReportOceanPreparation = (stage: OceanPreparationStage) => void

/** 预热照常推进 FFT 和白沫历史；只有完整海面才提交到屏幕。 */
export function createOceanPresentation(
  waves: RenderPass,
  sky: Pick<OceanEnvironment, 'ready' | 'lastBakeError'>,
  foam: { readonly ready: boolean } | undefined,
  report?: ReportOceanPreparation
): { waves: RenderPass; surface: RenderPass } {
  const forward = new ForwardPass()
  let liveClockStarted = false
  let stage: OceanPreparationStage | undefined

  function publish(next: OceanPreparationStage) {
    if (next === stage) return
    stage = next
    report?.(next)
  }

  return {
    waves: {
      name: waves.name,
      execute(context) {
        // 首帧之后的第一个引擎步长包含首次绘制的耗时，从再下一次 tick 开始计入播放。
        // 白沫历史在此期间仍按各自的固定采样时间重放。
        const visible = stage === 'ready' && sky.ready && (foam?.ready ?? true)
        if (visible && liveClockStarted) return waves.execute(context)
        liveClockStarted = visible
        return waves.execute({ ...context, frame: { ...context.frame, deltaSeconds: 0 } })
      },
      dispose: () => waves.dispose()
    },
    surface: {
      name: forward.name,
      execute(context) {
        const foamReady = foam?.ready ?? true
        if (!sky.ready) {
          if (sky.lastBakeError) throw sky.lastBakeError
          publish(foamReady ? 'sky' : 'sky-and-foam')
        } else if (!foamReady) {
          publish('foam')
        } else {
          forward.execute(context)
          publish('ready')
        }
      },
      dispose: () => forward.dispose()
    }
  }
}
