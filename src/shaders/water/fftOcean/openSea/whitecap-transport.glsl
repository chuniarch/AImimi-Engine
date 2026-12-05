vec3 windStrain(vec2 p) {
    return texture2DLodEXT(d1,p/uPeriods.y,.9).rgb*uScale.y
         + texture2DLodEXT(d2,p/uPeriods.z,2.).rgb*uScale.z;
}

float areaLoss(vec3 strain) {
    return 1. - ((1.+strain.x)*(1.+strain.y) - strain.z*strain.z);
}

vec3 breakingStrain(vec2 p) {
    vec3 wind=windStrain(p);
    vec3 withSwell=wind+.55*texture2DLodEXT(d0,p/uPeriods.x,.75).rgb*uScale.x;
    return areaLoss(wind)>areaLoss(withSwell) ? wind : withSwell;
}

vec2 shorteningDirection(vec3 strain) {
    float angle=.5*atan(2.*strain.z+.000001,strain.x-strain.y)+1.57079633;
    vec2 direction=vec2(cos(angle),sin(angle));
    return dot(direction,vec2(.58,.815))>=0. ? direction : -direction;
}

float windHeight(vec2 p) {
    return texture2DLodEXT(h1,p/uPeriods.y,.75).y*uWindWeights.x
         + texture2DLodEXT(h2,p/uPeriods.z,1.75).y*uWindWeights.y;
}

vec4 historyAt(vec2 coordinate) {
    return texture2DLodEXT(uPrevious, coordinate, 0.);
}

// A conservative face flux in the material plane adds wet-foam slip down
// the short-wave slope and toward neighbouring compressed water. This is a
// closure for entrainment, separate from the FFT's resolved orbital motion.
// Swapping the two cells reverses this particular flux exactly.
float outwardFlux(float heightHere, float heightThere, vec4 here, vec4 there, float spacing) {
    float slope = .50*(heightHere-heightThere)/spacing
                + .82*(there.b-here.b)/spacing;
    float breaking = max(max(here.r, there.r), .52 * max(here.g, there.g));
    float maxSpeed = .54 * smoothstep(.035,.42,breaking);
    float speed = maxSpeed * slope / sqrt(.08 + slope*slope);
    float fraction = clamp(speed*uDt/spacing, -.24, .24);
    return fraction * (fraction > 0. ? here.g : there.g);
}

