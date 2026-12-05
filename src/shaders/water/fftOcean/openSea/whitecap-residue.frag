#extension GL_EXT_shader_texture_lod : require
precision highp float;
precision highp sampler2D;

varying vec2 uv;
uniform sampler2D d0, d1, d2, h1, h2, uPrevious, uBirthHistory;
uniform vec3 uDomain, uScale, uPeriods;
uniform vec2 uWindWeights;
uniform float uDt, uValid, uTexel, uFoamResidueHalfLife;

// INCLUDE whitecap-transport.glsl

void main() {
    // The upstream lip pass has already produced this frame. Preserve its
    // fresh cap, area loss and active front at the exact same texel.
    vec4 birth = texture2DLodEXT(uBirthHistory, uv, 0.);
    vec4 old = historyAt(uv);
    if (uValid < .5 || uDt <= 0.) {
        gl_FragColor = vec4(birth.r, uValid < .5 ? 0. : old.g, birth.ba);
        return;
    }

    vec2 p = uDomain.xy + uv*uDomain.z;
    vec3 strain = breakingStrain(p);
    vec2 normal = shorteningDirection(strain);
    vec2 tangent = vec2(-normal.y,normal.x);
    float loss = birth.b;
    vec2 ix = vec2(uTexel,0.), iz = ix.yx;
    float spacing = uDomain.z*uTexel;
    vec2 ex = vec2(spacing,0.), ez = ex.yx;
    vec4 left = historyAt(uv-ix), right = historyAt(uv+ix);
    vec4 back = historyAt(uv-iz), next = historyAt(uv+iz);
    float heightHere = windHeight(p);
    float heightLeft = windHeight(p-ex), heightRight = windHeight(p+ex);
    float heightBack = windHeight(p-ez), heightNext = windHeight(p+ez);
    float netOut = outwardFlux(heightHere,heightLeft,old,left,spacing)
                 + outwardFlux(heightHere,heightRight,old,right,spacing)
                 + outwardFlux(heightHere,heightBack,old,back,spacing)
                 + outwardFlux(heightHere,heightNext,old,next,spacing);
    float transported = max(0.,old.g-netOut);

    // Local stretching supports more lateral mixing in the long principal
    // direction. Thinner transverse filaments survive outside those folds.
    float anisotropy = length(vec2(strain.x-strain.y,2.*strain.z));
    float mixingAlong = mix(.026,.13,smoothstep(.09,.55,anisotropy));
    const float mixingAcross = .009;
    float sumD = mixingAlong+mixingAcross;
    float alongMean = .5*(historyAt(uv+tangent*uTexel).g+historyAt(uv-tangent*uTexel).g);
    float acrossMean = .5*(historyAt(uv+normal*uTexel).g+historyAt(uv-normal*uTexel).g);
    float exchange = 1.-exp(-2.*sumD*uDt/(spacing*spacing));
    float mixed = mix(transported,(mixingAlong*alongMean+mixingAcross*acrossMean)/sumD,exchange);
    // The strain determinant approximates the current horizontal footprint.
    // Equal trapped-air amounts look thinner as a parcel spreads. The power
    // and bounds damp the approximation near horizontal folds.
    float oldArea=clamp(1.-old.b,.42,1.85);
    float currentArea=clamp(1.-loss,.42,1.85);
    float areaRatio=pow(oldArea/currentArea,.70);

    // A sheet sheds air more slowly while neighbouring wet foam is still
    // present across both dimensions. A lone speck or narrow trail drains
    // at the original 2.65 s half-life, even when its centre is quite white.
    // Eight taps on a ring follow the FFT strain frame. A narrow filament
    // only reaches a small arc, whereas a sheet occupies most directions.
    float ringRadius = .88/uDomain.z;
    vec2 across = ringRadius*normal, along = ringRadius*tangent;
    vec2 diagonalA = .70710678*(across+along), diagonalB = .70710678*(across-along);
    float neighbours = historyAt(uv+across).g + historyAt(uv-across).g
                     + historyAt(uv+along).g + historyAt(uv-along).g
                     + historyAt(uv+diagonalA).g + historyAt(uv-diagonalA).g
                     + historyAt(uv+diagonalB).g + historyAt(uv-diagonalB).g;
    float connected = smoothstep(.23,.46,neighbours*.125)*smoothstep(.19,.43,mixed);
    // Drainage resistance develops after the aerated crest has passed. A
    // newly breaking patch already receives air from the upstream lip.
    float retreat = 1.-smoothstep(.06,.37,max(birth.a,birth.r));
    float raft = connected*retreat;
    float halfLife = mix(uFoamResidueHalfLife,uFoamResidueHalfLife*(4.70/2.65),raft);
    float residue = clamp(mixed*areaRatio*exp2(-uDt/halfLife),0.,1.);

    float release = smoothstep(.025,.42,old.r-birth.a);
    float deposit = .5*(old.r+birth.r)*(1.-exp(-mix(.33,.81,release)*uDt));
    // Retain part of the actual loss of fresh cap when it drains into a
    // connected sheet. Mature films have progressively less room for air.
    float drained = max(old.r-birth.r,0.);
    deposit += (1.-deposit)*drained*mix(.05,.25,raft);
    residue += (1.-residue)*deposit;
    // Limit additional trapped air against the simultaneously simulated
    // ordinary film. This keeps repeated fronts from lifting the entire
    // wet footprint; a receding dense raft can keep its larger reserve.
    float reserve = mix(.012,.20,raft)*smoothstep(.018,.23,birth.g);
    residue = min(residue,birth.g+reserve);
    gl_FragColor = vec4(birth.r,residue,birth.ba);
}
