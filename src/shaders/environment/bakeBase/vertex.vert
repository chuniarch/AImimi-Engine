precision highp float;

attribute vec3 position;
uniform mat4 uFaceToWorld;
varying highp vec3 vWorldPosition;

void main() {
  vWorldPosition = (uFaceToWorld * vec4(position.xy, -1.0, 0.0)).xyz;
  gl_Position = vec4(position, 1.0);
}
