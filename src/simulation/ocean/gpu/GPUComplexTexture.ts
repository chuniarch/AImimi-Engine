import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import { RenderTargetUnavailableError } from '@/rendering/core/errors'
import { RenderTexture } from '@/rendering/resources/RenderTexture'

declare const brand: unique symbol

/** 借用某次 GPU 生产的复数场；不能用裸纹理或复制对象替代。 */
export interface GPUComplexTexture {
  readonly [brand]: true
}

/** 生产者重建或关闭时撤销内容资格；不写像素、不接管资源释放。 */
export function invalidateGPUComplexTextures(textures: readonly RenderTexture[]): void {
  for (const texture of textures) {
    if (!(texture instanceof RenderTexture)) throw new TypeError('expected RenderTexture')
    if (writing.has(texture))
      throw new RenderTargetUnavailableError(texture.label, 'production is already running')
  }
  for (const texture of textures) latest.delete(texture)
}

interface Batch {
  readonly backend: RenderBackend
  readonly epoch: object
  readonly textures: readonly RenderTexture[]
  published: boolean
}
const latest = new WeakMap<RenderTexture, Batch>()
const writing = new WeakSet<RenderTexture>()
const receipts = new WeakMap<GPUComplexTexture, { batch: Batch; texture: RenderTexture }>()

function assertCurrent(batch: Batch, backend: RenderBackend): void {
  if (batch.backend !== backend || !backend.ready || backend.resourceEpoch !== batch.epoch)
    throw new RenderTargetUnavailableError('ocean/gpu-complex', 'backend epoch unavailable')
  for (const texture of batch.textures) {
    texture.assertUsable()
    if (latest.get(texture) !== batch)
      throw new RenderTargetUnavailableError(texture.label, 'production batch was superseded')
  }
}

/**
 * 同步提交完整的一批输出后发布凭据；支持一次 MRT 提交产生四个复数场。
 *
 * 所有重写必须经过此入口；submit 必须完整写入每个成员，不得启动异步工作。
 * 不验证像素或等待 GPU fence：生产者负责有限值与全图覆盖，消费者负责布局。
 * 开始写入即撤销旧批次，失败不回滚像素、不恢复旧凭据。纹理始终由生产者持有。
 */
export function produceGPUComplexTextures(
  backend: RenderBackend,
  textures: readonly RenderTexture[],
  submit: () => undefined
): readonly GPUComplexTexture[] {
  if (!Array.isArray(textures) || textures.length === 0)
    throw new TypeError('textures must be a nonempty array')
  if (typeof submit !== 'function') throw new TypeError('submit must be a function')
  const entries: readonly unknown[] = textures
  const members: RenderTexture[] = []
  const seen = new Set<RenderTexture>()
  for (const texture of [...entries]) {
    if (!(texture instanceof RenderTexture)) throw new TypeError('expected RenderTexture')
    texture.assertUsable()
    if (seen.has(texture)) throw new TypeError('duplicate production texture')
    if (writing.has(texture))
      throw new RenderTargetUnavailableError(texture.label, 'production is already running')
    seen.add(texture)
    members.push(texture)
  }
  const epoch = backend.resourceEpoch
  if (!backend.ready || epoch === null)
    throw new RenderTargetUnavailableError('ocean/gpu-complex', 'backend epoch unavailable')
  const batch: Batch = { backend, epoch, textures: Object.freeze(members), published: false }
  for (const texture of members) {
    latest.set(texture, batch)
    writing.add(texture)
  }
  try {
    assertCurrent(batch, backend)
    if (submit() !== undefined) throw new TypeError('submit must synchronously return undefined')
    assertCurrent(batch, backend)
    const result = members.map((texture) => {
      const receipt = Object.freeze({}) as GPUComplexTexture
      receipts.set(receipt, { batch, texture })
      return receipt
    })
    batch.published = true
    return Object.freeze(result)
  } finally {
    for (const texture of members) writing.delete(texture)
  }
}

/** 消费时重新核对整批有效期，不把 resourceEpoch 当作内容已生产的证明。 */
export function readGPUComplexTexture(
  backend: RenderBackend,
  input: GPUComplexTexture
): RenderTexture {
  const receipt = receipts.get(input)
  if (!receipt) throw new TypeError('input must be a GPUComplexTexture production receipt')
  if (!receipt.batch.published)
    throw new RenderTargetUnavailableError(receipt.texture.label, 'production is incomplete')
  assertCurrent(receipt.batch, backend)
  return receipt.texture
}
