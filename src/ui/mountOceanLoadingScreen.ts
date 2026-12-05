import type { OceanPreparationStage } from '@/scenes/water/fftOcean/rendering/createOceanPresentation'

const messages = {
  scene: '正在加载海面…',
  'sky-and-foam': '正在加载天空与白沫…',
  sky: '正在加载天空…',
  foam: '正在加载白沫…',
  failed: '海面加载失败，请刷新页面重试。'
}

export function mountOceanLoadingScreen() {
  const dialog = document.createElement('dialog')
  dialog.className = 'ocean-loading'
  dialog.setAttribute('aria-label', '海面加载状态')
  const status = document.createElement('span')
  status.setAttribute('role', 'status')
  dialog.append(status)
  document.body.append(dialog)
  dialog.addEventListener('cancel', (event) => event.preventDefault())

  function update(stage: OceanPreparationStage | 'scene' | 'failed') {
    if (!dialog.isConnected) return
    if (stage === 'ready') {
      dialog.close()
    } else {
      status.textContent = messages[stage]
      if (!dialog.open) dialog.showModal()
    }
  }

  update('scene')
  return {
    update,
    fail: () => update('failed'),
    dispose() {
      dialog.close()
      dialog.remove()
    }
  }
}
