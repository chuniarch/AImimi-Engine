import type { FFTOceanScene } from '../createFFTOceanScene'
import type { FFTOceanSceneGUI } from '../mountFFTOceanSceneGUI'
import { mountSeaLookInput } from '../mountSeaLookInput'
import { mountFFTResolutionControls } from '../mountFFTResolutionControls'
import {
  navySeaModes,
  navySeaStages,
  navySeaView,
  overheadView,
  sideLightFrame,
  type readNavySeaSettings
} from './settings'
import '../controls.css'

export function mountNavySeaControls(
  setup: FFTOceanScene,
  canvas: HTMLCanvasElement,
  settings: ReturnType<typeof readNavySeaSettings>
): FFTOceanSceneGUI {
  const { camera, material, environment, navySeaPlayback: playback } = setup
  if (!playback) throw new Error('Navy-sea controls require the scene playback pass')
  const view = { ...settings.view }
  const panel = document.createElement('details')
  panel.className = 'ocean-controls'
  panel.open = !window.matchMedia?.('(max-width:600px)').matches
  panel.innerHTML = `<summary>深蓝风浪 · 稀疏白沫 <output id="clock" aria-label="模拟时间"></output></summary>
    <div><button type="button" id="pause">暂停</button><button type="button" id="advance">前进 0.1 秒</button>
      <select id="preset" aria-label="海面版本"><option value="june">6 月 5 日默认谱</option><option value="storm">六月谱 · 风暴前夕</option></select>
      <select id="stage" aria-label="参与几何的波层"></select>
      <select id="mode" aria-label="材质"></select></div>
    <div><label>眼高 <input id="eye" type="range" min="2" max="38" step=".05"><output id="eye-value" for="eye"></output></label>
      <button type="button" id="overhead">俯看浪脊</button><button type="button" id="reset">复位视角</button>
      <button type="button" id="side-light">侧光浪坡 · 24 秒</button></div>
    <small>左键拖动或方向键环视，右键拖动平移，滚轮调焦。层名是 FFT 平铺边长。切换波层或材质会定格在同一帧。</small>`
  const preset = panel.querySelector<HTMLSelectElement>('#preset')!
  const stage = panel.querySelector<HTMLSelectElement>('#stage')!
  const mode = panel.querySelector<HTMLSelectElement>('#mode')!
  const eye = panel.querySelector<HTMLInputElement>('#eye')!
  const eyeValue = panel.querySelector<HTMLOutputElement>('#eye-value')!
  const clock = panel.querySelector<HTMLOutputElement>('#clock')!
  const pause = panel.querySelector<HTMLButtonElement>('#pause')!
  const advance = panel.querySelector<HTMLButtonElement>('#advance')!
  const overhead = panel.querySelector<HTMLButtonElement>('#overhead')!

  for (const { id, label } of navySeaStages) stage.add(new Option(label, id))
  for (const { id, label } of navySeaModes) mode.add(new Option(label, id))
  preset.value = settings.preset
  stage.value = settings.stage
  mode.value = settings.mode
  let priorView: typeof view | undefined

  function applySurface() {
    const slots = navySeaStages[stage.selectedIndex]!.slots
    setup.config.layers.forEach((layer, i) => {
      const weight = layer.blend.layerContribute ?? 1
      material.setParameter('uLayerContribute' + i, {
        type: 'float',
        value: slots.includes(i) ? weight : 0
      })
    })
    material.setParameter('uViewMode', { type: 'int', value: Number(mode.value) })
  }
  function applyView() {
    camera.transform.setPosition([view.x, view.height, view.z])
    camera.transform.setRotation([view.pitch, view.yaw, 0])
    camera.setPerspective({
      near: camera.near,
      far: camera.far,
      aspect: camera.aspect,
      fovY: (view.fov * Math.PI) / 180
    })
    eye.value = String(view.height)
    eyeValue.value = view.height.toFixed(2) + ' m'
    overhead.textContent = priorView ? '返回原视角' : '俯看浪脊'
    overhead.setAttribute('aria-pressed', String(Boolean(priorView)))
  }
  const refreshStatus = () => {
    refreshFFT()
    const ready = playback.ready && environment.ready
    panel.setAttribute('aria-busy', String(!ready))
    advance.disabled = !ready
    const text = environment.lastBakeError
      ? '天空加载失败'
      : ready
        ? playback.time.toFixed(1) + ' s'
        : '正在生成天空与白沫…'
    if (clock.value !== text) clock.value = text
    const caption = playback.paused ? '继续' : '暂停'
    if (pause.textContent !== caption) pause.textContent = caption
    pause.setAttribute('aria-pressed', String(playback.paused))
  }
  const events = new AbortController()
  const { signal } = events
  const refreshFFT = mountFFTResolutionControls(panel, setup, signal)
  const freezeSurface = () => {
    playback.paused = true
    applySurface()
    refreshStatus()
  }
  const playPause = () => {
    playback.paused = !playback.paused
    refreshStatus()
  }

  stage.addEventListener(
    'change',
    () => {
      playback.seek(playback.time)
      freezeSurface()
    },
    { signal }
  )
  mode.addEventListener('change', freezeSurface, { signal })
  pause.addEventListener('click', playPause, { signal })
  advance.addEventListener('click', () => playback.stepOnce(), { signal })
  panel.querySelector('#side-light')!.addEventListener(
    'click',
    () => {
      Object.assign(view, sideLightFrame.view)
      priorView = undefined
      stage.value = 'both'
      mode.value = '0'
      playback.seek(sideLightFrame.time)
      applyView()
      freezeSurface()
    },
    { signal }
  )
  preset.addEventListener(
    'change',
    () => {
      const url = new URL(window.location.href)
      const params = {
        sea: preset.value,
        t: playback.time,
        still: 1,
        x: view.x,
        z: view.z,
        yaw: view.yaw,
        pitch: view.pitch,
        fov: view.fov,
        eye: view.height,
        stage: stage.value,
        mode: mode.value
      }
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))
      window.location.replace(url.href)
    },
    { signal }
  )
  overhead.addEventListener(
    'click',
    () => {
      if (priorView) {
        Object.assign(view, priorView)
        priorView = undefined
      } else {
        priorView = { ...view }
        Object.assign(view, overheadView)
      }
      applyView()
    },
    { signal }
  )
  panel.querySelector('#reset')!.addEventListener(
    'click',
    () => {
      priorView = undefined
      Object.assign(view, navySeaView)
      applyView()
    },
    { signal }
  )
  eye.addEventListener(
    'input',
    () => {
      view.height = eye.valueAsNumber
      applyView()
    },
    { signal }
  )

  applySurface()
  applyView()
  refreshStatus()
  const stopLookInput = mountSeaLookInput(canvas, camera, view, applyView, {
    heightRange: [Number(eye.min), Number(eye.max)],
    playPause
  })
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
