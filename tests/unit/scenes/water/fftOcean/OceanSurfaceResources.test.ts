import { createOceanEnvironmentBlock } from '@/scenes/water/fftOcean/rendering/OceanEnvironmentBlock'
import { createOceanLightBlock } from '@/scenes/water/fftOcean/rendering/OceanLightingPass'
import { expect, it, onTestFinished } from 'vitest'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { CubeTexture } from '@/rendering/resources/CubeTexture'
import { createOceanSurfaceGeometry } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceGeometry'
import { createOceanSurfaceShader } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceShader'
import { createOceanSurfaceMaterial } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceMaterial'

function inputs() {
  const face = { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }
  const texture = new DataTexture2D({
    label: 'ocean/test/data',
    storage: { format: 'rgba', type: 'uint8' },
    colorSpace: 'data',
    source: face
  })
  const cube = new CubeTexture({
    label: 'ocean/test/cube',
    storage: { format: 'rgba', type: 'uint8' },
    colorSpace: 'linear',
    source: { kind: 'data', faces: [face, face, face, face, face, face] }
  })
  const shader = createOceanSurfaceShader()
  const lighting = createOceanLightBlock()
  const environment = createOceanEnvironmentBlock({
    skybox: cube,
    prefilteredEnvironment: cube,
    brdfLUT: texture,
    maxReflectionLod: 0
  })
  onTestFinished(() => {
    texture.dispose()
    cube.dispose()
    shader.dispose()
    lighting.dispose()
    environment.dispose()
  })
  return {
    texture,
    cube,
    shader,
    lighting,
    value: {
      lighting,
      layers: Array.from({ length: 4 }, (_, i) => ({
        size: 256 / (i + 1),
        contribute: 1,
        displacement: texture,
        gradient: texture,
        derivatives: texture
      })),
      environment,
      foam: texture
    }
  }
}
it('creates a CPU grid with the original X/Z order and exact cell indices', () => {
  const g = createOceanSurfaceGeometry(4, 2)
  onTestFinished(() => g.dispose())
  expect(g.vertexCount).toBe(9)
  expect(g.drawCount).toBe(24)
  expect(Array.from(g.getAttribute('position')!.copyData())).toEqual([
    -2, 0, -2, -2, 0, 0, -2, 0, 2, 0, 0, -2, 0, 0, 0, 0, 0, 2, 2, 0, -2, 2, 0, 0, 2, 0, 2
  ])
  expect(Array.from(g.copyIndices()!).slice(0, 6)).toEqual([0, 3, 1, 1, 3, 4])
  expect(g.copyIndices()).toBeInstanceOf(Uint16Array)
  const large = createOceanSurfaceGeometry(10, 256)
  onTestFinished(() => large.dispose())
  expect(large.copyIndices()).toBeInstanceOf(Uint32Array)
})
it.each([
  [0, 2],
  [4, 0],
  [4, 1.5],
  [Infinity, 2],
  [4, 1000000]
])('rejects invalid grid %s/%s before allocation', (size, resolution) => {
  expect(() => createOceanSurfaceGeometry(size, resolution)).toThrow(RangeError)
})
it('maps world-space normals and declares the four displacement samplers in both stages', () => {
  const { shader } = inputs()
  expect(shader.builtInUniforms.worldNormalMatrix).toBe('uNormalMatrix')
  expect(shader.builtInUniforms.normalMatrix).toBeUndefined()
  expect(shader.requiresStandardDerivatives).toBe(true)
  expect(shader.requiresShaderTextureLod).toBe(true)
  for (let i = 0; i < 4; i++) expect(shader.textureUsage['uDisplacementMap' + i]).toBe('both')
  expect(shader.vertexSource).toContain('attribute vec3 position;')
})
it('binds all layers, copies numeric config and only borrows textures and shader', () => {
  const f = inputs()
  const color: [number, number, number] = [0.1, 0.2, 0.3]
  const material = createOceanSurfaceMaterial(f.shader, f.value, { ambientColor: color })
  onTestFinished(() => material.dispose())
  color[0] = 99
  expect(material.getParameter('uAmbientColor')?.value).toEqual([0.1, 0.2, 0.3])
  expect(material.getParameter('uCameraPos')).toBeUndefined()
  expect(material.state.cullMode).toBe('none')
  expect(material.blocks).toEqual([f.lighting, f.value.environment])
  expect(material.getParameter('uLightDir')).toBeUndefined()
  expect(material.getParameter('uLightRadiance')).toBeUndefined()
  expect(() => material.setParameter('uLightDir', { type: 'vec3', value: [1, 0, 0] })).toThrow()
  for (let i = 0; i < 4; i++) {
    expect(material.getParameter('uLayerSize' + i)?.value).toBe(f.value.layers[i]!.size)
    for (const key of ['uDisplacementMap', 'uGradientMap', 'uDispDerivativeMap']) {
      expect(material.getParameter(key + i)?.value).toBe(f.texture)
    }
  }
  material.dispose()
  expect(f.texture.disposed).toBe(false)
  expect(f.cube.disposed).toBe(false)
  expect(f.shader.disposed).toBe(false)
  expect(f.lighting.disposed).toBe(false)
})
it('refuses incomplete layers, non-positive sizes and raw WebGL handles', () => {
  const f = inputs()
  expect(() =>
    createOceanSurfaceMaterial(f.shader, { ...f.value, layers: f.value.layers.slice(1) })
  ).toThrow(RangeError)
  f.value.layers[0]!.size = 0
  expect(() => createOceanSurfaceMaterial(f.shader, f.value)).toThrow(RangeError)
  f.value.layers[0]!.size = 256
  // @ts-expect-error An opaque native handle must never cross this CPU resource interface.
  expect(() => createOceanSurfaceMaterial(f.shader, { ...f.value, foam: {} })).toThrow()
})
