import lightPathSource from '@/shaders/water/fftOcean/open-water-light-path.frag?raw'
import type { ParameterBlock } from '@/rendering/resources/ParameterBlock'
import type { OceanSimulationPass } from './OceanSimulationPass'
import { Resource } from '@/rendering/core/Resource'
import { RenderTargetUnavailableError } from '@/rendering/core/errors'
import type { Mat4Tuple } from '@/rendering/core/math/tuples'
import type { RenderPass } from '@/rendering/passes/RenderPass'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import { Material } from '@/rendering/resources/Material'
import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { RenderTexture } from '@/rendering/resources/RenderTexture'
import { RenderTarget } from '@/rendering/resources/RenderTarget'
import {
  createTextureSamplingBinding,
  type TextureSamplingBinding
} from '@/rendering/resources/TextureSamplingBinding'
import { createEmeraldGaussianFragment } from '../appearance/emeraldGaussian'

const identity: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const vertexSource = `attribute vec3 position; varying vec2 uv;
void main(){uv=position.xy*.5+.5;gl_Position=vec4(position,1.);}`
const prefix = 'precision highp float; precision highp sampler2D; varying vec2 uv;\n'
const sampleSource =
  prefix +
  `
uniform sampler2D uLarge,uMedium; uniform vec2 uPeriod,uContribution; uniform float uRelief;
void main(){
 vec2 q=uv*uPeriod.x;
 vec3 a=texture2D(uLarge,uv).xyz*uContribution.x;
 vec3 b=texture2D(uMedium,q/uPeriod.y).xyz*uContribution.y;
 vec3 d=a+b;d.y*=uRelief;
 gl_FragColor=vec4(d,b.y*uRelief);
}`
const maskSource =
  prefix +
  `
uniform sampler2D uSmooth,uBackground,uMediumNear,uMediumFar;
uniform float uDomain;
vec3 gradient(vec2 axis){
 vec2 stepUV=axis/512.;
 return (texture2D(uSmooth,uv-2.*stepUV).xyz-8.*texture2D(uSmooth,uv-stepUV).xyz+
  8.*texture2D(uSmooth,uv+stepUV).xyz-texture2D(uSmooth,uv+2.*stepUV).xyz)/(12.*uDomain/512.);
}
void main(){
 vec3 dx=gradient(vec2(1.,0.)),dz=gradient(vec2(0.,1.));
 float a=1.+dx.x,b=dz.x,c=dx.z,d=1.+dz.z;
 float det=max(a*d-b*c,.05);
 vec2 slope=vec2(d*dx.y-c*dz.y,-b*dx.y+a*dz.y)/det;
 float steep=length(slope);
 float rel=texture2D(uSmooth,uv).y-texture2D(uBackground,uv).y;
 float envelope=texture2D(uMediumNear,uv).a-texture2D(uMediumFar,uv).a;
 float selection=.15+.85*smoothstep(.1,.7,abs(envelope));
 float peak=smoothstep(.12,.65,rel)*selection;
 float valley=smoothstep(.12,.65,-rel)*(1.-smoothstep(.2125565617,.4663076582,steep))*selection;
 gl_FragColor=vec4(peak,valley,rel,steep);
}`
interface WaveLightInputs {
  readonly environment: ParameterBlock
  readonly lighting: ParameterBlock
}
type Target = { texture: RenderTexture; target: RenderTarget; binding: TextureSamplingBinding }

/**
 * 新海面直接从前两层位移估计太阳及天光在浪体内的光程差。旧预设保留高斯选择。
 * 前两层合成后：1m 平滑高度减去其 5m 背景；2m/6m 中波包络选择局部区域。
 * 波谷再按世界坡度抑制陡坡。输出 R=波峰、G=平缓波谷，水面合成时波峰权重 0.5。
 * 与离线 FFT 高斯滤波相比，卷积截到 5σ，求导用四阶中心差分；两者须做数值对照。
 * Pass 拥有中间资源，借用海面 Material。Scene 放在 Simulation 之后、Forward 之前。
 */
export class OceanLocalAppearancePass extends Resource implements RenderPass {
  private readonly surface: Material
  private readonly simulation: OceanSimulationPass
  private readonly domainSize: number
  private readonly waveLight?: WaveLightInputs
  public readonly name = 'OceanLocalAppearancePass'
  protected readonly resourceType = 'OceanLocalAppearancePass'
  private readonly children: Resource[] = []
  private readonly geometry: Geometry
  private readonly source: Target
  private readonly maskFilter?: {
    scratch: Target
    smooth: Target
    background: Target
    mediumNear: Target
    mediumFar: Target
    blurs: readonly Material[]
  }
  private readonly outputs: readonly [Target, Target]
  private outputIndex = 0
  private readonly sampleMaterial: Material
  private readonly maskMaterial: Material
  private previous: unknown[] = []
  private busy = false

  constructor(
    surface: Material,
    simulation: OceanSimulationPass,
    domainSize = 256,
    waveLight?: WaveLightInputs
  ) {
    super()
    this.surface = surface
    this.simulation = simulation
    this.domainSize = domainSize
    this.waveLight = waveLight

    surface.assertUsable()
    if (!Number.isFinite(domainSize) || domainSize < 32 || domainSize > 4096)
      throw new RangeError('Local ocean appearance domain must be in [32,4096] metres')
    this.geometry = this.own(
      new Geometry({
        attributes: {
          position: new VertexAttribute({
            itemSize: 3,
            data: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0])
          })
        }
      })
    )
    this.source = this.target('source')
    this.outputs = [this.target('mask-0', true), this.target('mask-1', true)]
    this.sampleMaterial = this.material('sample', sampleSource)
    if (waveLight) {
      this.maskMaterial = this.material('through-wave-light', lightPathSource)
    } else {
      this.maskMaterial = this.material('mask', maskSource)
      this.maskFilter = {
        scratch: this.target('scratch'),
        smooth: this.target('smooth'),
        background: this.target('background'),
        mediumNear: this.target('medium-near'),
        mediumFar: this.target('medium-far'),
        blurs: [1, 5, 2, 6].map((sigma) =>
          this.material('gaussian-' + sigma, createEmeraldGaussianFragment(sigma, domainSize / 512))
        )
      }
    }
  }
  private own<T extends Resource>(resource: T): T {
    this.children.push(resource)
    return resource
  }
  private target(label: string, mips = false): Target {
    const texture = this.own(
      new RenderTexture({
        label: 'ocean/local-appearance/' + label,
        production: mips ? 'generated-from-base' : 'manual',
        descriptor: {
          dimension: '2d',
          width: 512,
          height: 512,
          mipLevelCount: mips ? 10 : 1,
          storage: { format: 'rgba', type: 'float32' },
          colorSpace: 'data'
        },
        defaultSampler: {
          minFilter: mips ? 'linear-mipmap-linear' : 'linear',
          magFilter: 'linear',
          wrapS: 'repeat',
          wrapT: 'repeat'
        }
      })
    )
    const target = this.own(
      new RenderTarget(
        { colors: [{ kind: '2d', mipLevel: 0, texture }] },
        { label: 'ocean/local-appearance/' + label }
      )
    )
    return { texture, target, binding: createTextureSamplingBinding(texture) }
  }
  private material(label: string, fragmentSource: string): Material {
    const shader = this.own(
      new ShaderModule({
        name: 'ocean/local-appearance/' + label,
        language: 'glsl-es-100',
        vertexSource,
        fragmentSource
      })
    )
    return this.own(
      new Material({
        shaderModule: shader,
        state: { depthTest: false, depthWrite: false, cullMode: 'none', dither: false }
      })
    )
  }
  execute(context: RenderPassContext): undefined {
    this.assertUsable()
    this.surface.assertUsable()
    if (this.busy) throw new RenderTargetUnavailableError(this.name, 'already running')
    const { backend } = context,
      epoch = backend.resourceEpoch
    if (!backend.ready || epoch === null)
      throw new RenderTargetUnavailableError(this.name, 'backend unavailable')
    const value = (name: string) => this.surface.getParameter(name)!.value
    const sources = [
      value('uDisplacementMap0'),
      value('uDisplacementMap1')
    ] as TextureSamplingBinding[]
    const relief = value('uLongWaveHeightStrength') as number
    const size1 = value('uLayerSize1') as number
    const contributions = [value('uLayerContribute0'), value('uLayerContribute1')] as [
      number,
      number
    ]
    if (
      !Number.isFinite(relief) ||
      relief < 0 ||
      !Number.isFinite(size1) ||
      size1 <= 0 ||
      !contributions.every(Number.isFinite)
    )
      throw new RangeError('Invalid local ocean appearance inputs')
    const sky = this.waveLight?.environment.get('uPrefilteredEnvMap')
    const sun = this.waveLight?.lighting.get('uLightDir')
    const ior = this.surface.getParameter('uRefractiveIndex')
    if (
      this.waveLight &&
      (sky?.type !== 'cubeTexture' || sun?.type !== 'vec3' || ior?.type !== 'float')
    )
      throw new Error('Open-water light requires the sky, sun direction and refractive index')
    const key = [
      ...(sky?.type === 'cubeTexture' && sun?.type === 'vec3' && ior?.type === 'float'
        ? [(sky.value as TextureSamplingBinding).texture, ...sun.value, ior.value]
        : []),
      backend,
      epoch,
      this.simulation.frame,
      this.simulation.time,
      ...sources.map((source) => source.texture),
      relief,
      size1,
      ...contributions
    ]
    if (key.length === this.previous.length && key.every((v, i) => v === this.previous[i]))
      return undefined
    this.busy = true
    try {
      const draw = (material: Material, target: Target) => {
        backend.withRenderSurface(
          { surface: { kind: 'render-target', target: target.target } },
          () => {
            backend.draw({
              item: { geometry: this.geometry, material, worldMatrix: identity, castShadow: false },
              view: {
                viewMatrix: identity,
                projectionMatrix: identity,
                cameraWorldPosition: [0, 0, 0]
              }
            })
            return undefined
          }
        )
        if (!backend.ready || backend.resourceEpoch !== epoch)
          throw new RenderTargetUnavailableError(this.name, 'epoch changed')
      }
      this.sampleMaterial.setParameters({
        uLarge: {
          type: 'texture2D',
          value: createTextureSamplingBinding(sources[0]!.texture, {
            minFilter: 'linear',
            magFilter: 'linear'
          })
        },
        uMedium: {
          type: 'texture2D',
          value: createTextureSamplingBinding(sources[1]!.texture, {
            minFilter: 'linear',
            magFilter: 'linear'
          })
        },
        uPeriod: { type: 'vec2', value: [this.domainSize, size1] },
        uContribution: { type: 'vec2', value: contributions },
        uRelief: { type: 'float', value: relief }
      })
      draw(this.sampleMaterial, this.source)
      const filter = this.maskFilter
      if (filter) {
        const blur = (material: Material, source: Target, target: Target) => {
          material.setParameters({
            uSource: { type: 'texture2D', value: source.binding },
            uAxis: { type: 'vec2', value: [1 / 512, 0] }
          })
          draw(material, filter.scratch)
          material.setParameters({
            uSource: { type: 'texture2D', value: filter.scratch.binding },
            uAxis: { type: 'vec2', value: [0, 1 / 512] }
          })
          draw(material, target)
        }
        blur(filter.blurs[0]!, this.source, filter.smooth)
        blur(filter.blurs[1]!, filter.smooth, filter.background)
        blur(filter.blurs[2]!, this.source, filter.mediumNear)
        blur(filter.blurs[3]!, this.source, filter.mediumFar)
        this.maskMaterial.setParameters({
          uSmooth: { type: 'texture2D', value: filter.smooth.binding },
          uBackground: { type: 'texture2D', value: filter.background.binding },
          uMediumNear: { type: 'texture2D', value: filter.mediumNear.binding },
          uMediumFar: { type: 'texture2D', value: filter.mediumFar.binding },
          uDomain: { type: 'float', value: this.domainSize }
        })
      } else if (sky && sun && ior) {
        this.maskMaterial.setParameters({
          uField: { type: 'texture2D', value: this.source.binding },
          uDomain: { type: 'float', value: this.domainSize },
          uCloud: sky,
          uSun: sun,
          uWaterIOR: ior
        })
      }
      const next = 1 - this.outputIndex,
        output = this.outputs[next]!
      draw(this.maskMaterial, output)
      backend.generateMipmaps(output.texture)
      this.assertUsable()
      if (!backend.ready || backend.resourceEpoch !== epoch)
        throw new RenderTargetUnavailableError(this.name, 'epoch changed before publication')
      this.surface.setParameters({
        uEmeraldMask: { type: 'texture2D', value: output.binding },
        uEmeraldDomainSize: { type: 'float', value: this.domainSize }
      })
      this.previous = key
      this.outputIndex = next
      return undefined
    } finally {
      this.busy = false
    }
  }
  protected disposeCPUData(): void {
    if (this.busy)
      throw new RenderTargetUnavailableError(this.name, 'cleanup deferred while running')
    this.previous = []
    while (this.children.length) {
      const resource = this.children[this.children.length - 1]!
      if (!resource.tryDispose())
        throw new RenderTargetUnavailableError(this.name, 'child cleanup pending')
      this.children.pop()
    }
  }
}
