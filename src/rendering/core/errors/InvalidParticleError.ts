// [修改 F1 副本依赖] 用项目别名复用同一个错误基类，避免复制出第二份基类构造器。
import { RenderingError } from '@/rendering/core/errors/RenderingError'

/** [新增 P2-validation] 粒子状态、寻址或显示输入错误；释放错误仍沿用 ResourceDisposedError。 */
export class InvalidParticleError extends RenderingError {
  constructor(field: string, reason: string) {
    super(`Particle ${field}: ${reason}`, 'INVALID_PARTICLE', { field, reason })
    this.name = 'InvalidParticleError'
  }
}
