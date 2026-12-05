// prettier-ignore
#extension GL_EXT_shader_texture_lod : require
// prettier-ignore
#extension GL_OES_standard_derivatives : require
precision highp float;
precision highp sampler2D;
precision highp samplerCube;
varying vec3 vWorldPosition;
varying vec2 vSampleWorldXZ;
uniform vec3 uCameraPos, uLightDir, uFoamDomain;
uniform samplerCube uPrefilteredEnvMap;
uniform sampler2D uDisplacementMap0, uDisplacementMap1, uDisplacementMap2;
uniform sampler2D uGradientMap0, uGradientMap1, uGradientMap2, uGradientMap3;
uniform sampler2D uDispDerivativeMap0, uDispDerivativeMap1, uDispDerivativeMap2;
uniform sampler2D uBreakers, uPores;
uniform vec2 uLayerChoppiness0, uLayerChoppiness1, uLayerChoppiness2;
uniform float uLayerSize0, uLayerSize1, uLayerSize2, uLayerSize3, uMaxReflectionLod;
uniform int uViewMode;
uniform float uLayerContribute0,
  uLayerContribute1,
  uLayerContribute2,
  uLayerContribute3,
  uFineNormal,
  uDetailResolution;
uniform float uRippleTime;
float sat(float x) {
  return clamp(x, 0.0, 1.0);
}
vec3 display(vec3 v) {
  v = max(v, 0.0);
  return mix(12.92 * v, 1.055 * pow(v, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), v));
}
float heightAt(vec2 p) {
  return texture2DLodEXT(uDisplacementMap0, p / uLayerSize0, 0.3).y * uLayerContribute0 +
  texture2DLodEXT(uDisplacementMap1, p / uLayerSize1, 0.5).y * uLayerContribute1 +
  texture2DLodEXT(uDisplacementMap2, p / uLayerSize2, 0.7).y * uLayerContribute2;
}
float principalCompression(vec3 j) {
  return length(vec2(0.5 * (j.x - j.y), j.z)) - 0.5 * (j.x + j.y);
}
vec2 actualSlope(vec2 slope, vec3 j) {
  return vec2((1.0 + j.y) * slope.x - j.z * slope.y, (1.0 + j.x) * slope.y - j.z * slope.x) /
  max(0.48, (1.0 + j.x) * (1.0 + j.y) - j.z * j.z);
}
// An oblique ripple may still span several pixels along its tangent even when
// the water is seen edge-on. Filter using phase change along each screen axis.
vec2 rippleSlope(vec2 p, vec2 direction, float wavelength, float slope, float phase) {
  vec2 k = direction * (6.2831853 / wavelength);
  float phasePerPixel = max(abs(dot(k, dFdx(p))), abs(dot(k, dFdy(p))));
  float pass = 1.0 - smoothstep(1.1, 3.05, phasePerPixel);
  return direction * (slope * pass * cos(dot(k, p) + phase));
}
vec2 windRipples(vec2 q) {
  // Broad wind patches turn and stretch the crests. The short waves ride in
  // parcel space so their reflections follow the moving face underneath.
  float phase = mod(uRippleTime, 64.0) * (6.2831853 / 64.0);
  vec2 p = q + 0.48 * vec2(sin(0.66 * q.y + 0.22 * q.x - 4.0 * phase), sin(0.51 * q.x - 0.43 * q.y + 3.0 * phase));
  float patch = 0.5 + 0.5 * sin(dot(q, vec2(0.49, -0.64)) - 5.0 * phase + 1.25 * sin(dot(q, vec2(0.3, 0.23))));
  float oblique = 0.5 + 0.5 * sin(dot(q, vec2(-0.29, 0.25)) + 3.0 * phase + 1.4 * cos(0.31 * q.y + 0.12 * q.x));
  vec2 crossWind =
    q + 0.71 * vec2(sin(0.36 * q.y - 0.25 * q.x + 2.0 * phase), cos(0.29 * q.x + 0.41 * q.y - 3.0 * phase));
  vec2 slope = rippleSlope(crossWind, vec2(-0.527, 0.85), 2.03, 0.123, 1.61 - 56.0 * phase) * (0.24 + 0.76 * oblique);
  slope += rippleSlope(p, vec2(0.912, -0.41), 1.46, 0.102, 0.38 - 67.0 * phase) * (1.0 - 0.68 * oblique);
  slope += rippleSlope(crossWind, vec2(-0.952, 0.307), 0.92, 0.077, 0.83 - 84.0 * phase) * patch;
  slope += rippleSlope(p, vec2(0.65, 0.76), 1.18, 0.071, 1.21 - 74.0 * phase);
  slope += rippleSlope(p, vec2(0.883, 0.469), 0.63, 0.069, 2.11 - 101.0 * phase) * (0.32 + 0.68 * patch);
  slope += rippleSlope(p, vec2(0.346, 0.938), 0.42, 0.073, 0.49 - 123.0 * phase) * (0.37 + 0.63 * patch);
  slope += rippleSlope(p, vec2(-0.848, 0.53), 0.31, 0.054, 3.48 - 144.0 * phase) * (1.0 - 0.64 * patch);
  slope += rippleSlope(p, vec2(0.733, 0.68), 0.19, 0.044, 2.82 - 184.0 * phase) * patch;
  slope += rippleSlope(p, vec2(0.476, 0.879), 0.136, 0.042, 0.84 - 217.0 * phase) * (0.23 + 0.77 * patch);
  slope += rippleSlope(p, vec2(-0.575, 0.818), 0.107, 0.031, 1.66 - 245.0 * phase) * (1.0 - 0.65 * patch);
  return slope;
}
void main() {
  vec2 q = vSampleWorldXZ;
  vec3 eye = uCameraPos - vWorldPosition;
  float distanceToEye = max(0.001, length(eye));
  vec3 V = eye / distanceToEye,
    L = normalize(uLightDir);
  vec2 Lh = normalize(L.xz),
    viewAz = V.xz / max(0.001, length(V.xz));
  vec2 g0 = texture2D(uGradientMap0, q / uLayerSize0).rg * uLayerContribute0,
    g1 = texture2D(uGradientMap1, q / uLayerSize1).rg * uLayerContribute1;
  vec2 g2 = texture2D(uGradientMap2, q / uLayerSize2).rg * uLayerContribute2;
  float footprint = max(length(dFdx(q)), length(dFdy(q)));
  float mip = clamp(log2(max(1.0, footprint * uDetailResolution / uLayerSize3)), 0.0, 4.0);
  vec2 shortSlope = texture2DLodEXT(uGradientMap3, q / uLayerSize3, mip).rg;
  vec2 g3 = (shortSlope + windRipples(q)) * uLayerContribute3 * uFineNormal;
  vec3 j0 = texture2D(uDispDerivativeMap0, q / uLayerSize0).rgb * uLayerChoppiness0.x * uLayerContribute0;
  vec3 j1 = texture2D(uDispDerivativeMap1, q / uLayerSize1).rgb * uLayerChoppiness1.x * uLayerContribute1;
  vec3 j2 = texture2D(uDispDerivativeMap2, q / uLayerSize2).rgb * uLayerChoppiness2.x * uLayerContribute2;
  vec3 j = j0 + j1 + 0.94 * j2;
  vec2 coarse = actualSlope(g0 + g1 + 0.94 * g2, j);
  vec3 broad = normalize(vec3(-coarse.x, 1.0, -coarse.y));
  vec3 tangent = normalize(vec3(1.0, coarse.x, 0.0));
  vec3 bitangent = cross(tangent, broad);
  vec3 N = normalize(broad - tangent * g3.x - bitangent * g3.y);
  float viewOpening = smoothstep(0.18, 0.93, dot(-viewAz, Lh));
  vec3 skyNormal = normalize(mix(broad, N, mix(0.94, 0.86, viewOpening)));
  vec3 ray = reflect(-V, skyNormal);
  float grazing = mix(pow(1.0 - sat(dot(skyNormal, V)), 4.5), pow(1.0 - sat(dot(broad, V)), 4.0), 0.32);
  float sunward = smoothstep(0.35, 0.96, dot(-viewAz, Lh));
  float face = smoothstep(-0.19, 0.68, dot(broad, L));
  float skyY = ray.y / max(0.3, length(ray.xz));
  float h = heightAt(q);
  vec2 look = reflect(-V, broad).xz;
  look /= max(0.001, length(look));
  float waveHorizon = max((heightAt(q + 1.65 * look) - h) / 1.65, (heightAt(q + 4.4 * look) - h) / 4.4);
  float visibleSky = smoothstep(-0.19, 0.38, skyY - 0.79 * max(0.0, waveHorizon));
  vec3 sampleDir = normalize(vec3(ray.x, max(0.012, ray.y), ray.z));
  vec3 env = textureCubeLodEXT(
    uPrefilteredEnvMap,
    sampleDir,
    (0.13 + 0.065 * smoothstep(20.0, 100.0, distanceToEye)) * uMaxReflectionLod
  ).rgb;
  // An overcast band of sky is brighter toward the western opening. Low
  // reflected rays meet another shaded wave instead of that bright sky.
  float bank = pow(max(0.0, dot(ray.xz, Lh) / sqrt(dot(ray.xz, ray.xz) + 0.02)), 3.25);
  vec3 lowerSky = mix(vec3(0.003, 0.008, 0.024), vec3(0.019, 0.034, 0.051), viewOpening * (0.36 + 0.64 * face));
  vec3 reflected = mix(lowerSky, env * mix(vec3(0.23, 0.31, 0.48), vec3(0.94, 0.92, 0.91), bank), visibleSky);
  // The low silver bank occupies a limited range of reflection angles.
  float cloudAngle = exp(-0.5 * pow((skyY - 0.2) / 0.21, 2.0));
  float silverBank = cloudAngle * (0.13 + 0.87 * bank) * visibleSky;
  reflected += vec3(0.19, 0.18, 0.17) * silverBank;
  float fresnel = 0.02 + 0.8 * grazing + 0.009 * viewOpening;
  vec3 body = mix(vec3(0.00115, 0.0034, 0.017), vec3(0.0035, 0.01, 0.037), face);
  float hBack = heightAt(q - 1.7 * Lh),
    hFront = heightAt(q + 1.7 * Lh);
  float curvature = h - 0.5 * (hBack + hFront);
  float uphill = (hFront - hBack) / 3.4;
  float localCrown = smoothstep(0.007, 0.14, curvature);
  float thickness = abs(uphill) / max(0.09, 1.2 * curvature);
  float shoulder = exp2(-0.62 * thickness * thickness);
  float pathLight = smoothstep(0.425, 0.97, dot(-viewAz, Lh));
  float clear = smoothstep(-0.24, 0.44, dot(broad, L));
  float translucence = pathLight * (0.19 + 0.81 * clear) * (0.18 + 0.82 * shoulder) * localCrown;
  translucence *= 0.72 + 0.28 * smoothstep(-0.14, 0.15, dot(g2 + 0.7 * g3, Lh));
  body += pathLight * clear * vec3(0.001, 0.014, 0.021);
  body += translucence * vec3(0.001, 0.146, 0.143);
  float westWater = pow(smoothstep(0.62, 0.97, dot(-viewAz, Lh)), 2.0);
  body += vec3(0.006, 0.027, 0.033) * westWater * (0.33 + 0.67 * clear);
  body += vec3(0.0004, 0.0015, 0.012) * (0.85 - 0.4 * westWater);
  vec3 water = mix(body, reflected, fresnel);
  vec3 fineRay = reflect(-V, N);
  float angularLift = max(0.0, fineRay.y - reflect(-V, broad).y);
  float setting = smoothstep(-0.28, 0.37, fineRay.y) * smoothstep(0.038, 0.36, angularLift);
  water += vec3(0.024, 0.039, 0.07) * setting * (0.19 + 0.81 * sunward) * (1.0 - smoothstep(0.08, 0.56, footprint));
  // A small wind facet can see a brighter or darker part of the cloudy bank
  // than its carrying wave. Keep this signed, and filter the facet at distance.
  vec3 carrying = normalize(vec3(-(g0.x + g1.x + g2.x), 1.0, -(g0.y + g1.y + g2.y)));
  vec3 windSkin = normalize(vec3(-g3.x + carrying.x / carrying.y, 1.0, -g3.y + carrying.z / carrying.y));
  vec3 bandSlope = normalize(vec3(0.37, 0.82, -0.43));
  float tilt = dot(reflect(-V, windSkin) - reflect(-V, carrying), bandSlope);
  float windGlaze = smoothstep(0.019, 0.174, tilt);
  water += vec3(0.029, 0.044, 0.074) * windGlaze * (0.28 + 0.72 * bank);
  float blueFacet = smoothstep(0.07, 0.32, fineRay.y) * smoothstep(0.018, 0.23, tilt);
  water += vec3(0.081, 0.096, 0.113) * blueFacet * grazing * (1.0 - 0.72 * sunward);
  water *= 1.0 - 0.19 * smoothstep(0.028, 0.25, -tilt);
  // Direct sunlight subtends a soft angular patch in the cloud opening.
  vec3 R = reflect(-V, N);
  float rd = max(0.0, dot(R, L));
  float silver = 0.32 * pow(rd, 138.0) + 0.07 * pow(rd, 15.0);
  water += vec3(1.0, 0.88, 0.74) * silver * (0.24 + 0.76 * grazing) * smoothstep(0.015, 0.22, dot(N, L));
  // With the cloud opening behind the viewer, fine facets reflect the quieter
  // blue portion of the dome; entrained foam below receives its own lighting.
  water *= mix(vec3(0.56, 0.67, 0.91), vec3(0.89, 0.975, 1.0), smoothstep(0.12, 0.8, dot(-viewAz, Lh)));
  vec2 uv = (q - uFoamDomain.xy) / uFoamDomain.z,
    ed = min(uv, 1.0 - uv);
  vec4 state = texture2D(uBreakers, uv) * smoothstep(0.001, 0.047, min(ed.x, ed.y));
  vec2 parcel = mix(q, vWorldPosition.xz, 0.17);
  vec2 shear = vec2(sin(0.95 * parcel.y + 0.71 * parcel.x), sin(0.55 * parcel.x - 0.73 * parcel.y)) * 0.11;
  vec2 p = parcel + shear;
  vec2 primaryNormal = vec2(0.985, 0.174),
    secondaryNormal = vec2(-0.977, 0.215);
  vec2 uvA = vec2(dot(p, vec2(-primaryNormal.y, primaryNormal.x)) / 2.65, dot(p, primaryNormal) / 0.79);
  vec2 uvB = vec2(dot(p, vec2(-secondaryNormal.y, secondaryNormal.x)) / 2.3, dot(p, secondaryNormal) / 0.72);
  float family = smoothstep(-0.17, 0.17, principalCompression(j1) - principalCompression(j2));
  float tuft = mix(sqrt(texture2D(uPores, uvB).r), sqrt(texture2D(uPores, uvA).r), family);
  float cells = sqrt(
    texture2D(
      uPores,
      mat2(
         0.36,  0.93,
        -0.93,  0.36
      ) *
        p /
        0.57
    ).r
  );
  float fringe = smoothstep(0.36, 0.65, 0.7 * tuft + 0.3 * cells);
  // Extend an active cap along its compressed ridge. The neighbouring opacity
  // is accepted only on parcels with a compressive, convex local profile.
  vec3 loading = 0.23 * j0 + j1 + 0.76 * j2;
  float alongAngle = 0.5 * atan(2.0 * loading.z + 0.00001, loading.x - loading.y);
  vec2 along = vec2(cos(alongAngle), sin(alongAngle));
  vec2 across = vec2(-along.y, along.x);
  float localBend = h - 0.5 * (heightAt(q + 0.61 * across) + heightAt(q - 0.61 * across));
  float eligible = smoothstep(0.027, 0.112, localBend) * smoothstep(0.18, 0.39, principalCompression(loading));
  vec2 lengthUv = along * (0.32 + 0.3 * state.b) / uFoamDomain.z;
  float neighbours = max(texture2D(uBreakers, uv + lengthUv).r, texture2D(uBreakers, uv - lengthUv).r);
  float tongue = max(state.r, 0.64 * neighbours * eligible);
  // The leading edge folds over by a fraction of a metre at the hardest caps.
  // Tangent extension alone leaves an even, wiry line across a steep crest.
  // The compressed FFT direction orients the overturn. The two wave systems
  // provide just the travel polarity since an eigenvector has no inherent sign.
  vec2 foamSide = across * sign(dot(across, mix(secondaryNormal, primaryNormal, family)) + 0.00001);
  float inner = texture2D(uBreakers, uv - 0.26 * foamSide / uFoamDomain.z).r;
  float outer = texture2D(uBreakers, uv - 0.52 * foamSide / uFoamDomain.z).r;
  float turnOver =
    smoothstep(0.19, 0.45, principalCompression(loading)) *
    smoothstep(-0.01, 0.08, localBend) *
    smoothstep(0.26, 0.68, 0.62 * tuft + 0.38 * cells);
  tongue = max(tongue, turnOver * max(0.79 * inner, 0.58 * outer));
  // Expand the optical response where a weaker compressed lip has entrained
  // enough froth. The history still determines the boundary of each patch.
  tongue = max(tongue, 0.67 * smoothstep(0.08, 0.38, tongue));
  // A crest collapses in short sections. The overlap of an incoming wind
  // wavelet and a metre-scale foam raft separates the white lip into pockets.
  vec2 shortBendSlope = texture2DLodEXT(uGradientMap3, q / uLayerSize3, max(2.0, mip)).rg * uLayerContribute3;
  float raft = sqrt(
    texture2D(
      uPores,
      mat2(
         0.72,  0.69,
        -0.69,  0.72
      ) *
        p *
        vec2(0.16, 0.29)
    ).r
  );
  float crossingFacet = smoothstep(-0.07, 0.08, dot(shortBendSlope, across));
  float cluster = smoothstep(0.28, 0.53, 0.72 * raft + 0.28 * crossingFacet);
  float fresh = clamp(
    tongue * ((0.1 + 1.5 * fringe) * (0.1 + 0.9 * cluster)) + 0.28 * tongue * tongue * cluster,
    0.0,
    0.99
  );
  float mass = tongue * mix(0.42, 1.3, cluster);
  float core = smoothstep(0.33, 0.83, mass + 0.27 * (tuft - 0.4) + 0.25 * (cells - 0.4));
  fresh = max(
    fresh,
    0.85 * core * smoothstep(0.48, 0.79, cluster) * smoothstep(0.26, 0.58, 0.58 * tuft + 0.42 * cells)
  );
  float surviving = smoothstep(0.3, 0.75, state.g);
  float lace = sqrt(
    texture2D(
      uPores,
      mat2(
         0.84,  0.54,
        -0.54,  0.84
      ) *
        p *
        vec2(0.6, 1.74)
    ).r
  );
  float islands = smoothstep(0.46, 0.72, 0.38 * tuft + 0.25 * cells + 0.37 * lace);
  float bubbles = 0.4 * surviving * islands;
  float foam = fresh + (1.0 - fresh) * bubbles;
  float foamLight = 0.77 + 0.2 * face + 0.03 * dot(broad, V);
  vec3 white =
    mix(vec3(0.55, 0.62, 0.65), vec3(0.99, 0.99, 0.97), 0.34 * tuft + 0.21 * cells + 0.45 * cluster) * foamLight;
  if (uViewMode != 1) {
    water = mix(water, vec3(0.14, 0.22, 0.25) * foamLight, bubbles);
    water = mix(water, white, fresh);
  }
  float air = 1.0 - exp(-pow(0.0083 * max(0.0, distanceToEye - 8.0), 1.45));
  vec3 marineHaze = mix(vec3(0.09, 0.147, 0.215), vec3(0.25, 0.29, 0.32), sunward);
  vec3 colour = display(mix(water, marineHaze, 0.9 * air));
  if (uViewMode == 2) colour = vec3(foam);
  if (uViewMode == 3) colour = vec3(translucence);
  if (uViewMode == 4) {
    vec3 normal = normalize(cross(dFdx(vWorldPosition), dFdy(vWorldPosition)));
    if (normal.y < 0.0) normal = -normal;
    colour = vec3(0.19 + 0.66 * sat(dot(normal, normalize(vec3(-0.56, 0.68, -0.48)))));
  }
  if (uViewMode == 5) colour = vec3(sat(silver * 2.5));
  if (uViewMode == 6) colour = vec3(fresh, (1.0 - fresh) * bubbles, 0.0);
  if (uViewMode == 7) colour = vec3(sat(principalCompression(j1) * 2.4), state.b, sat(principalCompression(j2) * 2.4));
  gl_FragColor = vec4(colour, 1.0);
}
