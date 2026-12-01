import { ParticleNode } from '@/rendering/scene/ParticleNode'
import type { PreparedParticleDraw } from '@/rendering/particles/ParticleRenderResources'
import { mat4 } from 'gl-matrix'
import { ResourceDisposedError } from '@/rendering/core/errors'
import { InvalidRenderViewError } from '@/rendering/core/errors/InvalidRenderViewError'
import { DirectionalLight } from '@/rendering/scene/lights/DirectionalLight'
import { Light } from '@/rendering/scene/lights/Light'
import { createDirectionalLightSnapshot } from './createDirectionalLightSnapshot'
import type { LightFrameSnapshot, LightSnapshot } from './LightFrameSnapshot'
import { Mesh } from '@/rendering/scene/Mesh'
import { Scene } from '@/rendering/scene/Scene'
import { Camera } from '@/rendering/scene/cameras/Camera'
import type { Vec3Tuple } from '@/rendering/core/math/tuples'
import { copyMat4Snapshot } from './copyMat4Snapshot'
import type { RenderItem } from './RenderItem'
import { RenderList } from './RenderList'
import type { RenderView } from './RenderView'
import type { ViewState } from './ViewState'

/** 成功才返回完整结果；不缓存上一次结果或失败半成品。 */
export interface RenderListBuildResult {
  readonly viewState: ViewState
  readonly renderList: RenderList
  readonly lights: LightFrameSnapshot
}

/**
 * 将可变 Scene/Camera 转换成单帧绘制输入。
 *
 * @remarks
 * [DESIGN-WEIGHT:2][frame-world-update-boundary]
 *
 * 一次 build 只做一轮可见遍历，Pass 不再读取场景。
 * updateWorldMatrix 只更新节点及祖先，不更新后代，因此仍逐个复制 Mesh 世界矩阵。
 * 多次祖先缓存检查不等于重复矩阵计算；没有变更时 worldVersion 不增加。
 *
 * 提取同步进行，期间不得修改树或变换；本版不提供提取过程的用户钩子。
 *
 * [DESIGN-WEIGHT:3][frame-light-extraction-boundary]
 * 同一轮遍历也复制可见灯光的数值与阴影设置，不限制灯数，不按零强度剔除。
 * 任一灯的方向、资源或派生数值无效时，整次 build 失败，不返回部分队列。
 * 灯光快照中只有 shadow Resource 身份是借用引用；Pass 不再读取可变 Light。
 */
export class RenderListBuilder {
  /**
   * 复制相机 → 更新根节点 → 可见遍历 → 分类 → 冻结。
   *
   * @remarks
   * [DESIGN-WEIGHT:3][frame-camera-value-snapshot]
   *
   * viewMatrix 是 camera world matrix 的逆；不可逆或非有限时拒绝本次提取，
   * 不用单位矩阵掩盖错误。局部临时缓冲不会被返回给调用者。
   */
  build(view: RenderView): RenderListBuildResult {
    if (view === null || typeof view !== 'object')
      throw new InvalidRenderViewError('view', 'must be an object')

    const { scene, camera } = view

    if (!(scene instanceof Scene)) throw new InvalidRenderViewError('scene', 'must be a Scene')

    if (!(camera instanceof Camera)) throw new InvalidRenderViewError('camera', 'must be a Camera')

    if (scene.disposed) throw new ResourceDisposedError('Scene')

    const cameraWorld = new Float32Array(16)
    const viewMatrix = new Float32Array(16)
    const projection = new Float32Array(16)

    /**
     * 将相机的当前世界矩阵写入本次 build 独立创建的 Float32 缓冲。
     *
     * @remarks
     * [DESIGN-WEIGHT:3][frame-camera-value-snapshot]
     *
     * copyWorldMatrixTo 会先更新相机及其祖先的世界矩阵，再复制 16 个分量。
     * cameraWorld 不与 Camera 的内部矩阵共用存储，所以相机后续修改不会改变它。
     * 但 cameraWorld 仍是可写的临时 Float32Array，复制本身并不等于冻结或验证。
     */
    camera.copyWorldMatrixTo(cameraWorld)

    /**
     * 验证 16 个分量均为有限数，并生成冻结的普通数组 world。
     *
     * @remarks
     * [DESIGN-WEIGHT:2][frame-camera-validation-copy]
     *
     * world 供下面求逆和提取世界位置使用。这里复用 copyMat4Snapshot，
     * 因而同时执行验证、复制和冻结；第二次复制并非隔离 Camera 所必需，
     * 因为上一行已经完成存储隔离，且 cameraWorld 不会被跨 Mesh 复用。
     * 若未来将验证独立为不复制的操作，可直接用 cameraWorld 求逆、读取位置，
     * 但仍须保留有限数验证及下面的不可逆矩阵检查。
     */
    const world = copyMat4Snapshot(cameraWorld, 'camera.worldMatrix')

    if (mat4.invert(viewMatrix, world) === null)
      throw new InvalidRenderViewError('camera.worldMatrix', 'must be invertible')

    camera.copyProjectionMatrixTo(projection)

    const position: Vec3Tuple = Object.freeze([world[12], world[13], world[14]])

    const viewState: ViewState = Object.freeze({
      viewMatrix: copyMat4Snapshot(viewMatrix, 'camera.viewMatrix'),
      projectionMatrix: copyMat4Snapshot(projection, 'camera.projectionMatrix'),
      cameraWorldPosition: position
    })

    scene.updateWorldMatrix()

    const background: RenderItem[] = []
    const opaque: RenderItem[] = []
    const lights: LightSnapshot[] = []
    const particles: PreparedParticleDraw[] = []
    const scratch = new Float32Array(16)

    // 同一次可见遍历提取 Mesh 和 Light；隐藏父节点的整个子树都不参与。
    scene.traverseVisible((node) => {
      if (node instanceof DirectionalLight) {
        lights.push(createDirectionalLightSnapshot(node, viewState))
        return
      }
      if (node instanceof Light) {
        throw new InvalidRenderViewError('light', 'unsupported light type: ' + node.debugLabel)
      }
      // [新增 P2-extraction] 只派生绘制数据，不推进粒子时间；发生在整帧读取锁之前。
      if (node instanceof ParticleNode) {
        node.copyWorldMatrixTo(scratch)
        particles.push(node.prepare(viewState, copyMat4Snapshot(scratch, 'particle.worldMatrix')))
        return
      }
      if (!(node instanceof Mesh)) return

      node.copyWorldMatrixTo(scratch)

      const renderItem: RenderItem = {
        castShadow: node.castShadow,
        geometry: node.geometry,
        material: node.material,
        worldMatrix: copyMat4Snapshot(scratch, 'mesh.worldMatrix')
      }

      if (renderItem.material.queue === 'background') {
        background.push(renderItem)
      } else {
        opaque.push(renderItem)
      }
    })

    return Object.freeze({
      viewState,
      // [新增 P2-order] 诊断点先写深度；透明批次按中心深度排序，批次穿插限制见提案。
      renderList: new RenderList(
        background,
        opaque,
        particles
          .sort((a, b) => {
            const aBlend = a.item.material.state.blend !== 'none',
              bBlend = b.item.material.state.blend !== 'none'
            return Number(aBlend) - Number(bBlend) || (aBlend ? a.sortDepth - b.sortDepth : 0)
          })
          .map((draw) => draw.item)
      ),
      lights: Object.freeze(lights)
    })
  }
}
