import { describe, expect, it, vi } from 'vitest'
import { Renderer } from '@/rendering/Renderer'
import { WebGL1Backend } from '@/rendering/backend/webgl1/WebGL1Backend'
import { RenderPipeline } from '@/rendering/passes/RenderPipeline'
import { ForwardPass } from '@/rendering/passes/ForwardPass'
import { ParticlePass } from '@/rendering/passes/ParticlePass'
import { RenderListBuilder } from '@/rendering/frame/RenderListBuilder'
import { Scene } from '@/rendering/scene/Scene'
import { Mesh } from '@/rendering/scene/Mesh'
import { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'
import { ParticleNode } from '@/rendering/scene/ParticleNode'
import { ParticlePool } from '@/rendering/particles/ParticlePool'
import { CpuParticleSource } from '@/rendering/particles/CpuParticleSource'
import { Material } from '@/rendering/resources/Material'
import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import type { ParticleDisplayOptions } from '@/rendering/particles/types'

function fixture() {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128
  const gl = canvas.getContext('webgl', { antialias: false })!
  const backend = new WebGL1Backend(canvas, 'ParticleRenderer', { antialias: false })
  const scene = new Scene(),
    camera = new PerspectiveCamera({ fovY: Math.PI / 2, aspect: 1, near: 0.1, far: 100 })
  camera.transform.setPosition([0, 0, 2])
  const pipeline = new RenderPipeline()
  pipeline.addPass(new ForwardPass())
  pipeline.addPass(new ParticlePass())
  const renderer = new Renderer(backend, pipeline, new RenderListBuilder())
  const frame = {
    frameNumber: 0,
    timeSeconds: 0,
    deltaSeconds: 0,
    drawingBufferWidth: 128,
    drawingBufferHeight: 128,
    pixelRatio: 1
  }
  const add = (source: CpuParticleSource, options: ParticleDisplayOptions) => {
    const node = new ParticleNode(source, options)
    scene.retain(node.resources)
    scene.add(node)
    return node
  }
  const render = () => renderer.render({ scene, camera, frame })
  const pixel = (x = 64, y = 64) => {
    const data = new Uint8Array(4)
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, data)
    return Array.from(data)
  }
  return {
    canvas,
    gl,
    backend,
    scene,
    camera,
    add,
    render,
    pixel,
    close: () => {
      renderer.dispose()
      scene.dispose()
    }
  }
}

/** 不依靠等待固定秒数猜测恢复完成。 */
function event(target: EventTarget, name: string) {
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      target.removeEventListener(name, done)
      reject(new Error('timeout ' + name))
    }, 5000)
    target.addEventListener(name, done, { once: true })
  })
}

/** 验证普通 Mesh 深度阻挡粒子，且透明状态不会泄漏到下一帧 opaque draw。 */
function addOccluder(scene: Scene) {
  const shader = scene.retain(
    new ShaderModule({
      name: 'Particle test occluder',
      language: 'glsl-es-100',
      vertexSource:
        'attribute vec3 position; uniform mat4 m; uniform mat4 v; uniform mat4 p; void main(){gl_Position=p*v*m*vec4(position,1.0);}',
      fragmentSource: 'precision mediump float; void main(){gl_FragColor=vec4(0.,1.,0.,1.);}',
      builtInUniforms: { modelMatrix: 'm', viewMatrix: 'v', projectionMatrix: 'p' }
    })
  )
  const material = scene.retain(
    new Material({ shaderModule: shader, state: { cullMode: 'none', dither: false } })
  )
  const geometry = scene.retain(
    new Geometry({
      attributes: {
        position: new VertexAttribute({
          data: new Float32Array([-1, -1, 0.5, 1, -1, 0.5, 0, 1, 0.5]),
          itemSize: 3
        })
      }
    })
  )
  const mesh = new Mesh(geometry, material)
  scene.add(mesh)
  return mesh
}

describe('Renderer particle integration', () => {
  it('三个人工位置独立于求解器可画；count=0、1、满容量均不越界', () => {
    const f = fixture(),
      s = f.scene.retain(new CpuParticleSource(3))
    f.add(s, { kind: 'points' })
    try {
      for (const count of [3, 1, 0]) {
        s.publish({
          positions: new Float32Array([-0.8, 0, 0, 0, 0, 0, 0.8, 0, 0]),
          active: { kind: 'range', first: 0, count },
          timeSeconds: 0
        })
        f.render()
        for (const [index, x] of [38, 64, 90].entries())
          expect(f.pixel(x)).toEqual(index < count ? [255, 255, 255, 255] : [0, 0, 0, 255])
      }
    } finally {
      f.close()
    }
  })
  it('外部稀疏槽 1/4 与自有池经过同一节点产生相同像素，B 更新复用存储', () => {
    const f = fixture(),
      external = f.scene.retain(new CpuParticleSource(5)),
      pool = f.scene.retain(new ParticlePool(2))
    const a = pool.spawn({ position: [-0.8, 0, 0] }),
      b = pool.spawn({ position: [0.8, 0, 0] })
    pool.publish(0)
    const poolNode = f.add(pool.source, { kind: 'points' }),
      externalNode = f.add(external, { kind: 'points' })
    externalNode.visible = false
    const update = vi.spyOn(f.gl, 'bufferSubData'),
      allocate = vi.spyOn(f.gl, 'bufferData')
    try {
      f.render()
      const expected = [f.pixel(38), f.pixel(90)],
        allocations = allocate.mock.calls.length
      pool.setPosition(b, [0, 0, 0])
      pool.publish(1)
      f.render()
      expect(f.pixel()).toEqual([255, 255, 255, 255])
      expect(f.pixel(90)).toEqual([0, 0, 0, 255])
      expect(allocate.mock.calls.length).toBe(allocations)
      expect(update).toHaveBeenCalledTimes(1)
      expect(update.mock.calls[0]![1]).toBe(12)
      const positions = new Float32Array(15)
      positions.set([-0.8, 0, 0], 3)
      positions.set([0.8, 0, 0], 12)
      external.publish({ positions, active: { kind: 'slots', slots: [1, 4] }, timeSeconds: 0 })
      poolNode.visible = false
      externalNode.visible = true
      f.render()
      expect([f.pixel(38), f.pixel(90)]).toEqual(expected)
      expect(pool.read(a).position).toEqual([-0.800000011920929, 0, 0])
      expect(pool.source.revision).toBe(2)
    } finally {
      update.mockRestore()
      allocate.mockRestore()
      f.close()
    }
  })
  it('A 消失、C 复用空槽、B 保持位置；零活跃不残留点', () => {
    const f = fixture(),
      pool = f.scene.retain(new ParticlePool(2))
    f.add(pool.source, { kind: 'points' })
    const a = pool.spawn({ position: [-0.8, 0, 0], color: [1, 0, 0, 1] }),
      b = pool.spawn({ position: [0.8, 0, 0], color: [0, 1, 0, 1] })
    try {
      pool.publish(0)
      f.render()
      expect(f.pixel(38)).toEqual([255, 0, 0, 255])
      const oldSlot = pool.read(a).slot
      pool.release(a)
      pool.publish(1)
      f.render()
      expect(f.pixel(38)).toEqual([0, 0, 0, 255])
      expect(f.pixel(90)).toEqual([0, 255, 0, 255])
      const c = pool.spawn({ position: [0, 0, 0], color: [0, 0, 1, 1] })
      expect(pool.read(c).slot).toBe(oldSlot)
      expect(c).not.toBe(a)
      pool.publish(1)
      f.render()
      expect(f.pixel()).toEqual([0, 0, 255, 255])
      expect(f.pixel(90)).toEqual([0, 255, 0, 255])
      pool.release(b)
      pool.release(c)
      pool.publish(2)
      f.render()
      expect(f.pixel()).toEqual([0, 0, 0, 255])
      expect(f.pixel(90)).toEqual([0, 0, 0, 255])
    } finally {
      f.close()
    }
  })
  it('billboard 使用三角形；投影直径大于点尺寸上限也能绘制', () => {
    const f = fixture(),
      s = f.scene.retain(new CpuParticleSource(1))
    const max = (f.gl.getParameter(f.gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1]!
    s.publish({
      positions: new Float32Array(3),
      radii: new Float32Array([(max + 64) / 64]),
      active: { kind: 'range', first: 0, count: 1 },
      timeSeconds: 0
    })
    f.add(s, { kind: 'billboard' })
    const draw = vi.spyOn(f.gl, 'drawArrays'),
      query = vi.spyOn(f.gl, 'getParameter')
    try {
      f.render()
      expect(f.pixel()).toEqual([255, 255, 255, 255])
      expect(draw).toHaveBeenCalledWith(f.gl.TRIANGLES, 0, 6)
      expect(query.mock.calls.some(([param]) => param === f.gl.ALIASED_POINT_SIZE_RANGE)).toBe(
        false
      )
      expect(f.gl.getError()).toBe(f.gl.NO_ERROR)
    } finally {
      draw.mockRestore()
      query.mockRestore()
      f.close()
    }
  })
  it('按深度先蓝后红，预乘 alpha 合成；重复 draw 不推进 source', () => {
    const f = fixture(),
      s = f.scene.retain(new CpuParticleSource(2))
    s.publish({
      positions: new Float32Array([0, 0, 0, 0, 0, -1]),
      radii: new Float32Array([0.6, 0.6]),
      colors: new Float32Array([1, 0, 0, 0.5, 0, 0, 1, 0.5]),
      active: { kind: 'range', first: 0, count: 2 },
      timeSeconds: 4
    })
    f.add(s, { kind: 'billboard' })
    try {
      f.render()
      const p = f.pixel()
      expect(p[0]).toBeCloseTo(128, 0)
      expect(p[1]).toBe(0)
      expect(p[2]).toBeCloseTo(64, 0)
      expect(f.gl.isEnabled(f.gl.BLEND)).toBe(true)
      expect(f.gl.getParameter(f.gl.DEPTH_WRITEMASK)).toBe(false)
      f.render()
      expect(f.pixel()).toEqual(p)
      expect(s.revision).toBe(1)
      const blocker = addOccluder(f.scene)
      f.render()
      expect(f.pixel()).toEqual([0, 255, 0, 255])
      blocker.visible = false
      f.render()
      expect(f.pixel()).toEqual(p)
      // 只剩不透明 Mesh，下一帧必须把上一帧 BLEND 关闭并恢复 depthWrite。
      blocker.visible = true
      for (const node of f.scene.children) if (node instanceof ParticleNode) node.visible = false
      f.render()
      expect(f.gl.isEnabled(f.gl.BLEND)).toBe(false)
      expect(f.gl.getParameter(f.gl.DEPTH_WRITEMASK)).toBe(true)
    } finally {
      f.close()
    }
  })
  it('两批不穿插 billboard 的批次排序不依赖场景 add 顺序', () => {
    const f = fixture()
    for (const [z, color] of [
      [0, [1, 0, 0, 0.5]],
      [-1, [0, 0, 1, 0.5]]
    ] as const) {
      const s = f.scene.retain(new CpuParticleSource(1))
      s.publish({
        positions: new Float32Array([0, 0, z]),
        radii: new Float32Array([0.6]),
        colors: new Float32Array(color),
        active: { kind: 'range', first: 0, count: 1 },
        timeSeconds: 0
      })
      f.add(s, { kind: 'billboard' })
    }
    try {
      f.render()
      expect(f.pixel()[0]).toBeCloseTo(128, 0)
      expect(f.pixel()[2]).toBeCloseTo(64, 0)
    } finally {
      f.close()
    }
  })
  it('context 恢复后从最新 CPU 状态重传，重复渲染不重放生命周期', async () => {
    const f = fixture(),
      pool = f.scene.retain(new ParticlePool(2)),
      id = pool.spawn({ position: [-0.8, 0, 0] })
    f.add(pool.source, { kind: 'billboard' })
    pool.publish(0)
    const extension = f.gl.getExtension('WEBGL_lose_context')!
    try {
      f.render()
      const lost = event(f.canvas, 'webglcontextlost')
      extension.loseContext()
      await lost
      pool.setPosition(id, [0, 0, 0])
      pool.publish(1)
      await new Promise((resolve) => setTimeout(resolve, 0))
      const restored = event(f.canvas, 'webglcontextrestored')
      extension.restoreContext()
      await restored
      f.render()
      expect(f.pixel()[0]).toBe(255)
      expect(f.pixel(38)).toEqual([0, 0, 0, 255])
      expect(pool.count).toBe(1)
      expect(pool.source.revision).toBe(2)
    } finally {
      f.close()
    }
  }, 15000)
})
