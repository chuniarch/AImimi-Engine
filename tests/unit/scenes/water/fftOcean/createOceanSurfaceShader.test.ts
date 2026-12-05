import { expect, it } from 'vitest'
import { createOceanSurfaceShader } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceShader'

it('enables vertex-only geometry samplers for the stitched variant', () => {
  const legacy = createOceanSurfaceShader()
  const stitched = createOceanSurfaceShader(true)
  expect(legacy.vertexSource).not.toMatch(/^#define OCEAN_FILTERED_GEOMETRY/)
  expect(stitched.vertexSource).toMatch(/^#define OCEAN_FILTERED_GEOMETRY/)
  expect(stitched.fragmentSource).toBe('#define OCEAN_LOCAL_EMERALD\n' + legacy.fragmentSource)
  for (let i = 0; i < 4; i++) {
    expect(legacy.textureUsage['uGeometryDisplacementMap' + i]).toBeUndefined()
    expect(stitched.textureUsage['uGeometryDisplacementMap' + i]).toBe('vertex')
    expect(stitched.textureUsage['uDisplacementMap' + i]).toBe('both')
  }
  legacy.dispose()
  stitched.dispose()
})
