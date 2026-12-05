import type { RenderPass } from '@/rendering/passes/RenderPass'
import type { RenderBackend } from '@/rendering/backend/RenderBackend'
import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { Material, type MaterialParameter } from '@/rendering/resources/Material'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { createTextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import type { Scene } from '@/rendering/scene/Scene'
import type { OceanSimulationPass } from '../rendering/OceanSimulationPass'
import { openSeaAppearance } from './appearance'
import { BreakingFronts } from './whitecaps/BreakingFronts'
import { size as trackingResolution } from './whitecaps/CompressionGroups'
import lipSource from '@/shaders/water/fftOcean/openSea/whitecap-history.frag?raw'
import supportSource from '@/shaders/water/fftOcean/openSea/whitecap-support.frag?raw'
import residueSource from '@/shaders/water/fftOcean/openSea/whitecap-residue.frag?raw'
import transport from '@/shaders/water/fftOcean/openSea/whitecap-transport.glsl?raw'

const resolution = 512
const packedSize = trackingResolution / 2
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const
const view = {
  viewMatrix: identity,
  projectionMatrix: identity,
  cameraWorldPosition: [0, 0, 0] as const
}
const vertex =
  'attribute vec3 position; varying vec2 uv; void main(){uv=position.xy*.5+.5; gl_Position=vec4(position,1.);}'
const domain = { type: 'vec3', value: [-70, -67, 128] } as const
const lip = lipSource.replace('// INCLUDE whitecap-transport.glsl', transport)
const residue = residueSource.replace('// INCLUDE whitecap-transport.glsl', transport)

// Four half-metre samples fit one RGBA8 readback pixel. CPU tracking runs at
// most ten times per simulated second; the water and foam still move every frame.
const packSource = `#extension GL_EXT_shader_texture_lod : require
precision highp float;
uniform highp sampler2D uSupport;
void main(){
    vec2 p = (2.*floor(gl_FragCoord.xy)+.5)/${trackingResolution}.;
    vec2 h = vec2(1./${trackingResolution}.,0.);
    gl_FragColor = vec4(texture2DLodEXT(uSupport,p,1.).a,texture2DLodEXT(uSupport,p+h,1.).a,
                        texture2DLodEXT(uSupport,p+h.yx,1.).a,texture2DLodEXT(uSupport,p+h+h.yx,1.).a);
}`

interface WhitecapHistoryAppearance {
  readonly breakingCompression: number
  readonly foamResidueHalfLife: number
}

export function createWhitecapHistoryPass(
  scene: Scene,
  surface: Material,
  simulation: OceanSimulationPass,
  riseMeters: number,
  appearance: WhitecapHistoryAppearance = openSeaAppearance
): RenderPass & { reset(): void } {
  const geometry = scene.retain(
    new Geometry({
      attributes: {
        position: new VertexAttribute({
          itemSize: 3,
          data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0])
        })
      }
    })
  )
  function itemFor(label: string, fragmentSource: string) {
    const shaderModule = scene.retain(
      new ShaderModule({
        name: 'open-sea/' + label,
        language: 'glsl-es-100',
        requiresShaderTextureLod: true,
        vertexSource: vertex,
        fragmentSource
      })
    )
    const material = scene.retain(
      new Material({
        shaderModule,
        state: { depthTest: false, depthWrite: false, cullMode: 'none', dither: false }
      })
    )
    return { geometry, material, worldMatrix: identity, castShadow: false }
  }
  function targetFor(label: string, packed = false) {
    const size = packed ? packedSize : resolution
    const texture = scene.retain(
      new RenderTexture({
        label,
        production: packed ? 'manual' : 'generated-from-base',
        descriptor: {
          dimension: '2d',
          width: size,
          height: size,
          mipLevelCount: packed ? 1 : 10,
          storage: { format: 'rgba', type: packed ? 'uint8' : 'float32' },
          colorSpace: 'data'
        },
        defaultSampler: {
          magFilter: packed ? 'nearest' : 'linear',
          minFilter: packed ? 'nearest' : 'linear-mipmap-linear',
          wrapS: 'clamp-to-edge',
          wrapT: 'clamp-to-edge'
        }
      })
    )
    const target = scene.retain(
      new RenderTarget({ colors: [{ kind: '2d', texture, mipLevel: 0 }] }, { label })
    )
    const parameter = { type: 'texture2D', value: createTextureSamplingBinding(texture) } as const
    return { target, texture, parameter }
  }
  function historyField(label: string, shader: string) {
    const item = itemFor(label, shader)
    const targets = [targetFor(label + '-a'), targetFor(label + '-b')]
    let current = 0
    return (backend: RenderBackend, inputs: Record<string, MaterialParameter>) => {
      const next = targets[1 - current]!
      item.material.setParameters({ ...inputs, uPrevious: targets[current]!.parameter })
      backend.withRenderSurface({ surface: { kind: 'render-target', target: next.target } }, () => {
        backend.draw({ item, view })
      })
      backend.generateMipmaps(next.texture)
      current = 1 - current
      return next.parameter
    }
  }
  const potential = historyField('breaking-potential', lip)
  const support = historyField('connected-breakers', supportSource)
  const front = historyField('advancing-front', '#define TRACKED_FRONT\n' + lip)
  const film = historyField('whitecap-film', residue)
  const readTarget = targetFor('packed-breaker-support', true).target
  const pack = itemFor('sample-breakers', packSource)
  const packed = new Uint8Array(packedSize * packedSize * 4)
  const gates = new Uint8Array(trackingResolution * trackingResolution * 4)
  let tracker = new BreakingFronts()
  let mask: DataTexture2D | undefined
  let epoch: object | null = null
  let lastTime = -Infinity,
    lastTrack = -Infinity
  surface.setParameter('uFoamDomain', domain)

  function track(backend: RenderBackend, field: MaterialParameter, dt: number) {
    if (!backend.readTargetRGBA8) throw new Error('Open sea breaking fronts require RGBA8 readback')
    pack.material.setParameter('uSupport', field)
    backend.withRenderSurface({ surface: { kind: 'render-target', target: readTarget } }, () => {
      backend.draw({ item: pack, view })
    })
    backend.readTargetRGBA8(readTarget, packed)
    tracker.update(packed, dt)
    for (let i = 0; i < tracker.gate.length; i++) {
      gates[4 * i] = tracker.groupGate[i]!
      gates[4 * i + 1] = tracker.gate[i]!
      gates[4 * i + 2] = tracker.shortGate[i]!
    }
    const next = new DataTexture2D({
      label: 'breaker-front-mask',
      storage: { format: 'rgba', type: 'uint8' },
      colorSpace: 'data',
      source: { width: trackingResolution, height: trackingResolution, data: gates },
      sampler: {
        minFilter: 'linear',
        magFilter: 'linear',
        wrapS: 'clamp-to-edge',
        wrapT: 'clamp-to-edge'
      }
    })
    const old = mask
    mask = next
    old?.dispose()
  }
  function inputs(dt: number) {
    const weights: number[] = [],
      scales: number[] = [],
      periods: number[] = []
    const values: Record<string, MaterialParameter> = {
      uDt: { type: 'float', value: dt },
      uValid: { type: 'float', value: Number(dt > 0) },
      uDomain: domain,
      uTexel: { type: 'float', value: 1 / resolution },
      uRiseOverrideMeters: { type: 'float', value: riseMeters },
      uBreakingCompression: { type: 'float', value: appearance.breakingCompression },
      uFoamResidueHalfLife: { type: 'float', value: appearance.foamResidueHalfLife }
    }
    for (const i of [0, 1, 2]) {
      const weight = surface.getParameter('uLayerContribute' + i)
      const chop = surface.getParameter('uLayerChoppiness' + i)
      const period = surface.getParameter('uLayerSize' + i)
      if (weight?.type !== 'float' || chop?.type !== 'vec2' || period?.type !== 'float')
        throw new Error('Missing whitecap FFT inputs for layer ' + i)
      weights.push(weight.value)
      scales.push(weight.value * chop.value[0])
      periods.push(period.value)
      values['d' + i] = surface.getParameter('uDispDerivativeMap' + i)!
      if (i > 0) values['h' + i] = surface.getParameter('uDisplacementMap' + i)!
    }
    values.uWindWeights = { type: 'vec2', value: [weights[1]!, weights[2]!] }
    values.uScale = { type: 'vec3', value: [scales[0]!, scales[1]!, scales[2]!] }
    values.uPeriods = { type: 'vec3', value: [periods[0]!, periods[1]!, periods[2]!] }
    return values
  }
  return {
    name: 'OpenSeaWhitecaps',
    reset() {
      epoch = null
      lastTime = -Infinity
    },
    execute({ backend }) {
      const time = simulation.time,
        dt = time - lastTime,
        currentEpoch = backend.resourceEpoch
      if (epoch === currentEpoch && dt === 0) return
      const valid = epoch === currentEpoch && dt > 0 && dt <= 0.35
      // A partial pass or device reset must rebuild every time-dependent field.
      epoch = null
      if (!valid) {
        tracker = new BreakingFronts()
        lastTrack = -Infinity
      }
      const values = inputs(valid ? dt : 0)
      const connected = support(backend, { ...values, uBirthHistory: potential(backend, values) })
      if (time - lastTrack >= 0.098) {
        track(backend, connected, Number.isFinite(lastTrack) ? time - lastTrack : 0.1)
        lastTrack = time
      }
      const lip = front(backend, {
        ...values,
        uBirthHistory: connected,
        uTrackedMask: { type: 'texture2D', value: createTextureSamplingBinding(mask!) }
      })
      const coverage = film(backend, { ...values, uBirthHistory: lip })
      surface.setParameters({ uBreakers: coverage, uSeaTime: { type: 'float', value: time } })
      lastTime = time
      epoch = currentEpoch
    },
    dispose() {
      mask?.dispose()
      mask = undefined
    }
  }
}
