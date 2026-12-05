import { replaceRootSceneParameter } from '@/ui/mountRootSceneToggle'
import { maxFFTResolutionLevel, type FFTOceanScene } from './createFFTOceanScene'

export function mountFFTResolutionControls(
  panel: HTMLDetailsElement,
  setup: FFTOceanScene,
  signal: AbortSignal
): () => void {
  const group = document.createElement('fieldset')
  group.className = 'ocean-fft'
  group.innerHTML = `<legend>FFT 分辨率</legend>
    <div><button type="button" data-action="fft-down">降一档</button>
      <button type="button" data-action="fft-up">升一档</button>
      <output aria-label="当前 FFT 档位"></output></div>
    <ol aria-label="四层 FFT 网格"></ol>`
  const lower = group.querySelector<HTMLButtonElement>('[data-action=fft-down]')!
  const higher = group.querySelector<HTMLButtonElement>('[data-action=fft-up]')!
  const levelLabel = group.querySelector('output')!
  const list = group.querySelector('ol')!
  const rows = setup.config.layers.map((layer, index) => {
    const item = document.createElement('li')
    item.append('第 ' + (index + 1) + ' 层 ')
    const size = document.createElement('b')
    item.append(size)
    if (layer.initialSpectrum.amplitude === 0 && layer.blend.layerContribute === 0)
      item.append('（占位）')
    list.append(item)
    return size
  })
  let shownLevel = -1
  let waitingForGrids = true
  function refresh() {
    const level = setup.fftResolutionLevel
    if (shownLevel === level && !waitingForGrids) return
    shownLevel = level
    const sizes = setup.simulation.publishedResolutions
    waitingForGrids =
      !sizes || setup.config.layers.some(({ grid }, i) => grid.fftResolution !== sizes[i])
    higher.disabled = level === 0
    lower.disabled = level === maxFFTResolutionLevel
    const label = waitingForGrids
      ? '正在应用…'
      : level === 0
        ? '最高档（原分辨率）'
        : '已降 ' + level + ' 档'
    if (levelLabel.value !== label) levelLabel.value = label
    rows.forEach((row, index) => {
      const n = sizes?.[index]
      const label = n === undefined ? '…' : n + '×' + n
      if (row.textContent !== label) row.textContent = label
    })
  }
  function change(step: number) {
    setup.setFFTResolutionLevel(setup.fftResolutionLevel + step)
    refresh()
    // Preserve the tier when the preset or local-rise controls reopen this scene.
    const level = setup.fftResolutionLevel
    replaceRootSceneParameter('fftLevel', level === 0 ? null : String(level))
  }
  const requested = new URLSearchParams(window.location.search).get('fftLevel')
  if (requested === '1' || requested === '2') setup.setFFTResolutionLevel(Number(requested))
  refresh()
  lower.addEventListener('click', () => change(1), { signal })
  higher.addEventListener('click', () => change(-1), { signal })
  panel.insertBefore(group, panel.querySelector('small'))
  return refresh
}
