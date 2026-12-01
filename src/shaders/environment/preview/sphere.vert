precision highp float;

attribute vec3 position;
uniform mat4 uModel;
uniform mat4 uView;
uniform mat4 uProjection;
varying highp vec3 vWorldPosition;
varying highp vec3 vNormalWorld;

void main() {
  vec4 world = uModel * vec4(position, 1.0);
  vWorldPosition = world.xyz;
  // 单位球的局部 position 即法线。该场景只使用均匀缩放。
  vNormalWorld = mat3(uModel) * position;
  gl_Position = uProjection * uView * world;
}
