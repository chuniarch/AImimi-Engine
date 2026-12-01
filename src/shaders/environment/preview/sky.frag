precision highp float;

uniform highp samplerCube uSkybox;
varying highp vec3 vDirection;

void main() {
  vec3 radiance = max(textureCube(uSkybox, vDirection).rgb, 0.0);
  vec3 displayColor = pow(radiance / (1.0 + radiance), vec3(1.0 / 2.2));
  gl_FragColor = vec4(displayColor, 1.0);
}
