import type { Vec3 } from '@/math/types/math'

// ============================================================
//  基础光源（纯粹的光照数据，和阴影无关）
// ============================================================
export type LightType = 'directional' | 'point' | 'spot'

export interface ILight {
  type: LightType
  position: Vec3
  radiance: Vec3 // 最终辐射度（所有光源都有）
}
