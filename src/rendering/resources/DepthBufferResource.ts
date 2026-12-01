import { Resource } from '@/rendering/core/Resource'
import { InvalidDepthBufferResourceError } from '@/rendering/core/errors/InvalidDepthBufferResourceError'
import {
  textureDiagnosticLabel,
  textureDimension,
  textureKnownFields,
  textureLabel,
  textureRecord,
  type TextureErrorFactory
} from './textureResourceValidation'

export interface DepthBufferOptions {
  readonly label: string
  readonly width: number
  readonly height: number
}

/**
 * 固定尺寸depth16逻辑存储，不是Texture、不允许交给sampler。
 * [DESIGN-WEIGHT:3][depth-buffer-owned-storage]
 * WebGL1DepthBufferManager 按需创建 renderbuffer。尺寸改变时，所有者创建并替换深度资源。
 * label及固定元数据保留用于清理后诊断，使用入口仍需assertUsable。
 */
export class DepthBufferResource extends Resource {
  protected override readonly resourceType = 'DepthBufferResource'
  public readonly label: string
  public readonly width: number
  public readonly height: number
  public readonly format = 'depth16' as const

  constructor(options: DepthBufferOptions) {
    super()
    const label = textureDiagnosticLabel(options?.label)
    const error: TextureErrorFactory = (field, reason, details) =>
      new InvalidDepthBufferResourceError(label, field, reason, details)
    const input = textureRecord(options, 'options', error)
    textureKnownFields(input, ['label', 'width', 'height'], 'options', error)
    this.label = textureLabel(input.label, error)
    this.width = textureDimension(input.width, 'width', error)
    this.height = textureDimension(input.height, 'height', error)
  }

  /** 深度数据只在 GPU 上。资源清理需要等所有释放监听器成功返回。 */
  protected override disposeCPUData(): void {}
}

/** 工厂与constructor共享唯一实现，不增加Resource包装层。 */
export function createDepthBufferResource(options: DepthBufferOptions): DepthBufferResource {
  return new DepthBufferResource(options)
}
