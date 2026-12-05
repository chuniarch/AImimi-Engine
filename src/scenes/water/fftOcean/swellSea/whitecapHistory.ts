import { Geometry } from '@/rendering/resources/Geometry'
import { Material, type MaterialParameter } from '@/rendering/resources/Material'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import type { Scene } from '@/rendering/scene/Scene'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import fragmentSource from '@/shaders/water/fftOcean/swellSea/whitecap-history.frag?raw'
import { swellSeaAppearance } from './appearance'

const resolution = 512
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const

export function createWhitecapHistoryPass(scene: Scene, surface: Material) {
  const detail = surface.getParameter('uLayerSize1')
  if (detail?.type !== 'float' || !(detail.value > 0)) throw Error('Missing detail-wave period')
  const period = detail.value
  const quad = scene.retain(
    new Geometry({
      attributes: {
        position: new VertexAttribute({
          itemSize: 3,
          data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0])
        })
      }
    })
  )

  function history(label: string) {
    const texture = scene.retain(
      new RenderTexture({
        label,
        production: 'generated-from-base',
        descriptor: {
          dimension: '2d',
          width: resolution,
          height: resolution,
          mipLevelCount: 10,
          storage: { format: 'rgba', type: 'float32' },
          colorSpace: 'data'
        },
        defaultSampler: {
          magFilter: 'linear',
          minFilter: 'linear-mipmap-linear',
          wrapS: 'repeat',
          wrapT: 'repeat'
        }
      })
    )
    const target = scene.retain(
      new RenderTarget({ colors: [{ kind: '2d', texture, mipLevel: 0 }] }, { label })
    )
    return { texture, target, binding: createTextureSamplingBinding(texture) }
  }
  const pair = [history('Detail foam A'), history('Detail foam B')]
  const shaderModule = scene.retain(
    new ShaderModule({
      name: 'Detail breakers',
      language: 'glsl-es-100',
      requiresShaderTextureLod: true,
      vertexSource:
        'attribute vec3 position; varying vec2 uv; void main(){uv=position.xy*.5+.5; gl_Position=vec4(position,1.);}',
      fragmentSource
    })
  )
  const material = scene.retain(
    new Material({
      shaderModule,
      state: { depthTest: false, depthWrite: false, cullMode: 'none', dither: false }
    })
  )
  material.setParameters({
    uBreakingCompressionScale: {
      type: 'float',
      value: swellSeaAppearance.breakingCompressionScale
    },
    uLocalRiseRangeMeters: { type: 'vec2', value: swellSeaAppearance.localRiseRangeMeters },
    uFoamResidueDecayRate: {
      type: 'float',
      value: Math.LN2 / swellSeaAppearance.foamResidueHalfLife
    }
  })
  const view = {
    viewMatrix: identity,
    projectionMatrix: identity,
    cameraWorldPosition: [0, 0, 0] as const
  }
  const item = { geometry: quad, material, worldMatrix: identity, castShadow: false }
  let current = 0
  let previousEpoch: object | null = null
  let previousTime = -Infinity
  let previousSpacing = 0

  function execute({ backend, frame }: RenderPassContext): undefined {
    const sameContext = previousEpoch === backend.resourceEpoch
    const spacing = surface.getParameter('uCrestSpacing')
    if (spacing?.type !== 'float' || !(spacing.value > 0)) throw Error('Missing crest spacing')
    const scale = spacing.value
    const worldPeriod = period * scale
    const elapsed = frame.timeSeconds - previousTime
    const sameField = sameContext && previousSpacing === scale
    if (sameField && Math.abs(elapsed) < 1e-6) return
    const valid = sameField && elapsed > 0 && elapsed <= 0.45
    const previous = pair[current]!
    const next = pair[1 - current]!
    const chop = surface.getParameter('uLayerChoppiness1')
    const derivatives = surface.getParameter('uDispDerivativeMap1')
    const displacement = surface.getParameter('uDisplacementMap1')
    if (
      chop?.type !== 'vec2' ||
      derivatives?.type !== 'texture2D' ||
      displacement?.type !== 'texture2D'
    )
      throw Error('Missing detail-wave inputs for foam history')
    const parameters: Record<string, MaterialParameter> = {
      uPrevious: { type: 'texture2D', value: previous.binding },
      uDerivatives: derivatives,
      uDisplacement: displacement,
      uChop: { type: 'vec2', value: [chop.value[0] / scale, chop.value[1] / scale] },
      uPeriod: { type: 'float', value: worldPeriod },
      uDt: { type: 'float', value: valid ? elapsed : 0 },
      uTexel: { type: 'float', value: 1 / resolution },
      uValid: { type: 'float', value: Number(valid) }
    }
    material.setParameters(parameters)
    backend.withRenderSurface({ surface: { kind: 'render-target', target: next.target } }, () => {
      backend.draw({ item, view })
    })
    backend.generateMipmaps(next.texture)
    if (!sameField)
      surface.setParameter('uFoamDomain', { type: 'vec3', value: [0, 0, worldPeriod] })
    surface.setParameter('uBreakers', { type: 'texture2D', value: next.binding })
    current = 1 - current
    previousEpoch = backend.resourceEpoch
    previousSpacing = scale
    previousTime = frame.timeSeconds
  }
  return {
    name: 'DetailWhitecaps',
    execute,
    reset() {
      previousEpoch = null
    },
    dispose() {} // The owning scene retains both history targets and their attachments.
  }
}
