uniform vec3 uFoamDomain;
uniform sampler2D uBreakers, uPores;

float whitecapHash(vec2 i) {
  vec3 a = fract(vec3(i.xyx) * vec3(0.1031, 0.11369, 0.13787));
  a += dot(a, a.yzx + 31.32);
  return fract((a.x + a.y) * a.z);
}
float whitecapNoise(vec2 p) {
  vec2 i = floor(p),
    f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(whitecapHash(i), whitecapHash(i + vec2(1.0, 0.0)), f.x),
    mix(whitecapHash(i + vec2(0.0, 1.0)), whitecapHash(i + vec2(1.0)), f.x),
    f.y
  );
}

// Intersect two warped, differently stretched fields. Their contours form
// short branches and corners without a repeated outline or a lattice of cells.
float whitecapFray(vec2 p, vec2 along, vec2 phase, float warp, float wool) {
  vec2 across = vec2(-along.y, along.x);
  vec2 uv = vec2(1.85 * dot(p, along), 4.3 * dot(p, across)) + phase;
  vec2 bend = vec2(wool - 0.5, warp - 0.5);
  float strand = whitecapNoise(uv + 1.82 * bend);
  float folds = whitecapNoise(
    mat2(
       0.87,  0.5 ,
      -0.5 ,  0.87
    ) *
      uv *
      1.83 +
      5.3 -
      1.2 * bend
  );
  float shoulder = min(strand + 0.18 * (folds - 0.5), 0.29 + 0.6 * folds + 0.25 * strand);
  return smoothstep(0.34, 0.64, shoulder);
}

uniform float uWetFoamLightGain;

// Isolate the receding meniscus. An active lip or a thick tuft uses its
// original fine-scale surface material. Two samples across a shoulder ask
// whether this neighbourhood actually meets both clear and foaming water.
vec2 tornEdgeAmounts(vec2 q, vec2 uv, vec2 dx, vec2 dy, vec4 h, float margin) {
    float wet = (1.-smoothstep(.03,.36,h.a)) * smoothstep(.08,.35,h.g);
    float rim = smoothstep(.035,.19,h.r) * (1.-smoothstep(.38,.63,h.r));
    if (wet < .001 || h.r > .68) return vec2(0.);
    vec3 strain = texture2DLodEXT(uDispDerivativeMap1,q/uLayerSize1,1.).rgb
                      *uLayerChoppiness1.x*uLayerContribute1
                 +texture2DLodEXT(uDispDerivativeMap2,q/uLayerSize2,2.15).rgb
                      *uLayerChoppiness2.x*uLayerContribute2;
    vec2 axis = vec2(strain.x-strain.y,2.*strain.z);
    float t = .5*atan(axis.y,axis.x+.000001);
    vec2 tangent = vec2(cos(t),sin(t)), across=vec2(-tangent.y,tangent.x);
    vec2 delta = across*.66/uFoamDomain.z;
    vec2 p = texture2DGradEXT(uBreakers,uv+delta,dx/uFoamDomain.z,dy/uFoamDomain.z).rg*margin;
    vec2 m = texture2DGradEXT(uBreakers,uv-delta,dx/uFoamDomain.z,dy/uFoamDomain.z).rg*margin;
    float gap = abs( (.76*p.r+.24*p.g)-(.76*m.r+.24*m.g) );
    float border = smoothstep(.065,.27,gap);
    // Pin a few bays to the water. A short symmetric filter along the local
    // crest lengthens their tips while keeping irregular two-dimensional edges.
    vec2 pocketQ = q*.91 + vec2(6.94,-19.5);
    vec2 offset = tangent*.41*smoothstep(.035,.26,length(axis));
    float island = .52*whitecapNoise(pocketQ)
                 + .24*(whitecapNoise(pocketQ+offset)+whitecapNoise(pocketQ-offset));
    float delay = whitecapNoise(.45*q+vec2(-3.5,4.8));
    float opening = smoothstep(.46,.73,island+.32*(delay-.5));
    float peel = wet*rim*border*opening;
    float late = wet * (1.-smoothstep(.24,.56,h.r))
               * smoothstep(.045,.21,abs(p.g-m.g)) * opening;
    return vec2(peel,late);
}

// A jittered cell contains at most one clump of entrained bubbles. Keeping the
// disc inside its cell makes neighbouring cells agree even when a crest turns.
// x = filtered coverage, y = directional relief inside that disc.
vec2 whitecapGrain(vec2 xy, vec2 pixelX, vec2 pixelY, vec2 light, float occupancy) {
    vec2 cell = floor(xy);
    float choose = whitecapHash(cell + vec2(41., -17.));
    float radius = mix(.112, .29, whitecapHash(cell + vec2(-9., 62.)));
    vec2 jitter = vec2(whitecapHash(cell + vec2(37., 14.)),
                       whitecapHash(cell + vec2(-26., 8.)));
    float guard = 1.14*radius;
    vec2 offset = fract(xy) - (guard + (1. - 2. * guard) * jitter);
    float distanceToCentre = length(offset);
    vec2 radial = offset / max(distanceToCentre, .001);
    float angle = atan(radial.y, radial.x+.00001);
    float lobe = .065*cos(3.*angle+17.*jitter.x) + .045*sin(5.*angle+21.*jitter.y);
    float filterWidth = max(.085*radius, .5 * (abs(dot(radial, pixelX)) + abs(dot(radial, pixelY))));
    float extent = max(length(pixelX), length(pixelY));
    float resolved = 1. - smoothstep(.55 * radius, 2.3 * radius, extent);
    float disc = 1. - smoothstep(-filterWidth, filterWidth, distanceToCentre - radius*(1.+lobe));
    float lit = dot(offset / radius, light) + .32*(.55-distanceToCentre/radius);
    return vec2(disc * resolved * step(choose, occupancy), clamp(lit, -1., 1.));
}

// Express the actual eye and light in the same rotated water-surface frame
// as the grain stamp. On a sloping shoulder the sun can graze one face even
// when it illuminates a floating clump on the adjacent wave.
vec3 bubbleReliefLocal(vec3 direction, vec3 normal, mat2 texAxes) {
    vec3 tx=normalize(vec3(max(normal.y,.018),-normal.x,0.));
    vec3 tz=normalize(cross(tx,normal));
    vec2 planar=texAxes*vec2(dot(direction,tx),dot(direction,tz));
    return normalize(vec3(planar.x,dot(normal,direction),planar.y));
}

// Preserve the existing grain coverage exactly, including its subpixel LOD.
// The second channel is the signed lighting correction of a wet bubble raft.
vec2 bubbleReliefGrain(vec2 xy, vec2 pixelX, vec2 pixelY, vec3 lightLocal,
                       vec3 viewLocal, float occupancy) {
    vec2 stamp=whitecapGrain(xy,pixelX,pixelY,lightLocal.xz,occupancy);
    if (stamp.x <= .0001) return vec2(stamp.x,0.);
    vec2 cell=floor(xy);
    float radius=mix(.112,.29,whitecapHash(cell+vec2(-9.,62.)));
    vec2 jitter=vec2(whitecapHash(cell+vec2(37.,14.)),
                     whitecapHash(cell+vec2(-26.,8.)));
    float guard=1.14*radius;
    vec2 p=fract(xy)-(guard+(1.-2.*guard)*jitter);
    float angle=atan(p.y,p.x+.00001);
    float lobe=.065*cos(3.*angle+17.*jitter.x)+.045*sin(5.*angle+21.*jitter.y);
    vec2 radial=p/(radius*(1.+lobe));
    float radial2=min(.994,dot(radial,radial));
    float wet=.15+.80*whitecapHash(cell+vec2(-31.,29.));
    float capHeight=mix(.68,.34,wet);
    vec3 normal=normalize(vec3(radial.x*capHeight,sqrt(1.-radial2),radial.y*capHeight));
    float up=max(lightLocal.y,0.);
    float sunReach=smoothstep(-.12,.28,lightLocal.y);
    float curve=sunReach*(max(dot(normal,lightLocal),0.)-up);
    vec3 hv=lightLocal+viewLocal;
    vec3 halfVec=hv*inversesqrt(max(dot(hv,hv),.001));
    float gloss=sunReach*pow(max(dot(normal,halfVec),0.),mix(8.,22.,wet));
    // Clip the contact darkening to resolved banks. Wet clumps transmit more of
    // the water along the sunward/downward meniscus; the crown stays aerated.
    float awayFromSun=-dot(radial,lightLocal.xz)/max(length(lightLocal.xz),.18);
    float contact=smoothstep(.29,.96,radial2)*(.58+.42*wet)
                 *(.37+.44*smoothstep(-.42,.83,awayFromSun)+.19*(1.-max(dot(normal,viewLocal),0.)));
    float integrated=mix(.28,1.,1.-smoothstep(.46,1.80,max(length(pixelX),length(pixelY))/radius));
    float response=integrated*(.93*curve+(.18+.37*wet)*gloss-1.02*contact)
                  -.10*wet;
    return vec2(stamp.x,clamp(response,-.88,.70));
}

vec3 bubbleReliefColor(vec3 neutralGrain,vec3 water,float correction) {
    vec3 wetBase=mix(.45*neutralGrain,min(water,neutralGrain),.82);
    return mix(neutralGrain,wetBase,max(-correction,0.))
         + max(correction,0.)*vec3(.36,.38,.37);
}

// Local replacement radiance for entrained air just under the surface.
// Both versions use the same fresh/residual coverage and the same clean water.
vec3 aeratedWater(vec3 water, vec3 body, vec3 incident, vec3 normal, vec3 eye,
                  vec3 light, float depth, float density) {
    float nv = clamp(dot(normal,eye),0.,1.);
    float nl = clamp(dot(normal,light),0.,1.);
    const float eta = 1./1.333;
    vec2 cosBelow = sqrt(1.-eta*eta*(1.-vec2(nv*nv,nl*nl)));
    float path = depth * (1./cosBelow.x + 1./cosBelow.y);
    vec3 transmission = exp(-vec3(1.54,.71,.40)*path);
    float airScatter = 1.-exp(-density);
    float throughInterface = .977*(1.-pow(1.-nv,5.));
    return max(vec3(0.), water + throughInterface*airScatter*transmission*(incident-body));
}

// The surface raft is strongest at a replenished, laterally exposed lip.
// After the front passes, a wet aerated face can still have abundant air,
// while more of it is viewed through water above the bubble cloud.
vec3 freshCapLight(vec3 water, vec3 body, vec3 foam, vec3 incident, vec3 normal,
                   vec3 eye, vec3 light, vec4 history, float fibre, vec2 uv) {
    float ds = 1.05/uFoamDomain.z;
    float x1=texture2DLodEXT(uBreakers,uv+vec2(ds,0.),.8).r;
    float x0=texture2DLodEXT(uBreakers,uv-vec2(ds,0.),.8).r;
    float z1=texture2DLodEXT(uBreakers,uv+vec2(0.,ds),.8).r;
    float z0=texture2DLodEXT(uBreakers,uv-vec2(0.,ds),.8).r;
    float contrast = max(max(x1,x0),max(z1,z0))-min(min(x1,x0),min(z1,z0));
    float feeds = smoothstep(.06,.7,history.a);
    float freeEdge = smoothstep(.12,.60,contrast);
    float dry = clamp(.06 + .75*feeds*freeEdge + .42*smoothstep(.41,.70,fibre)
                      + .16*feeds,0.,1.);
    float submerged = 1.-dry;
    float depth=mix(.045,.42,submerged)*mix(1.,1.32,history.g);
    float density=.28+1.45*history.r+.55*fibre;
    vec3 bubbles = aeratedWater(water,body,incident,normal,eye,light,depth,density);
    return mix(foam,bubbles,submerged);
}

// The remaining surface film collects into streaks and wider junctions as
// it drains. Warp both coordinates with the displaced surface and keep the
// pattern on water parcels. This field can only thin foam deposited by a wave.
float retainedFilm(vec2 p, vec2 shift, vec2 historyUV, vec4 history, float footprint) {
    vec2 bend = vec2(whitecapNoise(.30*p+vec2(9.,-6.)),
                     whitecapNoise(.34*p+vec2(-3.,7.))) - .5;
    vec2 parcel = p + .58*shift + 1.8*bend;
    vec2 a = mat2(.89,-.45,.45,.89)*parcel;
    vec2 b = mat2(.59,.81,-.81,.59)*parcel;
    float fold = whitecapNoise(a*vec2(.16,.53)+vec2(-5.,19.));
    float crossing = whitecapNoise(b*vec2(.26,.43)+vec2(18.,-3.));
    float spread = smoothstep(.39,.76,crossing);
    // The same winding line broadens only where a fresh deposit can feed
    // it. Gaps open along its length as the residual film recedes.
    float wet = smoothstep(.12,.64,history.r);
    float width = .025 + .096*spread*(.35+.65*wet);
    float aa = clamp(.055+.17*footprint,.055,.16);
    // A fresh sheet keeps one connected side of a fold. On its wet edge
    // only a short extension survives; both banks never fragment equally.
    float sheetSide = smoothstep(.51-width-aa,.51-width+aa,fold+.30*(crossing-.48));
    float rim = 1.-smoothstep(.029,.029+aa,abs(fold-.43));
    float sweptEnd = smoothstep(.36,.66,crossing);
    vec2 d = vec2(1.1/uFoamDomain.z,0.);
    vec2 weight = vec2(.74,.34);
    float xp = dot(texture2DLodEXT(uBreakers,historyUV+d,.8).rg,weight);
    float xm = dot(texture2DLodEXT(uBreakers,historyUV-d,.8).rg,weight);
    float zp = dot(texture2DLodEXT(uBreakers,historyUV+d.yx,.8).rg,weight);
    float zm = dot(texture2DLodEXT(uBreakers,historyUV-d.yx,.8).rg,weight);
    float surround = .5*(min(xp,xm)+min(zp,zm));
    float broad = smoothstep(.055,.24,surround);
    // On thin remnants the original film already describes an exposed edge.
    // Preserve these narrow marks, with full contrast at their centre.
    float strands = max(sheetSide,rim*sweptEnd);
    return mix(.94+.06*strands,strands,broad);
}

// A narrow, opening hollow between adjacent short wind crests can carry a
// water lane through a wide cap. Detect it from the curvature tensor of
// the short-wave height (four filtered gradient samples), so a bowl-shaped
// depression can't stamp circular holes throughout the foam.
float capDrainage(vec2 q, vec4 h, float pixelWidth) {
    float strength = smoothstep(.31,.63,h.r)*(1.-smoothstep(.30,.90,h.a));
    if (strength < .001 || pixelWidth > .9) return 0.;
    const float radius=.46;
    float lod=clamp(log2(max(1.,pixelWidth*uLayerResolution.z/uLayerSize2)),1.55,4.5);
    vec2 uv=q/uLayerSize2, delta=vec2(radius/uLayerSize2,0.);
    vec2 gx=(texture2DLodEXT(uGradientMap2,uv+delta,lod).rg
            -texture2DLodEXT(uGradientMap2,uv-delta,lod).rg)*(uLayerContribute2/(2.*radius));
    vec2 gz=(texture2DLodEXT(uGradientMap2,uv+delta.yx,lod).rg
            -texture2DLodEXT(uGradientMap2,uv-delta.yx,lod).rg)*(uLayerContribute2/(2.*radius));
    float crossTerm=.5*(gx.y+gz.x);
    float trace=gx.x+gz.y;
    float separation=length(vec2(gx.x-gz.y,2.*crossTerm));
    float positive=.5*(trace+separation);
    float other=.5*(trace-separation);
    float anisotropy=1.-smoothstep(.38,.83, max(0.,other)/max(.04,positive));
    float axisAngle=.5*atan(2.*crossTerm,gx.x-gz.y+.000001);
    vec2 n=vec2(cos(axisAngle),sin(axisAngle));
    vec2 slope=texture2DLodEXT(uGradientMap2,uv,lod).rg*uLayerContribute2;
    // Restrict the lane to the interior of the concave wind-wave section;
    // the opposite upslope and its crest keep their aerated core.
    float turning=positive*.54-abs(dot(n,slope));
    vec3 jac=texture2DLodEXT(uDispDerivativeMap2,uv,lod).rgb*uLayerContribute2*uLayerChoppiness2.x;
    float stretching=dot(n*n,jac.xy)+2.*n.x*n.y*jac.z;
    float hollow=smoothstep(.045,.26,positive)*smoothstep(-.045,.105,turning);
    float opening=smoothstep(-.065,.15,stretching);
    // A hollow at the middle of a closed white raft can stay wet without
    // opening all the way. Let the darker reach develop towards actual thinner
    // water along either end. The fresh and remnant concentrations come from
    // the live map, so the mouth can change sides as the breaker peels.
    vec2 tangent=vec2(-n.y,n.x);
    vec2 historyUV=(q-uFoamDomain.xy)/uFoamDomain.z;
    vec2 stepUV=1.55*tangent/uFoamDomain.z;
    vec2 left=texture2DLodEXT(uBreakers,historyUV-stepUV,.75).rg;
    vec2 right=texture2DLodEXT(uBreakers,historyUV+stepUV,.75).rg;
    vec2 weight=vec2(.82,.18);
    float decline=dot(h.rg,weight)-min(dot(left,weight),dot(right,weight));
    float mouth=smoothstep(.035,.34,decline);
    return strength*anisotropy*hollow*opening*(.48+.52*mouth)
           *(1.-smoothstep(.24,.9,pixelWidth));
}

// Each water material supplies the sun and sky visible from this wave shoulder.
vec3 shadeWhitecaps(vec3 water, vec2 q, vec3 world, vec3 broadNormal, vec3 body,
                    int foamView, float sunVisibility, float skyVisibility) {
    if (foamView == 1) return water;
    vec2 uv = (q - uFoamDomain.xy) / uFoamDomain.z;
    vec2 edge = min(uv, 1. - uv);
    float margin = smoothstep(.004, .11, min(edge.x, edge.y));
    vec4 history = texture2D(uBreakers, uv) * margin;
    if (foamView == 7) return vec3(history.a);
    if (foamView == 6) return vec3(history.rg, 0.);

    vec2 dx = dFdx(q), dy = dFdy(q);
    vec2 clothX = mix(dx,dFdx(world.xz),.35), clothY = mix(dy,dFdy(world.xz),.35);
    if (max(history.r, history.g) < .0001)
        return (foamView == 2 || foamView == 8) ? vec3(0.) : water;
    float footprint = max(length(dx), length(dy));
    float close = 1. - smoothstep(.08, .40, footprint);
    vec3 light = normalize(uLightDir);
    float tuft = whitecapNoise(1.17*q + vec2(5.9, -11.3));
    float fold = whitecapNoise(2.28*q + vec2(-7.6, 3.7));
    vec2 shift = texture2DGradEXT(uDisplacementMap2, q / uLayerSize2,
                                  dx/uLayerSize2, dy/uLayerSize2).xz * uLayerContribute2;
    // Share some of the horizontal deformation with the water. At a highly
    // compressed crest this avoids pulling all the foam into parallel hairs.
    vec2 fibreQ = mix(q,world.xz,.35) + .22*shift + .12*vec2(tuft-.5, fold-.5);
    mat2 poreAxes = mat2(.86,-.51,.51,.86) / 1.4;
    float pores = sqrt(texture2DGradEXT(uPores, poreAxes*fibreQ, poreAxes*clothX, poreAxes*clothY).r);
    float ridges = whitecapFray(fibreQ, vec2(-.927,.375), vec2(12.,-7.), tuft, fold);
    float wisps = whitecapFray(2.35*fibreQ, vec2(-.72,.694), vec2(-3.,17.), fold, tuft);
    ridges = mix(.49, ridges, close);
    wisps = mix(.49, wisps, 1.-smoothstep(.04,.18,footprint));
    // Air trapped in a moving foam lip resolves into bundles of short fibres.
    // Draw them in two sheared surface directions, with the finest sampling
    // integrating through the texture's existing mip chain in the distance.
    mat2 threadAxes = mat2(-.76,-1.43,.65,-1.67);
    vec2 warp = .029*vec2(wisps-.5,ridges-.5);
    float thread = texture2DGradEXT(uPores,threadAxes*fibreQ+warp,threadAxes*clothX,threadAxes*clothY).r;
    float wool = smoothstep(.021,.38,thread);
    float fibre = .31*ridges + .24*wisps + .23*pores + .22*wool;


    // Streaks and wet strands are elongated, while deposited grains retain
    // round outlines in the surface plane. Breaker history localises both.
    float erosion = mix(.37, .05, fibre);
    float film = clamp(1.55*(history.r-erosion), 0.,1.);
    float dense = smoothstep(.32, .82, history.r);
    float fresh = film * (.22 + .72*fibre);
    fresh += (1.-fresh) * .27*dense*history.r;
    float residue = .50*history.g*smoothstep(.09,.32,history.g)
                  * (.055 + .88*smoothstep(.33,.69,fibre));


    float wetEdge = smoothstep(.19,.42,history.r)*(1.-smoothstep(.56,.82,history.r));
    float crowd = .62*whitecapNoise(.84*fibreQ+vec2(-3.5,11.2)) + .38*fold;
    float cluster = wetEdge * smoothstep(.56,.73,crowd) * (.34+.66*smoothstep(.23,.63,fibre));
    // Coherent wet gaps separate detached grains on the thinning margin;
    // the connected core still has its own colour and small-scale relief.
    fresh *= 1. - .36*cluster*(1.-dense);
    residue *= 1. - .48*cluster;
    // Receding fragments lose their wet outer skirt first. The connected
    // interior, bubble rafts and near-camera grains retain their own scale.
    vec2 opening = tornEdgeAmounts(q,uv,dx,dy,history,margin);
    fresh *= 1. - .68*opening.x;
    residue *= 1. - .85*max(opening.x,opening.y);
    float waterLane=capDrainage(q,history,footprint);
    // Existing denser rafts survive over the wet lane as small bridges. Thin
    // fibres soften its banks while the uncovered water recovers its glint.
    float bridges=smoothstep(.30,.70,fibre+.16*(wool-.5));
    fresh *= 1.-(.92-.55*bridges)*waterLane;
    residue *= 1.-(.72-.46*bridges)*waterLane;
    float retained = retainedFilm(fibreQ,shift,uv,history,footprint);
    // The coarse film supplies continuous coverage inside one deposit.
    // Pores and fibres still vary its lighting and its thinning margin.
    vec2 nearby = texture2DLodEXT(uBreakers,uv,1.6).rg*margin;
    vec2 amount = .58*history.rg+.42*nearby;
    float connectedFilm = smoothstep(.17,.57,amount.r+.27*amount.g);
    // A surfacing patch has a continuous interior. Let neighbouring
    // wet parcels bridge a narrow interruption in a strong fold.
    vec2 across = vec2(.72/uFoamDomain.z,0.);
    float xr = min(texture2DLodEXT(uBreakers,uv+across,.95).r,texture2DLodEXT(uBreakers,uv-across,.95).r);
    float zr = min(texture2DLodEXT(uBreakers,uv+across.yx,.95).r,texture2DLodEXT(uBreakers,uv-across.yx,.95).r);
    float bridge = smoothstep(.16,.53,max(xr,zr))*smoothstep(.09,.27,amount.r);
    float fed = smoothstep(.24,.67,amount.r+.10*amount.g);
    retained = max(retained,(.33+.59*bridge)*fed);
    float freshBody = smoothstep(.12,.66,amount.r)*(.64+.13*fibre);
    float wetBody = .34*amount.g*smoothstep(.10,.43,amount.g);
    fresh = mix(fresh,freshBody,.38+.56*connectedFilm)*retained;
    residue = mix(residue,wetBody,.68)*retained;
    cluster *= smoothstep(.14,.70,retained);
    float visibleResidue = (1.-fresh)*residue;
    float sheet = fresh + visibleResidue;

    float grains = 0., grainRelief = 0.;
    if (cluster > .001 && footprint < .095) {
        mat2 a = mat2(.819,-.574,.574,.819);
        mat2 b = mat2(-.423,-.906,.906,-.423);
        // Diameters in undeformed metres: 0.019–0.049 and 0.009–0.024.
        vec2 grainQ = q + .18*shift + .042*vec2(tuft-.5,fold-.5);
        vec2 drops, specks;
        vec3 eye = normalize(uCameraPos-world);
        drops = bubbleReliefGrain(a*grainQ/.084, a*dx/.084, a*dy/.084,
                    bubbleReliefLocal(light,broadNormal,a), bubbleReliefLocal(eye,broadNormal,a), .40);
        specks = bubbleReliefGrain(b*grainQ/.041+vec2(3.2,-6.9), b*dx/.041, b*dy/.041,
                    bubbleReliefLocal(light,broadNormal,b), bubbleReliefLocal(eye,broadNormal,b), .47);
        float small = (1.-drops.x)*specks.x;
        grains = .79*cluster * (drops.x + small);
        grainRelief = (drops.y*drops.x + specks.y*small) / max(.001,drops.x+small);
    }
    if (foamView == 8) return vec3(grains);
    if (foamView == 2) return vec3(sheet + (1.-sheet)*grains);

    // Air-filled foam masks the clean water's glint. It reflects a much wider
    // patch of the sky; wet/dense fibres modulate that rough lobe and normal.
    vec2 chop = texture2DGradEXT(uGradientMap2,q/uLayerSize2,dx/uLayerSize2,dy/uLayerSize2).rg*uLayerContribute2;
    vec2 ripple = texture2DGradEXT(uGradientMap3,q/uLayerSize3,dx/uLayerSize3,dy/uLayerSize3).rg*uLayerContribute3;
    vec2 relief = close * (.54*chop + .70*ripple + .17*vec2(wisps-ridges, pores-fibre));
    vec3 normal = normalize(broadNormal+vec3(-relief.x,0.,-relief.y));
    float direct = sunVisibility * max(0., dot(normal, light));
    float sky = (.70 + .30*max(normal.y,0.)) * skyVisibility;
    float roughness = mix(.59,.86,clamp(.36*history.g + .75*fibre,0.,1.));
    vec3 view = normalize(uCameraPos-world);
    vec3 reflection = reflect(-view,normal);
    reflection.y = max(.025,reflection.y);
    vec3 roughSky = textureCubeLodEXT(uPrefilteredEnvMap, normalize(reflection), roughness*uMaxReflectionLod).rgb;
    vec3 irradiance = vec3(.35,.425,.47)*sky + min(uLightRadiance,vec3(1.4))*(.27*direct) + .065*roughSky;
    float face = dot(relief,light.xz);
    float waveTone = 1. + .22*face*inversesqrt(.012+face*face);
    vec3 freshColour = irradiance*(.66+.44*fibre+.17*wool)*waveTone;
    vec3 remnantColour = irradiance*vec3(.67,.76,.82)*(.86+.24*fibre);
    vec3 wetIncident = mix(body, irradiance, uWetFoamLightGain);
    freshColour = freshCapLight(water,body,freshColour,wetIncident,normal,view,light,history,fibre,uv);
    remnantColour = mix(water,remnantColour,uWetFoamLightGain);
    vec3 layer = (1.-sheet)*water + fresh*freshColour + visibleResidue*remnantColour;
    vec3 grainColour = (vec3(.58,.65,.68)*sky + .24*min(uLightRadiance,vec3(1.4))*direct
                        + .055*roughSky);
    grainColour = bubbleReliefColor(grainColour,water,grainRelief);
    return mix(layer,grainColour,grains);
}
