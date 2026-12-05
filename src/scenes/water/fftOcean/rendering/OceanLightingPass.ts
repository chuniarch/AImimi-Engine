import { InvalidParameterBlockError, ResourceDisposedError } from '@/rendering/core/errors'
import type { RenderPass } from '@/rendering/passes/RenderPass'
import type { RenderPassContext } from '@/rendering/passes/RenderPassContext'
import { ParameterBlock } from '@/rendering/resources/ParameterBlock'

/** Scene 持有此资源；在首个有效太阳快照到达之前，直射光贡献为零。 */
export function createOceanLightBlock(): ParameterBlock {
  return new ParameterBlock({
    label: 'ocean/sun/lighting',
    entries: {
      uLightDir: { type: 'vec3', value: [0, 1, 0] },
      uLightRadiance: { type: 'vec3', value: [0, 0, 0] }
    }
  })
}

/** 固定两项布局，避免遗漏 uniform 或与材质本地参数产生第二来源。 */
export function assertOceanLightBlock(block: ParameterBlock): void {
  block.assertUsable()
  if (
    block.names.length !== 2 ||
    block.get('uLightDir')?.type !== 'vec3' ||
    block.get('uLightRadiance')?.type !== 'vec3'
  ) {
    throw new InvalidParameterBlockError(
      block.label,
      'entries',
      'ocean lighting requires exactly uLightDir and uLightRadiance as vec3'
    )
  }
}

/**
 * 从本帧唯一的灯光快照更新海面太阳输入，必须排在 ForwardPass 之前。
 *
 * @remarks
 * [DESIGN-WEIGHT:3][ocean-world-light-snapshot]
 * shader 使用世界空间法线，所以直接读取 surface→light 的 directionToLightWorld。
 * radiance 已包含线性颜色乘强度；这里不反号、不重复乘强度，也不执行曝光。
 * 指定太阳隐藏/移除时写零辐亮度；castShadow 只管阴影，不关闭照明。
 * 两项 set 遵守现有 ParameterBlock 顺序发布合同：异常会阻止 Pipeline 后续 draw。
 * 本 Pass 只借用块，既不重新读取 Light 节点，也不创建 GPU 对象。
 */
export class OceanLightingPass implements RenderPass {
  private readonly lightUUID: string
  private readonly block: ParameterBlock
  public readonly name = 'OceanLightingPass'
  private disposed = false

  constructor(lightUUID: string, block: ParameterBlock) {
    this.lightUUID = lightUUID
    this.block = block

    if (typeof lightUUID !== 'string' || lightUUID.trim().length === 0) {
      throw new RangeError('Ocean sun UUID must be non-empty')
    }
    assertOceanLightBlock(block)
  }

  execute(context: RenderPassContext): undefined {
    if (this.disposed) throw new ResourceDisposedError(this.name)
    const sun = context.lights.find((light) => light.uuid === this.lightUUID)
    this.block.set('uLightDir', { type: 'vec3', value: sun?.directionToLightWorld ?? [0, 1, 0] })
    this.block.set('uLightRadiance', { type: 'vec3', value: sun?.radiance ?? [0, 0, 0] })
    return undefined
  }

  /** Scene 负责释放块；即使块已经释放，退出 Pass 也不读取它。 */
  dispose(): void {
    this.disposed = true
  }
}
