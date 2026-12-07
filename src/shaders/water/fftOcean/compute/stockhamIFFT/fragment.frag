precision highp float;
// Float texture fetch precision follows the sampler precision.
uniform highp sampler2D uInputTexture;
uniform int uTransformSize;
uniform int uSubtransformSize;
uniform int uDirection;
varying highp vec2 vTexCoord;
// INCLUDE phaseRotation.glsl

void main() {
  float n = float(uTransformSize);
  float sub = float(uSubtransformSize);
  float index = floor((uDirection == 0 ? vTexCoord.x : vTexCoord.y) * n);
  float even = floor(index / sub) * (sub * 0.5) + mod(index, sub * 0.5);
  float a = (even + 0.5) / n;
  float b = (even + n * 0.5 + 0.5) / n;
  vec2 ac = uDirection == 0 ? vec2(a, vTexCoord.y) : vec2(vTexCoord.x, a);
  vec2 bc = uDirection == 0 ? vec2(b, vTexCoord.y) : vec2(vTexCoord.x, b);
  vec2 e = texture2D(uInputTexture, ac).rg;
  vec2 o = texture2D(uInputTexture, bc).rg;
  // Power-of-two subtransforms give an exact fraction of a turn (also at the axes).
  float turns = mod(index, sub) / sub;
  float quarterTurns = floor(4.0 * turns + 0.5);
  float residual = (turns - 0.25 * quarterTurns) * 6.283185307179586;
  vec2 twiddle = phaseRotation(quarterTurns, residual);
  vec2 result = e + vec2(twiddle.x * o.x - twiddle.y * o.y, twiddle.x * o.y + twiddle.y * o.x);
  gl_FragColor = vec4(result, 0.0, 1.0);
}
