precision highp float;
precision highp sampler2D;
varying vec2 uv;
uniform sampler2D uField;
uniform samplerCube uCloud;
uniform float uDomain, uWaterIOR;
uniform vec3 uSun;

// The two larger FFT displacement layers, interpolated in physical metres.
// Correct the horizontal sampling address twice when querying a world position.
float heightAt(vec2 world,vec2 q,vec3 localD){
  vec2 p=q+(world-(q+localD.xz));
  p=world-texture2D(uField,p/uDomain).xz;
  p=world-texture2D(uField,p/uDomain).xz;
  return texture2D(uField,p/uDomain).y;
}
float emergence(vec3 start,vec3 ray,vec2 q,vec3 d,float depth){
  float lo=0.,hi=depth/ray.y+5.;
  float flo=-depth,fhi=start.y+hi*ray.y-heightAt(start.xz+hi*ray.xz,q,d);
  if(fhi<=0.)return hi;
  for(int i=0;i<6;i++){
    float r=.5*(lo+hi);
    float f=start.y+r*ray.y-heightAt(start.xz+r*ray.xz,q,d);
    if(f>0.){hi=r;fhi=f;}else{lo=r;flo=f;}
  }
  return mix(lo,hi,clamp(-flo/max(fhi-flo,.00001),0.,1.));
}
float extraTransmission(vec2 q,vec3 d,vec3 air,float depth){
  vec3 ray=-refract(-normalize(air),vec3(0,1,0),1./uWaterIOR);
  if (ray.y <= .0001) return 0.;
  vec3 start=vec3(q.x+d.x,d.y-depth,q.y+d.z);
  float travelled=emergence(start,ray,q,d,depth);
  float flatPath=depth/ray.y;
  // Compare green-light transmission through this wave and through the local flat reference.
  return exp(-.10*travelled)-exp(-.10*flatPath);
}
vec2 skySector(vec2 q,vec3 d,vec3 dir,float depth){
  float weight=normalize(dir).y*dot(textureCube(uCloud,normalize(dir)).rgb,vec3(.2126,.7152,.0722));
  return vec2(weight*extraTransmission(q,d,dir,depth),weight);
}
void main(){
  vec2 q=uv*uDomain;
  vec3 d=texture2D(uField,uv).xyz;
  float nearSun=extraTransmission(q,d,uSun,.95),deepSun=extraTransmission(q,d,uSun,2.9);
  float solar=uSun.y>0.0?max(.45*nearSun+.55*deepSun,0.):0.;
  // Four parts of the sky illuminate a low area from different directions.
  vec2 sky=skySector(q,d,vec3(.91,.45,.35),1.6)
    +skySector(q,d,vec3(-.69,.50,.72),2.4)
    +skySector(q,d,vec3(-.82,.41,-.47),1.6)
    +skySector(q,d,vec3(.53,.52,-.79),2.4);
  gl_FragColor=vec4(solar,max(sky.x/max(sky.y,.0001),0.),0.,1.);
}
