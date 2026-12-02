import { DeferredLightingPass } from './DeferredLightingPass'
import type { GBufferPass } from './GBufferPass'
import fragmentSource from '@/shaders/deferred/screenSpaceDiffuse/fragment.frag?raw'

/** HW3 final display pass. The same completed GBuffer supplies receivers and ray hits. */
export class ScreenSpaceDiffuseLightingPass extends DeferredLightingPass {
  public override readonly name = 'ScreenSpaceDiffuseLightingPass'

  constructor(producer: GBufferPass) {
    super(producer, {
      name: 'HW3/screen-space diffuse lighting',
      fragmentSource,
      bindInputs(material, output, { view }) {
        material.setParameter('uViewDepth', { type: 'texture2D', value: output.viewDepth })
        material.setParameter('uViewMatrix', { type: 'mat4', value: view.viewMatrix })
        material.setParameter('uProjection', { type: 'mat4', value: view.projectionMatrix })
      }
    })
  }
}
