import { CubeTexture } from '@/rendering/resources/CubeTexture'
import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import { Resource } from '@/rendering/core/Resource'
import {
  CleanupFailureError,
  RenderTargetUnavailableError,
  type CleanupFailure
} from '@/rendering/core/errors'
import type { RenderTexture } from '@/rendering/resources/RenderTexture'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { EnvironmentBaseBake } from './EnvironmentBaseBake'
import { EnvironmentBrdfLutBake, type EnvironmentBrdfLutOptions } from './EnvironmentBrdfLutBake'
import {
  EnvironmentPrefilterBake,
  type EnvironmentPrefilterOptions
} from './EnvironmentPrefilterBake'
import { loadEnvironmentSource, type EnvironmentSourceConfig } from './loadEnvironmentSource'

export interface EnvironmentBakePipelineOptions {
  readonly skyboxFaceSize?: number
  readonly prefilter?: Partial<EnvironmentPrefilterOptions>
  readonly brdfLut?: EnvironmentBrdfLutOptions
}

export interface EnvironmentBakeResult {
  readonly skybox: RenderTexture
  readonly prefilteredEnvironment: RenderTexture
  readonly brdfLUT: RenderTexture
  readonly maxReflectionLod: number
}

export interface EnvironmentBakeLease {
  /** 每帧借用前复检 Backend 代次，失效时返回 null。 */
  getResult(): EnvironmentBakeResult | null
  /** 消费者换绑后归还，重复调用无副作用。 */
  release(): void
}

/** 生产顺序的逆序回收，失败时保留尚未完成的子项。 */
class EnvironmentBakeBatch extends Resource {
  protected override readonly resourceType = 'EnvironmentBakeBatch'
  public readonly children: Resource[] = []
  public readers = 0

  protected override disposeCPUData(): void {
    while (this.children.length > 0) {
      const child = this.children[this.children.length - 1]!
      if (!child.tryDispose()) {
        throw new RenderTargetUnavailableError(this.resourceType, 'child cleanup is pending')
      }
      this.children.pop()
    }
  }
}

interface PublishedBake {
  readonly backend: RenderBackend
  readonly epoch: object
  readonly batch: EnvironmentBakeBatch
  readonly result: EnvironmentBakeResult
}

async function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * 只在三个生产者完成且请求仍有效时替换整组环境。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][environment-bake-atomic-publication]
 * 文件输入归请求持有，直接传入的 DataTexture2D/CubeTexture 由调用者持有。
 * 发布与回收分别执行。消费者先换绑，再归还旧租约并收集退役批次。
 */
export class EnvironmentBakePipeline extends Resource {
  protected override readonly resourceType = 'EnvironmentBakePipeline'
  private readonly skyboxFaceSize: number
  private readonly prefilter: EnvironmentPrefilterOptions
  private readonly brdfLut: EnvironmentBrdfLutOptions
  private pending: AbortController | null = null
  private activeRequests = 0
  private current: PublishedBake | null = null
  private readonly retired = new Set<EnvironmentBakeBatch>()

  constructor(options: EnvironmentBakePipelineOptions = {}) {
    super()
    const { skyboxFaceSize = 256, prefilter, brdfLut } = options
    const { faceSize = 256, ...prefilterOptions } = prefilter ?? {}
    this.skyboxFaceSize = skyboxFaceSize
    this.prefilter = { ...prefilterOptions, faceSize }
    this.brdfLut = { ...brdfLut }
  }

  async bake(
    backend: RenderBackend,
    input: DataTexture2D | CubeTexture | EnvironmentSourceConfig,
    signal?: AbortSignal
  ): Promise<void> {
    this.assertUsable()
    signal?.throwIfAborted()
    const epoch = backend.resourceEpoch
    if (!backend.ready || epoch === null) {
      throw new RenderTargetUnavailableError(this.resourceType, 'backend is not ready')
    }

    const request = new AbortController()
    const previous = this.pending
    const batch = new EnvironmentBakeBatch()
    this.pending = request
    this.activeRequests += 1
    const forwardAbort = () => request.abort(signal?.reason)
    const assertCurrent = () => {
      request.signal.throwIfAborted()
      this.assertUsable()
      if (this.pending !== request) {
        throw new RenderTargetUnavailableError(this.resourceType, 'request superseded')
      }
      if (!backend.ready || backend.resourceEpoch !== epoch) {
        throw new RenderTargetUnavailableError(
          this.resourceType,
          'backend epoch changed during bake'
        )
      }
    }

    try {
      signal?.addEventListener('abort', forwardAbort, { once: true })
      if (signal?.aborted) forwardAbort()
      previous?.abort(new RenderTargetUnavailableError(this.resourceType, 'request superseded'))
      assertCurrent()

      const borrowed = input instanceof DataTexture2D || input instanceof CubeTexture
      const source = borrowed ? input : await loadEnvironmentSource(input, request.signal)
      if (!borrowed) batch.children.push(source)
      assertCurrent()
      const base = new EnvironmentBaseBake(source, this.skyboxFaceSize)
      batch.children.push(base)
      base.execute(backend, request.signal)
      if (!borrowed) {
        // 源图只用于 base pass。成功后立即交还解码像素和上传资源。
        if (!source.tryDispose()) {
          throw new RenderTargetUnavailableError(
            this.resourceType,
            'decoded source cleanup is pending'
          )
        }
        batch.children.shift()
      }

      // 调度只发生在完整 pass 之间，任何 SurfaceScope 都已退出。
      await nextTask()
      assertCurrent()
      const prefilter = new EnvironmentPrefilterBake(base, this.prefilter)
      batch.children.push(prefilter)
      prefilter.execute(backend, request.signal)

      await nextTask()
      assertCurrent()
      const lut = new EnvironmentBrdfLutBake(this.brdfLut)
      batch.children.push(lut)
      lut.execute(backend, request.signal)

      const result = Object.freeze({
        skybox: base.getResult(backend),
        prefilteredEnvironment: prefilter.getResult(backend),
        brdfLUT: lut.getResult(backend),
        maxReflectionLod: prefilter.maxReflectionLod
      })
      assertCurrent()
      if (this.current) this.retired.add(this.current.batch)
      this.current = { backend, epoch, batch, result }
    } catch (error) {
      this.retired.add(batch)
      try {
        this.collectBatch(batch)
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'environment bake and cleanup failed')
      }
      throw error
    } finally {
      signal?.removeEventListener('abort', forwardAbort)
      this.activeRequests -= 1
      if (this.pending === request) this.pending = null
    }
  }

  private isAvailable(published: PublishedBake): boolean {
    const { backend, epoch, result } = published
    return (
      !this.disposed &&
      backend.ready &&
      backend.resourceEpoch === epoch &&
      !result.skybox.disposed &&
      !result.prefilteredEnvironment.disposed &&
      !result.brdfLUT.disposed
    )
  }

  /** 获取当前整组租约。已借出的旧租约可使用到归还或设备代次失效。 */
  acquireResult(backend: RenderBackend): EnvironmentBakeLease | null {
    const published = this.current
    if (published?.backend !== backend || !this.isAvailable(published)) return null

    let held: PublishedBake | null = published
    published.batch.readers += 1
    return {
      getResult: () => (held && this.isAvailable(held) ? held.result : null),
      release: () => {
        if (held) {
          held.batch.readers -= 1
          held = null
        }
      }
    }
  }

  private collectBatch(batch: EnvironmentBakeBatch): void {
    if (batch.readers === 0 && batch.tryDispose()) this.retired.delete(batch)
  }

  /** 回收已归还租约的批次。各批次独立重试，失败可由调用者处理。 */
  collectRetired(): void {
    const failures: CleanupFailure[] = []
    for (const batch of [...this.retired]) {
      try {
        this.collectBatch(batch)
      } catch (cause) {
        failures.push({ phase: 'owner-child', label: 'retired environment bake', cause })
      }
    }
    if (failures.length > 0) throw new CleanupFailureError(this.resourceType, failures)
  }

  protected override disposeCPUData(): void {
    const pending = this.pending
    this.pending = null
    pending?.abort(new RenderTargetUnavailableError(this.resourceType, 'pipeline disposed'))
    if (this.current) {
      this.retired.add(this.current.batch)
      this.current = null
    }
    this.collectRetired()
    if (this.activeRequests > 0 || this.retired.size > 0) {
      throw new RenderTargetUnavailableError(
        this.resourceType,
        'bake requests or result leases are pending'
      )
    }
  }
}
