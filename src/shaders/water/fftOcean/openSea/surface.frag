// prettier-ignore
#extension GL_EXT_shader_texture_lod : require
// prettier-ignore
#extension GL_OES_standard_derivatives : require
precision highp float;
precision highp samplerCube;
precision highp sampler2D;
varying vec3 vWorldPosition;
varying vec2 vSampleWorldXZ;
uniform vec3 uCameraPos, uLightDir, uLightRadiance;
uniform float uJadeStrength, uJadeSampleDepthMeters;
uniform vec4 uLayerResolution;
uniform vec3 uJadeTint;
uniform vec3 uWaterTint, uLitWaterTint, uSunReflectionTint;
uniform sampler2D uDisplacementMap0, uDisplacementMap1, uDisplacementMap2;
uniform sampler2D uGradientMap0, uGradientMap1, uGradientMap2, uGradientMap3;
uniform sampler2D uDispDerivativeMap0, uDispDerivativeMap1, uDispDerivativeMap2;
uniform samplerCube uPrefilteredEnvMap;
uniform vec2 uLayerChoppiness0, uLayerChoppiness1, uLayerChoppiness2;
uniform float uLayerContribute0, uLayerContribute1, uLayerContribute2, uLayerContribute3;
uniform float uLayerSize0, uLayerSize1, uLayerSize2, uLayerSize3, uMaxReflectionLod, uSeaTime;
uniform int uViewMode;
float sat(float x) {
  return clamp(x, 0.0, 1.0);
}
vec3 toDisplay(vec3 x) {
  x = max(x, vec3(0.0));
  return mix(12.92 * x, 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), x));
}
// INCLUDE whitecaps.glsl

vec3 applyFoam(vec3 water, vec2 q, vec3 world, vec3 broadNormal, vec3 body) {
  return shadeWhitecaps(water, q, world, broadNormal, body, uViewMode, 1.0, 1.0);
}

vec2 displacedSlope(vec2 slope, vec3 jac) {
  // Invert the horizontal map near steep crests, regularising at a fold.
  float det = (1.0 + jac.x) * (1.0 + jac.y) - jac.z * jac.z;
  return vec2((1.0 + jac.y) * slope.x - jac.z * slope.y, (1.0 + jac.x) * slope.y - jac.z * slope.x) / max(0.5, det);
}
vec3 swell(vec2 q) {
  return texture2D(uDisplacementMap0, q / uLayerSize0).xyz * uLayerContribute0 +
  texture2D(uDisplacementMap1, q / uLayerSize1).xyz * uLayerContribute1;
}
float horizonSlope(vec2 q, vec2 dir, float lengthM, vec3 here) {
  vec3 there = swell(q + dir * lengthM);
  return (there.y - here.y) / max(0.45, lengthM + dot(there.xz - here.xz, dir));
}

// Estimate light entering the water through the neighbouring long-wave surface.
float jadeEntry(vec2 q, vec2 direction, float swellLod, float windLod) {
  vec2 slope =
    texture2DLodEXT(uGradientMap0, q / uLayerSize0, swellLod).xy * uLayerContribute0 +
    texture2DLodEXT(uGradientMap1, q / uLayerSize1, windLod).xy * uLayerContribute1;
  return dot(normalize(vec3(-slope.x, 1.0, -slope.y)), normalize(vec3(direction.x, 0.27, direction.y)));
}

float jadeHash(vec2 cell) {
  vec3 seed = fract(vec3(cell.xyx) * vec3(0.1031, 0.103, 0.0973));
  seed += dot(seed, seed.yzx + 33.33);
  return fract((seed.x + seed.y) * seed.z);
}

float jadeNoise(vec2 p) {
  vec2 cell = floor(p),
    f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float lo = mix(jadeHash(cell), jadeHash(cell + vec2(1.0, 0.0)), f.x);
  float hi = mix(jadeHash(cell + vec2(0.0, 1.0)), jadeHash(cell + 1.0), f.x);
  float span = max(length(dFdx(p)), length(dFdy(p)));
  return mix(mix(lo, hi, f.y), 0.5, smoothstep(0.18, 0.85, span));
}

float jadeWeight(vec2 q, vec3 V, vec3 N, vec3 L, vec2 sunXZ, vec3 swell0, vec3 swell1, vec2 shortSlope) {
  float footprint = max(length(dFdx(q)), length(dFdy(q)));
  float swellLod = log2(max(1.0, max(footprint, 1.0) * uLayerResolution.x / uLayerSize0));
  float windLod = log2(max(1.0, max(footprint, 0.85) * uLayerResolution.y / uLayerSize1));
  vec2 across = vec2(-sunXZ.y, sunXZ.x);
  vec2 oblique = sunXZ + 0.38 * across;
  oblique /= max(0.001, length(oblique));
  float nearEntry = jadeEntry(q + 1.8 * sunXZ, sunXZ, swellLod, windLod);
  float farEntry = jadeEntry(q + 5.4 * oblique, oblique, swellLod, windLod + 1.0);
  float transmitted = smoothstep(0.19, 0.46, 0.58 * nearEntry + 0.42 * farEntry);
  float level = swell0.y + swell1.y;
  float blocker = max((swell(q + 2.5 * sunXZ).y - level) / 2.5, (swell(q + 7.5 * sunXZ).y - level) / 7.5);
  float skyAccess = smoothstep(-0.46, 0.18, L.y / max(0.001, length(L.xz)) - blocker);

  // Follow the refracted ray to a virtual sampling depth in metres. The
  // drifting patches move with the FFT displacement and freeze with playback.
  vec3 entryNormal = normalize(N + V * max(0.0, 0.035 - dot(N, V)));
  vec3 ray = refract(-V, entryNormal, 1.0 / 1.333);
  vec2 parcel = q + uJadeSampleDepthMeters * ray.xz / max(0.3, -ray.y);
  vec2 bent = parcel + 0.75 * swell0.xz + 1.4 * swell1.xz;
  vec3 shortWave = texture2D(uDisplacementMap2, q / uLayerSize2).xyz * uLayerContribute2;
  float phase = (uSeaTime - 12.0) * (6.28318530718 / 180.0);
  vec2 broadDrift = 6.8 * vec2(sin(phase), 0.72 * (1.0 - cos(phase)));
  vec2 fineDrift = 2.5 * vec2(cos(2.0 * phase) - 1.0, sin(2.0 * phase));
  float broadPatch = jadeNoise(
    mat2(
       0.095,  0.043,
      -0.031,  0.124
    ) *
      (bent + broadDrift) +
      vec2(3.2, 7.8)
  );
  float finePatch = jadeNoise(
    mat2(
       0.215, -0.083,
       0.064,  0.183
    ) *
      (bent + fineDrift + 0.6 * shortWave.xz) +
      vec2(8.5, -4.4)
  );
  float patch = smoothstep(0.34, 0.69, 0.63 * broadPatch + 0.37 * finePatch);
  float shortWaveLight = 0.74 + 0.26 * smoothstep(-0.09, 0.09, dot(shortSlope, sunXZ) + 0.42 * shortWave.y);
  float viewToSun = clamp(dot(-V.xz / max(0.001, length(V.xz)), sunXZ), -1.0, 1.0);
  float towardLight = exp(-6.8 * (1.0 - viewToSun));
  float sunlight = sat(dot(uLightRadiance, vec3(0.2126, 0.7152, 0.0722)) / 0.9) * smoothstep(0.0, 0.1, L.y);
  return max(0.0, uJadeStrength) *
  sunlight *
  towardLight *
  shortWaveLight *
  (0.18 * transmitted + 0.82 * patch * (0.66 + 0.2 * skyAccess + 0.14 * transmitted));
}

// Reflect the extended sky with a chosen optical normal. The two evaluations
// share the same local horizon and displaced water, but integrate different
// surface slope scales.
vec3 skyOnWater(vec3 body, vec3 V, vec3 opticNormal, vec3 mid, vec3 bounce, float rim, float width, float lod) {
  vec3 ray = reflect(-V, opticNormal);
  float visible = smoothstep(-width, width, ray.y / max(0.3, length(ray.xz)) - rim);
  vec3 lookup = normalize(vec3(ray.x, max(0.008, ray.y), ray.z));
  vec3 sky = textureCubeLodEXT(uPrefilteredEnvMap, lookup, lod).rgb;
  vec2 ra = lookup.xz / max(0.001, length(lookup.xz));
  float strip =
    exp(-0.5 * pow((lookup.y - 0.205) / 0.123, 2.0)) * smoothstep(0.18, 0.97, dot(ra, normalize(vec2(0.97, -0.19))));
  vec3 env = mix(bounce, sky * vec3(0.67, 0.83, 0.92) + strip * vec3(0.16, 0.205, 0.22), visible);
  float envCos = mix(sat(dot(mid, V)), sat(dot(opticNormal, V)), 0.77);
  float fresnel = 0.023 + 0.84 * pow(1.0 - envCos, 4.8);
  return mix(body, env, fresnel);
}
void main() {
  vec2 q = vSampleWorldXZ;
  vec3 eye = uCameraPos - vWorldPosition;
  float dist = max(0.001, length(eye));
  vec3 V = eye / dist,
    L = normalize(uLightDir);
  vec2 Lh = L.xz / max(0.001, length(L.xz));
  vec2 g0 = texture2D(uGradientMap0, q / uLayerSize0).rg * uLayerContribute0;
  vec2 g1 = texture2D(uGradientMap1, q / uLayerSize1).rg * uLayerContribute1;
  vec2 g2 = texture2D(uGradientMap2, q / uLayerSize2).rg * uLayerContribute2;
  vec2 g3 = texture2D(uGradientMap3, q / uLayerSize3).rg * uLayerContribute3;
  vec3 j0 = texture2D(uDispDerivativeMap0, q / uLayerSize0).rgb * uLayerContribute0 * uLayerChoppiness0.x;
  vec3 j1 = texture2D(uDispDerivativeMap1, q / uLayerSize1).rgb * uLayerContribute1 * uLayerChoppiness1.x;
  vec2 broad = mix(g0 + g1, displacedSlope(g0 + g1, j0 + j1), 0.76);
  float exposure = smoothstep(-0.28, 0.29, dot(broad, vec2(0.32, 0.948)));
  float microGain = mix(0.66, 1.22, exposure) * mix(1.0, 0.56, smoothstep(25.0, 130.0, dist));
  vec2 skin = g2 * 0.86 + g3 * microGain;
  vec2 slopes = broad + mix(skin, displacedSlope(skin, j0 + j1), 0.41);
  vec3 N = normalize(vec3(-slopes.x, 1.0, -slopes.y));
  vec3 mid = normalize(vec3(-broad.x - 0.4 * g2.x, 1.0, -broad.y - 0.4 * g2.y));
  // The extended sky averages over many short facets. The sun is small enough
  // to pick out individual facets, so its reflection keeps the full slope N.
  float nearWater = 1.0 - smoothstep(24.0, 85.0, dist);
  vec3 swell0 = texture2D(uDisplacementMap0, q / uLayerSize0).xyz * uLayerContribute0;
  vec3 swell1 = texture2D(uDisplacementMap1, q / uLayerSize1).xyz * uLayerContribute1;
  vec3 start = swell0 + swell1;
  float sunHorizon = max(horizonSlope(q, Lh, 2.8, start), horizonSlope(q, Lh, 7.1, start));
  float litFace = smoothstep(-0.39, 0.64, dot(mid, normalize(vec3(0.52, 0.32, 0.79))));
  float openSide = 1.0 - smoothstep(-0.03, 0.43, sunHorizon);
  // Compare the water around this point in two directions. A deep pocket has
  // less skylight on its face even when the reflected cloud itself is bright.
  vec3 opposite = swell(q - 6.4 * Lh);
  float shoulder = start.y - 0.5 * (opposite.y + swell(q + 6.4 * Lh).y);
  float trough = 1.0 - smoothstep(-0.76, 0.19, shoulder);
  float fill = 0.15 + 0.49 * litFace + 0.27 * openSide + 0.09 * (1.0 - trough);
  vec3 deep = mix(uWaterTint, uLitWaterTint, fill) * mix(1.03, 0.54, trough);
  float jade = jadeWeight(q, V, N, L, Lh, swell0, swell1, g2);
  vec3 body = deep + jade * uJadeTint;
  // Diffuse light from the cool, open part of the sky reaches the small facets
  // on a shaded slope. Its angular response is wider than a sun glint.
  vec3 cool = normalize(vec3(-0.37, 0.42, -0.82));
  float bank = smoothstep(0.05, 0.86, dot(mid, cool));
  vec3 wideRay = reflect(-V, mid);
  vec2 az = wideRay.xz / max(length(wideRay.xz), 0.001);
  float rim = 0.84 * clamp(max(horizonSlope(q, az, 2.4, start), horizonSlope(q, az, 6.8, start)), -0.3, 0.6);
  float elevation = wideRay.y / max(0.3, length(wideRay.xz));
  // A broad face aimed at the sky/water boundary used to flip between bright
  // sky and dark water at almost every wind ripple. Widen that angular blend.
  float atHorizon = 1.0 - smoothstep(0.14, 0.82, abs(elevation - rim));
  float sheltered = smoothstep(0.12, 0.88, trough);
  float soften = nearWater * (0.5 + 0.5 * max(atHorizon, 0.78 * sheltered));
  vec2 meanSlope = broad + mix(0.4, 0.19, soften) * g2;
  vec3 meanNormal = normalize(vec3(-meanSlope.x, 1.0, -meanSlope.y));
  vec3 skyNormal = normalize(mix(meanNormal, N, mix(1.0, 0.1, soften)));
  float facet = smoothstep(0.025, 0.28, dot(skyNormal - mid, cool));
  body *= 0.82 + 0.12 * litFace + 0.08 * openSide;
  body += vec3(0.019, 0.035, 0.044) * bank * (0.03 + facet * 0.86);
  body *= 0.92 + 0.14 * smoothstep(-0.16, 0.2, dot(skyNormal - mid, normalize(vec3(0.9, 0.32, 0.28))));
  float footprint = smoothstep(0.012, 0.23, length(dFdx(N)) + length(dFdy(N)));
  float lod = (0.13 + 0.105 * footprint + 0.1 * smoothstep(22.0, 125.0, dist)) * uMaxReflectionLod;
  vec3 bounce = mix(vec3(0.009, 0.038, 0.06), vec3(0.038, 0.097, 0.12), fill) * mix(1.0, 0.75, trough);
  vec3 averaged = skyOnWater(
    body,
    V,
    skyNormal,
    mid,
    bounce,
    rim,
    mix(0.16, 0.34, soften),
    lod + 0.11 * soften * uMaxReflectionLod
  );
  vec3 detailed = skyOnWater(body, V, N, mid, bounce, rim, 0.16, lod);
  // Retain weak colour variations where fine ripples already merge with the
  // water. Compress stronger excursions where sky and trough form paired lines.
  const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
  float signedChange = sqrt(dot(detailed, Y) + 0.002) - sqrt(dot(averaged, Y) + 0.002);
  float contrast = abs(signedChange);
  float knee = contrast / 0.012;
  float rippleWeight = mix(1.0, 0.06 + 0.93 * inversesqrt(1.0 + knee * knee), soften);

  // Compare the portions of open sky seen by the mean and fine facets. A
  // short ripple crossing the neighbouring wave's horizon can turn bright
  // and dark on adjoining pixels. Keep the existing compression there.
  vec3 coarseRay = reflect(-V, skyNormal);
  vec3 fineRay = reflect(-V, N);
  float coarseElev = coarseRay.y / max(0.3, length(coarseRay.xz)) - rim;
  float fineElev = fineRay.y / max(0.3, length(fineRay.xz)) - rim;
  float coarseSky = smoothstep(-0.16, 0.16, coarseElev);
  float fineSky = smoothstep(-0.16, 0.16, fineElev);
  float sameHorizon = 1.0 - smoothstep(0.06, 0.44, abs(coarseSky - fineSky));

  // Return some detail on slopes facing the viewer, where the two reflection
  // samples nearly agree in luminance. Sudden changes across a pixel are
  // already resolved as sharp edges and receive little extra contrast.
  float facing = smoothstep(0.19, 0.54, dot(mid, V));
  float weak = 1.0 - smoothstep(0.016, 0.052, contrast);
  float localChange = length(vec2(dFdx(signedChange), dFdy(signedChange)));
  float gradual = 1.0 - smoothstep(0.005, 0.028, localChange);
  rippleWeight += 0.97 * (1.0 - rippleWeight) * sameHorizon * facing * weak * gradual;
  vec3 water = mix(averaged, detailed, rippleWeight);
  float nv = sat(dot(N, V));
  vec3 R = reflect(-V, N);
  vec3 toRay = dot(R, L) * R - L;
  vec3 nearest = normalize(L + toRay * min(1.0, 0.011 / max(0.0001, length(toRay))));
  float rx = sat(dot(R, nearest));
  float rough = 0.024 + 0.058 * smoothstep(17.0, 120.0, dist) + 0.026 * footprint;
  float rr = rough * rough,
    den = 1.0 - rx * rx * (1.0 - rr);
  float sun =
    0.0023 *
    rr /
    max(0.000001, den * den) *
    (0.34 + 0.66 * pow(1.0 - nv, 3.0)) *
    smoothstep(0.0, 0.14, nv) *
    smoothstep(0.0, 0.24, dot(N, nearest));
  water += uSunReflectionTint * min(1.7, sun);
  water = applyFoam(water, q, vWorldPosition, mid, body);
  if (uViewMode == 2 || uViewMode == 6 || uViewMode == 7 || uViewMode == 8) {
    gl_FragColor = vec4(water, 1.0);
    return;
  }
  // Seaward haze softens the short crests before their projected width falls below a pixel.
  float air = 1.0 - exp(-pow(0.0147 * dist, 1.46));
  float sunward = smoothstep(-0.51, 0.76, -V.z);
  vec3 haze = mix(vec3(0.024, 0.349, 0.474), vec3(0.105, 0.442, 0.548), sunward);
  vec3 horizon = textureCubeLodEXT(uPrefilteredEnvMap, normalize(vec3(-V.x, 0.008, -V.z)), 0.1 * uMaxReflectionLod).rgb;
  vec3 col = toDisplay(mix(water, mix(haze, horizon, 0.78 * smoothstep(65.0, 560.0, dist)), air));
  if (uViewMode == 4) {
    vec3 tri = normalize(cross(dFdx(vWorldPosition), dFdy(vWorldPosition)));
    if (tri.y < 0.0) tri = -tri;
    col = vec3(0.32 + 0.53 * dot(tri, normalize(vec3(0.54, 0.68, 0.49))));
  }
  if (uViewMode == 3) col = vec3(jade);
  if (uViewMode == 5) col = vec3(sat(sun));
  gl_FragColor = vec4(col, 1.0);
}
