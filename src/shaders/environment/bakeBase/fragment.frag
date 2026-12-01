precision highp float;

uniform highp sampler2D uEnvironment;
uniform float uSourceWidth;
varying highp vec3 vWorldPosition;

const float PI = 3.141592653589793;

vec3 sampleEnvironment(vec2 uv) {
  // 模拟经度的周期线性过滤。NPOT 来源保持 clamp-to-edge。
  float x = uv.x * uSourceWidth - 0.5;
  if (x < 0.0 || x > uSourceWidth - 1.0) {
    float halfTexel = 0.5 / uSourceWidth;
    vec3 last = texture2D(uEnvironment, vec2(1.0 - halfTexel, uv.y)).rgb;
    vec3 first = texture2D(uEnvironment, vec2(halfTexel, uv.y)).rgb;
    float firstWeight = x < 0.0 ? x + 1.0 : x - (uSourceWidth - 1.0);
    return mix(last, first, firstWeight);
  }
  return texture2D(uEnvironment, uv).rgb;
}

void main() {
  vec3 direction = normalize(vWorldPosition);
  float longitude = direction.x == 0.0 ? sign(direction.z) * (0.5 * PI) : atan(direction.z, direction.x);
  vec2 uv = vec2(fract(longitude / (2.0 * PI) + 0.5), asin(clamp(direction.y, -1.0, 1.0)) / PI + 0.5);
  gl_FragColor = vec4(sampleEnvironment(uv), 1.0);
}
