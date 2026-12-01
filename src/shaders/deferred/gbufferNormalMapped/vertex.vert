precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;
attribute vec4 tangent;
uniform mat4 uModelMatrix;
uniform mat4 uViewMatrix;
uniform mat4 uProjectionMatrix;
uniform mat3 uNormalMatrix;
varying vec3 vPositionView;
varying vec3 vNormalWorld;
varying vec4 vTangentWorld;
varying vec2 vUv;
void main() {
  vec4 world = uModelMatrix * vec4(position, 1.0);
  vPositionView = (uViewMatrix * world).xyz;
  vNormalWorld = normalize(uNormalMatrix * normal);
  vTangentWorld = vec4(mat3(uModelMatrix) * tangent.xyz, tangent.w);
  vUv = uv;
  gl_Position = uProjectionMatrix * uViewMatrix * uModelMatrix * vec4(position, 1.0);
}
