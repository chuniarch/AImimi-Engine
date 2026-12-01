precision highp float;

attribute vec3 position;
uniform mat4 uView;
uniform mat4 uProjection;
varying highp vec3 vDirection;

void main() {
  vec3 viewDirection = vec3(position.x / uProjection[0][0],
                            position.y / uProjection[1][1], -1.0);
  vDirection = viewDirection * mat3(uView);
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
