import { afterEach, describe, expect, it, vi } from 'vitest'
import { InitialSpectrum } from '@/simulation/ocean/fft/InitialSpectrum'
import { prepareFFTOceanLayer } from '@/simulation/ocean/fft/prepareFFTOceanLayer'
import type { FFTOceanLayerPreparationInput } from '@/simulation/ocean/fft/types/FFTOceanLayerPreparationInput'
import type { Spectrum } from '@/simulation/ocean/spectrums/Spectrum'
import type { SpectrumEvaluationContext } from '@/simulation/ocean/spectrums/types/SpectrumEvaluationContext'

const CONTEXT: Readonly<SpectrumEvaluationContext> = Object.freeze({
  size: 64,
  gravity: 9.81
})

const CONSTANT_SPECTRUM: Spectrum = {
  calculateH0Magnitude: () => 1
}

function createPreparationInput(amplitude?: number): FFTOceanLayerPreparationInput {
  return {
    context: CONTEXT,
    evolutionConfig: {
      size: 64,
      fftResolution: 2,
      gravity: 9.81
    },
    initialSpectrumConfig: amplitude === undefined ? {} : { amplitude },
    runtimeConfig: {
      choppiness: [1, 1],
      foamDecayRate: 0.05,
      foamAdd: 0.1,
      foamBias: 0.2,
      foamPower: 1.5
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('prepareFFTOceanLayer', () => {
  it('只输出 ComputePass 需要的窄配置和初始频谱', () => {
    const input = createPreparationInput()

    const prepared = prepareFFTOceanLayer(input, CONSTANT_SPECTRUM)

    expect(prepared.evolutionConfig).toEqual({
      size: 64,
      fftResolution: 2,
      gravity: 9.81
    })

    expect(prepared.runtimeConfig).toEqual({
      choppiness: [1, 1],
      foamDecayRate: 0.05,
      foamAdd: 0.1,
      foamBias: 0.2,
      foamPower: 1.5
    })

    expect(prepared.initialSpectrum).toBeInstanceOf(InitialSpectrum)

    expect(Object.keys(prepared).sort()).toEqual([
      'evolutionConfig',
      'initialSpectrum',
      'runtimeConfig'
    ])
  })

  it('使用输入中的 context 对每个非 DC 采样点求值', () => {
    const receivedContexts: SpectrumEvaluationContext[] = []

    const spectrum: Spectrum = {
      calculateH0Magnitude: (_kx, _kz, context) => {
        receivedContexts.push(context)
        return 1
      }
    }

    const prepared = prepareFFTOceanLayer(createPreparationInput(), spectrum)

    expect(prepared.initialSpectrum.getH0().N).toBe(2)

    // N=2 一共有四个采样点，InitialSpectrum 会跳过 DC 点。
    expect(receivedContexts).toHaveLength(3)
    expect(receivedContexts).toEqual([CONTEXT, CONTEXT, CONTEXT])
  })

  it('把 initialSpectrumConfig.amplitude 应用到生成的 h0', () => {
    let randomCallCount = 0

    vi.spyOn(Math, 'random').mockImplementation(() => {
      const isBoxMullerRadiusInput = randomCallCount % 2 === 0
      randomCallCount += 1

      // sqrt(-2 * ln(exp(-0.5))) = 1
      // cos(2π * 0.5) = -1；0.5 属于 Math.random 合法的 [0,1)。
      return isBoxMullerRadiusInput ? Math.exp(-0.5) : 0.5
    })

    const prepared = prepareFFTOceanLayer(createPreparationInput(2), CONSTANT_SPECTRUM)

    // spectrum=1、amplitude=2、Gaussian=-1：
    // h0 的实部 = -2 / sqrt(2) = -sqrt(2)
    expect(prepared.initialSpectrum.getH0().getReal(0, 1)).toBeCloseTo(-Math.SQRT2, 5)
  })

  /**
   * @remarks
   * [DESIGN-WEIGHT:3][fft-spectrum-random-injection]
   * 防止装配函数接受回调却忘记传给 InitialSpectrum，导致 seed 在入口失效。
   */
  it('将调用者的随机源原样传入，不回退到全局 Math.random', () => {
    const globalRandom = vi.spyOn(Math, 'random').mockReturnValue(0.25)
    const random = vi.fn(() => 0.5)
    const prepared = prepareFFTOceanLayer(createPreparationInput(), CONSTANT_SPECTRUM, random)
    expect(random).toHaveBeenCalledTimes(12)
    expect(globalRandom).not.toHaveBeenCalled()
    expect(prepared.initialSpectrum.getH0().getReal(0, 1)).toBeCloseTo(-Math.sqrt(Math.log(2)), 6)
  })

  /**
   * @remarks
   * [DESIGN-WEIGHT:3][fft-spectrum-random-injection]
   * 只有省略参数或传入 undefined 才使用默认随机源。
   * 防止装配层用 random ?? Math.random 掩盖显式传入的非法 null。
   */
  it('显式非法随机源不能被装配层替换为全局随机源', () => {
    const globalRandom = vi.spyOn(Math, 'random').mockReturnValue(0.25)

    expect(() =>
      prepareFFTOceanLayer(
        createPreparationInput(),
        CONSTANT_SPECTRUM,
        null as unknown as () => number
      )
    ).toThrow(TypeError)
    expect(globalRandom).not.toHaveBeenCalled()
  })

  /**
   * @remarks
   * [DESIGN-WEIGHT:3][fft-spectrum-random-injection]
   * 随机源失效时必须让装配失败，不能吞掉异常并重新生成另一片海面。
   * 检查错误对象身份，防止包装或替换错误导致上层丢失原始诊断信息。
   */
  it('随机源抛错时保留同一个错误对象，不静默回退', () => {
    const globalRandom = vi.spyOn(Math, 'random').mockReturnValue(0.25)
    const failure = new Error('random source unavailable')
    let caught: unknown

    try {
      prepareFFTOceanLayer(createPreparationInput(), CONSTANT_SPECTRUM, () => {
        throw failure
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBe(failure)
    expect(globalRandom).not.toHaveBeenCalled()
  })
})
