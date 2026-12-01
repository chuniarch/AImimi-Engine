precision highp float;
uniform highp samplerCube uEnvironment;
varying highp vec3 vWorldPosition;
void main() {
  gl_FragColor = vec4(textureCube(uEnvironment, normalize(vWorldPosition)).rgb, 1.0);
}
