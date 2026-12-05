import * as sourceLoader from '@/loaders/loadHDR'
import { DataTexture, FloatType, LinearSRGBColorSpace, RGBAFormat } from 'three'
import { expect, it, onTestFinished, vi } from 'vitest'
import { OceanEnvironment } from '@/scenes/water/fftOcean/rendering/OceanEnvironment'
import { createOceanSkyFaces, sampleOceanDaylightRadiance } from '@/scenes/water/fftOcean/oceanSky'
import { OCEAN_WEATHER_PRESETS } from '@/scenes/water/fftOcean/_config/oceanWeatherPresets'
import { ParameterBlock } from '@/rendering/resources/ParameterBlock'
import type { TextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import type { DrawSubmission } from '@/rendering/backend/RenderBackend'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import {
  createRenderFixture,
  RecordingBackend
} from '../../../rendering/helpers/createRenderFixture'
class Backend extends RecordingBackend {
  public fail = (_s: DrawSubmission) => {}
  override generateMipmaps(): void {}
  override draw(s: DrawSubmission): void {
    super.draw(s)
    this.fail(s)
  }
}
function fixture() {
  const f = createRenderFixture(),
    backend = new Backend()
  const environment = new OceanEnvironment({
    skyboxFaceSize: 4,
    prefilter: { faceSize: 4, sampleCount: 8 },
    brdfLut: { resolution: 4, sampleCount: 8 }
  })
  const built = new RenderListBuilder().build(f.view)
  const execute = (device = backend) =>
    environment.execute({
      backend: device,
      frame: f.frame,
      view: built.viewState,
      renderList: built.renderList,
      lights: built.lights
    })
  const textures = () =>
    ['uSkybox', 'uPrefilteredEnvMap', 'uBRDFLUT'].map(
      (name) => (environment.block.get(name)!.value as TextureSamplingBinding).texture
    )
  const finish = async () => {
    execute()
    await environment.whenIdle()
    execute()
  }
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await environment.whenIdle()
    environment.dispose()
    backend.dispose()
    f.scene.dispose()
    f.shader.dispose()
    f.geometry.dispose()
  })
  return { environment, backend, execute, finish, textures }
}
it('keeps exact pixel-center face directions and unclamped linear HDR sky values', () => {
  const config = {
    ...OCEAN_WEATHER_PRESETS.daylight.sky,
    horizon: [4, 3, 2] as const,
    zenith: [5, 4, 3] as const
  }
  const faces = createOceanSkyFaces(4, config)
  for (let row = 0; row < 4; row++)
    for (let col = 0; col < 4; col++) {
      const s = (2 * (col + 0.5)) / 4 - 1,
        t = (2 * (row + 0.5)) / 4 - 1
      const dirs: [number, number, number][] = [
        [1, -t, -s],
        [-1, -t, s],
        [s, 1, t],
        [s, -1, -t],
        [s, -t, 1],
        [-s, -t, -1]
      ]
      dirs.forEach((d, f) =>
        expect(
          Array.from(faces[f]!.data.slice((row * 4 + col) * 4, (row * 4 + col) * 4 + 4))
        ).toEqual([...sampleOceanDaylightRadiance(d, config).map(Math.fround), 1])
      )
    }
  expect(faces.some((f) => Array.from(f.data).some((v) => v > 1))).toBe(true)
  expect(() => createOceanSkyFaces(3)).toThrow()
})
it('publishes all resources at the next frame, preserves old leases until swap and keeps exposure separate', async () => {
  const f = fixture(),
    initial = f.textures()
  f.execute()
  expect(f.textures()).toEqual(initial)
  await f.environment.whenIdle()
  expect(f.textures()).toEqual(initial)
  f.execute()
  const old = f.textures()
  expect(f.environment.ready).toBe(true)
  expect(f.environment.block.get('uMaxReflectionLod')?.value).toBe(2)
  f.environment.setDisplay(0.5, 2)
  f.environment.setWeather('overcast')
  f.execute()
  expect(f.textures()).toEqual(old)
  await f.environment.whenIdle()
  expect(old.every((t) => !t.disposed)).toBe(true)
  f.execute()
  expect(f.textures()).not.toEqual(old)
  expect(old.every((t) => t.disposed)).toBe(true)
  expect(f.environment.block.get('uDisplayExposure')?.value).toBe(0.5)
  expect(f.environment.block.get('uDisplayToneMapping')?.value).toBe(2)
  expect(initial.every((t) => !t.disposed)).toBe(true)
})
it('keeps the old group after bake or publication failure and retries explicitly', async () => {
  const f = fixture()
  await f.finish()
  const old = f.textures()
  f.backend.fail = (s) => {
    if (s.errorLabel?.includes('prefilter')) throw Error('GPU fail')
  }
  f.environment.setWeather('overcast')
  f.execute()
  await f.environment.whenIdle()
  f.execute()
  expect(f.environment.lastBakeError).toBeInstanceOf(Error)
  expect(f.textures()).toEqual(old)
  f.backend.fail = () => {}
  f.environment.retry()
  f.execute()
  await f.environment.whenIdle()
  vi.spyOn(f.environment.block, 'setMany').mockImplementationOnce(() => {
    throw Error('publication fail')
  })
  expect(() => f.execute()).toThrow('publication fail')
  expect(f.textures()).toEqual(old)
  expect(old.every((t) => !t.disposed)).toBe(true)
  f.execute()
  expect(f.textures()).not.toEqual(old)
})
it('cancels superseded work and re-bakes for a restored epoch or another backend', async () => {
  const f = fixture()
  f.execute()
  f.environment.setWeather('overcast')
  f.execute()
  await f.environment.whenIdle()
  f.execute()
  expect(f.environment.lastBakeError).toBeNull()
  const old = f.textures()
  f.backend.ready = false
  f.backend.ready = true
  f.execute()
  expect(f.environment.ready).toBe(false)
  expect(f.textures()).not.toEqual(old)
  await f.environment.whenIdle()
  f.execute()
  expect(f.environment.ready).toBe(true)
  const other = new Backend()
  f.execute(other)
  expect(f.environment.ready).toBe(false)
  await f.environment.whenIdle()
  f.execute(other)
  expect(f.environment.ready).toBe(true)
  other.dispose()
})
it('keeps new publication after cleanup failure and retries retirement', async () => {
  const f = fixture()
  await f.finish()
  const old = f.textures()
  old[2]!.onDispose(
    vi.fn().mockImplementationOnce(() => {
      throw Error('delete failed')
    })
  )
  f.environment.setWeather('overcast')
  f.execute()
  await f.environment.whenIdle()
  f.execute()
  expect(f.environment.ready).toBe(true)
  expect(f.environment.lastCleanupError).toBeInstanceOf(Error)
  f.execute()
  expect(f.environment.lastCleanupError).toBeNull()
  expect(old.every((t) => t.cleanupState === 'complete')).toBe(true)
})
it('cancels pending work on disposal and closes all owned resources after waiting', async () => {
  const f = fixture()
  const initial = f.textures()
  f.execute()
  expect(() => f.environment.dispose()).toThrow()
  expect(() => f.execute()).toThrow()
  await f.environment.whenIdle()
  f.environment.dispose()
  expect(f.environment.cleanupState).toBe('complete')
  expect(initial.every((t) => t.disposed)).toBe(true)
  expect(f.backend.ready).toBe(true)
})
it('batch parameter writes validate the last entry before committing any values or version', () => {
  const b = new ParameterBlock({
    label: 'batch',
    entries: { a: { type: 'float', value: 1 }, b: { type: 'vec3', value: [1, 2, 3] } }
  })
  const before = b.getEntries()
  expect(() =>
    b.setMany({ a: { type: 'float', value: 5 }, b: { type: 'vec3', value: [NaN, 2, 3] } })
  ).toThrow()
  expect(() =>
    b.setMany({ a: { type: 'float', value: 5 }, b: { type: 'int', value: 1 } })
  ).toThrow()
  expect(() => b.setMany({ absent: { type: 'float', value: 1 } })).toThrow()
  expect(b.getEntries()).toEqual(before)
  expect(b.version).toBe(0)
  const v: [number, number, number] = [4, 5, 6]
  b.setMany({ a: { type: 'float', value: 2 }, b: { type: 'vec3', value: v } })
  v[0] = 99
  expect(b.get('b')?.value).toEqual([4, 5, 6])
  expect(b.version).toBe(1)
  b.setMany({})
  expect(b.version).toBe(1)
  b.dispose()
})

it('keeps the previous environment on HDR download failure, then atomically publishes the recovered sky and reflection', async () => {
  const f = fixture()
  await f.finish()
  const previous = f.textures()
  const load = vi.spyOn(sourceLoader, 'loadHDR').mockRejectedValueOnce(Error('HDR unavailable'))
  f.environment.setWeather('kloofendal-overcast')
  await f.finish()
  expect(f.environment.lastBakeError).toBeInstanceOf(Error)
  expect(f.textures()).toEqual(previous)
  const decoded = new DataTexture(
    new Float32Array([4, 2, 1, 1, 1, 2, 4, 1]),
    2,
    1,
    RGBAFormat,
    FloatType
  )
  decoded.colorSpace = LinearSRGBColorSpace
  const dispose = vi.spyOn(decoded, 'dispose')
  load.mockResolvedValueOnce(decoded)
  f.environment.retry()
  await f.finish()
  expect(load).toHaveBeenLastCalledWith({
    basePath: OCEAN_WEATHER_PRESETS['kloofendal-overcast'].source.basePath,
    extension: '.hdr'
  })
  expect(f.environment.lastBakeError).toBeNull()
  expect(f.textures()).not.toEqual(previous)
  expect(previous.every((t) => t.disposed)).toBe(true)
  expect(dispose).toHaveBeenCalledOnce()
})
