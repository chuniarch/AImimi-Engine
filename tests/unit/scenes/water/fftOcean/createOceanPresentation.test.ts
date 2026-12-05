import { expect, it, onTestFinished, vi } from 'vitest'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import { createOceanPresentation } from '@/scenes/water/fftOcean/rendering/createOceanPresentation'
import type { RenderPass } from '@/rendering/passes/RenderPass'
import {
  createRenderFixture,
  RecordingBackend
} from '../../../rendering/helpers/createRenderFixture'

it('replays offscreen, holds the live clock and reveals only a successfully drawn frame', () => {
  const fixture = createRenderFixture()
  const backend = new RecordingBackend()
  const { lights, renderList, viewState } = new RenderListBuilder().build(fixture.view)
  const context = { lights, renderList, view: viewState, backend, frame: fixture.frame }
  const deltas: number[] = []
  const playback: RenderPass = {
    name: 'waves',
    execute: ({ frame }) => {
      deltas.push(frame.deltaSeconds)
    },
    dispose() {}
  }
  const sky = { ready: false, lastBakeError: null }
  const foam = { ready: false }
  const report = vi.fn()
  const { waves, surface } = createOceanPresentation(playback, sky, foam, report)
  onTestFinished(() => {
    waves.dispose()
    surface.dispose()
    backend.dispose()
    fixture.scene.dispose()
    fixture.geometry.dispose()
    fixture.shader.dispose()
  })
  function frame() {
    waves.execute(context)
    surface.execute(context)
  }

  frame()
  foam.ready = true
  frame()
  frame()
  expect(backend.scopes).toHaveLength(0)
  expect(report.mock.calls.flat()).toEqual(['sky-and-foam', 'sky'])
  sky.ready = true
  vi.spyOn(backend, 'withRenderSurface').mockImplementationOnce(() => {
    throw Error('surface failure')
  })
  expect(frame).toThrow('surface failure')
  expect(report).not.toHaveBeenCalledWith('ready')
  frame()
  expect(backend.scopes).toHaveLength(1)
  expect(deltas).toEqual([0, 0, 0, 0, 0])
  expect(report).toHaveBeenLastCalledWith('ready')
  frame()
  expect(deltas.at(-1)).toBe(0)
  frame()
  expect(deltas.at(-1)).toBe(fixture.frame.deltaSeconds)

  foam.ready = false
  frame()
  expect(backend.scopes).toHaveLength(3)
  expect(report).toHaveBeenLastCalledWith('foam')
  foam.ready = true
  frame()
  expect(report).toHaveBeenLastCalledWith('ready')
  expect(deltas.slice(-2)).toEqual([0, 0])
})
