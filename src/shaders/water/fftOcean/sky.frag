precision highp float;
uniform highp samplerCube uSkybox;
uniform float uDisplayExposure;
uniform int uDisplayToneMapping;
varying highp vec3 vDirection;
void main() {
  vec3 x = max(textureCube(uSkybox, vDirection).rgb, 0.0) * max(uDisplayExposure, 0.0);
  // 与海面同一 ACES/clamp + gamma，仅在最终显示时执行一次。
  vec3 mapped =
    uDisplayToneMapping == 2
      ? clamp(x, 0.0, 1.0)
      : clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  gl_FragColor = vec4(pow(mapped, vec3(1.0 / 2.2)), 1.0);
}
