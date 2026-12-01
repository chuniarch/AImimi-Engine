precision highp float;

attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;

uniform mat4 uModelMatrix;
uniform mat4 uViewMatrix;
uniform mat4 uProjectionMatrix;

varying vec2 vTextureCoord;
varying vec3 vFragPos;
varying vec3 vNormal;

void main() {
  vFragPos = (uModelMatrix * vec4(position, 1.0)).xyz;
  vNormal = (uModelMatrix * vec4(normal, 0.0)).xyz;
  vTextureCoord = uv;
  gl_Position = uProjectionMatrix * uViewMatrix * uModelMatrix * vec4(position, 1.0);
}
