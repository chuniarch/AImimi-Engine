uniform highp sampler2D uViewDepth;
uniform mat4 uViewMatrix;
uniform mat4 uProjection;
const float INV_PI = 0.31830988618;
const float TWO_PI = 6.283185307;
const int SAMPLE_COUNT = 6;

float Rand1(inout float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

vec2 Rand2(inout float p) {
  return vec2(Rand1(p), Rand1(p));
}

float InitRand(vec2 uv) {
  vec3 p3 = fract(vec3(uv.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 SampleHemisphereCos(inout float s, out float pdf) {
  vec2 uv = Rand2(s);
  float z = sqrt(1.0 - uv.x);
  float phi = uv.y * TWO_PI;
  float sinTheta = sqrt(uv.x);
  vec3 dir = vec3(sinTheta * cos(phi), sinTheta * sin(phi), z);
  pdf = z * INV_PI;
  return dir;
}

void LocalBasis(vec3 n, out vec3 b1, out vec3 b2) {
  float sign_ = sign(n.z);
  if (n.z == 0.0) {
    sign_ = 1.0;
  }
  float a = -1.0 / (sign_ + n.z);
  float b = n.x * n.y * a;
  b1 = vec3(1.0 + sign_ * n.x * n.x * a, sign_ * b, -sign_ * n.x);
  b2 = vec3(b, sign_ + n.y * n.y * a, -n.y);
}

vec3 directLight(vec2 uv) {
  vec3 n = texture2D(uNormal, uv).xyz;
  vec3 base = texture2D(uBaseColor, uv).rgb;
  float cosine = max(dot(n, normalize(uDirectionToLightView)), 0.0);
  return base * INV_PI * cosine * uRadiance * hardShadowVisibility(texture2D(uPositionView, uv).xyz);
}

bool rayMarch(vec3 positionView, vec3 directionView, out vec2 hitUv) {
  vec3 p = positionView;
  for (int i = 0; i < 100; ++i) {
    vec4 clip = uProjection * vec4(p, 1.0);
    hitUv = clamp(clip.xy / clip.w * 0.5 + 0.5, 0.0, 1.0);
    float depth = texture2D(uViewDepth, hitUv).r;
    if (depth >= 0.01 && -p.z - depth > 0.0001) return true;
    p += 0.1 * directionView;
  }
  return false;
}

void main() {
  vec4 base = texture2D(uBaseColor, vUv);
  if (base.a == 0.0) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  vec3 origin = texture2D(uPositionView, vUv).xyz;
  vec3 normalView = texture2D(uNormal, vUv).xyz;
  // Generate the same world-oriented hemisphere as HW3, including on camera orbit.
  vec3 n = normalize(normalView * mat3(uViewMatrix));
  vec3 t, b;
  LocalBasis(n, t, b);
  float seed = InitRand(gl_FragCoord.xy);
  vec3 indirect = vec3(0.0);
  for (int i = 0; i < SAMPLE_COUNT; ++i) {
    float pdf;
    vec3 sampleDir = SampleHemisphereCos(seed, pdf);
    vec3 dir = normalize(mat3(uViewMatrix) * (mat3(t, b, n) * sampleDir));
    vec2 hitUv;
    if (pdf > 0.0 && rayMarch(origin, dir, hitUv)) {
      indirect += base.rgb * INV_PI * max(dot(normalView, dir), 0.0) / pdf * directLight(hitUv);
    }
  }
  vec3 linear = directLight(vUv) + indirect / float(SAMPLE_COUNT);
  gl_FragColor = vec4(pow(clamp(linear, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}
