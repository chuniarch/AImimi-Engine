import { expect, it, vi } from 'vitest'
import { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'
import { mountSeaLookInput } from '@/scenes/water/fftOcean/mountSeaLookInput'

it('平视时右拖可平移，抵达眼高上限后仍能横移，松手和卸载后停止平移', () => {
  const canvas = document.createElement('canvas')
  canvas.style.height = '200px'
  document.body.append(canvas)
  // 合成事件没有浏览器分配的活跃指针，真实鼠标捕获另由入口交互验证。
  vi.spyOn(canvas, 'setPointerCapture').mockImplementation(() => {})
  const camera = new PerspectiveCamera({ fovY: Math.PI / 2, aspect: 1, near: 0.1, far: 300 })
  const view = { x: 0, height: 5, z: 0, yaw: 0, pitch: 0, fov: 90 }
  const apply = () => camera.transform.setPosition([view.x, view.height, view.z])
  apply()
  const dispose = mountSeaLookInput(canvas, camera, view, apply, { heightRange: [2, 8] })
  function pointer(type: string, buttons: number, x: number, y: number) {
    canvas.dispatchEvent(
      new PointerEvent(type, {
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        button: 2,
        buttons,
        clientX: x,
        clientY: y
      })
    )
  }

  try {
    pointer('pointerdown', 2, 0, 0)
    pointer('pointermove', 2, 10, 20)
    expect(camera.transform.position[0]).toBeCloseTo(-4)
    expect(camera.transform.position[1]).toBe(8)
    pointer('pointermove', 2, 20, 40)
    expect(camera.transform.position[0]).toBeCloseTo(-8)
    expect(camera.transform.position[1]).toBe(8)
    expect([view.yaw, view.pitch, view.fov]).toEqual([0, 0, 90])
    pointer('pointerup', 0, 20, 40)
    pointer('pointermove', 0, 100, 100)
    expect(camera.transform.position[0]).toBeCloseTo(-8)
    dispose()
    pointer('pointerdown', 2, 0, 0)
    pointer('pointermove', 2, 100, 100)
    expect(camera.transform.position[0]).toBeCloseTo(-8)
    expect(canvas.getAttribute('tabindex')).toBeNull()
  } finally {
    dispose()
    canvas.remove()
  }
})
