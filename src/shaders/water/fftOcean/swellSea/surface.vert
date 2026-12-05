attribute vec3 position;
uniform mat4 uModelMatrix, uViewMatrix, uProjectionMatrix;
uniform sampler2D uDisplacementMap0, uDisplacementMap1;
uniform sampler2D uGeometryDisplacementMap0, uGeometryDisplacementMap1;
uniform float uLayerSize0, uLayerSize1, uLayerContribute0, uLayerContribute1;
uniform float uLongWaveHeightStrength;
uniform float uGeometrySpacing, uGeometryPatchRadius, uGeometryBlendStart;
uniform mediump int uViewMode;

varying highp vec3 vWorldPosition;
varying highp vec2 vSampleWorldXZ;
varying highp vec3 vMeshNormal;

// Four bilinear texture taps reconstruct a cubic B-spline. The swell FFT
// has much larger texels than the mesh; smooth its slope across texel edges.
uniform vec4 uLayerResolution;
vec3 smoothSwell(sampler2D field, vec2 uv) {
  float n = uLayerResolution.x;
  vec2 p = uv * n - 0.5;
  vec2 f = fract(p),
    s = 1.0 - f;
  vec2 w0 = s * s * s / 6.0;
  vec2 w1 = (3.0 * f * f * f - 6.0 * f * f + 4.0) / 6.0;
  vec2 w2 = (-3.0 * f * f * f + 3.0 * f * f + 3.0 * f + 1.0) / 6.0;
  vec2 w3 = f * f * f / 6.0;
  vec2 lo = (floor(p) - 0.5 + w1 / (w0 + w1)) / n;
  vec2 hi = (floor(p) + 1.5 + w3 / (w2 + w3)) / n;
  vec2 blend = w2 + w3;
  vec3 row0 = mix(texture2DLod(field, lo, 0.0).xyz, texture2DLod(field, vec2(hi.x, lo.y), 0.0).xyz, blend.x);
  vec3 row1 = mix(texture2DLod(field, vec2(lo.x, hi.y), 0.0).xyz, texture2DLod(field, hi, 0.0).xyz, blend.x);
  return mix(row0, row1, blend.y);
}

// The 160 m central mesh and the horizon share their vertices at radius 80 m.
vec3 sampleHorizonDetail(vec2 q) {
  float r = max(abs(q.x), abs(q.y));
  vec2 uv = q / (uLayerSize1 * uCrestSpacing);
  vec3 center = texture2DLod(uGeometryDisplacementMap1, uv, 0.0).xyz;
  if (r <= firstRingRadius) return center;

  // The geometric progression gives the next ring's radial step at radius r.
  // A vertex at fixed index on any side follows q/r as the square ring expands.
  // At a shared corner both sides therefore sample the same diagonal.
  float ringStep = min(12.0, uGeometrySpacing + (horizonRingGrowth - 1.0) * (r - firstRingRadius));
  float width = 0.3 * ringStep * smoothstep(firstRingRadius, firstRingRadius + 16.0, r);
  vec2 duv = q / r * (width / (uLayerSize1 * uCrestSpacing));
  vec3 neighbors =
    texture2DLod(uGeometryDisplacementMap1, uv - duv, 0.0).xyz +
    texture2DLod(uGeometryDisplacementMap1, uv + duv, 0.0).xyz;
  return 0.5 * center + 0.25 * neighbors;
}

vec3 mixGeometryLayers(vec3 swell, vec3 detail, vec2 q) {
  detail.y *= crestHeightAndSlope(q).x;
  vec3 displacement = swell * uLayerContribute0 + detail * uLayerContribute1;
  displacement.y *= max(uLongWaveHeightStrength, 0.0);
  return displacement;
}

vec3 sampleFullGeometry(vec2 q) {
  vec3 swell = smoothSwell(uDisplacementMap0, q / uLayerSize0);
  vec3 detail = texture2DLod(uDisplacementMap1, q / (uLayerSize1 * uCrestSpacing), 0.0).xyz;
  return mixGeometryLayers(swell, detail, q);
}

vec3 sampleCoarseGeometry(vec2 q) {
  vec3 swell = smoothSwell(uGeometryDisplacementMap0, q / uLayerSize0);
  return mixGeometryLayers(swell, sampleHorizonDetail(q), q);
}

vec3 interpolateCoarseTriangle(vec2 q) {
  // The patch corner belongs to the coarse lattice even with an odd outer resolution.
  vec2 grid = (q + uGeometryPatchRadius) / uGeometrySpacing;
  vec2 p = floor(grid) * uGeometrySpacing - uGeometryPatchRadius;
  vec2 f = fract(grid);
  vec3 b = sampleCoarseGeometry(p + vec2(uGeometrySpacing, 0.0));
  vec3 c = sampleCoarseGeometry(p + vec2(0.0, uGeometrySpacing));
  // The legacy grid splits each cell along the edge between b and c.
  if (f.x + f.y <= 1.0) {
    return sampleCoarseGeometry(p) * (1.0 - f.x - f.y) + b * f.x + c * f.y;
  }
  vec3 d = sampleCoarseGeometry(p + vec2(uGeometrySpacing));
  return b * (1.0 - f.y) + c * (1.0 - f.x) + d * (f.x + f.y - 1.0);
}

vec3 sampleStitchedGeometry(vec2 q) {
  float radius = max(abs(q.x), abs(q.y));
  if (radius >= uGeometryPatchRadius) return sampleCoarseGeometry(q);
  vec3 fine = sampleFullGeometry(q);
  if (radius <= uGeometryBlendStart) return fine;
  float coarseWeight = smoothstep(uGeometryBlendStart, uGeometryPatchRadius, radius);
  return mix(fine, interpolateCoarseTriangle(q), coarseWeight);
}

void main() {
  vec2 worldXZ = position.xz;
  vec3 displacement = sampleStitchedGeometry(worldXZ);
  vMeshNormal = vec3(0.0, 1.0, 0.0);
  // Smooth clay uses the same full/coarse position function as the drawn mesh.
  if (uViewMode == 1) {
    float edge = max(abs(worldXZ.x), abs(worldXZ.y));
    float stepSize = mix(0.1, uGeometrySpacing, smoothstep(uGeometryBlendStart, uGeometryPatchRadius, edge));
    vec2 dx = vec2(stepSize, 0.0),
      dz = dx.yx;
    vec3 tx =
      vec3(2.0 * stepSize, 0.0, 0.0) + sampleStitchedGeometry(worldXZ + dx) - sampleStitchedGeometry(worldXZ - dx);
    vec3 tz =
      vec3(0.0, 0.0, 2.0 * stepSize) + sampleStitchedGeometry(worldXZ + dz) - sampleStitchedGeometry(worldXZ - dz);
    vMeshNormal = normalize(cross(tz, tx));
  }

  vec4 displacedWorldPos = uModelMatrix * vec4(position + displacement, 1.0);
  vWorldPosition = displacedWorldPos.xyz;
  vSampleWorldXZ = worldXZ;
  gl_Position = uProjectionMatrix * uViewMatrix * displacedWorldPos;
}
