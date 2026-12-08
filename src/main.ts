import '@/styles/main.css'
import '@/styles/gui-stack.css'
import '@/styles/tweakpane-theme.css'
import '@/styles/datgui-theme.css'
import { Engine } from './engine'
import { mountOceanLoadingScreen } from './ui/mountOceanLoadingScreen'
import { mountRootSceneToggle, readRootScene } from './ui/mountRootSceneToggle'
import { EngineInitializationError } from './errors/EngineError/EngineInitializationError'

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
  if (scene === 'games202') {
    const { loadGames202Scenes } = await import('./scenes/games202/loadGames202Scene')
    await engine.loadScene(loadGames202Scenes)
  } else {
    const loadOcean = await (scene === 'ocean'
      ? import('./scenes/water/fftOcean/openSea/loadScene').then((m) => m.loadOpenSeaScene)
      : scene === 'ocean-swell'
        ? import('./scenes/water/fftOcean/swellSea/loadScene').then((m) => m.loadSwellSeaScene)
        : import('./scenes/water/fftOcean/navySea/loadScene').then((m) => m.loadNavySeaScene))
    await engine.loadScene(async (context) => loadOcean(context, loading?.update))
  }
  engine.start()
}

void startScene(canvas).catch((error: unknown) => {
  loading?.fail()
  console.error('引擎启动失败:', error)
})
