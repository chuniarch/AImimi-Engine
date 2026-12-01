precision highp float;

varying highp vec2 vUv;
uniform sampler2D uBaseColor;
uniform sampler2D uNormal;
uniform vec3 uDirectionToLightView;
uniform vec3 uRadiance;
uniform highp sampler2D uPositionView;
uniform highp sampler2D uShadowMap;
uniform bool uShadowEnabled;
uniform mat4 uViewToLightClip;
uniform float uShadowBias;

/**
 * 与 packedDepth/fragment.frag 的编码配对；全白清除值专门表示最远深度 1。
 * 这是数值数据，不做 sRGB 解码，也不能用线性过滤混合不同深度的字节。
 */
float unpackShadowDepth(vec4 packedDepth) {
  if (all(equal(packedDepth, vec4(1.0)))) return 1.0;
  return clamp(dot(packedDepth, 255.0 / 256.0 * vec4(1.0, 1.0 / 256.0, 1.0 / 65536.0, 1.0 / 16777216.0)), 0.0, 1.0);
}

/**
 * @remarks
 * [DESIGN-WEIGHT:3][deferred-shadow-view-to-light]
 * positionView → light clip → 除 w → NDC → [0,1] UV/depth。
 * 范围外按可见处理；不能依赖 CLAMP_TO_EDGE，否则边界深度会错误投影到远处。
 * bias 与存储深度同属 [0,1] 深度单位，不是世界坐标中的距离。
 */
float hardShadowVisibility(vec3 positionView) {
  if (!uShadowEnabled) return 1.0;
  vec4 clip = uViewToLightClip * vec4(positionView, 1.0);
  if (clip.w <= 0.0) return 1.0;
  vec3 ndc = clip.xyz / clip.w;
  if (any(lessThan(ndc, vec3(-1.0))) || any(greaterThan(ndc, vec3(1.0)))) return 1.0;
  vec3 shadowPosition = ndc * 0.5 + 0.5;
  float storedDepth = unpackShadowDepth(texture2D(uShadowMap, shadowPosition.xy));
  return shadowPosition.z - uShadowBias <= storedDepth
    ? 1.0
    : 0.0;
}
