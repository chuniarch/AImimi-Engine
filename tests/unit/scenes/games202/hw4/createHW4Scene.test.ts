import { describe, expect, it, vi } from 'vitest'
import { Mesh } from '@/rendering/scene/Mesh'
import { createHW4Scene } from '@/scenes/games202/hw4/createHW4Scene'
import { loadHW4BackendScene } from '@/scenes/games202/hw4/loadHW4BackendScene'
import { loadHW4Assets } from '@/scenes/games202/hw4/internal/loadHW4Assets'
import type { SceneSetup } from '@/engine/SceneSetup'

vi.mock('@/scenes/games202/hw4/internal/loadHW4Assets', () => ({ loadHW4Assets: vi.fn() }))

function assets(): Awaited<ReturnType<typeof loadHW4Assets>> {
  // The scene only borrows decoded faces; no browser handle is created by the factory.
  const face = { naturalWidth: 1, naturalHeight: 1, complete: true } as HTMLImageElement
  const source = { width: 1, height: 1, data: new Uint8Array([1, 2, 3, 255]) }
  return {
    energy: source,
    average: source,
    faces: [face, face, face, face, face, face],
    parts: [
      {
        name: 'OuterSphere',
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array(9),
        uvs: new Float32Array(6),
        indices: [0, 1, 2]
      } as Awaited<ReturnType<typeof loadHW4Assets>>['parts'][number]
    ]
  }
}
describe('HW4 scene handoff', () => {
  it('sets the roughness, placement, shared geometry and shader for every column', async () => {
    vi.mocked(loadHW4Assets).mockResolvedValueOnce(assets())
    const result = await createHW4Scene(new AbortController().signal)
    try {
      const meshes = result.scene.children.filter(
        (node): node is Mesh => node instanceof Mesh && node.material.queue === 'opaque'
      )
      expect(meshes).toHaveLength(10)
      expect(result.passes.map((p) => p.name)).toEqual(['ForwardPass'])
      for (const [i, m] of meshes.entries()) {
        const col = i % 5
        expect(m.geometry).toBe(meshes[0]!.geometry)
        expect(m.material.shaderModule.name).toBe(i < 5 ? 'Cook-Torrance' : 'Kulla-Conty')
        expect(m.material.getParameter('uRoughness')?.value).toBeCloseTo(
          [0.15, 0.35, 0.55, 0.75, 0.95][col]!
        )
        expect(m.transform.position).toEqual([col * 15, i < 5 ? 0 : -15, 0])
        expect(m.transform.rotation).toEqual([0, 180, 0])
        expect(m.transform.scale).toEqual([20, 20, 20])
      }
    } finally {
      result.scene.dispose()
    }
  })
  it('releases a late scene after two exits and never installs it', async () => {
    vi.mocked(loadHW4Assets).mockResolvedValueOnce(assets())
    const candidate = await createHW4Scene(new AbortController().signal)
    const host = { setScene: vi.fn(), clearScene: vi.fn() }
    let finish!: (setup: SceneSetup) => void
    const session = loadHW4BackendScene(
      host,
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    session.dispose()
    session.dispose()
    finish(candidate)
    await session.ready
    expect(candidate.scene.disposed).toBe(true)
    expect(host.setScene).not.toHaveBeenCalled()
    expect(host.clearScene).toHaveBeenCalledOnce()
  })
  it('releases an unaccepted scene when the host rejects installation', async () => {
    vi.mocked(loadHW4Assets).mockResolvedValueOnce(assets())
    const candidate = await createHW4Scene(new AbortController().signal)
    const host = {
      setScene: () => {
        throw new Error('install failed')
      },
      clearScene: vi.fn()
    }
    const session = loadHW4BackendScene(host, async () => candidate)
    await expect(session.ready).rejects.toThrow('install failed')
    expect(candidate.scene.disposed).toBe(true)
    session.dispose()
    expect(host.clearScene).toHaveBeenCalledOnce()
  })
  it('allows a failed exit to be retried and ignores reentrant clear callbacks', async () => {
    const host = { setScene: vi.fn(), clearScene: vi.fn() }
    const session = loadHW4BackendScene(
      host,
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
    )
    host.clearScene.mockImplementationOnce(() => {
      throw new Error('busy')
    })
    host.clearScene.mockImplementationOnce(() => session.dispose())
    expect(() => session.dispose()).toThrow('busy')
    session.dispose()
    await session.ready
    expect(host.clearScene).toHaveBeenCalledTimes(2)
  })
})
