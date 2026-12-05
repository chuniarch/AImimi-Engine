import { SceneNode } from '@/rendering/scene/SceneNode'
import { OCEAN_WEATHER_PRESETS } from '@/scenes/water/fftOcean/_config/oceanWeatherPresets'
import { expect, it, onTestFinished } from 'vitest'
import {
  createOceanLightBlock,
  OceanLightingPass
} from '@/scenes/water/fftOcean/rendering/OceanLightingPass'
import { ParameterBlock, type ParameterBlockOptions } from '@/rendering/resources/ParameterBlock'
import { DirectionalLight } from '@/rendering/scene/lights/DirectionalLight'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import { RenderPipeline } from '@/rendering/passes/RenderPipeline'
import {
  createRenderFixture,
  RecordingBackend
} from '../../../rendering/helpers/createRenderFixture'

function fixture() {
  const f = createRenderFixture(),
    block = createOceanLightBlock(),
    backend = new RecordingBackend()
  const sun = new DirectionalLight({
    targetWorld: [0, 0, 0],
    colorLinear: [2, 1, 0.5],
    intensity: 3
  })
  sun.transform.setPosition([0, 3, 4])
  const other = new DirectionalLight({ intensity: 99 })
  f.scene.add(other, sun)
  const pass = new OceanLightingPass(sun.uuid, block),
    builder = new RenderListBuilder()
  const context = () => {
    const built = builder.build(f.view)
    return {
      lights: built.lights,
      renderList: built.renderList,
      view: built.viewState,
      backend,
      frame: f.frame
    }
  }
  onTestFinished(() => {
    pass.dispose()
    block.dispose()
    backend.dispose()
    f.scene.dispose()
    f.geometry.dispose()
    f.shader.dispose()
  })
  return { ...f, block, backend, sun, pass, context }
}
it('selects the named sun, preserves world direction under camera movement and uses linear radiance once', () => {
  const f = fixture()
  f.camera.transform.setRotation([0.5, 0.2, 0.1])
  const frame = f.context(),
    sun = frame.lights.find((l) => l.uuid === f.sun.uuid)!
  expect(sun.directionToLightView).not.toEqual(sun.directionToLightWorld)
  f.pass.execute(frame)
  expect(f.block.get('uLightDir')?.value).toEqual([0, Math.fround(0.6), Math.fround(0.8)])
  expect(f.block.get('uLightRadiance')?.value).toEqual([6, 3, 1.5])
  expect(sun.castShadow).toBe(false)
  f.camera.transform.setRotation([-0.3, 0.7, 0])
  f.pass.execute(f.context())
  expect(f.block.get('uLightDir')?.value).toEqual(sun.directionToLightWorld)
})
it('uses one frozen snapshot; node edits only enter the next frame', () => {
  const f = fixture(),
    frame = f.context()
  f.sun.transform.setPosition([10, 0, 0])
  f.sun.setIntensity(0)
  f.pass.execute(frame)
  expect(f.block.get('uLightRadiance')?.value).toEqual([6, 3, 1.5])
  f.pass.execute(f.context())
  expect(f.block.get('uLightDir')?.value).toEqual([1, 0, 0])
  expect(f.block.get('uLightRadiance')?.value).toEqual([0, 0, 0])
})
it('clears an absent or hidden sun instead of selecting a different light', () => {
  const f = fixture()
  f.pass.execute(f.context())
  f.sun.visible = false
  f.pass.execute(f.context())
  expect(f.block.get('uLightRadiance')?.value).toEqual([0, 0, 0])
  expect(f.block.get('uLightDir')?.value).toEqual([0, 1, 0])
  f.sun.visible = true
  f.pass.execute(f.context())
  expect(f.block.get('uLightRadiance')?.value).toEqual([6, 3, 1.5])
  f.scene.remove(f.sun)
  f.pass.execute(f.context())
  expect(f.block.get('uLightRadiance')?.value).toEqual([0, 0, 0])
})
it('borrows its block, rejects use after disposal and stops consumers when publication fails', () => {
  const f = fixture(),
    pipeline = new RenderPipeline()
  let draws = 0
  pipeline.addPass(f.pass)
  pipeline.addPass({
    name: 'consumer',
    execute: () => {
      draws++
      return undefined
    },
    dispose: () => {}
  })
  f.block.dispose()
  expect(() => pipeline.execute(f.context())).toThrow()
  expect(draws).toBe(0)
  pipeline.dispose()
  const block = createOceanLightBlock(),
    pass = new OceanLightingPass('sun', block)
  pass.dispose()
  pass.dispose()
  expect(block.disposed).toBe(false)
  expect(() => pass.execute(f.context())).toThrow()
  block.dispose()
})
it('rejects incomplete and wrong-type blocks before execution', () => {
  const invalid: ParameterBlockOptions['entries'][] = [
    { uLightDir: { type: 'vec3' as const, value: [0, 1, 0] as [number, number, number] } },
    {
      uLightDir: { type: 'float' as const, value: 1 },
      uLightRadiance: { type: 'vec3' as const, value: [0, 0, 0] as [number, number, number] }
    }
  ]
  for (const entries of invalid) {
    const block = new ParameterBlock({ label: 'wrong', entries })
    expect(() => new OceanLightingPass('sun', block)).toThrow()
    block.dispose()
  }
  const block = createOceanLightBlock()
  expect(() => new OceanLightingPass('', block)).toThrow()
  block.dispose()
  expect(() => new OceanLightingPass('sun', block)).toThrow()
})

it('reads the parent-transformed world position, not the local position or light rotation', () => {
  const f = fixture(),
    parent = new SceneNode()
  f.scene.add(parent)
  parent.add(f.sun)
  parent.transform.setPosition([5, 0, 0])
  f.sun.transform.setRotation([1, 2, 3])
  f.pass.execute(f.context())
  const direction = f.block.get('uLightDir')!.value as readonly number[]
  for (const [i, v] of [5, 3, 4].entries()) expect(direction[i]).toBeCloseTo(v / Math.sqrt(50), 6)
})
it('keeps the existing weather preset surface-to-sun direction and HDR radiance', () => {
  const f = fixture(),
    preset = OCEAN_WEATHER_PRESETS.daylight
  const [x, y, z] = preset.sunDirection
  f.sun.transform.setPosition([1000 * x, 1000 * y, 1000 * z])
  f.sun.setColorLinear(preset.sunRadiance)
  f.sun.setIntensity(1)
  f.pass.execute(f.context())
  const direction = f.block.get('uLightDir')!.value as readonly number[]
  const radiance = f.block.get('uLightRadiance')!.value as readonly number[]
  preset.sunDirection.forEach((v, i) =>
    expect(direction[i]).toBeCloseTo(v / Math.hypot(x, y, z), 6)
  )
  preset.sunRadiance.forEach((v, i) => expect(radiance[i]).toBe(Math.fround(v)))
})
