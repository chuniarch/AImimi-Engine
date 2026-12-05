#extension GL_EXT_shader_texture_lod : require
precision highp float;
precision highp sampler2D;

varying vec2 uv;
uniform sampler2D d0, d1, d2, h1, h2, uPrevious;
uniform vec3 uDomain, uScale, uPeriods;
uniform vec2 uWindWeights;
uniform float uDt, uValid, uTexel, uRiseOverrideMeters, uBreakingCompression, uFoamResidueHalfLife;
#ifdef TRACKED_FRONT
uniform sampler2D uBirthHistory, uTrackedMask;
#endif

// INCLUDE whitecap-transport.glsl

float convexity(vec2 p,vec2 normal) {
    return windHeight(p)-.5*(windHeight(p+normal)+windHeight(p-normal));
}


// The youngest lip is the interface with water that still has room for air.
float spentCore(vec2 n, vec4 old) {
    vec4 a = historyAt(uv+n*1.05/uDomain.z);
    vec4 b = historyAt(uv-n*1.05/uDomain.z);
    float inner = min(old.r,min(a.r,b.r));
    vec2 tangent = vec2(-n.y,n.x);
    float leftWing = historyAt(uv-1.20*tangent/uDomain.z).r;
    float rightWing = historyAt(uv+1.20*tangent/uDomain.z).r;
    // A small isolated cap retains its pocket of air, while the interior of a
    // wide unbroken mass has little exposed water from which to replenish.
    float wings = smoothstep(.10,.47,min(leftWing,rightWing));
    float embedded = .42*old.g + .58*inner;
    return (.20+.80*wings)*smoothstep(.18,.57,embedded)*smoothstep(.14,.49,inner);
}

#ifndef TRACKED_FRONT
float advanceFront(vec2 p, vec2 normal, float loss, vec4 old, vec2 surfaceGradient, vec2 gradient, float spent) {
    if (loss < .08) return 0.;
    vec2 along = vec2(-normal.y,normal.x);
    float bend = convexity(p,.9*normal);
    float tightening = (loss-old.b)/uDt;
    float left = areaLoss(breakingStrain(p-1.30*along));
    float right = areaLoss(breakingStrain(p+1.30*along));
    float support = .40*loss+.30*(left+right);
    float seed = smoothstep(.35,.58,loss-(uBreakingCompression-.255))*smoothstep(.20,.38,support)
               *smoothstep(.04,.14,bend-(uRiseOverrideMeters-.052))*smoothstep(.18,.95,tightening);

    // The moving compression contour satisfies dL/dt+v.grad(L)=0 locally.
    // A small regularizer softens turning points where the direction vanishes.
    vec2 velocity = -tightening * gradient / (.055+dot(gradient,gradient));
    velocity *= min(1.,3.5/max(.001,length(velocity)));
    // When the lip is oblique, the short-wave face feeds one end before the
    // other. Look back along the local travel direction and a narrow fan.
    vec2 previousLip = uv - velocity*uDt/uDomain.z;
    float current = historyAt(previousLip).a;
    float lateral = (.55 + .90*clamp(abs(dot(surfaceGradient,along)),0.,1.))*uDt/uDomain.z;
    float previousLeft = historyAt(previousLip-along*lateral).a;
    float previousRight = historyAt(previousLip+along*lateral).a;
    float traced = max(current,max(previousLeft,previousRight));
    vec2 crestStep = normal*(2.65*uDt/uDomain.z);
    vec2 sideStep = along*(1.25*uDt/uDomain.z);
    float reachable = max(max(historyAt(uv-crestStep).a, historyAt(uv+crestStep).a),
                        max(historyAt(uv-crestStep-sideStep).a,historyAt(uv-crestStep+sideStep).a));
    // A weakly measured travel direction leaves a fan of viable upstream
    // parcels. They can carry the breaker, but lose strength if the actual
    // moving compression contour fails to support them over time.
    float continued = max(traced,reachable*exp(-.78*uDt));
    float viable = smoothstep(.09,.30,loss)*smoothstep(-.04,.035,bend);
    float rate = mix(-4.6,.85,viable)-1.25*smoothstep(.1,1.,-tightening);
    float lipProfile = loss - min(historyAt(uv+.8*normal/uDomain.z).b,
                                  historyAt(uv-.8*normal/uDomain.z).b);
    float repeatedClosing = smoothstep(.22,.95,tightening) * smoothstep(.035,.21,lipProfile);
    // Cross seas feed the front in short oblique sections. If strain across
    // the two wings is almost identical, old foam cannot refill a whole band.
    float peel = smoothstep(.050,.27,abs(left-right)+.55*abs(loss-.5*(left+right)));
    float exhaustion = spent*(1.-.64*repeatedClosing*peel);
    exhaustion += (1.-exhaustion)*.96*sqrt(spent)*(1.-peel)*smoothstep(.30,.67,old.r);

    float feed = 1.-(1.-.12)*exhaustion;
    return max(seed*feed,min(1.,continued*exp((rate-7.1*exhaustion)*uDt)));
}

#else
// Emit across the part of the breaking band that reaches open water. Follow
// the short-wave downhill direction on each flank of the moving ridge.
float crestSupply(vec2 coordinate) {
    return texture2DLodEXT(uBirthHistory,coordinate,0.).a;
}

float enteringWater(vec2 normal, vec2 gradient, float loss, float oldLoss) {
    const float reach = 1.35;
    vec2 offset = normal * reach / uDomain.z;
    float left = crestSupply(uv - offset);
    float right = crestSupply(uv + offset);
    float downhill = smoothstep(-.075,.075,dot(normal,gradient));
    float current = crestSupply(uv);
    float edge = current - mix(right,left,downhill);
    float exposed = smoothstep(.035,.49,edge);

    // Tangential variation widens an end where two folds meet. Part of a
    // crossing may become a sheet while the same crest upstream stays thin.
    vec2 along = vec2(-offset.y,offset.x);
    float endDifference = abs(crestSupply(uv+along)-crestSupply(uv-along));
    float renewed = smoothstep(.16,.85,(loss-oldLoss)/uDt);
    float crossing = smoothstep(.19,.58,endDifference)*renewed;
    // A narrow fold already has its own outline. Do not shave it a second time.
    float acrossFill = min(left,right);
    float alongFill = min(crestSupply(uv+along),crestSupply(uv-along));
    float narrow = 1.-smoothstep(.085,.37,min(acrossFill,alongFill));
    return max(narrow,max(exposed, crossing*.86));
}

// A short fold can still break in the gap between two major breakers.
// Both sides across the crest must be clearer than its centre. A broad
// sheet's outside rim has a filled side and cannot pass this test.
float shortFold(vec2 normal) {
    vec2 a=normal*(.94/uDomain.z);
    vec2 t=vec2(-a.y,a.x);
    float here=crestSupply(uv);
    float transverse=max(crestSupply(uv-a),crestSupply(uv+a));
    float alongA=crestSupply(uv-.78*t), alongB=crestSupply(uv+.78*t);
    float lengthwise=max(alongA,alongB);
    float narrow=smoothstep(.035,.24,here-transverse);
    float shortEnd=smoothstep(.05,.31,here-min(alongA,alongB));
    float supported=smoothstep(.08,.28,lengthwise);
    return narrow*supported*(.40+.60*shortEnd);
}

#endif

void main() {
    vec2 p = uDomain.xy+uv*uDomain.z;
    vec3 strain = breakingStrain(p);
    float loss = areaLoss(strain);
    if (uValid < .5 || uDt <= 0.) {
        gl_FragColor = vec4(0.,0.,loss,0.);
        return;
    }
    vec2 normal = shorteningDirection(strain);
    vec2 tangent = vec2(-normal.y,normal.x);
    vec2 ix = vec2(uTexel,0.), iz = ix.yx;
    float spacing = uDomain.z*uTexel;
    vec2 ex = vec2(spacing,0.), ez = ex.yx;
    vec4 old = historyAt(uv);
    vec4 left = historyAt(uv-ix), right = historyAt(uv+ix);
    vec4 back = historyAt(uv-iz), next = historyAt(uv+iz);
    float heightHere = windHeight(p);
    float heightLeft = windHeight(p-ex), heightRight = windHeight(p+ex);
    float heightBack = windHeight(p-ez), heightNext = windHeight(p+ez);
    vec2 surfaceGradient = vec2(heightRight-heightLeft,heightNext-heightBack)/(2.*spacing);
    vec2 lossGradient = vec2(right.b-left.b,next.b-back.b)/(2.*spacing);
    float spent = spentCore(normal,old);
#ifdef TRACKED_FRONT
    vec3 gates = texture2DLodEXT(uTrackedMask,uv,0.).rgb;
    float supply = crestSupply(uv);
    float primary = supply * gates.g * enteringWater(normal,surfaceGradient,loss,old.b);
    float shortLip = gates.r * gates.b * supply * shortFold(normal);
    float source = max(primary, shortLip);
#else
    float source = advanceFront(p,normal,loss,old,surfaceGradient,lossGradient,spent);
#endif
    float clearingHalf = mix(.61,.23,spent*smoothstep(.04,.42,old.r-source));
    float fresh = mix(old.r,source,1.-exp2(-uDt/(source>old.r?.11:clearingHalf)));

    // Release from a crest injects wet residue into the back of the breaker.
    // A front that is still replenishing already dense foam deposits less.
    float release = smoothstep(.025,.42,old.r-source);
    float deposit = .5*(old.r+fresh)*(1.-exp(-mix(.33,.81,release)*uDt));
    deposit += .20*(1.-deposit)*spent*max(old.r-fresh,0.);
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
    float residue = clamp(mixed*areaRatio*exp2(-uDt/uFoamResidueHalfLife),0.,1.);
    residue += (1.-residue)*deposit;
    gl_FragColor = vec4(fresh,residue,loss,source);
}
