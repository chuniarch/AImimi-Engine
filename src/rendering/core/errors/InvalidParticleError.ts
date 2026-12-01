import { RenderingError } from '@/rendering/core/errors/RenderingError'

/** 粒子状态、寻址或显示输入错误；释放错误仍沿用 ResourceDisposedError。 */
export class InvalidParticleError extends RenderingError {
  constructor(field: string, reason: string) {
    super(`Particle ${field}: ${reason}`, 'INVALID_PARTICLE', { field, reason })
    this.name = 'InvalidParticleError'
  }
}
