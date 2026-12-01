import { EngineError } from '@/errors/EngineError/BaseError'

/** [新增 F4] P2G 输入或工作区不满足传输契约；不归入 WebGL 错误族。 */
export class InvalidParticleToGridError extends EngineError {
  /** @param fieldName 输入字段或阶段。 @param reason 可读原因；修正后才适合重试。 */
  constructor(fieldName: string, reason: string) {
    super(`Invalid particle-to-grid ${fieldName}: ${reason}`, 'INVALID_PARTICLE_TO_GRID', {
      context: Object.freeze({ fieldName, reason }),
      recoverable: true
    })
    this.name = 'InvalidParticleToGridError'
  }
}
