import '@/styles/main.css'
import '@/styles/gui-stack.css'
import '@/styles/tweakpane-theme.css'
import '@/styles/datgui-theme.css'
import { logger } from '@/logging/Logger'
import { Engine } from './engine'
import { mountOceanLoadingScreen } from './ui/mountOceanLoadingScreen'
import { mountRootSceneToggle, readRootScene } from './ui/mountRootSceneToggle'
import { WebGLNotSupportedError } from './errors/EngineError/WebGLError/WebGLNotSupportedError'
import { WebGLExtensionError } from './errors/EngineError/WebGLError/WebGLExtensionError'
import { ResourceLoadError } from './errors/EngineError/ResourceError/ResourceLoadError'
import { EngineError } from './errors/EngineError/BaseError'
import { EngineInitializationError } from './errors/EngineError/EngineInitializationError'

import { loadNavySeaScene } from './scenes/water/fftOcean/navySea/loadScene'
import { loadOpenSeaScene } from './scenes/water/fftOcean/openSea/loadScene'
import { loadSwellSeaScene } from './scenes/water/fftOcean/swellSea/loadScene'
import { loadGames202Scenes } from './scenes/games202/loadGames202Scene'

let titleEle = document.querySelector('head title')
if (!titleEle) {
  titleEle = document.createElement('title')
  titleEle.textContent = `Refactored Games202 Project ${__BUILD_TIME__}`
  document.head.appendChild(titleEle)
} else {
  titleEle.textContent = `Refactored Games202 Project ${__BUILD_TIME__}`
}

const canvas = document.querySelector<HTMLCanvasElement>('#glcanvas')
// 如果 canvas 不存在就抛出错误
if (!canvas) {
  alert('Cannot find canvas element with id #glcanvas\n找不到Canvas元素，请试试别的浏览器吧')
  throw new EngineInitializationError('Cannot find canvas element with id #glcanvas')
}

const query = new URLSearchParams(window.location.search)
const scene = readRootScene(query)
const loading = scene === 'games202' ? undefined : mountOceanLoadingScreen()
if (loading) import.meta.hot?.dispose(loading.dispose)
const unmountRootSceneToggle = mountRootSceneToggle(scene)
import.meta.hot?.dispose(unmountRootSceneToggle)

async function startScene(canvas: HTMLCanvasElement) {
  const engine = Engine.create(canvas, {
    pixelRatio:
      scene === 'games202'
        ? undefined
        : (width) =>
            Math.min(
              window.devicePixelRatio || 1,
              1.5,
              1600 / Math.max(1, width),
              scene === 'ocean-swell' || scene === 'ocean-navy'
                ? Math.sqrt(1550000 / Math.max(1, width * window.innerHeight))
                : Infinity
            ),
    debugDrawErrors: query.get('debugDrawErrors') === '1'
  })
  if (loading) {
    const unsubscribe = engine.onLoopFailure(loading.fail)
    import.meta.hot?.dispose(unsubscribe)
  }
  await engine.init()
  if (scene === 'games202') {
    await engine.loadScene(loadGames202Scenes)
  } else {
    const oceanLoaders = {
      ocean: loadOpenSeaScene,
      'ocean-swell': loadSwellSeaScene,
      'ocean-navy': loadNavySeaScene
    }
    await engine.loadScene((context) => oceanLoaders[scene](context, loading?.update))
  }
  engine.start()
}

void startScene(canvas).catch((error: unknown) => {
  loading?.fail()
  console.error('引擎启动失败:', error)
})

// ==================== method 3rd ====================
// void (async () => {
//   try {
//     await engine.init()
//     engine.mainLoop()
//   } catch (error) {
//     console.error('引擎启动失败:', error)
//   }
// })()

// ==================== handle errors ====================

function handleError(error: unknown) {
  console.error(error)

  if (error instanceof WebGLNotSupportedError) {
    // WebGL不支持
    showErrorDialog({
      title: 'WebGL 不支持',
      message: error.toUserMessage(),
      actions: [{ label: '查看浏览器支持', href: 'https://get.webgl.org/' }]
    })
  } else if (error instanceof WebGLExtensionError) {
    // 扩展不支持
    showErrorDialog({
      title: '硬件不支持',
      message: error.toUserMessage(),
      detail: `缺少扩展：${error.extensionName}`,
      actions: [{ label: '更新显卡驱动', href: 'https://www.nvidia.com/drivers' }]
    })
  } else if (error instanceof ResourceLoadError) {
    // 资源加载失败
    showErrorDialog({
      title: '资源加载失败',
      message: error.toUserMessage(),
      detail: error.context?.httpStatus ? `HTTP ${error.context.httpStatus}` : undefined,
      actions: [{ label: '重试', onClick: () => window.location.reload() }]
    })
  } else if (error instanceof EngineError) {
    // 其他引擎错误
    showErrorDialog({
      title: '引擎错误',
      message: error.toUserMessage(),
      detail: `错误码：${error.code}`,
      actions: [{ label: '反馈问题', href: 'https://github.com/your-repo/issues' }]
    })
  } else {
    // 未知错误
    showErrorDialog({
      title: '未知错误',
      message: '程序遇到未知错误，请刷新页面重试。',
      detail: error instanceof Error ? error.message : String(error)
    })
  }

  // 上报错误到监控系统
  if (error instanceof EngineError) {
    reportError(error.toJSON())
  }
}

function showErrorDialog(config: {
  title: string
  message: string
  detail?: string
  actions?: Array<{
    label: string
    onClick?: () => void
    href?: string
  }>
}) {
  // 创建错误对话框UI
  const dialog = document.createElement('div')
  dialog.className = 'error-dialog'
  dialog.innerHTML = `
    <div class="error-dialog-content">
      <h2>${config.title}</h2>
      <p>${config.message}</p>
      ${config.detail ? `<details><summary>详细信息</summary>${config.detail}</details>` : ''}
      <div class="error-actions">
        ${
          config.actions
            ?.map((action) =>
              action.href
                ? `<a href="${action.href}" target="_blank">${action.label}</a>`
                : `<button onclick="${action.onClick}">${action.label}</button>`
            )
            .join('') ?? ''
        }
      </div>
    </div>
  `
}

function reportError(errorData: unknown) {
  // 发送到监控服务（Sentry、LogRocket等）
  logger.error('Report error:', errorData)
}
