import { Renderer } from '@/rendering/Renderer'
import { RenderPipeline } from '@/rendering/passes/RenderPipeline'
import { ForwardPass } from '@/rendering/passes/ForwardPass'
import { ParticlePass } from '@/rendering/passes/ParticlePass'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import { createFlipDamBreakScene } from '@/scenes/particles/createFlipDamBreakScene'

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!
const status = document.querySelector<HTMLOutputElement>('#status')!
const toggle = document.querySelector<HTMLButtonElement>('#toggle')!
const step = document.querySelector<HTMLButtonElement>('#step')!
function start() {
  const backend = new WebGL1Backend(canvas, 'FLIP dam break', {
    antialias: false
  })
  const pipeline = new RenderPipeline()
  pipeline.addPass(new ForwardPass())
  pipeline.addPass(new ParticlePass())
  const renderer = new Renderer(backend, pipeline, new RenderListBuilder())
  let world = createFlipDamBreakScene(canvas.width / canvas.height)
  let playing = true,
    frame = 0,
    accumulator = 0,
    previous = 0,
    request = 0
  function draw(dt: number) {
    const time = world.solver.time
    renderer.render({
      scene: world.scene,
      camera: world.camera,
      frame: {
        frameNumber: ++frame,
        timeSeconds: time,
        deltaSeconds: dt,
        drawingBufferWidth: canvas.width,
        drawingBufferHeight: canvas.height,
        pixelRatio: 1
      }
    })
    status.textContent = time.toFixed(2) + ' s　·　' + world.pool.count + ' 粒子'
  }
  function advance(n: number) {
    for (let i = 0; i < n; i++) world.solver.step()
    world.pool.publish(world.solver.time)
  }
  function controls() {
    toggle.textContent = playing ? '暂停' : '播放'
    step.disabled = playing
  }
  toggle.onclick = () => {
    playing = !playing
    accumulator = 0
    previous = 0
    controls()
  }
  step.onclick = () => {
    if (backend.ready) {
      advance(1)
      draw(1 / 120)
    }
  }
  document.querySelector<HTMLButtonElement>('#reset')!.onclick = () => {
    const next = createFlipDamBreakScene(canvas.width / canvas.height)
    world.scene.dispose()
    world = next
    playing = false
    accumulator = 0
    previous = 0
    controls()
    if (backend.ready) draw(0)
  }
  function tick(now: number) {
    try {
      if (backend.ready && playing) {
        accumulator += previous ? Math.min((now - previous) / 1000, 1 / 30) : 0
        const steps = Math.floor(accumulator * 120)
        if (steps) {
          advance(steps)
          accumulator -= steps / 120
        }
        draw(steps / 120)
      }
      previous = now
      request = requestAnimationFrame(tick)
    } catch (error) {
      status.textContent = '运行中断 · ' + String(error)
      playing = false
      controls()
    }
  }
  canvas.addEventListener('webglcontextrestored', () => {
    previous = 0
    if (backend.ready) draw(0)
  })
  controls()
  draw(0)
  request = requestAnimationFrame(tick)
  window.addEventListener(
    'pagehide',
    () => {
      cancelAnimationFrame(request)
      renderer.dispose()
      world.scene.dispose()
    },
    { once: true }
  )
}
try {
  start()
} catch (error) {
  status.textContent = '启动失败 · ' + String(error)
}
