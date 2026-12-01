import { EngineError } from '@/errors/EngineError/BaseError'

/**
 * [新增 F3] MAC 网格的尺寸、坐标或地址不满足数值存储契约。
 * @remarks
 * 仿真不依赖 rendering 错误族；复用项目 EngineError 的 code/context 结构。
 * recoverable 表示调用者可以修正输入，不表示原样重试会自动成功。
 */
export class InvalidMacGridError extends EngineError {
  /** @param fieldName 出错的配置或查询字段。 @param reason 可读原因。 */
  constructor(fieldName: string, reason: string) {
    super(`Invalid MAC grid ${fieldName}: ${reason}`, 'INVALID_MAC_GRID', {
      context: Object.freeze({ fieldName, reason }),
      recoverable: true
    })
    this.name = 'InvalidMacGridError'
  }
}
