// prettier-ignore
#extension GL_EXT_draw_buffers : require
precision highp float;
varying vec2 vTexCoord;
uniform highp sampler2D uDisplacement;
uniform highp sampler2D uGradient;
uniform highp sampler2D uDerivatives;
void main() {
  gl_FragData[0] = vec4(texture2D(uDisplacement, vTexCoord).rgb, 0.0);
  gl_FragData[1] = texture2D(uGradient, vTexCoord);
  gl_FragData[2] = texture2D(uDerivatives, vTexCoord);
}
