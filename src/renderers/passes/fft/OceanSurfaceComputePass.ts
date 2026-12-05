import { UniformType, type Uniforms } from '@/materials/types/Material'
import type { Vec2 } from '@/math/types/math'
import type { BaseRenderer } from '@/renderers/BaseRenderer'
import type { FrameContext } from '@/renderers/types/FrameContext'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import type { PreparedFFTOceanLayer } from '@/simulation/ocean/fft/types/PreparedFFTOceanLayer'
import type { FFTOceanFoamParameterKey } from '@/simulation/ocean/fft/types/FFTOceanLayerRuntimeConfig'
import { FFTOceanAssemblyStage } from '@/simulation/ocean/gpu/FFTOceanAssemblyStage'
import { FFTOceanIFFTStage } from '@/simulation/ocean/gpu/FFTOceanIFFTStage'
import { captureGLState, restoreGLState } from '@/utils/gl/withCleanGLState'

function createLayer({ evolutionConfig, initialSpectrum, runtimeConfig }: PreparedFFTOceanLayer) {
  return {
    config: { ...evolutionConfig },
    runtime: { ...runtimeConfig },
    ifft: new FFTOceanIFFTStage(evolutionConfig, initialSpectrum),
    assembly: new FFTOceanAssemblyStage(evolutionConfig.fftResolution)
  }
}

/** The material borrows the current outputs. This pass owns the producer and its WebGL1 session. */
export class OceanSurfaceComputePass {
  private readonly gl: WebGLRenderingContext
  private readonly receiver: BaseRenderer
  private readonly backend: WebGL1Backend
  private readonly layers: ReturnType<typeof createLayer>[]

  constructor(
    gl: WebGLRenderingContext,
    prepared: readonly PreparedFFTOceanLayer[],
    receiver: BaseRenderer
  ) {
    this.gl = gl
    this.receiver = receiver
    this.layers = prepared.map(createLayer)
    this.backend = new WebGL1Backend(gl.canvas as HTMLCanvasElement, 'FFT ocean surface')
  }

  execute(context: FrameContext): void {
    this.withComputeState(() => {
      const updates = this.layers.map((layer) => ({
        assembly: layer.assembly,
        input: {
          frame: layer.ifft.generateAtTime(this.backend, context.elapsedTime),
          config: layer.runtime
        }
      }))
      FFTOceanAssemblyStage.updateSurfaceLayers(this.backend, updates, () => this.publish())
      this.producedEpoch = this.backend.resourceEpoch
    })
  }

  private publish(): void {
    const uniforms: Uniforms = {}
    for (const [i, layer] of this.layers.entries()) {
      const maps = layer.assembly.getResult(this.backend)
      for (const [name, texture] of [
        ['uDisplacementMap', maps.displacement],
        ['uGradientMap', maps.gradient],
        ['uDispDerivativeMap', maps.derivatives]
      ] as const) {
        uniforms[name + i] = {
          type: UniformType.TEXTURE_2D,
          value: this.backend.borrowSurfaceTexture(texture)
        }
      }
      uniforms['uLayerSize' + i] = { type: UniformType.ONE_F, value: layer.config.size }
    }
    this.receiver.updateMaterialUniforms(uniforms)
  }

  private producedEpoch: object | null = null
  resetFoamHistory(): void {
    if (!this.producedEpoch || this.producedEpoch !== this.backend.resourceEpoch) return
    this.withComputeState(() => {
      FFTOceanAssemblyStage.updateSurfaceLayers(this.backend, this.layers, () => this.publish())
    })
  }

  private withComputeState(run: () => void): void {
    const gl = this.gl
    const state = captureGLState(gl)
    const depthWrite = gl.getParameter(gl.DEPTH_WRITEMASK) as boolean
    const depthFunc = gl.getParameter(gl.DEPTH_FUNC) as number
    const dither = gl.isEnabled(gl.DITHER)
    const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE) as number
    this.backend.beginLegacyCompute()
    try {
      run()
    } finally {
      if (!gl.isContextLost()) {
        try {
          this.backend.endLegacyCompute()
        } finally {
          restoreGLState(gl, state)
          gl.depthMask(depthWrite)
          gl.depthFunc(depthFunc)
          if (dither) gl.enable(gl.DITHER)
          else gl.disable(gl.DITHER)
          gl.activeTexture(activeTexture)
        }
      }
    }
  }

  setLayerChoppiness(index: number, choppiness: Vec2): void {
    const layer = this.layers[index]
    if (layer) layer.runtime.choppiness = [...choppiness]
  }
  setLayerFoamParameter(index: number, key: FFTOceanFoamParameterKey, value: number): void {
    const layer = this.layers[index]
    if (layer) layer.runtime[key] = value
  }
  rebuildLayerFromPreparedInput(index: number, prepared: PreparedFFTOceanLayer): void {
    const layer = this.layers[index]
    if (!layer) return
    const config = prepared.evolutionConfig
    if (
      config.size !== layer.config.size ||
      config.gravity !== layer.config.gravity ||
      config.fftResolution !== layer.config.fftResolution
    ) {
      console.warn('[FFT ocean] structural change requires a new compute pass')
      return
    }
    layer.ifft.rebuildFromInitialSpectrum(prepared.initialSpectrum)
    layer.runtime = { ...prepared.runtimeConfig }
  }
  dispose(): void {
    for (const layer of this.layers) {
      layer.assembly.dispose()
      layer.ifft.dispose()
    }
    this.backend.dispose()
  }
}
