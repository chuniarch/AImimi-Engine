varying highp vec3 vWorldPosition;
varying highp vec2 vSampleWorldXZ;
varying highp vec3 vMeshNormal;
uniform mediump int uViewMode;
uniform vec3 uWaterTint, uSunReflectionTint, uFoamAmbientTint, uFoamSunTint;
uniform float uBaseRoughness;
uniform vec3 uLightDir, uFoamDomain;
uniform samplerCube uPrefilteredEnvMap;
uniform sampler2D uDisplacementMap0, uDisplacementMap1;
uniform sampler2D uGradientMap0, uGradientMap1, uDispDerivativeMap0, uDispDerivativeMap1;
uniform sampler2D uBreakers;
uniform vec2 uLayerChoppiness0, uLayerChoppiness1;
uniform float uLayerSize0, uLayerSize1, uLayerContribute0, uLayerContribute1, uMaxReflectionLod;

float saturate(float x) {
  return clamp(x, 0.0, 1.0);
}
vec3 displayLight(vec3 radiance) {
  vec3 x = max(vec3(0.0), 0.9 * radiance);
  vec3 film = clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  return pow(film, vec3(1.0 / 2.2));
}
float hash(vec2 p) {
  vec3 s = fract(vec3(p.xyx) * vec3(0.1031, 0.103, 0.0973));
  s += dot(s, s.yzx + 33.33);
  return fract((s.x + s.y) * s.z);
}
float grain(vec2 p) {
  vec2 i = floor(p),
    f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}
float waveHeight(vec2 q) {
  return texture2D(uDisplacementMap0, q / uLayerSize0).y * uLayerContribute0 +
  texture2D(uDisplacementMap1, q / (uLayerSize1 * uCrestSpacing)).y * uLayerContribute1 * crestHeightAndSlope(q).x;
}
float fresnel(float nv) {
  return 0.0204 + 0.9796 * pow(1.0 - saturate(nv), 5.0);
}
float ggx(float alpha, float nv, float nl, float nh) {
  float a2 = alpha * alpha;
  float den = max(0.00001, 1.0 + (a2 - 1.0) * nh * nh);
  float visibility = 0.5 / max(0.001, nl * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * nl * nl));
  return visibility * nl * a2 / (3.14159265 * den * den);
}
float filteredGrain(vec2 p) {
  float span = max(length(dFdx(p)), length(dFdy(p)));
  return mix(grain(p), 0.5, smoothstep(0.15, 0.9, span));
}
void main() {
  vec2 q = vSampleWorldXZ;
  vec3 eye = uCameraPos - vWorldPosition;
  float distanceToEye = max(length(eye), 0.01);
  vec3 V = eye / distanceToEye;
  vec3 L = normalize(uLightDir);

  if (uViewMode == 1) {
    vec3 n = normalize(vMeshNormal);
    vec3 softbox = normalize(vec3(-0.63, 0.46, -0.62));
    float clay = clamp(0.22 + 0.73 * dot(n, softbox) + 0.1 * n.y, 0.09, 0.88);
    gl_FragColor = vec4(vec3(clay), 1.0);
    return;
  }

  vec2 uv0 = q / uLayerSize0,
    uv1 = q / (uLayerSize1 * uCrestSpacing);
  vec4 grad0 = texture2D(uGradientMap0, uv0);
  vec4 grad1 = texture2D(uGradientMap1, uv1);
  // Spatial dilation changes slopes by 1/s and their second moments by 1/s².
  vec3 band = crestHeightAndSlope(q);
  vec2 detailSlope = band.x / uCrestSpacing * grad1.xy + texture2D(uDisplacementMap1, uv1).y * band.yz;
  vec2 g = grad0.xy * uLayerContribute0 + detailSlope * uLayerContribute1;
  vec3 j =
    texture2D(uDispDerivativeMap0, uv0).rgb * uLayerChoppiness0.x * uLayerContribute0 +
    texture2D(uDispDerivativeMap1, uv1).rgb * uLayerChoppiness1.x * (uLayerContribute1 / uCrestSpacing);
  // Cross the two tangents of the combined, horizontally displaced FFT surface.
  vec3 N = normalize(
    vec3(j.z * g.y - (1.0 + j.y) * g.x, max(0.12, (1.0 + j.x) * (1.0 + j.y) - j.z * j.z), j.z * g.x - (1.0 + j.x) * g.y)
  );
  // The same animated detail field supplies slopes shorter than the mesh spacing.
  // Use a gradient in the new basis, with an unwrapped UV so mip filtering also
  // works at periodic boundaries. This optical band never enters the clay view.
  mat2 grainTurn = mat2(
     0.966,  0.259,
    -0.259,  0.966
  );
  vec2 parcel = q + 0.16 * texture2D(uDisplacementMap1, uv1).xz;
  vec2 capA = texture2D(uGradientMap1, grainTurn * parcel * 7.4 / uLayerSize1 + vec2(0.27, 0.63)).xy * grainTurn;
  vec2 capB = texture2D(uGradientMap1, parcel * grainTurn * 17.3 / uLayerSize1 + vec2(0.71, 0.19)).xy;
  capB = grainTurn * capB;
  float windPatch = 0.55 + 0.45 * smoothstep(-0.16, 0.21, grad1.x - 0.4 * grad1.y);
  vec2 shortSlope = uLayerContribute1 * windPatch * (0.56 * capA + 0.24 * capB);
  N = normalize(vec3(N.x - shortSlope.x * N.y, N.y, N.z - shortSlope.y * N.y));
  float signedNV = dot(N, V);
  // The unresolved normal distribution at grazing angles contains hidden facets.
  // Bend their mean into the visible hemisphere and attenuate the grazing spike.
  N = normalize(N + V * max(0.0, 0.045 - signedNV));
  vec3 ray = reflect(-V, N);
  float nv = max(0.035, dot(N, V));
  float grazingVisibility = mix(0.34, 1.0, smoothstep(-0.11, 0.17, signedNV));
  float f = fresnel(nv) * grazingVisibility;
  float unresolved =
    uLayerContribute0 * max(0.0, grad0.z + grad0.w - dot(grad0.xy, grad0.xy)) +
    uLayerContribute1 *
      band.x *
      band.x *
      max(0.0, grad1.z + grad1.w - dot(grad1.xy, grad1.xy)) /
      (uCrestSpacing * uCrestSpacing);
  float alpha = clamp(sqrt(uBaseRoughness * uBaseRoughness + 0.54 * unresolved), uBaseRoughness, 0.29);

  float here = waveHeight(q);
  vec2 across = ray.xz / max(0.05, length(ray.xz));
  vec2 lightAcross = normalize(L.xz);
  float blocking = max((waveHeight(q + 1.7 * across) - here) / 1.7, (waveHeight(q + 5.6 * across) - here) / 5.6);
  float aboveNearbyWave = ray.y - max(0.0, blocking) * 0.65;
  float skyVisible = smoothstep(-0.19, 0.22, aboveNearbyWave);
  vec3 skyRay = normalize(vec3(ray.x, max(0.015, ray.y), ray.z));
  vec3 env = min(
    textureCubeLodEXT(uPrefilteredEnvMap, skyRay, uMaxReflectionLod * (0.09 + 0.55 * alpha)).rgb,
    vec3(3.7, 2.75, 1.55)
  );
  float towardWarmHorizon = pow(saturate(dot(across, lightAcross)), 6.0);
  float lowAngleGlow = towardWarmHorizon * exp(-2.7 * abs(ray.y));
  // The occulting water face still reflects skylight. A rough ray also covers
  // part of the bright horizon when its mean direction is just below it.
  vec3 under = vec3(0.02, 0.024, 0.027) + vec3(0.193, 0.132, 0.06) * lowAngleGlow;
  vec3 reflected = mix(under, env, skyVisible);
  vec3 water = mix(uWaterTint, reflected, f);

  vec3 H = normalize(V + L);
  float nh = max(0.0, dot(N, H)),
    nl = max(0.0, dot(N, L));
  float towardsSun = max(
    (waveHeight(q + 2.3 * lightAcross) - here) / 2.3,
    (waveHeight(q + 7.8 * lightAcross) - here) / 7.8
  );
  float sunVisible = 0.29 + 0.71 * smoothstep(-0.16, 0.15, L.y - towardsSun);
  float lobe = 0.78 * ggx(alpha, nv, nl, nh) + 0.22 * ggx(max(0.205, alpha), nv, nl, nh);
  water += uSunReflectionTint * (0.95 * lobe * fresnel(dot(V, H)) * sunVisible * grazingVisibility);
  // Rough reflection of the low solar aureole across the visible wave faces.
  water +=
    vec3(0.21, 0.14, 0.052) *
    lowAngleGlow *
    (0.26 + 0.74 * skyVisible) *
    (0.24 + 0.76 * sunVisible) *
    (0.43 + 0.57 * exp(-1.8 * abs(V.y)));

  mat2 foamTurn = mat2(
     0.819,  0.574,
    -0.574,  0.819
  );
  vec2 local = foamTurn * parcel;
  vec2 warp = vec2(filteredGrain(local * 0.91), filteredGrain(local * 1.23 + vec2(13.0, 7.0))) - 0.5;
  vec2 strand = local + 0.5 * warp;
  float fibre = filteredGrain(strand * vec2(2.4, 8.7));
  float small = filteredGrain(grainTurn * strand * 15.5 + vec2(0.0, 8.0));
  float lace = filteredGrain(strand * vec2(0.95, 3.6) + vec2(19.0, 2.0));
  // All taps refer to the same water parcel and periodic, historical foam map.
  vec2 foamUV = (q + warp * 0.29 - uFoamDomain.xy) / uFoamDomain.z;
  vec2 blurOffset = vec2(0.106, 0.064) / uFoamDomain.z;
  vec2 history =
    0.54 * texture2D(uBreakers, foamUV).rg +
    0.23 * (texture2D(uBreakers, foamUV + blurOffset).rg + texture2D(uBreakers, foamUV - blurOffset).rg);
  // The breaking history defines the body of the cap. Coarser wrinkles move
  // the thin edge, while fine bubbles vary light within the dense interior.
  float edgeGrain = 0.68 * lace + 0.32 * fibre;
  float thickness = smoothstep(0.2 + 0.34 * (0.5 - edgeGrain), 0.79, history.r);
  float residual = 0.32 * smoothstep(0.23, 0.8, history.g) * (0.72 + 0.28 * edgeGrain);
  float coverage = max(thickness, residual) * uLayerContribute1;
  if (uViewMode == 3) {
    gl_FragColor = vec4(vec3(coverage), 1.0);
    return;
  }
  if (uViewMode == 0) {
    float localLuminance = dot(water, vec3(0.2126, 0.7152, 0.0722));
    vec3 localTint = clamp((water + 0.012) / (localLuminance + 0.012), vec3(0.65), vec3(1.42));
    vec3 bubbleLight = uFoamAmbientTint + uFoamSunTint * sunVisible * (0.28 + 0.72 * nl);
    bubbleLight *= mix(localTint, vec3(1.0), 0.2 + 0.35 * thickness);
    float grainLight = smoothstep(0.2, 0.8, 0.64 * fibre + 0.36 * small);
    bubbleLight *= mix(0.76, 1.28, grainLight);
    // Coverage and optical thickness are independent: thin, continuous foam
    // can show the underlying water without punching transparent holes in it.
    float scattering = mix(0.37, 0.66, smoothstep(0.12, 0.87, thickness));
    float foldedFilm = mix(0.87, 1.05, fibre);
    water = mix(water, bubbleLight, coverage * scattering * foldedFilm);
  }
  float air = 0.71 * (1.0 - exp(-distanceToEye * 0.0021));
  vec2 viewAz = -V.xz / max(0.02, length(V.xz));
  float warm = pow(saturate(dot(viewAz, lightAcross)), 8.0);
  water = mix(water, mix(vec3(0.17, 0.19, 0.2), vec3(0.75, 0.54, 0.255), warm), air);
  gl_FragColor = vec4(displayLight(water), 1.0);
}
