import { BASES } from '@/_config/basePaths'
import urlJoin from 'url-join'

const S = BASES.shaders

/** Shader sources loaded by the HW2 PRT and background programs. */
export const ShaderPaths = {
  TWO_ORDER_SH_VERTEX: urlJoin(S, 'prt/sphericalHarmonics/order2/vertex.vert'),
  TWO_ORDER_SH_FRAGMENT: urlJoin(S, 'prt/sphericalHarmonics/order2/fragment.frag'),
  CUBEMAP_BG_VERTEX: urlJoin(S, 'environment/cubemapBackground/vertex.vert'),
  CUBEMAP_BG_FRAGMENT: urlJoin(S, 'environment/cubemapBackground/fragment.frag')
}
