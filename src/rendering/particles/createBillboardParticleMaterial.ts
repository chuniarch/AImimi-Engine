import { VertexAttributeSemantic } from '@/rendering/resources/VertexAttributeSemantic'
import { Material } from '@/rendering/resources/Material'
import { ShaderModule } from '@/rendering/resources/ShaderModule'

/**
 * [新增 P2-billboard] 两个三角形形成面向相机的圆盘，尺寸为世界空间米制半径。
 * [DESIGN-WEIGHT:3][particle-billboard-premultiplied-alpha]
 *
 * 先将中心变到 view space，再沿观察空间 XY 偏移 radius；无需 gl_PointSize。
 * color 输入为未预乘线性 RGB/alpha，在片元阶段乘一次 alpha；Backend 使用 ONE/ONE_MINUS_SRC_ALPHA。
 * 软边是圆盘覆盖近似，不是水滴折射、球面深度、厚度或 FLIP 连续表面。
 */
export function createBillboardParticleMaterial(): {
  readonly shaderModule: ShaderModule
  readonly material: Material
} {
  const shaderModule = new ShaderModule({
    name: 'BillboardParticleMaterial',
    language: 'glsl-es-100',
    vertexSource: `
      attribute vec3 ${VertexAttributeSemantic.Position};
      attribute vec4 ${VertexAttributeSemantic.Color};
      attribute vec2 corner;
      attribute float radius;
      uniform mat4 uModel;
      uniform mat4 uView;
      uniform mat4 uProjection;
      varying vec2 vCorner;
      varying vec4 vColor;
      void main() {
        vec4 center = uView * uModel * vec4(${VertexAttributeSemantic.Position}, 1.0);
        center.xy += corner * radius;
        gl_Position = uProjection * center;
        vCorner = corner;
        vColor = ${VertexAttributeSemantic.Color};
      }
    `,
    fragmentSource: `
      precision mediump float;
      varying vec2 vCorner;
      varying vec4 vColor;
      void main() {
        float r2 = dot(vCorner, vCorner);
        if (r2 >= 1.0) discard;
        float alpha = vColor.a * (1.0 - smoothstep(0.64, 1.0, r2));
        gl_FragColor = vec4(vColor.rgb * alpha, alpha);
      }
    `,
    builtInUniforms: { modelMatrix: 'uModel', viewMatrix: 'uView', projectionMatrix: 'uProjection' }
  })
  try {
    return {
      shaderModule,
      material: new Material({
        shaderModule,
        state: {
          blend: 'premultiplied-alpha',
          depthTest: true,
          depthWrite: false,
          cullMode: 'none',
          dither: false
        }
      })
    }
  } catch (error) {
    shaderModule.dispose()
    throw error
  }
}
