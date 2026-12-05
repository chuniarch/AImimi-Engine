#extension GL_EXT_shader_texture_lod : require
precision highp float;
precision highp sampler2D;
varying vec2 uv;
uniform sampler2D uBirthHistory, uPrevious;
uniform vec3 uDomain;
uniform float uDt, uValid;


float proposed(vec2 pos) {
    return texture2DLodEXT(uBirthHistory,pos,0.).a;
}
float passable(float source) {
    return smoothstep(.035,.16,source);
}

// Approximate the active, connected area (weighted square metres) along a
// radial sector. Water between two fronts cuts off the contribution beyond it.
float sector(vec2 axis) {
    vec2 stepUV=axis/uDomain.z;
    float a=proposed(uv+.32*stepUV), b=proposed(uv+.76*stepUV);
    float c=proposed(uv+1.30*stepUV), d=proposed(uv+1.87*stepUV);
    float bridge=passable(a);
    float weighted=.098*a+.285*b*bridge;
    bridge*=passable(b);
    weighted+=.544*c*bridge;
    bridge*=passable(c);
    return weighted+.85*d*bridge;
}

float earlierSupport(vec2 axis, float current) {
    vec2 offset=axis*(.10+2.3*uDt)/uDomain.z;
    // A support signal can pass into the adjacent water only if the current
    // breaking front reaches from here to that water. Wet residues alone
    // cannot connect separate crests.
    float bridge=passable(min(current,proposed(uv+.5*offset)));
    return bridge*texture2DLodEXT(uPrevious,uv+offset,0.).r;
}

void main() {
    vec4 parent=texture2DLodEXT(uBirthHistory,uv,0.);
    if (uValid<.5 || uDt<=0. || parent.a<.015) {
        gl_FragColor=vec4(0.,0.,parent.b,.15*parent.a);
        return;
    }
    vec2 x=vec2(1.,0.), z=x.yx, d=.70710678*(x+z), e=.70710678*(x-z);
    float attached=sector(x)+sector(-x)+sector(z)+sector(-z)+sector(d)+sector(-d)+sector(e)+sector(-e);
    float seed=smoothstep(.42,2.00,attached);
    float prior=texture2DLodEXT(uPrevious,uv,0.).r;
    float inherited=max(max(earlierSupport(x,parent.a),earlierSupport(-x,parent.a)),
                        max(earlierSupport(z,parent.a),earlierSupport(-z,parent.a)));
    float supported=max(seed,max(prior,inherited)*exp2(-uDt/.54)*passable(parent.a));
    // Reserve air for the edge of a large wave which is still folding.
    // The same finite burst cannot refill a broad saturated interior.
    vec4 patch=texture2DLodEXT(uBirthHistory,uv,3.05);
    vec4 neighbourhood=texture2DLodEXT(uBirthHistory,uv,4.05);
    float filled=smoothstep(.10,.32,.55*patch.g+.45*neighbourhood.g)
               *smoothstep(.12,.45,patch.r);
    float lastCompression=texture2DLodEXT(uPrevious,uv,0.).b;
    float closing=smoothstep(.10,.84,(parent.b-lastCompression)/uDt);
    float protrudes=smoothstep(.035,.38,parent.a-patch.a);
    float stillFolding=closing*(.35+.65*protrudes);
    float spent=filled*smoothstep(.21,.62,parent.r)*(1.-.83*stillFolding);
    // An isolated pocket can still break when a large local contraction is
    // actively growing. Keep some of that short event as the lip turns over.
    float violent=smoothstep(.43,.68,parent.b)*smoothstep(.30,1.40,(parent.b-lastCompression)/uDt)
                  *smoothstep(.23,.64,parent.a);
    float pocket=max(violent,texture2DLodEXT(uPrevious,uv,0.).g*exp2(-uDt/.48));
    float actual=parent.a*mix(.25,1.,max(supported,.80*pocket))*(1.-.49*spent);
    gl_FragColor=vec4(supported,pocket,parent.b,actual);
}
