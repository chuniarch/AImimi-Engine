import { Geometry } from '@/rendering/resources/Geometry'
import { Material, type MaterialParameter } from '@/rendering/resources/Material'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import type { Scene } from '@/rendering/scene/Scene'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import stateShader from './foam.frag?raw'

const resolution = 512
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const
const domain = { type: 'vec3', value: [-65, -91, 144] } as const

export function createFoam(scene: Scene, surface: Material) {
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
          wrapS: 'clamp-to-edge',
          wrapT: 'clamp-to-edge'
        }
      })
    )
    const target = scene.retain(
      new RenderTarget({ colors: [{ kind: '2d', texture, mipLevel: 0 }] }, { label })
    )
    return { texture, target, binding: createTextureSamplingBinding(texture) }
  }
  const pair = [history('Surface whitecaps A'), history('Surface whitecaps B')]
  const shaderModule = scene.retain(
    new ShaderModule({
      name: 'Crossing crests and lingering foam',
      language: 'glsl-es-100',
      requiresShaderTextureLod: true,
      vertexSource:
        'attribute vec3 position; varying vec2 uv; void main(){uv=position.xy*.5+.5; gl_Position=vec4(position,1.);}',
      fragmentSource: stateShader
    })
  )
  const material = scene.retain(
    new Material({
      shaderModule,
      state: { depthTest: false, depthWrite: false, cullMode: 'none', dither: false }
    })
  )
  const view = {
    viewMatrix: identity,
    projectionMatrix: identity,
    cameraWorldPosition: [0, 0, 0] as const
  }
  const item = { geometry: quad, material, worldMatrix: identity, castShadow: false }
  let current = 0
  let previousEpoch: object | null = null
  let previousTime = -Infinity
  surface.setParameter('uFoamDomain', domain)

  function layer(i: number) {
    const weight = surface.getParameter('uLayerContribute' + i)
    const chop = surface.getParameter('uLayerChoppiness' + i)
    const period = surface.getParameter('uLayerSize' + i)
    if (weight?.type !== 'float' || chop?.type !== 'vec2' || period?.type !== 'float') {
      throw Error('Missing open-sea FFT layer ' + i)
    }
    return { weight: weight.value, chop: chop.value[0] * weight.value, period: period.value }
  }

  function execute({ backend, frame }: RenderPassContext): undefined {
    surface.setParameter('uRippleTime', { type: 'float', value: frame.timeSeconds })
    const elapsed =
      frame.deltaSeconds > 0 && backend.resourceEpoch === previousEpoch
        ? frame.timeSeconds - previousTime
        : Infinity
    if (elapsed === 0) return
    const previous = pair[current]!,
      next = pair[1 - current]!
    const [a, b, c, small] = [layer(0), layer(1), layer(2), layer(3)]
    const valid = elapsed > 0 && elapsed <= 0.35
    const parameters: Record<string, MaterialParameter> = {
      uPrevious: { type: 'texture2D', value: previous.binding },
      uDomain: domain,
      uDt: { type: 'float', value: valid ? elapsed : 0 },
      uTexel: { type: 'float', value: 1 / resolution },
      uValid: { type: 'float', value: Number(valid) },
      uPeriods: { type: 'vec3', value: [a.period, b.period, c.period] },
      uScale: { type: 'vec3', value: [a.chop, b.chop, c.chop] },
      uWindWeights: { type: 'vec2', value: [b.weight, c.weight] },
      uSmall: { type: 'vec3', value: [small.period, small.weight, small.chop] }
    }
    for (const i of [0, 1, 2, 3])
      parameters['d' + i] = surface.getParameter('uDispDerivativeMap' + i)!
    for (const i of [1, 2, 3]) parameters['h' + i] = surface.getParameter('uDisplacementMap' + i)!
    material.setParameters(parameters)
    backend.withRenderSurface({ surface: { kind: 'render-target', target: next.target } }, () => {
      backend.draw({ item, view })
    })
    backend.generateMipmaps(next.texture)
    surface.setParameter('uBreakers', { type: 'texture2D', value: next.binding })
    current = 1 - current
    previousEpoch = backend.resourceEpoch
    previousTime = frame.timeSeconds
  }
  return { name: 'WaterlineWhitecaps', execute, dispose() {} }
}
