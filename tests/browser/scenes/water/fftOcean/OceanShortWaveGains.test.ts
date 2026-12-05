import { expect, it, onTestFinished } from 'vitest'
import { Renderer } from '@/rendering/Renderer'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { RenderPipeline } from '@/rendering/passes/RenderPipeline'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import { ForwardPass } from '@/rendering/passes/ForwardPass'
import { Scene } from '@/rendering/scene/Scene'
import { Mesh } from '@/rendering/scene/Mesh'
import { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'
import { CubeTexture } from '@/rendering/resources/CubeTexture'
import { DataTexture2D } from '@/rendering/resources/Texture2D'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { createOceanLightBlock } from '@/scenes/water/fftOcean/rendering/OceanLightingPass'
import { createOceanEnvironmentBlock } from '@/scenes/water/fftOcean/rendering/OceanEnvironmentBlock'
import { createOceanSurfaceGeometry } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceGeometry'
import { createOceanSurfaceShader } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceShader'
import { createOceanSurfaceMaterial } from '@/scenes/water/fftOcean/rendering/createOceanSurfaceMaterial'

/** Read actual GPU varyings and the production slope function, without lighting masking an error. */
it('scales short-wave XYZ geometry independently of shading while leaving the first two layers intact', () => {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const backend = new WebGL1Backend(canvas, 'short-wave gains', {
    antialias: false,
    preserveDrawingBuffer: true
  })
  const gl = canvas.getContext('webgl')!
  const scene = new Scene()
  const pipeline = new RenderPipeline()
  pipeline.addPass(new ForwardPass())
  const renderer = new Renderer(backend, pipeline, new RenderListBuilder())
  onTestFinished(() => {
    scene.dispose()
    renderer.dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.remove()
  })
  const data = (rgba: number[]) =>
    scene.retain(
      new DataTexture2D({
        label: 'ocean/probe/data',
        storage: { format: 'rgba', type: 'uint8' },
        colorSpace: 'data',
        source: { width: 1, height: 1, data: new Uint8Array(rgba) }
      })
    )
  const layers = Array.from({ length: 4 }, () => ({
    displacement: data([80, 120, 160, 0]),
    gradient: data([128, 64, 255, 0]),
    derivatives: data([0, 0, 0, 255]),
    size: 16,
    contribute: 0
  }))
  const face = { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }
  const cube = scene.retain(
    new CubeTexture({
      label: 'ocean/probe/environment',
      storage: { format: 'rgba', type: 'uint8' },
      colorSpace: 'linear',
      source: { kind: 'data', faces: [face, face, face, face, face, face] }
    })
  )
  const original = scene.retain(createOceanSurfaceShader())
  const shader = scene.retain(
    new ShaderModule({
      name: 'ocean/short-wave-probe',
      language: 'glsl-es-100',
      vertexSource: original.vertexSource,
      fragmentSource:
        original.fragmentSource.slice(0, original.fragmentSource.indexOf('void main() {')) +
        `
      uniform int uProbeGeometry;
      void main() {
        if (uProbeGeometry == 1) {
          gl_FragColor = vec4(vWorldPosition.x - vSampleWorldXZ.x,
            vWorldPosition.y, vWorldPosition.z - vSampleWorldXZ.y, 1.0);
        } else {
          gl_FragColor = vec4(calcSurfaceByLayerSize().normal * 0.5 + 0.5, 1.0);
        }
      }`,
      requiresShaderTextureLod: true,
      requiresStandardDerivatives: true,
      textureUsage: {
        uDisplacementMap0: 'both',
        uDisplacementMap1: 'vertex',
        uDisplacementMap2: 'vertex',
        uDisplacementMap3: 'vertex'
      },
      builtInUniforms: {
        modelMatrix: 'uModelMatrix',
        viewMatrix: 'uViewMatrix',
        projectionMatrix: 'uProjectionMatrix',
        cameraPosition: 'uCameraPos'
      }
    })
  )
  const material = scene.retain(
    createOceanSurfaceMaterial(
      shader,
      {
        layers,
        lighting: scene.retain(createOceanLightBlock()),
        environment: scene.retain(
          createOceanEnvironmentBlock({
            skybox: cube,
            prefilteredEnvironment: cube,
            brdfLUT: data([0, 0, 0, 255]),
            maxReflectionLod: 0
          })
        ),
        foam: data([0, 0, 0, 255])
      },
      {
        shortWaveGeometryStrength: 0.25,
        shortWaveNormalStrength: 0.5,
        normalStrength: 1,
        varMaskRange: 0
      }
    )
  )
  const camera = new PerspectiveCamera({ fovY: Math.PI / 3, aspect: 1, near: 0.1, far: 100 })
  camera.transform.setPosition([0, 6, 8])
  camera.transform.setRotation([-Math.atan2(6, 8), 0, 0])
  scene.add(new Mesh(scene.retain(createOceanSurfaceGeometry(20, 16)), material), camera)
  backend.resizeDrawingBuffer(128, 128, 1)
  let frameNumber = 0
  const draw = (geometry: boolean) => {
    material.setParameter('uProbeGeometry', { type: 'int', value: Number(geometry) })
    renderer.render({
      scene,
      camera,
      frame: {
        frameNumber: ++frameNumber,
        timeSeconds: 0,
        deltaSeconds: 0,
        drawingBufferWidth: 128,
        drawingBufferHeight: 128,
        pixelRatio: 1
      }
    })
    const rgba = new Uint8Array(4)
    gl.readPixels(64, 64, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
    expect(gl.getError()).toBe(gl.NO_ERROR)
    expect(rgba[3]).toBe(255)
    return Array.from(rgba.slice(0, 3))
  }
  const close = (actual: number[], expected: number[]) =>
    actual.forEach((c, i) => expect(Math.abs(c - expected[i]!)).toBeLessThanOrEqual(1))
  // Non-unit layer contribution makes accidental replacement/double multiplication detectable.
  for (let selected = 0; selected < 4; selected++) {
    for (let i = 0; i < 4; i++)
      material.setParameter('uLayerContribute' + i, {
        type: 'float',
        value: i === selected ? 0.8 : 0
      })
    material.setParameter('uShortWaveGeometryStrength', { type: 'float', value: 0.25 })
    material.setParameter('uShortWaveNormalStrength', { type: 'float', value: 0.5 })
    close(
      draw(true),
      [80, 120, 160].map((v) => v * 0.8 * (selected < 2 ? 1 : 0.25))
    )
    const slopeGain = 0.8 * (selected < 2 ? 1 : 0.5)
    const n = [(-128 / 255) * slopeGain, 1, (-64 / 255) * slopeGain]
    const length = Math.hypot(...n)
    const normal = draw(false)
    close(
      normal,
      n.map((v) => ((v / length) * 0.5 + 0.5) * 255)
    )
    material.setParameter('uShortWaveGeometryStrength', { type: 'float', value: 0 })
    close(draw(false), normal)
    const geometry = draw(true)
    close(
      geometry,
      [80, 120, 160].map((v) => v * 0.8 * (selected < 2 ? 1 : 0))
    )
    material.setParameter('uShortWaveNormalStrength', { type: 'float', value: 0 })
    close(draw(true), geometry)
    close(draw(false), selected < 2 ? normal : [127.5, 255, 127.5])
  }
})
