import { expect, it, vi, onTestFinished } from 'vitest'
import { OceanSimulationPass } from '@/scenes/water/fftOcean/rendering/OceanSimulationPass'
import { FFTOceanIFFTStage } from '@/simulation/ocean/gpu/FFTOceanIFFTStage'
import type { PreparedFFTOceanLayer } from '@/simulation/ocean/fft/types/PreparedFFTOceanLayer'
import type { TextureSamplingBinding } from '@/rendering/resources/TextureSamplingBinding'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import type { DrawSubmission } from '@/rendering/backend/RenderBackend'
import { spectrumInput } from '../../../../helpers/simulation/ocean/referencePackedSpectrum'
import {
  RecordingBackend,
  createRenderFixture
} from '../../../rendering/helpers/createRenderFixture'

class Backend extends RecordingBackend {
  public mipmaps = 0
  public fail: (submission: DrawSubmission) => void = () => {}
  override generateMipmaps(): void {
    this.mipmaps++
  }
  override draw(s: DrawSubmission): void {
    super.draw(s)
    this.fail(s)
  }
}
function fixture(filtered = false, spectralShortWaves = false) {
  const f = createRenderFixture(),
    material = f.mesh().material,
    backend = new Backend()
  const prepared: PreparedFFTOceanLayer[] = Array.from({ length: 4 }, () => ({
    evolutionConfig: { size: 256, fftResolution: 4, gravity: 9.81 },
    initialSpectrum: spectrumInput(4),
    runtimeConfig: {
      choppiness: [1, 1],
      foamBias: 1.2,
      foamAdd: 0.4,
      foamDecayRate: 0.3,
      foamPower: 1.5
    }
  }))
  if (filtered) {
    const last = prepared[3]!
    prepared[3] = { ...last, evolutionConfig: { ...last.evolutionConfig, size: 1 } }
  }
  const pass = new OceanSimulationPass(
    prepared,
    material,
    filtered || spectralShortWaves
      ? {
          completeDerivatives: true,
          geometrySpacing: filtered ? 0.25 : undefined,
          spectralShortWaves
        }
      : undefined
  )
  const built = new RenderListBuilder().build(f.view)
  const execute = (delta = 0.1) =>
    pass.execute({
      backend,
      renderList: built.renderList,
      lights: built.lights,
      view: built.viewState,
      frame: { ...f.frame, deltaSeconds: delta }
    })
  onTestFinished(() => {
    vi.restoreAllMocks()
    backend.fail = () => {}
    pass.dispose()
    material.dispose()
    f.geometry.dispose()
    f.shader.dispose()
    f.scene.dispose()
    backend.dispose()
  })
  const maps = () =>
    Array.from({ length: 4 }, (_, i) =>
      ['uDisplacementMap', 'uGradientMap', 'uDispDerivativeMap'].map(
        (name) => (material.getParameter(name + i)?.value as TextureSamplingBinding).texture
      )
    ).flat()
  const geometryMaps = () =>
    Array.from(
      { length: 4 },
      (_, i) =>
        (material.getParameter('uGeometryDisplacementMap' + i)?.value as TextureSamplingBinding)
          .texture
    )
  return { pass, material, backend, prepared, execute, maps, geometryMaps }
}
it('uses the supplied backend, publishes all four layers after calculation and preserves borrowed owners', () => {
  const f = fixture()
  const publish = vi.spyOn(f.material, 'setParameters')
  f.execute()
  expect(publish).toHaveBeenCalledTimes(1)
  expect(f.backend.mipmaps).toBe(12)
  expect(f.backend.submissions).toHaveLength(72)
  expect(new Set(f.maps()).size).toBe(12)
  expect(f.pass.time).toBeCloseTo(0.1)
  expect(f.material.getParameter('uLayerSize3')?.value).toBe(256)
  const maps = f.maps()
  f.pass.dispose()
  f.pass.dispose()
  expect(maps.every((texture) => texture.disposed)).toBe(true)
  expect(f.backend.ready).toBe(true)
  expect(f.material.disposed).toBe(false)
})
it.each(['fourth-layer', 'publication'])(
  'retries the same simulation step after %s failure without swapping partial material state',
  (mode) => {
    const f = fixture()
    f.execute()
    const before = f.material.getParameterEntries()
    let assemblies = 0
    f.backend.fail = (s) => {
      if (s.errorLabel === 'ocean/assembly' && ++assemblies === 4 && mode === 'fourth-layer')
        throw Error('injected')
    }
    if (mode === 'publication')
      vi.spyOn(f.material, 'setParameters').mockImplementationOnce(() => {
        throw Error('injected')
      })
    expect(() => f.execute()).toThrow('injected')
    expect(f.pass.time).toBeCloseTo(0.1)
    expect(f.material.getParameterEntries()).toEqual(before)
    f.backend.fail = () => {}
    f.execute(9)
    expect(f.pass.time).toBeCloseTo(0.2)
  }
)
it('retains only unfinished warming steps after a middle-step failure', () => {
  const f = fixture()
  f.pass.freezeAt(2)
  let count = 0
  f.backend.fail = (s) => {
    if (s.errorLabel === 'ocean/assembly' && ++count === 9) throw Error('third-step')
  }
  expect(() => f.execute()).toThrow('third-step')
  expect(f.pass.time).toBeCloseTo(1 / 60)
  expect(f.pass.state).toBe('warming')
  const calls = vi.spyOn(FFTOceanIFFTStage.prototype, 'generateAtTime')
  f.backend.fail = () => {}
  f.execute()
  expect(calls.mock.calls.map(([, time]) => time)).toEqual([
    2 / 60,
    2 / 60,
    2 / 60,
    2 / 60,
    3 / 60,
    3 / 60,
    3 / 60,
    3 / 60
  ])
  expect(f.pass.time).toBeCloseTo(3 / 60)
})

it('publishes all resized FFT grids together and frees the previous grids after a successful retry', () => {
  const f = fixture(true)
  f.execute()
  const oldMaps = [...f.maps(), ...f.geometryMaps()]
  const top = f.prepared.map((p) => p.initialSpectrum)
  const smaller = top.map((spectrum) => spectrum.atResolution(2))
  const invalid = spectrumInput(2)
  invalid.getH0Conj().set(0, 0, NaN, 0)
  expect(() => f.pass.resizeLayers([...smaller.slice(0, 3), invalid])).toThrow(RangeError)
  expect(() => f.pass.resizeLayers(smaller.slice(0, 3))).toThrow(RangeError)
  expect(() => f.pass.resizeLayers([top[0]!, ...smaller.slice(1)])).toThrow(RangeError)

  f.pass.setLayerChoppiness(3, [2, -3])
  f.pass.resizeLayers(smaller)
  vi.spyOn(f.material, 'setParameters').mockImplementationOnce(() => {
    throw Error('resize publication')
  })
  expect(() => f.execute(0)).toThrow('resize publication')
  expect(f.pass.publishedResolutions).toEqual([4, 4, 4, 4])
  expect(f.material.getParameter('uLayerResolution')?.value).toEqual([4, 4, 4, 4])
  expect(oldMaps.every((texture) => !texture.disposed)).toBe(true)

  f.execute(0)
  expect(oldMaps.every((texture) => texture.disposed)).toBe(true)
  expect(f.pass.publishedResolutions).toEqual([2, 2, 2, 2])
  expect(f.material.getParameter('uLayerResolution')?.value).toEqual([2, 2, 2, 2])
  expect(f.material.getParameter('uLayerChoppiness3')?.value).toEqual([2, -3])
  expect(f.pass.time).toBeCloseTo(0.1)
  f.pass.resizeLayers(top)
  f.execute(0)
  expect(f.material.getParameter('uLayerResolution')?.value).toEqual([4, 4, 4, 4])
})
it('freezes deterministically, does no frozen work, resets only history and resumes its own clock', () => {
  const f = fixture()
  f.pass.freezeAt(5)
  while (f.pass.state !== 'frozen') f.execute()
  expect(f.pass.time).toBe(5)
  const before = f.backend.submissions.length,
    maps = f.maps()
  f.execute(9)
  expect(f.backend.submissions).toHaveLength(before)
  expect(f.maps()).toEqual(maps)
  f.pass.resetFoamHistory()
  f.execute()
  expect(f.backend.submissions).toHaveLength(before + 4)
  expect(f.pass.time).toBe(5)
  f.pass.resume()
  f.execute(0.25)
  expect(f.pass.time).toBe(5.25)
})
it('rewarms frozen contents after a new device epoch instead of drawing cleared attachments', () => {
  const f = fixture()
  f.pass.freezeAt(2)
  while (f.pass.state !== 'frozen') f.execute()
  f.backend.ready = false
  expect(() => f.execute()).toThrow()
  f.backend.ready = true
  f.execute()
  expect(f.pass.state).toBe('warming')
  expect(f.pass.time).toBeCloseTo(3 / 60)
  while (f.pass.state !== 'frozen') f.execute()
  expect(f.pass.time).toBe(2)
})
it('validates controls before mutation, copies arrays, and invalidates a frozen result after editing', () => {
  const f = fixture()
  f.execute()
  expect(() => f.pass.setLayerChoppiness(4, [1, 1])).toThrow(RangeError)
  expect(() => f.pass.setLayerFoamParameter(0, 'foamAdd', NaN)).toThrow(RangeError)
  expect(() =>
    f.pass.rebuildLayerFromPreparedInput(0, {
      ...f.prepared[0]!,
      evolutionConfig: { ...f.prepared[0]!.evolutionConfig, size: 128 }
    })
  ).toThrow(RangeError)
  const chop: [number, number] = [2, 3]
  f.pass.setLayerChoppiness(0, chop)
  chop[0] = 99
  f.execute()
  const firstAssembly = f.backend.submissions.find((s) => s.errorLabel === 'ocean/assembly')!
  expect(firstAssembly.item.material.getParameter('uChoppiness')?.value).toEqual([2, 3])
  f.pass.freezeAt(2)
  while (f.pass.state !== 'frozen') f.execute()
  f.pass.rebuildLayerFromPreparedInput(0, f.prepared[0]!)
  expect(f.pass.state).toBe('warming')
})
it('rejects reentrant controls and allows cleanup retry without disposing the shared backend', () => {
  const f = fixture()
  f.backend.fail = () => {
    expect(() => f.pass.resume()).toThrow()
  }
  f.execute()
  f.backend.fail = () => {}
  let fail = true
  f.maps()[0]!.onDispose(() => {
    if (fail) throw Error('cleanup')
  })
  expect(() => f.pass.dispose()).toThrow()
  expect(f.backend.ready).toBe(true)
  expect(() => f.execute()).toThrow()
  fail = false
  expect(() => f.pass.dispose()).not.toThrow()
})

it('resumes from the last successful warming step after a failed partial batch', () => {
  const f = fixture()
  f.pass.freezeAt(2)
  let count = 0
  f.backend.fail = (s) => {
    if (s.errorLabel === 'ocean/assembly' && ++count === 9) throw Error('third-step')
  }
  expect(() => f.execute()).toThrow('third-step')
  expect(f.pass.frame).toBe(1)
  f.backend.fail = () => {}
  f.pass.resume()
  f.execute(0.25)
  expect(f.pass.time).toBeCloseTo(1 / 60 + 0.25)
  expect(f.pass.frame).toBe(2)
})

it('publishes only the changed geometry layer separately, at the same time and choppiness', () => {
  const f = fixture(true)
  const generate = vi.spyOn(FFTOceanIFFTStage.prototype, 'generateAtTime')
  f.pass.setLayerChoppiness(3, [2, -3])
  f.execute()
  expect(generate.mock.calls.map(([, time]) => time)).toEqual(Array(5).fill(0.1))
  expect(f.backend.submissions).toHaveLength(90)
  expect(f.backend.mipmaps).toBe(15)
  expect(f.geometryMaps().slice(0, 3)).toEqual([f.maps()[0], f.maps()[3], f.maps()[6]])
  expect(f.geometryMaps()[3]).not.toBe(f.maps()[9])
  expect(f.material.getParameter('uLayerResolution')?.value).toEqual([4, 4, 4, 4])
  expect(f.material.getParameter('uLayerChoppiness3')?.value).toEqual([2, -3])
  expect(
    f.backend.submissions
      .filter((s) => s.errorLabel === 'ocean/assembly')
      .slice(-2)
      .map((s) => [
        s.item.material.getParameter('uRawDerivatives')?.value,
        s.item.material.getParameter('uChoppiness')?.value
      ])
  ).toEqual([
    [1, [2, -3]],
    [1, [2, -3]]
  ])
})

it.each(['filtered assembly', 'material handoff', 'epoch change'])(
  'keeps both displacement groups on their last committed slots after %s',
  (failure) => {
    const f = fixture(true)
    f.execute()
    const before = f.material.getParameterEntries()
    const originalGeometry = f.geometryMaps()
    let assemblies = 0
    f.backend.fail = (s) => {
      if (s.errorLabel !== 'ocean/assembly' || ++assemblies !== 5) return
      if (failure === 'filtered assembly') throw Error('injected')
      if (failure === 'epoch change') f.backend.ready = false
    }
    if (failure === 'material handoff')
      vi.spyOn(f.material, 'setParameters').mockImplementationOnce(() => {
        throw Error('injected')
      })
    f.pass.setLayerChoppiness(3, [2, 3])
    expect(() => f.execute()).toThrow()
    expect(f.material.getParameterEntries()).toEqual(before)
    expect(f.pass.time).toBeCloseTo(0.1)
    f.backend.fail = () => {}
    f.backend.ready = true
    const draws = f.backend.submissions.length
    f.execute(9)
    expect(f.pass.time).toBeCloseTo(0.2)
    expect(f.backend.submissions).toHaveLength(draws + 90)
    // A fresh backend epoch may repopulate the same logical texture in slot zero.
    if (failure !== 'epoch change') expect(f.geometryMaps()[3]).not.toBe(originalGeometry[3])
    expect(f.material.getParameter('uLayerChoppiness3')?.value).toEqual([2, 3])
  }
)

it('clears full and filtered history together while keeping the last published choppiness until a new step', () => {
  const f = fixture(true)
  f.execute()
  const before = f.backend.submissions.length
  const geometry = f.geometryMaps()[3]
  f.pass.setLayerChoppiness(3, [2, 3])
  f.pass.resetFoamHistory()
  let count = 0
  f.backend.fail = ({ errorLabel }) => {
    if (errorLabel === 'ocean/assembly' && ++count === 6) throw Error('next step')
  }
  expect(() => f.execute()).toThrow('next step')
  expect(
    f.backend.submissions.slice(before, before + 5).every((s) => s.errorLabel === 'ocean/assembly')
  ).toBe(true)
  expect(f.geometryMaps()[3]).not.toBe(geometry)
  expect(f.material.getParameter('uLayerChoppiness3')?.value).toEqual([1, 1])
  expect(f.pass.time).toBeCloseTo(0.1)
})

it('rebuilds transitions between geometry alias and filtered producers while retaining published resources', () => {
  const f = fixture(true)
  const high = f.prepared[3]!
  const low = { ...high, initialSpectrum: spectrumInput(4, true) }
  f.execute()
  const original = f.geometryMaps()[3]!
  f.pass.rebuildLayerFromPreparedInput(3, low)
  expect(f.geometryMaps()[3]).toBe(original)
  expect(original.disposed).toBe(false)
  vi.spyOn(f.material, 'setParameters').mockImplementationOnce(() => {
    throw Error('injected')
  })
  expect(() => f.execute()).toThrow('injected')
  expect(f.geometryMaps()[3]).toBe(original)
  expect(original.disposed).toBe(false)
  f.execute()
  expect(f.geometryMaps()[3]).toBe(f.maps()[9])
  f.execute()
  expect(original.disposed).toBe(true)
  f.pass.rebuildLayerFromPreparedInput(3, high)
  f.execute()
  const replaced = f.geometryMaps()[3]!
  expect(replaced).not.toBe(f.maps()[9])
  f.pass.rebuildLayerFromPreparedInput(3, high)
  f.execute()
  expect(f.geometryMaps()[3]).not.toBe(replaced)
  expect(replaced.disposed).toBe(false)
  f.pass.dispose()
  expect(replaced.disposed).toBe(true)
})

it.each([0, -1, NaN, Infinity, 1e-100, 1e100])(
  'rejects geometry spacing %s before reading a spectrum',
  (geometrySpacing) => {
    const f = fixture()
    const getH0 = vi.spyOn(f.prepared[0]!.initialSpectrum, 'getH0')
    expect(() => new OceanSimulationPass(f.prepared, f.material, { geometrySpacing })).toThrow(
      RangeError
    )
    expect(getH0).not.toHaveBeenCalled()
  }
)

it('keeps the filtered producer and its published textures after an invalid rebuild', () => {
  const f = fixture(true)
  f.execute()
  const before = f.geometryMaps()[3]!
  const invalid = spectrumInput(4)
  // The filter reconstructs this texture from h0. The full producer still has to reject it.
  invalid.getH0Conj().set(0, 0, NaN, 0)
  expect(() =>
    f.pass.rebuildLayerFromPreparedInput(3, {
      ...f.prepared[3]!,
      initialSpectrum: invalid
    })
  ).toThrow(RangeError)
  expect(f.geometryMaps()[3]).toBe(before)
  const draws = f.backend.submissions.length
  f.execute()
  expect(f.backend.submissions).toHaveLength(draws + 90)
  expect(f.geometryMaps()[3]).not.toBe(f.maps()[9])
  expect(before.disposed).toBe(false)
})

it('updates spectral gains at the same frozen time without replacing H0 and retries a failed publication', () => {
  const f = fixture(true, true)
  const generate = vi.spyOn(FFTOceanIFFTStage.prototype, 'generateAtTime')
  const rebuild = vi.spyOn(FFTOceanIFFTStage.prototype, 'rebuildFromInitialSpectrum')
  f.material.setParameters({
    uShortWaveGeometryStrength: { type: 'float', value: 0.25 },
    uShortWaveNormalStrength: { type: 'float', value: 0.5 }
  })
  f.pass.freezeAt(2)
  for (let i = 0; i < 31; i++) f.execute()
  expect(f.pass.time).toBeCloseTo(2)
  expect(
    generate.mock.calls.every(([, , gains]) => gains?.geometry === 0.25 && gains.normal === 0.5)
  ).toBe(true)
  expect(f.material.getParameter('uShortWaveGainsInSpectrum')?.value).toBe(1)
  generate.mockClear()
  f.execute(10)
  expect(generate).not.toHaveBeenCalled()
  f.material.setParameter('uShortWaveGeometryStrength', { type: 'float', value: 0.4 })
  vi.spyOn(f.material, 'setParameters').mockImplementationOnce(() => {
    throw Error('publication')
  })
  expect(() => f.execute()).toThrow('publication')
  for (let i = 0; i < 31; i++) f.execute()
  expect(f.pass.time).toBeCloseTo(2)
  expect(
    generate.mock.calls.every(([, , gains]) => gains?.geometry === 0.4 && gains.normal === 0.5)
  ).toBe(true)
  expect(rebuild).not.toHaveBeenCalled()
})
