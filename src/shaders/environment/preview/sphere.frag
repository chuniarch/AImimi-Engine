#extension GL_EXT_shader_texture_lod : require
precision highp float;

uniform highp samplerCube uPrefiltered;
uniform highp sampler2D uBrdfLUT;
uniform vec3 uCameraPosition;
uniform float uMaxReflectionLod;
uniform float uRoughness;
varying highp vec3 vWorldPosition;
varying highp vec3 vNormalWorld;

void main() {
  vec3 normal = normalize(vNormalWorld);
  vec3 viewDirection = normalize(uCameraPosition - vWorldPosition);
  vec3 reflection = reflect(-viewDirection, normal);
  float nDotV = clamp(dot(normal, viewDirection), 0.0, 1.0);
  vec3 prefiltered = textureCubeLodEXT(uPrefiltered, reflection,
                                       uRoughness * uMaxReflectionLod).rgb;
  vec2 brdf = texture2D(uBrdfLUT, vec2(nDotV, uRoughness)).rg;
  vec3 radiance = max(prefiltered * (0.9 * brdf.x + brdf.y), 0.0);
  vec3 displayColor = pow(radiance / (1.0 + radiance), vec3(1.0 / 2.2));
  gl_FragColor = vec4(displayColor, 1.0);
}
