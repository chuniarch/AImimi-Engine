// X is the vertical gain on the detail band. YZ are its derivatives in
// undeformed world XZ, used when differentiating gain * detailHeight.
uniform highp vec3 uCameraPos;
uniform highp float uCrestSpacing;
uniform highp vec3 uCrestHeightBand; // inner radius, outer radius, far gain
vec3 crestHeightAndSlope(vec2 q) {
  vec2 offset = q - uCameraPos.xz;
  float r = length(offset);
  float width = uCrestHeightBand.y - uCrestHeightBand.x;
  float t = clamp((r - uCrestHeightBand.x) / width, 0.0, 1.0);
  float delta = uCrestHeightBand.z - 1.0;
  float gain = 1.0 + delta * t * t * (3.0 - 2.0 * t);
  float radialSlope = delta * 6.0 * t * (1.0 - t) / width;
  return vec3(gain, radialSlope * offset / max(r, 0.001));
}
