// prettier-ignore
#extension GL_EXT_shader_texture_lod : require
precision highp float;
precision highp sampler2D;
varying vec2 uv;
uniform sampler2D d0, d1, d2, d3, h1, h2, h3, uPrevious;
uniform vec3 uDomain, uScale, uPeriods, uSmall;
uniform vec2 uWindWeights;
uniform float uDt, uValid, uTexel;
float compression(vec3 j) {
  return length(vec2(0.5 * (j.x - j.y), j.z)) - 0.5 * (j.x + j.y);
}
float heightAt(vec2 p) {
  return texture2DLodEXT(h1, p / uPeriods.y, 0.4).y * uWindWeights.x +
  texture2DLodEXT(h2, p / uPeriods.z, 0.6).y * uWindWeights.y;
}
void main() {
  vec2 p = uDomain.xy + uv * uDomain.z;
  vec3 a = texture2DLodEXT(d1, p / uPeriods.y, 0.45).rgb * uScale.y;
  vec3 b = texture2DLodEXT(d2, p / uPeriods.z, 0.75).rgb * uScale.z;
  vec3 low = texture2DLodEXT(d0, p / uPeriods.x, 0.4).rgb * uScale.x;
  vec3 j = a + b + 0.33 * low;
  float angle = 0.5 * atan(2.0 * j.z + 0.00001, j.x - j.y) + 1.570796;
  vec2 cross = vec2(cos(angle), sin(angle));
  float here = heightAt(p),
    left = heightAt(p - 0.57 * cross),
    right = heightAt(p + 0.57 * cross);
  float bend = here - 0.5 * (left + right);
  float mutual = smoothstep(0.025, 0.18, compression(a)) * smoothstep(0.024, 0.17, compression(b));
  float ridge = smoothstep(0.01, 0.078, bend) * smoothstep(-0.025, 0.045, here - max(left, right) + 0.19 * bend);
  // A 13–15 m swell changes height more slowly across its shoulder than the
  // short wind sea. The wider span sees the fold; the inner bend confines
  // births to the part of the lip that is already locally convex.
  float outerLeft = heightAt(p - 1.04 * cross),
    outerRight = heightAt(p + 1.04 * cross);
  float wideBend = here - 0.5 * (outerLeft + outerRight);
  float broadCrown =
    smoothstep(0.017, 0.105, wideBend) * smoothstep(-0.031, 0.069, here - max(outerLeft, outerRight) + 0.18 * wideBend);
  ridge = max(ridge, broadCrown * smoothstep(0.003, 0.032, bend));
  float load = compression(j);
  float threshold = mix(0.137, 0.089, mutual);
  float fresh = clamp(1.21 * smoothstep(threshold, threshold + 0.17, load) * ridge, 0.0, 1.0);
  // A small wind crest on a broad flat patch can overturn locally. Use the
  // short wave's own curvature and compression; the mean water level drops out.
  vec3 shortJ = texture2DLodEXT(d3, p / uSmall.x, 1.0).rgb * uSmall.z;
  float shortAngle = 0.5 * atan(2.0 * shortJ.z + 0.00001, shortJ.x - shortJ.y) + 1.570796;
  vec2 stepAlong = 0.29 * vec2(cos(shortAngle), sin(shortAngle));
  float shortH = texture2DLodEXT(h3, p / uSmall.x, 1.0).y * uSmall.y;
  float shortL = texture2DLodEXT(h3, (p - stepAlong) / uSmall.x, 1.0).y * uSmall.y;
  float shortR = texture2DLodEXT(h3, (p + stepAlong) / uSmall.x, 1.0).y * uSmall.y;
  float shortBend = shortH - 0.5 * (shortL + shortR);
  float localTip = smoothstep(0.004, 0.02, shortBend) * smoothstep(-0.001, 0.013, shortH - max(shortL, shortR));
  float carryingFold = smoothstep(0.044, 0.117, load);
  // Only the upper tail of the local wind-ripple crests sheds a cap. The
  // narrow secondary peaks in the middle distance can still leave bubbles
  // behind, even when their absolute height is only a few centimetres.
  float shortFoam = (0.18 + 0.71 * carryingFold) * localTip * smoothstep(0.024, 0.077, compression(shortJ));
  float shortGroup = smoothstep(0.039, 0.082, shortH) * smoothstep(0.031, 0.08, compression(shortJ));
  shortFoam = max(shortFoam, min(1.0, 1.48 * localTip * localTip * shortGroup));
  fresh = max(fresh, shortFoam);
  vec4 last = vec4(0.0);
  float aged = 0.0;
  if (uValid > 0.5) {
    last = texture2DLodEXT(uPrevious, uv, 0.0);
    vec2 alongShort = vec2(-stepAlong.y, stepAlong.x) / uDomain.z;
    float nearbyCap = max(
      texture2DLodEXT(uPrevious, uv + alongShort, 0.0).r,
      texture2DLodEXT(uPrevious, uv - alongShort, 0.0).r
    );
    fresh = max(fresh, 0.78 * nearbyCap * shortGroup);
    // Bubbles stay with the underlying displaced parcels. Dispersion is metric
    // and only applied to the surviving foam, including after a crest lowers.
    vec2 stepUv = vec2(uTexel, 0.0);
    float adjacent =
      0.25 *
      (texture2DLodEXT(uPrevious, uv + stepUv, 0.0).g +
        texture2DLodEXT(uPrevious, uv - stepUv, 0.0).g +
        texture2DLodEXT(uPrevious, uv + stepUv.yx, 0.0).g +
        texture2DLodEXT(uPrevious, uv - stepUv.yx, 0.0).g);
    fresh = mix(last.r, fresh, 1.0 - exp(-uDt * (fresh > last.r ? 8.0 : 3.8)));
    aged = mix(last.g, adjacent, 1.0 - exp(-1.15 * uDt)) * exp2(-uDt / 1.16);
    float entrain = max(fresh, last.r) * (1.0 - exp(-2.85 * uDt));
    aged = clamp(aged + (1.0 - aged) * entrain - 0.018 * uDt, 0.0, 1.0);
  }
  gl_FragColor = vec4(fresh, aged, mutual, ridge);
}
