varying highp vec3 vWorldPosition;
varying highp vec2 vSampleWorldXZ;
varying highp vec3 vMeshNormal;
uniform mediump int uViewMode;
uniform highp float uWaveTime;
uniform vec3 uCameraPos;
uniform vec3 uWaterTint, uLitWaterTint, uShadedWaterTint, uSkyFillTint;
uniform vec3 uOvercastReflectionTint, uSunwardReflectionTint;
uniform float uBaseRoughness, uSunReflectionGain;
uniform float uJadeSampleDepthMeters, uJadeStrength;
uniform vec2 uLightEntryDistancesMeters;
uniform vec3 uJadeBodyFilter, uJadeTint;
uniform vec4 uLayerResolution;
uniform vec3 uLightDir, uLightRadiance;
uniform samplerCube uPrefilteredEnvMap;
uniform sampler2D uGradientMap0, uGradientMap1, uGradientMap2, uGradientMap3;
uniform sampler2D uDispDerivativeMap0, uDispDerivativeMap1, uDispDerivativeMap2, uDispDerivativeMap3;
uniform sampler2D uDisplacementMap0, uDisplacementMap1, uDisplacementMap2;
uniform vec2 uLayerChoppiness0, uLayerChoppiness1, uLayerChoppiness2, uLayerChoppiness3;
uniform float uLayerSize0, uLayerSize1, uLayerSize2, uLayerSize3;
uniform float uLayerContribute0, uLayerContribute1, uLayerContribute2, uLayerContribute3, uMaxReflectionLod;
float saturate(float x) { return clamp(x, 0., 1.); }
vec3 displayLight(vec3 radiance) {
  vec3 x = max(vec3(0.), 0.9 * radiance);
  vec3 film = clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0., 1.);
  return pow(film, vec3(1. / 2.2));
}
float hash(vec2 p) {
  vec3 s = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  s += dot(s, s.yzx + 33.33);
  return fract((s.x+s.y)*s.z);
}
float fresnel(float nv) {
  return 0.0204 + 0.9796 * pow(1.-saturate(nv), 5.);
}
float ggx(float alpha, float nv, float nl, float nh) {
  float a2 = alpha*alpha;
  float den = max(0.00001,1.+(a2-1.)*nh*nh);
  float visibility = 0.5 / max(0.001, nl*sqrt(a2+(1.-a2)*nv*nv) + nv*sqrt(a2+(1.-a2)*nl*nl));
  return visibility*nl*a2/(3.14159265*den*den);
}
// Relative elevations in the two bands carrying most of the actual wave height.
float shoulderHeight(vec2 q) {
  return uLayerContribute0*texture2D(uDisplacementMap0,q/uLayerSize0).y
       + uLayerContribute1*texture2D(uDisplacementMap1,q/uLayerSize1).y;
}

// Approximate light entering the top few metres of the water. The broad sky
// opening illuminates facets from a range of angles, even below mean sea level.
float entryLight(vec2 position, vec2 incoming, float windLod, float swellLod) {
  vec2 slope = uLayerContribute0 * texture2DLodEXT(uGradientMap0, position/uLayerSize0, swellLod).xy
             + uLayerContribute1 * texture2DLodEXT(uGradientMap1, position/uLayerSize1, windLod).xy;
  return dot(normalize(vec3(-slope.x,1.,-slope.y)),normalize(vec3(incoming.x,.27,incoming.y)));
}

vec3 surfaceNormal(vec2 slope,vec4 j) {
  return normalize(vec3(j.z*slope.y-(1.+j.y)*slope.x,
                        max(.12,(1.+j.x)*(1.+j.y)-j.z*j.w),
                        j.w*slope.x-(1.+j.x)*slope.y));
}

float slopeVariance(vec4 gradient,float weight) {
  return max(0.,gradient.z+gradient.w-dot(gradient.xy,gradient.xy))*weight*weight;
}

// Filter the water-scattering pattern once its cells approach the pixel footprint.
float waterNoise(vec2 q, mat2 basis, vec2 offset) {
  vec2 p = basis*q + offset;
  vec2 i = floor(p), f = fract(p);
  vec2 u = f*f*(3.-2.*f);
  float a = mix(hash(i),hash(i+vec2(1.,0.)),u.x);
  float b = mix(hash(i+vec2(0.,1.)),hash(i+1.),u.x);
  float span = max(length(dFdx(p)),length(dFdy(p)));
  return mix(.5,mix(a,b,u.y),1.-smoothstep(.18,.85,span));
}

// INCLUDE whitecaps.glsl

void main() {
  vec2 q = vSampleWorldXZ;
  vec3 eye = uCameraPos - vWorldPosition;
  float distanceToEye = max(length(eye), 0.01);
  vec3 V = eye / distanceToEye;
  vec3 L = normalize(uLightDir);

  vec2 uv0 = q / uLayerSize0, uv1 = q / uLayerSize1;
  vec2 uv2 = q / uLayerSize2, uv3 = q / uLayerSize3;
  vec4 grad0=texture2D(uGradientMap0,uv0), grad1=texture2D(uGradientMap1,uv1);
  vec4 grad2=texture2D(uGradientMap2,uv2), grad3=texture2D(uGradientMap3,uv3);
  vec3 windDisplacement=texture2D(uDisplacementMap1,uv1).xyz*uLayerContribute1;
  vec3 chopDisplacement=texture2D(uDisplacementMap2,uv2).xyz*uLayerContribute2;
  vec2 windSlope = grad2.xy * uLayerContribute2;
  vec2 ripples = grad3.xy * uLayerContribute3;
  vec2 slope = grad0.xy * uLayerContribute0 + grad1.xy * uLayerContribute1 + windSlope + ripples;
  vec3 j0=texture2D(uDispDerivativeMap0,uv0).xyz*uLayerChoppiness0.x*uLayerContribute0;
  vec3 j1=texture2D(uDispDerivativeMap1,uv1).xyz*uLayerChoppiness1.x*uLayerContribute1;
  vec3 j2=texture2D(uDispDerivativeMap2,uv2).xyz*uLayerChoppiness2.x*uLayerContribute2;
  vec3 j3=texture2D(uDispDerivativeMap3,uv3).xyz*uLayerChoppiness3.x*uLayerContribute3;
  // dX/dx, dZ/dz, dZ/dx and dX/dz. Each spectral Jacobian is symmetric.
  vec4 j = (j0 + j1 + j2 + j3).xyzz;
  if (uViewMode==1) {
    vec3 N = surfaceNormal(slope, j);
    // At the outer rings the stitched mesh filters short wavelengths.
    float radius=max(abs(q.x),abs(q.y));
    vec3 clayNormal=normalize(mix(N,vMeshNormal,smoothstep(firstRingRadius*.80,firstRingRadius,radius)));
    float clay=clamp(.22+.73*dot(clayNormal,normalize(vec3(-.63,.46,-.62)))+.10*clayNormal.y,.09,.88);
    gl_FragColor=vec4(vec3(clay),1.);
    return;
  }
  // The long and short FFTs supply the true geometric slopes. Only resolved
  // fine slopes receive a small optical gain, independently of the geometry view.
  float footprint = max(length(dFdx(q)),length(dFdy(q)));
  float resolved = 1.-smoothstep(.15,1.,footprint);
  vec2 detail = (.34*windSlope + .85*ripples)*resolved;
  vec3 waterN = surfaceNormal(slope+detail,j);
  float signedNV = dot(waterN,V);
  float visibility = mix(.32,1.,smoothstep(-.12,.17,signedNV));
  waterN = normalize(waterN+V*max(0.,.035-signedNV));
  float nv = max(.035,dot(waterN,V));
  float variance = slopeVariance(grad0,uLayerContribute0)+slopeVariance(grad1,uLayerContribute1)
                 + slopeVariance(grad2,uLayerContribute2)+slopeVariance(grad3,uLayerContribute3);
  // Pixel footprint and the solar angular width give the specular lobe a numerical floor.
  float alpha = clamp(sqrt(uBaseRoughness*uBaseRoughness+.82*variance),uBaseRoughness,.28);
  vec3 ray = reflect(-V,waterN);
  vec3 reflectedSky = textureCubeLodEXT(uPrefilteredEnvMap,ray,
                                       uMaxReflectionLod*(.055+.85*alpha)).rgb;
  vec2 sunXZ = L.xz/max(length(L.xz),.001);
  vec2 viewXZ = -V.xz/max(length(V.xz),.001);
  float viewToSun = clamp(dot(viewXZ,sunXZ),-1.,1.);
  float awayFromLight = 1.-smoothstep(.27,.82,viewToSun);
  float level = shoulderHeight(q);
  float sunSide = shoulderHeight(q+sunXZ*2.5);
  float blocker = max((sunSide-level)/2.5,
                      (shoulderHeight(q+sunXZ*7.5)-level)/7.5);
  float seesSun = smoothstep(-.095,.088,L.y/max(.001,length(L.xz))-blocker);

  // Calibrate the environment received by the water in linear light. A low
  // silver opening is reflected by individual facets oriented towards it.
  float skyLuminance = dot(reflectedSky,vec3(.2126,.7152,.0722));
  float rayToSun = dot(ray.xz,sunXZ)/max(.08,length(ray.xz));
  float opening = exp(-8.0*(1.-clamp(rayToSun,-1.,1.)));
  float horizonBand = exp(-3.4*abs(ray.y-.16));
  float seesSky = smoothstep(-.26,.18,ray.y);
  // A facet reflecting the open sky can still pick up a cool, silvery grey
  // in the shaded sector. Steeper troughs looking below the horizon stay blue.
  float skyFacet = smoothstep(-.02,.22,ray.y);
  vec3 overcast = skyLuminance*uOvercastReflectionTint
                + awayFromLight*skyFacet*(skyLuminance+.10)*vec3(.28,.34,.38);
  vec3 silver = skyLuminance*uSunwardReflectionTint + vec3(.24,.30,.33)*horizonBand;
  vec3 environment = mix(vec3(.005,.015,.037),mix(overcast,silver,opening),seesSky);

  // The broad water colour and reflected cloud bank share a fixed light direction.
  float forwardLight = exp(-10.*(1.-viewToSun));
  vec3 broadNormal = surfaceNormal(grad0.xy*uLayerContribute0+grad1.xy*uLayerContribute1,(j0+j1).xyzz);
  float exposure = smoothstep(-.22,.47,dot(broadNormal,L));
  vec3 body = mix(uWaterTint,uLitWaterTint,exposure);
  // Sample two surface entry points on the lit side of the parcel. This
  // finite-depth approximation carries illumination across and below crests.
  vec2 transverse = vec2(-sunXZ.y,sunXZ.x);
  vec2 sideOfOpening = normalize(sunXZ+.38*transverse);
  float swellLod = log2(max(1.,max(footprint,1.0)*uLayerResolution.x/uLayerSize0));
  float detailLod = log2(max(1.,max(footprint,.85)*uLayerResolution.y/uLayerSize1));
  float nearEntry = entryLight(q+uLightEntryDistancesMeters.x*sunXZ,sunXZ,detailLod,swellLod);
  float farEntry = entryLight(q+uLightEntryDistancesMeters.y*sideOfOpening,sideOfOpening,detailLod+1.,swellLod);
  float transmitted = smoothstep(.19,.46,.58*nearEntry+.42*farEntry);
  float textureInWater = .74+.26*smoothstep(-.09,.09,dot(windSlope,sunXZ)+.42*chopDisplacement.y);
  float skyAccess = smoothstep(-.46,.18,L.y/max(.001,length(L.xz))-blocker);
  // Look through the surface at a shallow layer of patchy water. A moving
  // facet changes where the ray samples it, including on a descending flank.
  vec3 intoWater = refract(-V,waterN,1./1.333);
  vec2 parcel = q + uJadeSampleDepthMeters*intoWater.xz/max(.3,-intoWater.y);
  vec2 swellDrift = texture2D(uDisplacementMap0,uv0).xz*uLayerContribute0;
  vec2 bent = parcel + .75*swellDrift + 1.4*windDisplacement.xz;
  // The optical pattern drifts on a 180-second cycle. FFT phases evolve independently.
  float phase = (uWaveTime - 12.) * (6.28318530718 / scatteringLoopSeconds);
  vec2 coarseDrift = 6.8*vec2(sin(phase),.72*(1.-cos(phase)));
  vec2 fineDrift = 2.5*vec2(cos(2.*phase)-1.,sin(2.*phase));
  float broadWater = waterNoise(bent+coarseDrift,mat2(.095,.043,-.031,.124),vec2(3.2,7.8));
  float fineWater = waterNoise(bent+fineDrift+.60*chopDisplacement.xz,mat2(.215,-.083,.064,.183),vec2(8.5,-4.4));
  float scatteringPatch = smoothstep(.34,.69,.63*broadWater+.37*fineWater);
  float skyDirection = exp(-6.8*(1.-viewToSun));
  float jade = uJadeStrength * skyDirection * textureInWater *
               (.18*transmitted + .82*scatteringPatch*(.66+.20*skyAccess+.14*transmitted));
  float skyFill = forwardLight*(.52+.48*exposure)*(.72+.28*skyAccess);
  body += uSkyFillTint*skyFill;
  if(uViewMode!=6) body = mix(body,body*uJadeBodyFilter+uJadeTint,jade);
  float surfaceFresnel = fresnel(nv)*visibility;
  vec3 water = mix(body,environment,surfaceFresnel);
  // Unresolved facets reflect an extended, pale bank around the sun.
  // Its angular response is wider and dimmer than the resolved solar glints.
  float bankNormal = smoothstep(-.36,.33,ray.y)*(.34+.66*opening);
  water += vec3(.070,.091,.108)*forwardLight*bankNormal;

  vec3 H = normalize(L+V);
  float nh = max(0.,dot(waterN,H)), nl = max(0.,dot(waterN,L));
  vec3 glint = uLightRadiance*uSunReflectionGain*ggx(alpha,nv,nl,nh)*fresnel(dot(V,H))*visibility*seesSun;
  if (uViewMode==5) {
    gl_FragColor=vec4(clamp(glint,0.,1.),1.);
    return;
  }
  water += glint;
  if (uViewMode==0 || uViewMode==6 || uViewMode==8) {
    int foamView = uViewMode==8 ? 2 : 0;
    float foamSky = mix(.68,1.,.60*skyAccess+.40*exposure);
    water = shadeWhitecaps(water,q,vWorldPosition,broadNormal,body,foamView,seesSun,foamSky);
    if (uViewMode==8) { gl_FragColor=vec4(water,1.); return; }
  }
  // Aerial perspective is outside the water BRDF; it only builds up at distance.
  vec2 direction = -V.xz/max(.001,length(V.xz));
  vec3 horizon = textureCubeLodEXT(uPrefilteredEnvMap,vec3(direction.x,.012,direction.y),
                                   uMaxReflectionLod*.18).rgb;
  float horizonLight = dot(horizon,vec3(.2126,.7152,.0722));
  vec3 marineHaze = mix(vec3(.073,.118,.204),vec3(.216,.275,.32),sqrt(forwardLight));
  marineHaze *= .78+.22*min(horizonLight,1.6);
  // Keep the warm solar halo from filling distant blue troughs.
  vec3 waterHaze = mix(marineHaze,horizon,.20*smoothstep(150.,1050.,distanceToEye));
  float air = .69*(1.-exp(-distanceToEye*.0016));
  if(uViewMode==7) {
    gl_FragColor=vec4(vec3(jade*(1.-surfaceFresnel)*(1.-air)),1.);
    return;
  }
  vec3 waterLight = mix(water,waterHaze,air);
  // Grade the weak return on the shaded water in linear light. Taper this
  // over the brighter sky reflections and into the distance before display.
  float waterLuminance = dot(waterLight,vec3(.2126,.7152,.0722));
  float darkWater = 1.-smoothstep(.013,.067,waterLuminance);
  float nearWater = 1.-smoothstep(95.,440.,distanceToEye);
  waterLight *= mix(vec3(1.),uShadedWaterTint,awayFromLight*darkWater*nearWater);
  gl_FragColor = vec4(displayLight(waterLight),1.);
}
