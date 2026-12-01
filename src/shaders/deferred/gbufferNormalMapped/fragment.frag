// prettier-ignore
#extension GL_EXT_draw_buffers: enable
precision highp float;
uniform sampler2D uBaseColorMap;
uniform sampler2D uNormalMap;
uniform mat4 uViewMatrix;
varying vec3 vPositionView;
varying vec3 vNormalWorld;
varying vec4 vTangentWorld;
varying vec2 vUv;

void LocalBasis(vec3 n, out vec3 b1, out vec3 b2) {
  float sign_ = sign(n.z);
  if (n.z == 0.0) {
    sign_ = 1.0;
  }
  float a = -1.0 / (sign_ + n.z);
  float b = n.x * n.y * a;
  b1 = vec3(1.0 + sign_ * n.x * n.x * a, sign_ * b, -sign_ * n.x);
  b2 = vec3(b, sign_ + n.y * n.y * a, -n.y);
}

void main() {
  vec3 t, b;
  if (length(vTangentWorld.xyz) > 0.001) {
    t = normalize(vTangentWorld.xyz);
    // The Cave shader subtracts this scalar from all three world components.
    // Reproduce its tangent frame to retain the original normal-map detail.
    t = normalize(t - dot(t, vNormalWorld));
    b = cross(vNormalWorld, t) * vTangentWorld.w;
  } else {
    LocalBasis(vNormalWorld, t, b);
  }
  vec3 mapped = texture2D(uNormalMap, vUv).xyz * 2.0 - 1.0;
  vec3 n = normalize(mat3(t, b, vNormalWorld) * mapped);
  gl_FragData[0] = vec4(pow(texture2D(uBaseColorMap, vUv).rgb, vec3(2.2)), 1.0);
  gl_FragData[1] = vec4(-vPositionView.z, 0.0, 0.0, 0.0);
  gl_FragData[2] = vec4(mat3(uViewMatrix) * n, 0.0);
  gl_FragData[3] = vec4(vPositionView, 1.0);
}
