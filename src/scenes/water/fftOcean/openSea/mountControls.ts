import type { FFTOceanScene } from '../createFFTOceanScene'
import type { FFTOceanSceneGUI } from '../mountFFTOceanSceneGUI'
import { mountSeaLookInput } from '../mountSeaLookInput'
import { mountFFTResolutionControls } from '../mountFFTResolutionControls'
import { openSeaView, readOpenSeaSettings, type OpenSeaView } from './settings'
import '../controls.css'

export function mountOpenSeaControls(
  setup: FFTOceanScene,
  canvas: HTMLCanvasElement,
  home: OpenSeaView,
  requestedMode = readOpenSeaSettings(new URLSearchParams(window.location.search)).mode
): FFTOceanSceneGUI {
  const { camera, material, environment, simulation } = setup
  const playback = setup.openSeaPlayback!
  const initialView = { ...home, x: home.x ?? openSeaView.x, z: home.z ?? openSeaView.z }
  const view = { ...initialView }
  const panel = document.createElement('details')
  panel.className = 'ocean-controls'
  panel.open = true
  panel.innerHTML = `<summary>开阔海面 · 稀疏破碎</summary>
    <div><button type="button" data-action="pause"></button><button type="button" data-action="reset">复位视角</button>
    <output aria-label="模拟时间"></output></div>
    <div><label>眼高 <input type="range" min="2.4" max="8" step=".05"><span></span></label>
    <select aria-label="显示内容"><option value="0">完整海面</option><option value="1">关闭白沫</option><option value="4">几何灰模</option><option value="2">白沫分布</option><option value="6">新沫 / 残沫</option><option value="7">本帧起沫源</option><option value="8">近处白粒</option><option value="3">透青分布</option><option value="5">太阳高光</option></select></div>
    <form><label>局部高差 <input type="number" step=".1" min=".5" max="10" required> 厘米</label><button>按此阈值定格</button></form>
    <small>左键拖动或方向键环视，右键拖动平移，滚轮缩放。</small>`
  const pause = panel.querySelector<HTMLButtonElement>('[data-action=pause]')!
  const height = panel.querySelector<HTMLInputElement>('[type=range]')!
  const heightLabel = panel.querySelector('span')!
  const rise = panel.querySelector<HTMLInputElement>('[type=number]')!
  const mode = panel.querySelector('select')!
  const time = panel.querySelector('output')!
  const events = new AbortController()
  const { signal } = events
  const refreshFFT = mountFFTResolutionControls(panel, setup, signal)
  function applyView() {
    camera.transform.setPosition([view.x, view.height, view.z])
    camera.transform.setRotation([view.pitch, view.yaw, 0])
    camera.setPerspective({
      near: 0.1,
      far: 3000,
      aspect: camera.aspect,
      fovY: (view.fov * Math.PI) / 180
    })
    height.value = String(view.height)
    heightLabel.textContent = view.height.toFixed(2) + ' m'
  }
  function refreshStatus() {
    refreshFFT()
    const loading = !playback.ready || !environment.ready
    panel.setAttribute('aria-busy', String(loading))
    time.textContent = environment.lastBakeError
      ? '天空加载失败'
      : loading
        ? '正在生成天空与白沫…'
        : simulation.time.toFixed(2) + ' s'
    pause.textContent = playback.paused ? '继续' : '暂停'
    pause.setAttribute('aria-pressed', String(playback.paused))
  }
  const stopLookInput = mountSeaLookInput(canvas, camera, view, applyView, {
    heightRange: [Number(height.min), Number(height.max)],
    pitchRange: [-1.25, 0.88],
    fovRange: [35, 83],
    pitchPerPixel: 0.002,
    keyStep: 0.055
  })
  height.addEventListener(
    'input',
    () => {
      view.height = height.valueAsNumber
      applyView()
    },
    { signal }
  )
  mode.addEventListener(
    'change',
    () => material.setParameter('uViewMode', { type: 'int', value: Number(mode.value) }),
    { signal }
  )
  pause.addEventListener(
    'click',
    () => {
      playback.paused = !playback.paused
      refreshStatus()
    },
    { signal }
  )
  panel.querySelector('[data-action=reset]')!.addEventListener(
    'click',
    () => {
      Object.assign(view, initialView)
      applyView()
    },
    { signal }
  )
  rise.value = (playback.riseMeters * 100).toFixed(1)
  panel.querySelector('form')!.addEventListener(
    'submit',
    (e) => {
      e.preventDefault()
      const url = new URL(window.location.href)
      url.searchParams.set('riseCm', rise.value)
      url.searchParams.set('t', String(Math.max(1.2, simulation.time)))
      url.searchParams.set('still', '')
      url.searchParams.set('mode', mode.value)
      for (const [key, value] of Object.entries(view)) url.searchParams.set(key, String(value))
      window.location.assign(url.href)
    },
    { signal }
  )
  if (requestedMode && Array.from(mode.options).some((option) => option.value === requestedMode)) {
    mode.value = requestedMode
    material.setParameter('uViewMode', { type: 'int', value: Number(mode.value) })
  }
  applyView()
  refreshStatus()
  document.body.append(panel)
  return {
    refreshStatus,
    dispose() {
      if (signal.aborted) return
      events.abort()
      stopLookInput()
      panel.remove()
    }
  }
}
