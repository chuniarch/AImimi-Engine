import { mat4 } from 'gl-matrix'
import { InvalidDeferredLightingError } from '@/rendering/core/errors/InvalidDeferredLightingError'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import type { DirectionalLightSnapshot } from '@/rendering/frame/LightFrameSnapshot'
import type { ViewState } from '@/rendering/frame/ViewState'
import type { RenderTargetAttachmentRef } from '@/rendering/resources/RenderTarget'
import { DirectionalLightShadow } from '@/rendering/shadows/DirectionalLightShadow'

/** 一次 Lighting 提交借用的阴影输入；矩阵是副本，source/map 不转移所有权。 */
export interface DeferredShadowInput {
  readonly source: DirectionalLightShadow
  readonly targetRevision: number
  readonly blockVersion: number
  readonly map: RenderTargetAttachmentRef
  readonly viewToLightClip: readonly number[]
  readonly bias: number
}

/**
 * 检查读取阴影输入之后，其存储和发布参数是否又发生变化。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][deferred-shadow-publication-boundary]
 * 用在进入默认输出 scope 后、draw 前，防止入口同步回调 resize 或撤销发布。
 * 传入帧上下文时同时复核生产者的帧与设备代次凭证。
 *
 * @throws InvalidDeferredLightingError 目标 revision 或参数块 version 已改变。
 */
export function assertDeferredShadowInputCurrent(
  input: DeferredShadowInput,
  context?: RenderPassContext
): void {
  input.source.assertUsable()
  const target = input.source.target
  const block = input.source.block
  if (
    target.revision !== input.targetRevision ||
    block.version !== input.blockVersion ||
    (context !== undefined && !input.source.hasPublishedResult(context))
  ) {
    throw new InvalidDeferredLightingError('shadow', 'published input changed before draw')
  }
}

/**
 * 从 ShadowMapPass 已发布的参数中取得阴影输入，并转换观察空间。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][deferred-shadow-view-to-light]
 * GBuffer 保存 positionView。先 inverse(cameraView) 还原世界坐标，再乘
 * lightProjection × lightView，因此最终矩阵是 lightVP × inverse(cameraView)。
 * 每帧在 CPU 算一次；fragment shader 对每个像素只做一次矩阵乘向量。
 * 使用 block 中真正生产时的矩阵/bias，不重新读取可变 settings。
 *
 * [DESIGN-WEIGHT:3][deferred-shadow-publication-boundary]
 * 全零 lightVP 表示尚未发布或已被撤销，开启阴影时必须拒绝它。
 * 必须在同一次同步 Pipeline 中按 ShadowMapPass → GBufferPass → Lighting 执行，
 * 且生产失败立即中止后续 Pass。Lighting 在借用输入后必须用当前帧上下文校验凭证。
 *
 * @param light - 本帧零/一盏方向光的快照。
 * @param view - 本帧用于 GBuffer 的相机数据。
 * @returns 无灯或关闭投影时为 null；否则返回冻结的借用描述。
 * @throws InvalidDeferredLightingError 缺失发布结果、相机不可逆或 Float32 运算溢出。
 */
export function readDeferredShadowInput(
  light: DirectionalLightSnapshot | undefined,
  view: ViewState
): DeferredShadowInput | null {
  if (!light?.castShadow) return null
  const source = light.shadow?.resource
  if (!(source instanceof DirectionalLightShadow)) {
    throw new InvalidDeferredLightingError('shadow', 'requires a DirectionalLightShadow')
  }
  const target = source.target
  const block = source.block
  const targetRevision = target.revision
  const blockVersion = block.version
  const matrix = block.get('uLightViewProjection')
  const bias = block.get('uShadowBias')
  if (matrix?.type !== 'mat4' || bias?.type !== 'float') {
    throw new InvalidDeferredLightingError('shadow.block', 'requires published matrix and bias')
  }
  if (matrix.value.every((value) => value === 0)) {
    throw new InvalidDeferredLightingError('shadow.block', 'shadow result has not been published')
  }

  const inverseView = new Float32Array(16)
  if (mat4.invert(inverseView, view.viewMatrix) === null || !inverseView.every(Number.isFinite)) {
    throw new InvalidDeferredLightingError('viewMatrix', 'requires a finite Float32 inverse')
  }
  const viewToLightClip = new Float32Array(16)
  mat4.multiply(viewToLightClip, new Float32Array(matrix.value), inverseView)
  if (!viewToLightClip.every(Number.isFinite)) {
    throw new InvalidDeferredLightingError('shadow.matrix', 'view-to-light product overflowed')
  }
  const input: DeferredShadowInput = Object.freeze({
    source,
    targetRevision,
    blockVersion,
    map: target.getColorAttachment(0),
    viewToLightClip: Object.freeze(Array.from(viewToLightClip)),
    bias: bias.value
  })
  assertDeferredShadowInputCurrent(input)
  return input
}
