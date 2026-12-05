import { mountSeaLookInput } from '../mountSeaLookInput'
import { mountFFTResolutionControls } from '../mountFFTResolutionControls'
import type { FFTOceanScene } from '../createFFTOceanScene'
import type { FFTOceanSceneGUI } from '../mountFFTOceanSceneGUI'
import { crestHeightBand, defaultCrestSpacing } from './waves'
import {
  markedTime,
  markedView,
  swellSeaView,
  type SwellSeaView,
  type readSwellSeaSettings
} from './settings'
import '../controls.css'

export function mountSwellSeaControls(
  setup: FFTOceanScene,
  canvas: HTMLCanvasElement,
  settings: ReturnType<typeof readSwellSeaSettings>
): FFTOceanSceneGUI {
  const { camera, material, environment, swellSeaPlayback: playback } = setup
  if (!playback) throw new Error('Swell-sea controls require the scene playback pass')
  const view: SwellSeaView = { ...settings.view }
  const panel = document.createElement('details')
  panel.className = 'ocean-controls'
  panel.open = !window.matchMedia?.('(max-width:600px)').matches
  panel.innerHTML = `<summary>涌浪与细波 <output id="clock" aria-label="模拟时间"></output></summary>
    <div><button id="pause" type="button">暂停</button>
      <select id="stage" aria-label="几何波层"><option value="both">涌浪＋细波</option><option value="swell">仅大涌浪</option><option value="detail">仅细波</option></select>
      <select id="mode" aria-label="显示方式"><option value="0">完整海面</option><option value="1">几何灰模</option><option value="2">水面反光 · 无沫</option><option value="3">泡沫分布</option></select>
      <button id="reset" type="button">复位视角</button></div>
    <div><label>眼高 <input type="range" id="eye" min="1.2" max="12" step=".05"><output for="eye" id="eye-value"></output></label></div>
    <div><label>细波间距 <select id="crest-spacing"></select></label>
      <label>中远景短波高度 <select id="far-height"></select></label>
      <button type="button" id="crest-frame">复看 46.6 秒</button></div>
    <small>左键拖动或方向键环视，右键拖动平移，滚轮变焦。切换波层、材质、间距或短波高度会定格在同一帧。</small>`
  const pause = panel.querySelector<HTMLButtonElement>('#pause')!
  const stage = panel.querySelector<HTMLSelectElement>('#stage')!
  const mode = panel.querySelector<HTMLSelectElement>('#mode')!
  const eye = panel.querySelector<HTMLInputElement>('#eye')!
  const eyeValue = panel.querySelector<HTMLOutputElement>('#eye-value')!
  const clock = panel.querySelector<HTMLOutputElement>('#clock')!
  const spacing = panel.querySelector<HTMLSelectElement>('#crest-spacing')!
  const farHeight = panel.querySelector<HTMLSelectElement>('#far-height')!
  for (const n of new Set([1, 1.05, 1.1, 1.15, defaultCrestSpacing])) {
    const value = n.toFixed(2)
    spacing.add(new Option(value + '×', value))
  }
  for (const n of new Set([0.7, 0.75, 0.8, 1, crestHeightBand.farGain])) {
    farHeight.add(new Option(Math.round(n * 100) + '%', n.toFixed(2)))
  }
  mode.value = String(settings.mode)
  spacing.value = defaultCrestSpacing.toFixed(2)
  farHeight.value = settings.farGain.toFixed(2)
  const events = new AbortController()
  const { signal } = events
  const refreshFFT = mountFFTResolutionControls(panel, setup, signal)
  const weightSwell = setup.config.layers[0]!.blend.layerContribute ?? 1
  const weightDetail = setup.config.layers[1]!.blend.layerContribute ?? 1
  const applyLayers = () => {
    material.setParameters({
      uLayerContribute0: { type: 'float', value: stage.value === 'detail' ? 0 : weightSwell },
      uLayerContribute1: { type: 'float', value: stage.value === 'swell' ? 0 : weightDetail },
      uViewMode: { type: 'int', value: Number(mode.value) }
    })
  }
  const applyFarHeight = () =>
    material.setParameter('uCrestHeightBand', {
      type: 'vec3',
      value: [crestHeightBand.nearMetres, crestHeightBand.farMetres, Number(farHeight.value)]
    })
  const applyView = () => {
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
  }
  const refreshStatus = () => {
    refreshFFT()
    const text = environment.lastBakeError
      ? '天空加载失败'
      : !environment.ready
        ? '正在生成天空…'
        : playback.time.toFixed(1) + ' s'
    if (clock.value !== text) clock.value = text
    const caption = playback.paused ? '继续' : '暂停'
    if (pause.textContent !== caption) pause.textContent = caption
    pause.setAttribute('aria-pressed', String(playback.paused))
  }
  const freezeLayers = () => {
    playback.paused = true
    applyLayers()
    refreshStatus()
  }
  const playPause = () => {
    playback.paused = !playback.paused
    refreshStatus()
  }
  stage.addEventListener('change', freezeLayers, { signal })
  mode.addEventListener('change', freezeLayers, { signal })
  pause.addEventListener('click', playPause, { signal })
  farHeight.addEventListener(
    'change',
    () => {
      playback.paused = true
      applyFarHeight()
      refreshStatus()
    },
    { signal }
  )
  spacing.addEventListener(
    'change',
    () => {
      playback.paused = true
      material.setParameter('uCrestSpacing', { type: 'float', value: Number(spacing.value) })
      playback.seek(playback.time)
      refreshStatus()
    },
    { signal }
  )
  panel.querySelector('#crest-frame')!.addEventListener(
    'click',
    () => {
      stage.value = 'both'
      mode.value = '2'
      Object.assign(view, markedView)
      applyView()
      freezeLayers()
      playback.seek(markedTime)
      refreshStatus()
    },
    { signal }
  )
  panel.querySelector('#reset')!.addEventListener(
    'click',
    () => {
      Object.assign(view, swellSeaView)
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
  const stopLookInput = mountSeaLookInput(canvas, camera, view, applyView, {
    heightRange: [Number(eye.min), Number(eye.max)],
    playPause
  })
  applyLayers()
  applyFarHeight()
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
