import { createPerspectivePan } from '@/rendering/controls/createPerspectivePan'
import type { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'

interface SeaView {
  x: number
  height: number
  z: number
  yaw: number
  pitch: number
  fov: number
}

interface SeaInputOptions {
  heightRange: readonly [number, number]
  pitchRange?: readonly [number, number]
  fovRange?: readonly [number, number]
  pitchPerPixel?: number
  keyStep?: number
  playPause?: () => void
}

function clamp(value: number, [low, high]: readonly [number, number]) {
  return Math.max(low, Math.min(high, value))
}

/** 左键原地环视，右键沿屏幕平面移动相机，滚轮改变视场角。 */
export function mountSeaLookInput(
  canvas: HTMLCanvasElement,
  camera: PerspectiveCamera,
  view: SeaView,
  applyView: () => void,
  options: SeaInputOptions
): () => void {
  const events = new AbortController()
  const { signal } = events
  const originalTabIndex = canvas.getAttribute('tabindex')
  const oldTouchAction = canvas.style.touchAction
  const {
    heightRange,
    pitchRange = [-1.35, 0.85],
    fovRange = [32, 86],
    pitchPerPixel = 0.003,
    keyStep = 0.05,
    playPause
  } = options
  const panPosition = createPerspectivePan(canvas, 0.8)
  let drag: { id: number; button: number; x: number; y: number; depth: number } | undefined

  function endDrag() {
    const id = drag?.id
    drag = undefined
    if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id)
  }
  function onPointerDown(e: PointerEvent) {
    if (drag || !e.isPrimary || (e.button !== 0 && !(e.button === 2 && e.pointerType === 'mouse')))
      return
    try {
      canvas.setPointerCapture(e.pointerId)
    } catch {
      // 指针已释放或画布已卸载。
      return
    }
    // 海面没有轨道中心。用视线到平均水面的距离定标，平视时以十倍眼高为上限。
    const depth = view.height / Math.max(0.1, -Math.sin(view.pitch))
    drag = { id: e.pointerId, button: e.button, x: e.clientX, y: e.clientY, depth }
    canvas.focus({ preventScroll: true })
    e.preventDefault()
  }
  function onPointerMove(e: PointerEvent) {
    if (drag?.id !== e.pointerId) return
    const pan = drag.button === 2
    if (!(e.buttons & (pan ? 2 : 1))) {
      endDrag()
      return
    }
    const dx = e.clientX - drag.x
    const dy = e.clientY - drag.y
    drag.x = e.clientX
    drag.y = e.clientY
    if (pan) {
      const position = panPosition(camera, dx, dy, drag.depth, heightRange)
      if (!position) return
      view.x = position[0]
      view.height = position[1]
      view.z = position[2]
    } else {
      view.yaw -= dx * 0.003
      view.pitch = clamp(view.pitch - dy * pitchPerPixel, pitchRange)
    }
    applyView()
  }
  function onPointerEnd(e: PointerEvent) {
    if (e.pointerId === drag?.id) endDrag()
  }
  canvas.addEventListener('pointerdown', onPointerDown, { signal })
  canvas.addEventListener('pointermove', onPointerMove, { signal })
  canvas.addEventListener('pointerup', onPointerEnd, { signal })
  canvas.addEventListener('pointercancel', onPointerEnd, { signal })
  canvas.addEventListener('lostpointercapture', onPointerEnd, { signal })
  canvas.addEventListener('webglcontextlost', endDrag, { signal })
  canvas.ownerDocument.defaultView?.addEventListener('blur', endDrag, { signal })
  canvas.addEventListener('contextmenu', (e) => e.preventDefault(), { signal })
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      view.fov = clamp(view.fov + Math.sign(e.deltaY) * 3, fovRange)
      applyView()
    },
    { passive: false, signal }
  )
  canvas.addEventListener(
    'keydown',
    (e) => {
      switch (e.code || e.key) {
        case 'Space':
          if (!playPause) return
          e.preventDefault()
          if (!e.repeat) playPause()
          return
        case 'ArrowRight':
          view.yaw -= keyStep
          break
        case 'ArrowLeft':
          view.yaw += keyStep
          break
        case 'ArrowDown':
          view.pitch = clamp(view.pitch - keyStep, pitchRange)
          break
        case 'ArrowUp':
          view.pitch = clamp(view.pitch + keyStep, pitchRange)
          break
        default:
          return
      }
      e.preventDefault()
      applyView()
    },
    { signal }
  )
  canvas.tabIndex = 0
  canvas.style.touchAction = 'none'
  return () => {
    events.abort()
    endDrag()
    if (originalTabIndex === null) canvas.removeAttribute('tabindex')
    else canvas.setAttribute('tabindex', originalTabIndex)
    canvas.style.touchAction = oldTouchAction
  }
}
