// prettier-ignore
#extension GL_EXT_shader_texture_lod : require
precision highp float;
precision highp sampler2D;
varying vec2 uv;
uniform sampler2D uDerivatives, uDisplacement, uPrevious;
uniform vec2 uChop, uLocalRiseRangeMeters;
uniform float uBreakingCompressionScale, uFoamResidueDecayRate;
uniform float uPeriod, uDt, uValid, uTexel;

float detailHeight(vec2 p) {
  return texture2DLodEXT(uDisplacement, p, 0.0).g;
}

// The derivative map stores dDx/dx, dDz/dz and dDx/dz (= dDz/dx)
// before horizontal displacement is scaled by the choppiness controls.
float birthStrength() {
  vec3 d = texture2DLodEXT(uDerivatives, uv, 0.0).rgb;
  vec2 diagonal = d.xy * uChop;
  float off = d.z * sqrt(max(0.0, uChop.x * uChop.y));
  float mean = 0.5 * (diagonal.x + diagonal.y);
  float compression = length(vec2(0.5 * (diagonal.x - diagonal.y), off)) - mean;

  // Small positive relief confirms a convex shoulder in the same detail layer.
  // All taps use the same periodic, undeformed material coordinates as displacement.
  vec2 dx = vec2(0.5 / uPeriod, 0.0);
  float relief =
    detailHeight(uv) -
    0.25 * (detailHeight(uv + dx) + detailHeight(uv - dx) + detailHeight(uv + dx.yx) + detailHeight(uv - dx.yx));
  // The least-compressed principal direction runs along this ridge. Compare
  // cross-ridge compression at three points to pick out its stronger stretches.
  float ridgeAngle = 0.5 * atan(off, 0.5 * (diagonal.x - diagonal.y) + 1e-8);
  vec2 ridge = vec2(cos(ridgeAngle), sin(ridgeAngle));
  vec2 across = vec2(-ridge.y, ridge.x);
  vec2 along = ridge * (0.95 / uPeriod);
  vec3 flank =
    0.5 * (texture2DLodEXT(uDerivatives, uv - along, 1.0).rgb + texture2DLodEXT(uDerivatives, uv + along, 1.0).rgb);
  float flankLoad =
    -dot(flank.xy * uChop, across * across) - 2.0 * flank.z * sqrt(max(0.0, uChop.x * uChop.y)) * across.x * across.y;
  float prominence = smoothstep(0.025, 0.19, compression - flankLoad);
  float threshold = mix(0.54, 0.46, prominence);
  // The softer detail spectrum and lower horizontal displacement reduce the
  // compression at a breaking tip. Match the birth window to that sea state.
  float core = smoothstep(threshold * uBreakingCompressionScale, 0.72 * uBreakingCompressionScale, compression);
  // A crest locally higher than its two shoulders provides a preferred breaking
  // segment. Use metre-scale height here so pore-sized detail cannot cut its core.
  vec2 shoulders = ridge * (1.55 / uPeriod);
  float leftShoulder = texture2DLodEXT(uDisplacement, uv - shoulders, 1.0).g;
  float rightShoulder = texture2DLodEXT(uDisplacement, uv + shoulders, 1.0).g;
  float crown =
    texture2DLodEXT(uDisplacement, uv, 1.0).g -
    mix(0.5 * (leftShoulder + rightShoulder), max(leftShoulder, rightShoulder), 0.65);
  float segment = smoothstep(-0.035, 0.048, crown);
  return core * mix(0.12, 1.0, segment) * smoothstep(uLocalRiseRangeMeters.x, uLocalRiseRangeMeters.y, relief);
}

void main() {
  float source = birthStrength();
  float fresh = source;
  float residue = 0.0;
  if (uValid > 0.5) {
    vec2 old = texture2DLodEXT(uPrevious, uv, 0.0).rg;
    float formationRate = source > old.r ? 10.0 : 4.4;
    fresh = mix(old.r, source, 1.0 - exp(-formationRate * uDt));

    vec2 dx = vec2(uTexel, 0.0);
    float surrounding =
      0.25 *
      (texture2DLodEXT(uPrevious, uv + dx, 0.0).g +
        texture2DLodEXT(uPrevious, uv - dx, 0.0).g +
        texture2DLodEXT(uPrevious, uv + dx.yx, 0.0).g +
        texture2DLodEXT(uPrevious, uv - dx.yx, 0.0).g);
    float spread = mix(old.g, surrounding, 1.0 - exp(-1.5 * uDt));
    float capDensity = 0.5 * (old.r + fresh);
    // Only the dense part of a breaking cap feeds a lasting bubble trail.
    // Weakly compressed shoulders may have a fresh film but leave little residue.
    float entrainment = 1.12 * capDensity * smoothstep(0.11, 0.56, capDensity);
    float totalRate = entrainment + uFoamResidueDecayRate;
    // d(residue)/dt = entrainment * (1 - residue) - 1.10 * residue.
    residue = mix(entrainment / totalRate, spread, exp(-totalRate * uDt));
  }
  gl_FragColor = vec4(fresh, residue, source, 1.0);
}
