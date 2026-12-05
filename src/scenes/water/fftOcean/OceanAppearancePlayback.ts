/** 不含 WebGL 状态的单次模拟输入；渲染仍由现有 ComputePass/ForwardPass 执行。 */
export interface OceanAppearanceStep {
  readonly time: number
  readonly delta: number
  readonly frame: number
}

/**
 * 管理外观比较所需的实时播放与固定历史重放。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][ocean-appearance-fixed-history]
 * 固定 t=5 并不意味着固定泡沫；泡沫还依赖先前执行过哪些帧。
 * freezeAt(5) 要求调用方先清空 GPU 历史，再用同一组 prepared H0 重放 t=3..5。
 * 每次最多返回四个模拟步骤，避免一次同步提交 121 帧阻塞界面。
 * frozen 时返回空数组：继续画同一 GPU 结果，不能继续累积泡沫。
 * 本类不替换随机源，不保存 GPU handle，也不修改 Engine 的帧时钟。
 */
export class OceanAppearancePlayback {
  private stateValue: 'live' | 'warming' | 'frozen' = 'live'
  private timeValue = 0
  private frameValue = 0
  private targetTime = 5
  private warmIndex = 0
  private resetRequired = false

  get state(): 'live' | 'warming' | 'frozen' {
    return this.stateValue
  }

  get time(): number {
    return this.timeValue
  }

  get frame(): number {
    return this.frameValue
  }

  /** 时间以秒计；必须能容纳完整两秒历史。校验失败时保留旧状态。 */
  freezeAt(time: number): void {
    if (!Number.isFinite(time) || time < 2)
      throw new RangeError('Baseline time must be finite and >= 2s')
    this.targetTime = time
    this.warmIndex = 0
    this.resetRequired = true
    this.stateValue = 'warming'
  }

  /** 恢复相邻时间步，不跳转到应用的墙钟时间，也不清空泡沫。 */
  resume(): void {
    this.stateValue = 'live'
  }

  /**
   * 从最近成功提交的步骤恢复播放。生产者可能只完成 advance() 批次的一部分，
   * 取消暖机时不能从尚未成功的批次末尾跳走。原有 resume() 行为不变。
   */
  resumeFrom(time: number, frame: number): void {
    if (!Number.isFinite(time) || time < 0 || !Number.isSafeInteger(frame) || frame < 0) {
      throw new RangeError('Resume requires a finite nonnegative time and a safe frame number')
    }
    this.timeValue = time
    this.frameValue = frame
    this.stateValue = 'live'
  }

  /** 消费一次 GPU 历史重置请求；调用方应复用已有 prepared H0，而不是重新随机采样。 */
  consumeReset(): boolean {
    const result = this.resetRequired
    this.resetRequired = false
    return result
  }

  /** 为本次渲染提供零个、一个或一小批确定的模拟步骤。 */
  advance(deltaSeconds: number): readonly OceanAppearanceStep[] {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0)
      throw new RangeError('Delta must be finite and nonnegative')
    if (this.stateValue === 'frozen') return []
    if (this.stateValue === 'live') {
      this.timeValue += deltaSeconds
      this.frameValue += 1
      return [{ time: this.timeValue, delta: deltaSeconds, frame: this.frameValue }]
    }
    const steps: OceanAppearanceStep[] = []
    while (steps.length < 4 && this.warmIndex <= 120) {
      this.frameValue = this.warmIndex
      this.timeValue = this.targetTime - 2 + this.warmIndex / 60
      steps.push({ time: this.timeValue, delta: 1 / 60, frame: this.frameValue })
      this.warmIndex += 1
    }
    if (this.warmIndex > 120) this.stateValue = 'frozen'
    return steps
  }
}
