import { ParticlePool } from '@/rendering/particles/ParticlePool'
import { ParticleNode } from '@/rendering/scene/ParticleNode'
import { Scene } from '@/rendering/scene/Scene'
import { Mesh } from '@/rendering/scene/Mesh'
import { Geometry } from '@/rendering/resources/Geometry'
import { VertexAttribute } from '@/rendering/resources/VertexAttribute'
import { Material } from '@/rendering/resources/Material'
import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { PerspectiveCamera } from '@/rendering/scene/cameras/PerspectiveCamera'
import { FlipSolver3D } from '@/simulation/flip/FlipSolver3D'
import { MacGrid3D } from '@/simulation/flip/MacGrid3D'

/** 箱壁线框与求解器使用相同的米制尺寸。 */
function addTank(scene: Scene, width: number, height: number, depth: number) {
  const values: number[] = []
  const ends = [width, height, depth]
  for (let corner = 0; corner < 8; corner++)
    for (let axis = 0; axis < 3; axis++) {
      if (corner & (1 << axis)) continue
      for (const endpoint of [corner, corner | (1 << axis)])
        for (let d = 0; d < 3; d++) values.push(endpoint & (1 << d) ? ends[d]! : 0)
    }
  const geometry = scene.retain(
    new Geometry({
      topology: 'lines',
      attributes: {
        position: new VertexAttribute({
          itemSize: 3,
          data: new Float32Array(values)
        })
      }
    })
  )
  const shader = scene.retain(
    new ShaderModule({
      name: 'tank outline',
      language: 'glsl-es-100',
      builtInUniforms: {
        modelMatrix: 'M',
        viewMatrix: 'V',
        projectionMatrix: 'P'
      },
      vertexSource:
        'attribute vec3 position; uniform mat4 M,V,P; void main(){gl_Position=P*V*M*vec4(position,1.);}',
      fragmentSource: 'precision mediump float; void main(){gl_FragColor=vec4(.23,.35,.43,1.);}'
    })
  )
  scene.add(new Mesh(geometry, scene.retain(new Material({ shaderModule: shader }))))
}

export function createFlipDamBreakScene(aspect: number) {
  const scene = new Scene()
  try {
    const grid = new MacGrid3D({ nx: 20, ny: 14, nz: 6, cellSize: 0.1 })
    const camera = new PerspectiveCamera({
      fovY: 0.52,
      aspect,
      near: 0.05,
      far: 20
    })
    camera.transform.setPosition([2.05, 1.5, 3.65])
    camera.transform.setRotation([-0.23, 0.29, 0])
    addTank(scene, 2, 1.4, 0.6)
    const pool = scene.retain(new ParticlePool(12 * 20 * 10, 'world'))
    const node = new ParticleNode(pool.source, {
      kind: 'points',
      pointSizePixels: 5
    })
    scene.retain(node.resources)
    scene.add(node)
    // 初始只给位置，速度为零；颜色是初始高度的标记，可追踪水团翻卷。
    for (let k = 0; k < 10; k++)
      for (let j = 0; j < 20; j++)
        for (let i = 0; i < 12; i++) {
          pool.spawn({
            position: [(i + 0.5) * 0.05, (j + 0.5) * 0.05, 0.05 + (k + 0.5) * 0.05],
            color: [0.1 + (0.26 * j) / 19, 0.48 + (0.43 * j) / 19, 0.88 + (0.12 * j) / 19, 1]
          })
        }
    pool.publish(0)
    return { scene, camera, pool, solver: new FlipSolver3D(grid, pool) }
  } catch (error) {
    scene.dispose()
    throw error
  }
}
