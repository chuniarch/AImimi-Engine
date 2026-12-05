attribute vec3 position;
uniform mat4 uModelMatrix, uViewMatrix, uProjectionMatrix;
uniform sampler2D uDisplacementMap0, uDisplacementMap1, uDisplacementMap2, uDisplacementMap3;
uniform sampler2D uGeometryDisplacementMap0, uGeometryDisplacementMap1, uGeometryDisplacementMap2, uGeometryDisplacementMap3;
uniform float uLayerSize0, uLayerSize1, uLayerSize2, uLayerSize3;
uniform float uLayerContribute0, uLayerContribute1, uLayerContribute2, uLayerContribute3;
uniform float uGeometrySpacing, uGeometryPatchRadius, uGeometryBlendStart;
uniform vec4 uLayerResolution;
uniform mediump int uViewMode;
varying highp vec3 vWorldPosition;
varying highp vec2 vSampleWorldXZ;
varying highp vec3 vMeshNormal;

vec3 fourDisplacements(vec2 q,sampler2D d0,sampler2D d1,sampler2D d2,sampler2D d3,vec4 lod) {
  return texture2DLod(d0, q / uLayerSize0, lod.x).xyz * uLayerContribute0
       + texture2DLod(d1, q / uLayerSize1, lod.y).xyz * uLayerContribute1
       + texture2DLod(d2, q / uLayerSize2, lod.z).xyz * uLayerContribute2
       + texture2DLod(d3, q / uLayerSize3, lod.w).xyz * uLayerContribute3;
}
vec3 sampleFullGeometry(vec2 q) {
  return fourDisplacements(q,uDisplacementMap0,uDisplacementMap1,uDisplacementMap2,uDisplacementMap3,vec4(0.));
}
float ringSpacing(float radius) {
  return min(12.,uGeometrySpacing + max(0.,radius-firstRingRadius)*(ringGrowth-1.));
}
vec3 sampleCoarseGeometry(vec2 q) {
  // The first ring's common vertices sample the exact same band as the central
  // coarse lattice. Farther rings filter out wavelengths narrower than a cell.
  float radius=max(abs(q.x),abs(q.y));
  float width=1.45*(ringSpacing(radius)-uGeometrySpacing);
  vec4 periods=vec4(uLayerSize0,uLayerSize1,uLayerSize2,uLayerSize3);
  vec4 lod=log2(max(vec4(1.),width*uLayerResolution/periods));
  return fourDisplacements(q,uGeometryDisplacementMap0,uGeometryDisplacementMap1,uGeometryDisplacementMap2,uGeometryDisplacementMap3,lod);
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
  vMeshNormal = vec3(0., 1., 0.);
  // Smooth clay uses the same full/coarse position function as the drawn mesh.
  float edge=max(abs(worldXZ.x),abs(worldXZ.y));
  if (uViewMode==1 && edge > firstRingRadius*.80-2.*uGeometrySpacing) {
    // The outermost geometry is filtered more strongly than the native FFT.
    // Differentiate precisely that filtered position using an adequate span.
    float stepSize=max(.5*uLayerSize0/uLayerResolution.x,ringSpacing(edge));
    vec2 dx = vec2(stepSize, 0.), dz = dx.yx;
    vec3 tx = vec3(2.*stepSize,0.,0.) + sampleStitchedGeometry(worldXZ+dx) - sampleStitchedGeometry(worldXZ-dx);
    vec3 tz = vec3(0.,0.,2.*stepSize) + sampleStitchedGeometry(worldXZ+dz) - sampleStitchedGeometry(worldXZ-dz);
    vMeshNormal = normalize(cross(tz,tx));
  }

  vec4 displacedWorldPos = uModelMatrix * vec4(position + displacement, 1.0);
  vWorldPosition = displacedWorldPos.xyz;
  vSampleWorldXZ = worldXZ;
  gl_Position = uProjectionMatrix * uViewMatrix * displacedWorldPos;
}
