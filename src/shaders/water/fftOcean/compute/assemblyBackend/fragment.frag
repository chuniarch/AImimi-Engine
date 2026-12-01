// prettier-ignore
#extension GL_EXT_draw_buffers : require
precision highp float;
varying vec2 vTexCoord;
uniform highp sampler2D uPacked0;
uniform highp sampler2D uPacked1;
uniform highp sampler2D uPacked2;
uniform highp sampler2D uPacked3;
uniform vec2 uChoppiness;
uniform int uRawDerivatives;
uniform highp sampler2D uPrevDisplacement;
uniform float uFoamDecayRate;
uniform float uFoamAdd;
uniform float uFoamBias;
uniform float uFoamPower;
void main() {
  vec2 p0 = texture2D(uPacked0, vTexCoord).rg;
  vec2 p1 = texture2D(uPacked1, vTexCoord).rg;
  vec2 p2 = texture2D(uPacked2, vTexCoord).rg;
  vec2 p3 = texture2D(uPacked3, vTexCoord).rg;
  float Dy = p0.r;
  float dDz_dx = p0.g;
  float Dx = p1.r;
  float Dz = p1.g;
  float slopeX = p2.r;
  float slopeZ = p2.g;
  float dDx_dx = p3.r;
  float dDz_dz = p3.g;
  float finalDx = Dx * uChoppiness.x;
  float finalDz = Dz * uChoppiness.y;
  float denomX = 1.0 + uChoppiness.x * dDx_dx;
  float denomZ = 1.0 + uChoppiness.y * dDz_dz;
  float dDx_dz = dDz_dx;
  float jacobian =
    (1.0 + uChoppiness.x * dDx_dx) * (1.0 + uChoppiness.y * dDz_dz) - uChoppiness.x * uChoppiness.y * (dDz_dx * dDx_dz);
  float jClamped = pow(clamp(jacobian, 0.0, 1.0), uFoamPower);
  float biased = max(0.0, -(jClamped - uFoamBias));
  float prevFoam = texture2D(uPrevDisplacement, vTexCoord).a;
  float foam = clamp(prevFoam * exp(-uFoamDecayRate) + uFoamAdd * biased, 0.0, 1.0);
  gl_FragData[0] = vec4(finalDx, Dy, finalDz, foam);
  if (uRawDerivatives == 1) {
    // Mipmaps average the first and second moments independently.
    gl_FragData[1] = vec4(slopeX, slopeZ, slopeX * slopeX, slopeZ * slopeZ);
    gl_FragData[2] = vec4(dDx_dx, dDz_dz, dDz_dx, slopeX * slopeZ);
  } else {
    float slopeX_corr = slopeX / max(denomX, 0.3);
    float slopeZ_corr = slopeZ / max(denomZ, 0.3);
    float slopeSecondMoment = slopeX_corr * slopeX_corr + slopeZ_corr * slopeZ_corr;
    gl_FragData[1] = vec4(slopeX_corr, slopeZ_corr, slopeSecondMoment, 0.0);
    gl_FragData[2] = vec4(dDx_dx, dDz_dz, dDz_dx, jacobian);
  }
}
