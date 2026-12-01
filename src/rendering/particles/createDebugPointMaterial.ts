import { ShaderModule } from '@/rendering/resources/ShaderModule'
import { Material } from '@/rendering/resources/Material'

/**
 * [新增 P1-point-material] 不透明、固定像素大小的圆点材质，用于观察粒子位置与颜色。
 * [DESIGN-WEIGHT:2][point-visualization-versus-water-surface]
 *
 * 位置由 Geometry 提供，尺寸由 Material 提供；两者都不负责仿真。
 * 它是可运行的通用诊断显示，不是最终的水滴/水雾/连续 FLIP 水体。
 * gl_PointCoord 的圆形裁剪只适合 POINTS；线/三角形必须使用自己的着色器。
 *
 * @param pointSizePixels drawing buffer 中的直径，非 CSS px；Backend 校验设备范围。
 * @returns 两个独立 Resource；调用者必须分别 retain，Material 不替调用者拥有 Shader。
 */
export function createDebugPointMaterial(pointSizePixels = 9): {
  readonly shaderModule: ShaderModule
  readonly material: Material
} {
  const shaderModule = new ShaderModule({
    name: 'DebugPointMaterial',
    language: 'glsl-es-100',
    vertexSource: `
      attribute vec3 position;
      attribute vec4 color;
      uniform mat4 uModel;
      uniform mat4 uView;
      uniform mat4 uProjection;
      uniform float uPointSize;
      varying vec4 vColor;
      void main() {
        gl_Position = uProjection * uView * uModel * vec4(position, 1.0);
        gl_PointSize = uPointSize;
        vColor = color;
      }
    `,
    fragmentSource: `
      precision mediump float;
      varying vec4 vColor;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        if (dot(p,p) > 1.0) discard;
        gl_FragColor = vec4(vColor.rgb, 1.0);
      }
    `,
    builtInUniforms: {
      modelMatrix: 'uModel',
      viewMatrix: 'uView',
      projectionMatrix: 'uProjection',
      pointSizePixels: 'uPointSize'
    }
  })
  try {
    return Object.freeze({
      shaderModule,
      material: new Material({ shaderModule, pointSizePixels, state: { cullMode: 'none' } })
    })
  } catch (error) {
    shaderModule.dispose()
    throw error
  }
}
