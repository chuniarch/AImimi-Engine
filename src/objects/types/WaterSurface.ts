import type { AttributeData } from './Mesh'

export interface GridMeshData {
  posData: AttributeData
  normData: AttributeData
  texCoordsData: AttributeData

  // indices: number[]
  indices: Uint32Array
}
