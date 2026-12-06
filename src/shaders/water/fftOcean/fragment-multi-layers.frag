// prettier-ignore
#extension GL_EXT_shader_texture_lod : enable
// prettier-ignore
#extension GL_OES_standard_derivatives : enable

#ifdef GL_ES
precision highp float;
#endif

// ---- render pass 注入（不经过 Material，由 ForwardRenderPass 直接绑定）----
uniform mat3 uNormalMatrix;

// ---- Vertex shader → Fragment varying ----
varying vec3 vWorldPosition;
varying vec2 vWorldXZ;
varying vec2 vSampleWorldXZ;
varying float vWaveHeight;
varying float vClipDepth;
varying float vDisplacementY;

// uniform samplerCube uEnvironmentMap;

// ============================================================
// 1) 相机 / 光照（占位，由 ForwardRenderPass + LightSystem 每帧注入）
//    V   = normalize(uCameraPos - vWorldPosition)  视线
//    L   = uLightDir           surface → light
//    L_i = uLightRadiance      光源辐射度
//  L_pos = uLightPos   方向光的参考位置（本 shader 不用，备用于阴影）
// ============================================================
uniform vec3 uCameraPos;
uniform vec3 uLightDir;
uniform vec3 uLightRadiance;
// uniform vec3 uLightPos;

// ============================================================
// 2) Toggles（int 0|1；uniform 分支，driver 会把死路径 DCE）
//    uUseEnvironmentMap — 关闭 IBL specular（envReflect → 0）
//    uUseFoam           — 关闭 foam mask + 贴图采样 + 末尾混色
//    uUseFog            — 关闭大气透视 fog 混色
// ============================================================
uniform int uUseEnvironmentMap;
uniform int uUseFoam;
uniform int uUseFog;

// ============================================================
// 3) IBL 资源（由 loadFFTOceanScene 经 updateMaterialUniforms 注入）
//    uPrefilteredEnvMap — GGX 重要性采样卷积后的 cubemap
//                          mip-i ↔ roughness = i / (numMips - 1)
//    uBRDFLUT           — 2D LUT，u=NdotV，v=roughness
//                          RG = split-sum BRDF 积分的 (scale, bias)
//    uMaxReflectionLod  = numMips - 1，采样 lod 的 clamp 上限
// ============================================================
uniform samplerCube uPrefilteredEnvMap; // mip 0..N 对应 roughness 0..1
uniform sampler2D uBRDFLUT;
uniform float uMaxReflectionLod;

// ============================================================
// 4) Fresnel / 兜底环境色
//    uRefractiveIndex — η（水≈1.33）→ F0 = ((η-1)/(η+1))² ≈ 0.02
//    uAmbientColor    — IBL 关闭时给 SSS k4 用的环境兜底色
//                        （IBL 开启时被 prefiltered envmap 覆盖）
// ============================================================
uniform float uRefractiveIndex;
uniform vec3 uAmbientColor;

// ============================================================
// 5) Cook-Torrance（GGX NDF + height-correlated Smith）
//
//    BRDF：f_r = D · F · G / (4 · (n·l) · (n·v))
//
//    uRoughness     — 感知粗糙度 r ∈ [0, 1]；alpha=r²，与 GGX IBL 一致。
//                       D: GGX，G: Smith，F: Schlick(VdotH)。
//
//    uFoamRoughness — 旧材质接口保留；当前泡沫独立受光，不再改变水体粗糙度。
// ============================================================
uniform float uRoughness;
uniform float uFoamRoughness;

/**
 * 0=原粗糙度基线，1=完整斜率方差补偿；只改变水面镜面分布，不改变水体散射或泡沫。
 */
uniform float uSlopeVarianceStrength;

// ============================================================
// 6) Subsurface Scattering（4 项经验模型）
//
//    k1 = σ_peak · H · (L·-V)⁴ · (0.5 - 0.5·L·N)³    逆光波峰透光
//    k2 = σ_view · (V·N)²                             视线垂直穿水
//    k3 = σ_sh   · (N·L)                              类 Lambert
//    k4 = ρ_amb                                       环境散射
//
//    合成：
//      scatter = (k1·C_peak + k2·C_scat) · L_i / (1+Λ(l)) · S̃
//             +  k3·C_scat · L_i · S̃
//             +  k4·C_amb
//
//    uWavePeakScatterStrength — σ_peak  （k1）
//    uScatterStrength         — σ_view  （k2）
//    uScatterShadowStrength   — σ_sh    （k3）
//    uAmbientDensity          — ρ_amb   （k4）
//    uScatterColor            — C_scat  （k2/k3）
//    uScatterPeakColor        — C_peak  （k1）
//    uHeightStrength          — H 的缩放
//    uShadowIntensity         — 软阴影 lift：S̃ = sat(shadow + lift)
// ============================================================
uniform vec3 uScatterPeakColor; // k1
uniform vec3 uScatterColor; // k2/k3
uniform float uWavePeakScatterStrength; // k1
uniform float uScatterStrength; // k2

uniform float uScatterShadowStrength; // k3

uniform float uAmbientDensity; // k4

uniform float uShadowIntensity; // 软阴影 lift：S̃ = sat(shadow + lift)

uniform float uHeightStrength; // H 的缩放

// ============================================================
// 7) IBL specular 艺术增益（绕过物理）
//    envReflect *= uEnvirLightStrength
//    补偿 HDR 解码后亮度偏离与 tone-mapping 前的曝光
// ============================================================
uniform float uEnvirLightStrength;

// ============================================================
// 8) 法线缩放 / 远近衰减
//    uNormalStrength           — slope 的缩放（视觉粗糙感的总闸）
//    uDisplaceDepthAttenuation — k1 与 nMeso → nMacro 在 vClipDepth → 0
//                                 时的衰减曲线指数：factor = pow(vClipDepth, exp)
// ============================================================
uniform float uNormalStrength;
// 仅缩放层 2/3 的着色斜率；1 保留原始法线，不改变位移与泡沫历史。
uniform float uShortWaveNormalStrength;
uniform float uLongWaveHeightStrength;
uniform highp int uShortWaveGainsInSpectrum; // 1: gains were already applied per frequency before IFFT
uniform int uUseCompleteDerivatives;
uniform float uSunShortWaveNormalScale;
uniform float uDisplaceDepthAttenuation;

// ============================================================
// 9) 远场法线 / 噪声 mask（calcSurfaceByLayerSize 中的 varMask）
//
//    invDepth = clamp(pow(dist / 500 · Range, Power), 0, 1)
//    noise01  = uDisplacementMap0.y(worldXZ · 0.001 · TexScale) · 0.5 + 0.5
//    varMask  = sat(noise01 · 4.0 · invDepth)
//    finalSlope = (slopeLow + (1-varMask) · slopeHigh) · uNormalStrength
//
//    uVarMaskRange    — 远场过渡开始距离倍率（值大→更早开始过渡）
//    uVarMaskPower    — 过渡曲线锐度（值大→S 形更陡）
//    uVarMaskTexScale — 用 disp0.y 当 hash 时的 uv 缩放（控制斑块尺度）
// ============================================================
uniform float uVarMaskRange;
uniform float uVarMaskPower;
uniform float uVarMaskTexScale;

// ============================================================
// 10) Foam（颗粒贴图 + 颜色，受 uUseFoam 控制）
//
//    Jacobian < bias 在 compute pass 里写到 displacement.a；
//    本 shader 只负责"上色与混合"：
//      foamMask = Σ contribute_i · displacementMap_i.a
//      foamUV   = vWorldXZ · uFoamUVScale
//      foamLit  = uFoamMap(foamUV).rgb · uFoamColor · (L_i·NdotL + IBL_ambient)
//      color   := mix(color, foamLit, foamMask)
//
//    uFoamMap     — 占位，scene 阶段注入 1K 颗粒贴图
//    uFoamUVScale — uv = worldXZ · scale；scale 越大颗粒越细
//                    ⚠️ 太大会出现 tile 网格感
//    uFoamColor   — 染色（一般偏冷的微蓝白：[0.85, 0.9, 0.95]）
// ============================================================
uniform sampler2D uFoamMap;
uniform float uFoamUVScale;
uniform vec3 uFoamColor;

/**
 * 泡沫历史量到可见覆盖的外观映射；不改变 Assembly 中的生成、衰减或历史数据。
 * [DESIGN-WEIGHT:3][water-foam-coverage]
 * threshold 是开始出现的历史量，softness 是达到完整遮罩的区间宽度，strength 为最终覆盖增益。
 */
uniform float uFoamCoverageThreshold;
uniform float uFoamCoverageSoftness;
uniform float uFoamCoverageStrength;

// ============================================================
// 11) Fog（atmospheric perspective，Beer-Lambert 简化形式，受 uUseFog 控制）
//
//    factor = 1 - exp(-(dist · density)^power)
//    color := mix(color, uFogColor, factor)
//
//    uFogColor   — horizon 蓝灰（[0.7, 0.78, 0.85] 是稳妥默认）
//    uFogDensity — 单位 1/m；0.004 ≈ 1/256m 处出现明显雾感
//    uFogPower   — 曲线弯曲度；1.0 = 标准 exp，>1 远雾更厚、近处更通透
// ============================================================
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uFogPower;

/**
 * 解析测试底面的世界空间 Y，单位：米；不是固定水深。
 * @remarks
 * [DESIGN-WEIGHT:3][water-optics-bottom-plane]
 * 当前只接受底面低于水面、相机位于空气侧的观察。
 * 不满足实验假设时显示洋红色，不能用深水颜色掩盖无效求交。
 */
uniform float uOpticsBottomY;

/**
 * RGB 消光系数，单位：1/米；各分量必须为有限非负数。
 * @remarks
 * [DESIGN-WEIGHT:3][water-optics-extinction-units]
 * 系数作用于折射后的实际光程，不是显示空间的水颜色。
 */
uniform vec3 uOpticsExtinction;

/**
 * 环境照明的长光程有效散射辐亮度，使用线性 RGB。
 * 恒定环境源近似为 (1-T)*L_inf；太阳项另外计算，不重复加到这里。
 */
uniform vec3 uOpticsDeepScatterRadiance;

/**
 * 1=启用入水太阳光的单次散射，0=仅保留原来的环境散射近似。
 */
uniform int uOpticsUseSunScatter;

/**
 * 散射反照率 omega=sigma_s/sigma_t，无量纲，RGB 各分量位于 [0,1]。
 * @remarks
 * [DESIGN-WEIGHT:3][water-optics-scattering-albedo]
 * 固定消光时，omega 决定损失中有多少属于散射，其余属于吸收。
 * 不能把这个比例当成显示颜色，也不能在 sigma_t=0 时凭空产生散射。
 */
uniform vec3 uOpticsScatteringAlbedo;

/**
 * HG 相函数的方向性，限制在 [-0.9,0.9]；正值偏前向传播，0 为各向同性。
 */
uniform float uOpticsPhaseG;

/**
 * 普通水体与波峰的有效入射深度，单位：米；是太阳照明路径的近似输入。
 * @remarks
 * [DESIGN-WEIGHT:3][water-optics-crest-thickness-proxy]
 * 波峰高度只能给出厚度代理，不能恢复封闭水体的真实厚度。
 * 这两个值不替换折射到海底的观察光程，也不修改 FFT 的频谱水深。
 * TODO(water-optics-thickness): 有真实水体几何或厚度场后替换高度代理。
 */
uniform float uOpticsBulkLightDepth;
uniform float uOpticsCrestLightDepth;

/**
 * 达到完整波峰权重所需的正波高，单位：米；更高的波峰保持权重为 1。
 */
uniform float uOpticsCrestHeight;

/**
 * 底面棋盘的单格边长，单位：米，必须大于零。
 */
uniform float uOpticsCheckerSize;

/**
 * 1=显示底面测试棋盘，0=使用两种底色的平均值。
 * @remarks
 * [DESIGN-WEIGHT:2][water-optics-checker-isolation]
 * 默认关闭，避免把底面图案误判成 FFT 网格、法线噪声或泡沫。
 * 开关只改变底面出射光，不改变水深、消光或频谱。
 */
uniform int uOpticsUseChecker;

/**
 * 已受光的底面出射辐亮度，使用线性 RGB；本批不计算入水光路或 Caustics。
 */
uniform vec3 uOpticsBottomRadianceA;
uniform vec3 uOpticsBottomRadianceB;

/**
 * 0=合成，1=光程/30m，2=透射率，3=底面，4=水下贡献，5=总反射，6=Fresnel。
 * 7=环境反射，8=方向光高光，9=穿过水体的底面贡献，10=水体有效散射。
 * 11=太阳散射，12=波峰权重，13=有效太阳入水路径/10m。
 * 17=穿过观察侧界面后真正用于 Composite 的水体贡献；18=局部压缩浪脊受光。
 * 1/2/6/12/13 直接显示数值；其余辐亮度诊断使用相同的曝光和显示变换。
 * 4/9/10/11 尚未乘出水界面的 1-F，不能把显示后的图片直接相加。
 */
uniform int uOpticsDebugMode;

/**
 * 全部辐亮度视图共用的显示输入；曝光在线性空间作用。
 * [DESIGN-WEIGHT:3][ocean-display-linear-order]
 * toneMapping=1 使用 ACES，2 使用线性 clamp；比例/遮罩诊断不经过这条显示链。
 */
uniform float uDisplayExposure;
uniform int uDisplayToneMapping;

// ============================================================
// 12) Per-cascade 的 FFT 输出（i = 0..3）
//
//    uDisplacementMap[i]   — (Dx, Dy, Dz, foam)，layer-0 的 .y 即 H（波高）
//    uGradientMap[i]       — corrected: (sx, sz, sx²+sz², 0); raw: (sx, sz, sx², sz²)
//    uDispDerivativeMap[i] — (∂Dx/∂x, ∂Dz/∂z, ∂Dx/∂z, corrected: det(J) / raw: sx*sz)
//    uLayerSize[i]         — 该层物理波长 L [m]，uv = worldXZ / L
//    uLayerContribute[i]   — 采样侧混合权重（艺术量，默认 1.0）
// ============================================================
uniform sampler2D uDisplacementMap0;
uniform sampler2D uDisplacementMap1;
uniform sampler2D uDisplacementMap2;
uniform sampler2D uDisplacementMap3;
uniform highp sampler2D uGradientMap0;
uniform highp sampler2D uGradientMap1;
uniform highp sampler2D uGradientMap2;
uniform highp sampler2D uGradientMap3;
uniform highp sampler2D uDispDerivativeMap0;
uniform highp sampler2D uDispDerivativeMap1;
uniform highp sampler2D uDispDerivativeMap2;
uniform highp sampler2D uDispDerivativeMap3;
// FFT 计算时的海面大小（区分于显示在屏幕上的海面 Mesh 的大小）
uniform float uLayerSize0;
uniform float uLayerSize1;
uniform float uLayerSize2;
uniform float uLayerSize3;
uniform vec2 uLayerChoppiness0;
uniform vec2 uLayerChoppiness1;
uniform vec2 uLayerChoppiness2;
uniform vec2 uLayerChoppiness3;
uniform vec4 uLayerResolution;

// ============================================================
// 每层 cascade 的采样侧混合权重（艺术量），默认 1.0
// ============================================================
uniform float uLayerContribute0;
uniform float uLayerContribute1;
uniform float uLayerContribute2;
uniform float uLayerContribute3;

// ============================================================
// 水深模型（目前 shader 未消费，保留兼容）
// ============================================================
// uniform int uDepthModel;
// uniform float uMaxDepth;
// uniform float uMinDepth;
// uniform vec2 uDepthCenter;
// uniform float uDepthFalloff;

// ============================================================
// 常量（经验拟合系数）
// ============================================================
const float PI = 3.14159265;
const float SCHLICK_A = 1.259;
const float SCHLICK_B = 0.396;
const float SCHLICK_C = 3.535;
const float SCHLICK_D = 2.181;
const float SCHLICK_CUTOFF = 1.6;
const float FRESNEL_ROUGH_EXP = 2.69;
const float FRESNEL_ENERGY_K = 22.7;
const float FRESNEL_ENERGY_P = 1.5;

// ==================== Helper ====================
// ---- 双曲正切的近似公式（预留） ----
float tanh_approx(float x) {
  // 简单的双曲正切近似
  float ex = exp(2.0 * x);
  return (ex - 1.0) / (ex + 1.0);
}

float hash12(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

// ---- 轻量 value noise（预留） ----
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);

  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));

  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// ---- 简单 hash（预留） ----
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 78.233);
  return fract(p.x * p.y);
}

// ---- ACES Filmic Tone Mapping (Narkowicz 2015 近似) ----
/**
 * 输入：HDR linear radiance ∈ [0, +∞)
 * 输出：[0, 1] sRGB-ready linear（仍需后续 pow(1/2.2) 才能送显示器）
 *
 * 数学：fit 自 ACES RRT+ODT，相对 Reinhard 的关键差别：
 *   - 暗部 (x<0.05)：ACES 输出 ≈ 0.5·x（压暗 50%），Reinhard 几乎不动
 *   - 中部 (x≈1)：ACES ≈ 0.8（vs Reinhard 0.5）
 *   - 亮部 (x>5)：ACES → ~1（vs Reinhard 0.83）
 * 物理含义：S 形曲线，模仿电影胶片的"暗中带细节、亮处不爆"
 */
vec3 ACESFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp(x * (a * x + b) / (x * (c * x + d) + e), 0.0, 1.0);
}

/**
 * 一次水体光学求值；颜色均为线性 RGB，pathLength 的单位为米。
 * @remarks
 * [DESIGN-WEIGHT:3][water-optics-linear-radiance]
 * transmittance 是无量纲比例，不是需要 sRGB 解码的颜色。
 */
struct WaterOpticsResult {
  bool valid;
  float pathLength;
  vec3 transmittance;
  vec3 bottomRadiance;
  vec3 underwaterRadiance;
  vec3 refractedDirection;
};

/**
 * 空气折射率取 1；水的折射率必须由同一 uRefractiveIndex 提供。
 */
float waterOpticsF0() {
  float ratio = (uRefractiveIndex - 1.0) / (uRefractiveIndex + 1.0);
  return ratio * ratio;
}

/**
 * 观察方向的 Schlick 界面反射近似。
 * @remarks
 * [DESIGN-WEIGHT:2][water-optics-interface-fresnel]
 * 1-F 仅作用于本实验的水下贡献；不能重复乘到已含 Fresnel 的 IBL 上。
 * 当前没有求解完整粗糙电介质 BTDF 或多次穿越波面的光路。
 */
float waterOpticsFresnel(vec3 normal, vec3 viewDirection) {
  float cosTheta = clamp(dot(normal, viewDirection), 0.0, 1.0);
  float f0 = waterOpticsF0();
  return f0 + (1.0 - f0) * pow(1.0 - cosTheta, 5.0);
}

/**
 * 将发生方向冲突的着色法线向真实几何法线调整。
 * @param shadingNormal 原世界空间单位着色法线。
 * @param geometricNormal 指向空气侧的世界空间单位几何法线。
 * @param viewDirection 水面指向相机的世界空间单位向量。
 * @returns 方向已经合理时保留原法线；否则返回单位长度的调整结果。
 * @remarks
 * [DESIGN-WEIGHT:3][water-optics-geometric-hemisphere]
 * 选择 N=normalize(Ns+bend*Ng)，使中心反射方向 reflect(-V,N)
 * 位于几何外侧，同时让 N 面向相机并与 Ng 位于同一半球。
 * 若记 a=Ns·V、b=Ng·V、c=Ns·Ng，反射边界满足
 * b*bend²+2*a*bend+2*a*c-b=0；使用非负根，再留少量浮点余量。
 * 这是一种实时着色近似，不是完整的粗糙介质光传输求解。
 * 调用者必须独立保留几何有效性；返回 Ng 不会使真实背面变成有效输入。
 */
vec3 constrainWaterShadingNormal(vec3 shadingNormal, vec3 geometricNormal, vec3 viewDirection) {
  float geometryNoV = dot(geometricNormal, viewDirection);
  float shadingNoV = dot(shadingNormal, viewDirection);
  float shadingNoG = dot(shadingNormal, geometricNormal);
  float reflectionNoG = 2.0 * shadingNoV * shadingNoG - geometryNoV;

  if (geometryNoV <= 0.0) return geometricNormal;
  if (shadingNoV > 0.0 && shadingNoG > 0.0 && reflectionNoG >= 0.0) return shadingNormal;

  // 接近几何切线时避免除以极小的 Ng·V；只影响本来需要调整的输入。
  if (geometryNoV < 0.00001) return geometricNormal;
  float discriminant = max(
    shadingNoV * shadingNoV - 2.0 * shadingNoV * geometryNoV * shadingNoG + geometryNoV * geometryNoV,
    0.0
  );
  float bend = max(0.0, (-shadingNoV + sqrt(discriminant)) / geometryNoV);
  bend += 0.0001 * max(1.0, bend);

  // 相反法线相加可能接近零；保护归一化，避免产生 NaN。
  vec3 adjusted = shadingNormal + bend * geometricNormal;
  float lengthSquared = dot(adjusted, adjusted);
  if (lengthSquared < 0.000000000001) return geometricNormal;
  return adjusted * inversesqrt(lengthSquared);
}

/**
 * 用底面世界坐标生成软边棋盘，避免图案贴在海面 UV 上。
 * @remarks
 * [DESIGN-WEIGHT:2][water-optics-checker-filtering]
 * 远处逐渐使用平均颜色，是简易滤波近似。
 * fwidth 必须在一致控制流中执行，因此有效性分支留到 main 中处理。
 */
vec3 sampleOpticsTestBottom(vec3 bottomPosition) {
  float cellSize = max(uOpticsCheckerSize, 0.001);
  vec2 grid = bottomPosition.xz / cellSize;
  float pattern = 0.5 + 0.5 * sin(PI * grid.x) * sin(PI * grid.y);
  vec2 pixelFootprint = fwidth(grid);
  float footprint = max(pixelFootprint.x, pixelFootprint.y);
  float detailWeight = 1.0 - smoothstep(0.25, 1.0, footprint);
  float filteredPattern = mix(0.5, pattern, detailWeight);
  vec3 averageRadiance = 0.5 * (uOpticsBottomRadianceA + uOpticsBottomRadianceB);
  vec3 checkerRadiance = mix(uOpticsBottomRadianceA, uOpticsBottomRadianceB, filteredPattern);
  return uOpticsUseChecker == 1
    ? checkerRadiance
    : averageRadiance;
}

/**
 * 从水面沿折射方向与水平底面求交，再计算 Beer 衰减与散射近似。
 * @param surfacePosition 世界空间水面位置，单位：米。
 * @param normal 指向空气侧的世界空间单位法线。
 * @param viewDirection 水面指向相机的单位向量。
 * @remarks
 * [DESIGN-WEIGHT:3][water-optics-refracted-path-length]
 * 入射方向是 -viewDirection，eta 是空气/水；归一化后求交参数才是米。
 * 安全分母避免无效实验输入导致除零，但不把它伪装成有效求交。
 * 不处理相机在水下、岸线、任意几何遮挡或再次穿出另一处波面。
 */
WaterOpticsResult evaluateWaterOptics(vec3 surfacePosition, vec3 normal, vec3 viewDirection) {
  vec3 refractedDirection = refract(-viewDirection, normal, 1.0 / uRefractiveIndex);
  float directionLengthSquared = dot(refractedDirection, refractedDirection);
  refractedDirection *= inversesqrt(max(directionLengthSquared, 0.00000001));

  float verticalDepth = surfacePosition.y - uOpticsBottomY;
  // main 已约束着色法线，但本函数仍独立验证自己的入参和解析底面假设。
  bool valid =
    verticalDepth > 0.0 &&
    dot(normal, viewDirection) > 0.0 &&
    directionLengthSquared > 0.00000001 &&
    refractedDirection.y < -0.0001;

  float pathLength = max(verticalDepth, 0.0) / max(-refractedDirection.y, 0.0001);
  vec3 bottomPosition = surfacePosition + refractedDirection * pathLength;

  // 所有片元先执行内部 fwidth；valid 的逐片元分支在 main 中执行。
  vec3 bottomRadiance = sampleOpticsTestBottom(bottomPosition);
  vec3 transmittance = exp(-max(uOpticsExtinction, vec3(0.0)) * pathLength);
  vec3 transmittedRadiance = transmittance * bottomRadiance;
  vec3 scatteredRadiance = (vec3(1.0) - transmittance) * max(uOpticsDeepScatterRadiance, vec3(0.0));

  WaterOpticsResult result;
  result.valid = valid;
  result.pathLength = pathLength;
  result.transmittance = transmittance;
  result.bottomRadiance = bottomRadiance;
  result.underwaterRadiance = transmittedRadiance + scatteredRadiance;
  result.refractedDirection = refractedDirection;
  return result;
}

/**
 * Henyey-Greenstein 相函数，输出单位为 1/sr，其球面积分为 1。
 * @remarks
 * [DESIGN-WEIGHT:3][water-optics-phase-direction-convention]
 * cosTheta 使用真实的入射传播方向与出射传播方向的点积。
 * 正 g 在 cosTheta=1 时最强；不能照抄“两方向都背离散射点”约定中的符号。
 * 相函数的峰值允许大于 1，它不是一个需要 clamp 到 [0,1] 的能量比例。
 */
float waterPhaseHG(float cosTheta, float anisotropy) {
  float g = clamp(anisotropy, -0.9, 0.9);
  float denominator = max(1.0 + g * g - 2.0 * g * clamp(cosTheta, -1.0, 1.0), 0.0001);
  return (1.0 - g * g) / (4.0 * PI * denominator * sqrt(denominator));
}

/**
 * 太阳散射与诊断数据；radiance 尚未乘观察侧出水界面的 1-F。
 */
struct WaterSunScatterResult {
  vec3 radiance;
  float crestWeight;
  float lightPathLength;
};

/**
 * 在均匀介质与局部平面入射假设下积分太阳的单次散射。
 * @param optics 已求得的观察光程、折射方向和透射结果。
 * @param waveHeight 正波高，单位：米；仅用于有效入射厚度代理。
 * @param airReferenceNormal 定义空气侧的世界空间单位参考法线。
 * @param directionTowardLight 水面指向太阳的单位向量，不是光传播方向。
 * @param incidentRadiance 太阳的非负线性 RGB，相对亮度沿用现有光照输入。
 * @remarks
 * [DESIGN-WEIGHT:3][water-optics-single-scattering-integral]
 * 太阳先折射入水，再向 -optics.refractedDirection 散射。
 * 沿观察射线距离 s，观察衰减为 exp(-sigma_t*s)，入射衰减为
 * exp(-sigma_t*(lightPathLength+muView*s/muSun))。
 * 因此 k=1+muView/muSun，积分权重为 omega*(1-exp(-sigma_t*k*ell))/k。
 * lightPathLength 由有效垂直厚度除以水中太阳方向余弦得到。
 * 入水界面只乘一次 1-F_sun；main 另乘观察侧的 1-F_view。
 * 没有求解跨波面的再次求交、太阳遮挡、多次散射或真实翻卷厚度。
 */
WaterSunScatterResult evaluateWaterSunScatter(
  WaterOpticsResult optics,
  float waveHeight,
  vec3 airReferenceNormal,
  vec3 directionTowardLight,
  vec3 incidentRadiance
) {
  WaterSunScatterResult result;
  result.radiance = vec3(0.0);
  float normalizedHeight = clamp(max(waveHeight, 0.0) / max(uOpticsCrestHeight, 0.001), 0.0, 1.0);
  result.crestWeight = normalizedHeight * normalizedHeight * (3.0 - 2.0 * normalizedHeight);
  result.lightPathLength = 0.0;
  if (uOpticsUseSunScatter != 1 || !optics.valid) return result;

  float lightNoUp = dot(directionTowardLight, airReferenceNormal);
  if (lightNoUp <= 0.0) return result;
  vec3 sunPropagation = refract(-directionTowardLight, airReferenceNormal, 1.0 / uRefractiveIndex);
  float sunLengthSquared = dot(sunPropagation, sunPropagation);
  if (sunLengthSquared <= 0.00000001) return result;
  sunPropagation *= inversesqrt(sunLengthSquared);
  float muSun = max(-dot(sunPropagation, airReferenceNormal), 0.0001);
  float muView = max(-dot(optics.refractedDirection, airReferenceNormal), 0.0);
  float effectiveDepth = mix(max(uOpticsBulkLightDepth, 0.0), max(uOpticsCrestLightDepth, 0.0), result.crestWeight);
  result.lightPathLength = effectiveDepth / muSun;

  float pathRatio = 1.0 + muView / muSun;
  vec3 sigma = max(uOpticsExtinction, vec3(0.0));
  vec3 integratedWeight =
    clamp(uOpticsScatteringAlbedo, vec3(0.0), vec3(1.0)) *
    (vec3(1.0) - exp(-sigma * pathRatio * optics.pathLength)) /
    pathRatio;
  vec3 incidentTransmittance = exp(-sigma * result.lightPathLength);
  float phase = waterPhaseHG(dot(sunPropagation, -optics.refractedDirection), uOpticsPhaseG);
  float entryTransmission = 1.0 - waterOpticsFresnel(airReferenceNormal, directionTowardLight);
  result.radiance =
    max(incidentRadiance, vec3(0.0)) * entryTransmission * phase * incidentTransmittance * integratedWeight;
  return result;
}

#ifdef OCEAN_LOCAL_EMERALD
uniform sampler2D uEmeraldMask;
uniform float uEmeraldDomainSize;
uniform float uLocalEmeraldStrength;

// 已保留候选的固定局部响应：不按帧归一化，不提升基础水色。
// 替换被选区域原有的局部太阳增量；观察侧 1-F 仍由后面的合成统一处理。
// 这是外观近似，不是波内真实厚度或多次散射求解。
vec3 evaluateLocalEmerald(
  WaterOpticsResult optics,
  WaterSunScatterResult original,
  vec3 up,
  vec3 light,
  vec3 incident
) {
  if (uOpticsUseSunScatter != 1 || !optics.valid || dot(light, up) <= 0.0) return vec3(0.0);
  vec3 propagation = refract(-light, up, 1.0 / uRefractiveIndex);
  float len2 = dot(propagation, propagation);
  if (len2 < 1e-8) return vec3(0.0);
  propagation *= inversesqrt(len2);
  float muSun = max(-dot(propagation, up), 0.0001);
  float muView = max(-dot(optics.refractedDirection, up), 0.0);
  float ratio = 1.0 + muView / muSun;
  vec3 sigma = max(uOpticsExtinction, vec3(0.0));
  vec3 integrated =
    clamp(uOpticsScatteringAlbedo, vec3(0.0), vec3(1.0)) * (1.0 - exp(-sigma * ratio * optics.pathLength)) / ratio;
  float phase = waterPhaseHG(dot(propagation, -optics.refractedDirection), 0.25);
  float entry = 1.0 - waterOpticsFresnel(up, light);
  float bulk = max(uOpticsBulkLightDepth, 0.0) / muSun;
  float local = mix(max(uOpticsBulkLightDepth, 0.0), max(uOpticsCrestLightDepth, 0.0), 0.5) / muSun;
  vec3 raw = 8.0 * max(incident, vec3(0.0)) * entry * phase * integrated * (exp(-sigma * local) - exp(-sigma * bulk));
  vec3 luminance = vec3(0.2126, 0.7152, 0.0722);
  vec3 tinted = raw * vec3(0.5, 1.0, 1.0);
  float y = dot(tinted, luminance);
  vec3 colored = y > 0.0 ? tinted * (dot(raw, luminance) / y) : vec3(0.0);
  colored *= 1.376586551377871;
  colored *= min(1.0, 0.2056869737483561 / max(dot(colored, luminance), 1e-8));
  vec3 originalBulk = original.radiance * exp(-sigma * (bulk - original.lightPathLength));
  return colored - (original.radiance - originalBulk);
}
#endif

/**
 * 以局部压缩与逆光方向近似薄浪脊受光，返回尚未穿过观察侧界面的线性辐亮度。
 * @remarks
 * [DESIGN-WEIGHT:3][water-compressed-crest-lighting]
 * 这是一项明确的外观近似，不以绝对高度推断整块水体的厚度。
 * Jacobian 接近 1 时为零；观察方向与太阳不构成逆光时衰减。
 * 有效 2m 散射段只约束介质响应，不代表重建出了真实波面内的光路。
 * 色调来自 uScatterPeakColor；强度来自 uWavePeakScatterStrength。
 * 无入射光、零消光或零散射反照率时严格为零，不作为独立发光项。
 */
vec3 evaluateWaterCrestScatter(
  float jacobian,
  vec3 normal,
  vec3 viewDirection,
  vec3 lightDirection,
  vec3 up,
  vec3 radiance
) {
  if (dot(lightDirection, up) <= 0.0) return vec3(0.0);
  float compressed = 1.0 - smoothstep(0.25, 0.8, jacobian);
  float backlight = pow(max(dot(-viewDirection, lightDirection), 0.0), 2.0);
  float facing = pow(1.0 - max(dot(normal, lightDirection), 0.0), 2.0);
  vec3 scatterFraction =
    (vec3(1.0) - exp(-max(uOpticsExtinction, vec3(0.0)) * 2.0)) * clamp(uOpticsScatteringAlbedo, vec3(0.0), vec3(1.0));
  return max(radiance, vec3(0.0)) *
  max(uScatterPeakColor, vec3(0.0)) *
  scatterFraction *
  (max(uWavePeakScatterStrength, 0.0) * compressed * backlight * facing);
}

/**
 * 沿用原曝光与显示变换，避免本批同时改变整条显示链。
 */
vec3 displayWaterOpticsRadiance(vec3 radiance) {
  vec3 exposed = max(radiance, vec3(0.0)) * max(uDisplayExposure, 0.0);
  vec3 mapped = uDisplayToneMapping == 2 ? clamp(exposed, 0.0, 1.0) : ACESFilm(exposed);
  // Keep zero channels exactly black on backends that approximate fractional powers.
  return sign(mapped) * pow(mapped, vec3(1.0 / 2.2));
}

// ==================== Sample: layer size method ====================
vec3 sampleLayerSlopeMomentsByLayerSize(sampler2D gradMap, float layerSize, float contribute) {
  vec2 uv = vSampleWorldXZ / layerSize;
  /**
 * * [DESIGN-WEIGHT:3][water-gradient-footprint]
 *    * FFT 已生成梯度 mip 链；使用像素足迹选择 mip，而非强制读取 mip 0。
 *    * 小于像素的斜率细节应被过滤，不能变成随相机闪动的细碎反射。
 *    * 此函数在任何逐片元提前 return 之前调用，以保留合法的隐式导数。
 */
  vec3 moments = texture2D(gradMap, uv).rgb;
  // 振幅乘 c 时，斜率均值乘 c，方差必须乘 c²；舍入造成的负方差夹为零。
  float variance = max(moments.b - dot(moments.rg, moments.rg), 0.0);
  return vec3(moments.rg * contribute, variance * contribute * contribute);
}

float sampleLayerJacobianByLayerSize(sampler2D dispDerivMap, float layerSize, float contribute) {
  vec2 uv = vSampleWorldXZ / layerSize;
  return mix(1.0, texture2DLodEXT(dispDerivMap, uv, 0.0).a, contribute); // 强制 mip 0
}

// ==================== Normal & Slope & Jacobian ====================
// 原始平面上的点 (x, 0, z) 经过位移后变成: P(x,z) = (x + Dx(x,z),  Dy(x,z),  z + Dz(x,z))
// 要求法线，需要两个切向量: ∂P/∂x = (1 + ∂Dx/∂x, ∂Dy/∂x, ∂Dz/∂x) = (1 + dDx_dx, slope.x, dDz_dx) 和 ∂P/∂z = (∂Dx/∂z, ∂Dy/∂z, 1 + ∂Dz/∂z) = (dDx_dz, slope.y, 1 + dDz_dz)
struct SurfaceData {
  vec2 slope;
  vec3 normal;
  vec3 macroNormal;
  vec3 sunNormal;
  bool validNormal;
  float slopeVariance;
  float jacobian;
};

/**
 * 将未解析的斜率变化近似映射到各向同性 GGX 分布宽度。
 * [DESIGN-WEIGHT:3][water-slope-variance-roughness]
 * r 是感知粗糙度，alpha=r²，因此在 alpha²=r⁴ 上叠加每轴方差（总方差的一半）。
 * 这是 GGX 外观宽度的实时近似：GGX 理论斜率分布没有有限的完整二阶矩，
 * 不能宣称这里是它的精确卷积；也没有实现完整 LEAN 的各向异性协方差。
 * strength=0 精确返回原基础粗糙度，供同帧 A/B 与负结果回退使用。
 */
float waterVarianceRoughness(float baseRoughness, float slopeVariance) {
  float r = clamp(baseRoughness, 0.04, 1.0);
  if (uSlopeVarianceStrength <= 0.0) return r;
  float alpha = r * r;
  float filteredAlphaSquared = alpha * alpha + 0.5 * max(uSlopeVarianceStrength, 0.0) * max(slopeVariance, 0.0);
  return sqrt(sqrt(min(filteredAlphaSquared, 1.0)));
}

float waterShortWaveDistanceMask() {
  // ---- 距离淡入：近处 0、远处 1 ----
  float dist = length(uCameraPos.xz - vWorldPosition.xz); // 相机到 fragment 水平距离 [m]
  /**
 * invDepth 是"距离权重"：0 = 近、1 = 远
 *  ‐ dist / 500 把距离单位化到 [0, 1] 量级（500m 是经验基准）
 *  ‐ uVarMaskRange 放大或缩小过渡发生的距离
 *      (Range 大 → 早开始过渡；Range 小 → 推迟过渡)
 *  ‐ pow(_, Power) 控制过渡形状
 *      (Power 大 → S 形锐利；Power 小 → 线性)
 */
  float invDepth = clamp(pow(dist / 500.0 * uVarMaskRange, uVarMaskPower), 0.0, 1.0);
  // invDepth = clamp(invDepth, 0.0, 1.0);

  // ---- 噪声源：用 layer-0 displacement.y 做空间随机 ----
  // 0.001 * uVarMaskTexScale 让斑点尺度落到几百米量级（参考的 uv/1000）
  float noiseRaw = texture2DLodEXT(uDisplacementMap0, vWorldXZ * 0.001 * uVarMaskTexScale, 0.0).y;
  /**
 * noise01 是"空间随机"：用 layer-0 displacement.y 当 hash 源
 *   ‐ 0.001 * uVarMaskTexScale 把采样 uv 拉到很大的尺度（让斑点尺度是百米量级）
 *   ‐ * 0.5 + 0.5：把 displacement.y 的有符号米级数值映射到 [0, 1]
 *  作用：让"远场切换"不是均匀地刷一片，而是带空间斑块感
 */
  float noise01 = clamp(noiseRaw * 0.5 + 0.5, 0.0, 1.0);

  // ---- 二值化 ----
  // * 4.0 是把 noise01 拉到大部分 saturate 到 1，少部分留在 0
  // * invDepth 让斑块只在远场生效
  return clamp(noise01 * 4.0 * invDepth, 0.0, 1.0);
}

struct DerivativeLayer {
  vec2 slope;
  // (dX/dx, dX/dz, dZ/dx, dZ/dz), with choppiness and contribution applied.
  vec4 horizontalDisplacement;
  // (var(sx), var(sz), cov(sx, sz))
  vec3 slopeCovariance;
};

DerivativeLayer sampleDerivativeLayer(
  highp sampler2D gradientMap,
  highp sampler2D derivativeMap,
  float size,
  vec2 choppiness,
  float contribute
) {
  vec2 uv = vSampleWorldXZ / size;
  vec4 moments = texture2D(gradientMap, uv);
  vec4 rawDerivatives = texture2D(derivativeMap, uv);
  vec2 variance = max(moments.ba - moments.rg * moments.rg, vec2(0.0));
  float bound = sqrt(variance.x * variance.y);
  float covariance = clamp(rawDerivatives.a - moments.r * moments.g, -bound, bound);
  DerivativeLayer layer;
  layer.slope = moments.rg * contribute;
  layer.horizontalDisplacement = vec4(choppiness.x * rawDerivatives.rb, choppiness.y * rawDerivatives.bg) * contribute;
  layer.slopeCovariance = vec3(variance, covariance) * contribute * contribute;
  return layer;
}

vec3 waterDerivativeCross(vec2 slope, vec4 d) {
  vec3 tangentX = vec3(1.0 + d.x, slope.x, d.z);
  vec3 tangentZ = vec3(d.y, slope.y, 1.0 + d.w);
  return cross(tangentZ, tangentX);
}

bool waterDerivativeCrossIsValid(vec3 n) {
  float scale = max(max(abs(n.x), abs(n.y)), abs(n.z));
  return n.y > 0.0 && scale <= 1e20 && dot(n, n) >= 1e-20;
}

vec3 waterDerivativeUnit(vec3 n) {
  float scale = max(max(abs(n.x), abs(n.y)), abs(n.z));
  if (!(scale > 0.0) || scale > 1e20) return vec3(0.0, 1.0, 0.0);
  return normalize(n / scale);
}

vec3 blendWaterDerivativeNormals(vec3 low, vec3 full, float weight) {
  // The inputs are unit normals. Interpolate slopes when both crosses describe an upward-facing surface.
  vec3 blended = mix(low * full.y, full * low.y, weight);
  if (dot(blended, blended) < 1e-20) blended = mix(low, full, weight);
  return waterDerivativeUnit(blended);
}

float waterDerivativeVariance(vec3 covariance, vec4 d) {
  // Transform slope covariance by J^(-T) for the footprint's mean J.
  float a = 1.0 + d.x;
  float b = d.y;
  float c = d.z;
  float e = 1.0 + d.w;
  float det = a * e - b * c;
  float numerator =
    (e * e + b * b) * covariance.x + (c * c + a * a) * covariance.y - 2.0 * (e * c + a * b) * covariance.z;
  return clamp(max(numerator, 0.0) / max(det * det, 1e-8), 0.0, 1e4);
}

float sampleLayerPointJacobian(highp sampler2D derivativeMap, vec2 uv, vec2 choppiness) {
  vec3 d = texture2DLodEXT(derivativeMap, uv, 0.0).rgb;
  return (1.0 + choppiness.x * d.x) * (1.0 + choppiness.y * d.y) - choppiness.x * choppiness.y * d.z * d.z;
}

float sampleRawLayerJacobian(
  highp sampler2D derivativeMap,
  float size,
  float resolution,
  vec2 choppiness,
  float contribute
) {
  // Preserve the crest approximation: form det(J) at the four LOD-0 texel centres,
  // then bilinearly interpolate the determinants as in the corrected layout.
  vec2 position = vSampleWorldXZ / size * resolution - 0.5;
  vec2 base = floor(position);
  vec2 weight = fract(position);
  float a = sampleLayerPointJacobian(derivativeMap, (base + vec2(0.5, 0.5)) / resolution, choppiness);
  float b = sampleLayerPointJacobian(derivativeMap, (base + vec2(1.5, 0.5)) / resolution, choppiness);
  float c = sampleLayerPointJacobian(derivativeMap, (base + vec2(0.5, 1.5)) / resolution, choppiness);
  float d = sampleLayerPointJacobian(derivativeMap, (base + vec2(1.5, 1.5)) / resolution, choppiness);
  return mix(1.0, mix(mix(a, b, weight.x), mix(c, d, weight.x), weight.y), contribute);
}

SurfaceData calcCompleteDerivativeSurface() {
  DerivativeLayer a = sampleDerivativeLayer(
    uGradientMap0,
    uDispDerivativeMap0,
    uLayerSize0,
    uLayerChoppiness0,
    uLayerContribute0
  );
  DerivativeLayer b = sampleDerivativeLayer(
    uGradientMap1,
    uDispDerivativeMap1,
    uLayerSize1,
    uLayerChoppiness1,
    uLayerContribute1
  );
  DerivativeLayer c = sampleDerivativeLayer(
    uGradientMap2,
    uDispDerivativeMap2,
    uLayerSize2,
    uLayerChoppiness2,
    uLayerContribute2
  );
  DerivativeLayer d = sampleDerivativeLayer(
    uGradientMap3,
    uDispDerivativeMap3,
    uLayerSize3,
    uLayerChoppiness3,
    uLayerContribute3
  );

  float gain = uShortWaveGainsInSpectrum == 1 ? 1.0 : max(uShortWaveNormalStrength, 0.0);
  float relief = max(uLongWaveHeightStrength, 0.0);
  vec2 lowSlope = relief * (a.slope + b.slope);
  vec2 shortSlope = gain * (c.slope + d.slope);
  vec4 lowDerivatives = a.horizontalDisplacement + b.horizontalDisplacement;
  vec4 shortDerivatives = gain * (c.horizontalDisplacement + d.horizontalDisplacement);
  vec4 fullDerivatives = lowDerivatives + shortDerivatives;
  vec3 lowCross = waterDerivativeCross(lowSlope, lowDerivatives);
  vec3 fullCross = waterDerivativeCross(lowSlope + shortSlope, fullDerivatives);
  float visibility = 1.0 - waterShortWaveDistanceMask();
  float sunScale = max(uSunShortWaveNormalScale, 0.0);
  vec3 sunCross = waterDerivativeCross(lowSlope + sunScale * shortSlope, lowDerivatives + sunScale * shortDerivatives);

  vec3 low = waterDerivativeUnit(lowCross);
  vec3 full = blendWaterDerivativeNormals(low, waterDerivativeUnit(fullCross), visibility);
  vec3 sun = blendWaterDerivativeNormals(low, waterDerivativeUnit(sunCross), visibility);
  low.xz *= uNormalStrength;
  full.xz *= uNormalStrength;
  sun.xz *= uNormalStrength;

  SurfaceData result;
  result.validNormal = waterDerivativeCrossIsValid(lowCross) && waterDerivativeCrossIsValid(fullCross);
  result.normal = waterDerivativeUnit(full);
  result.macroNormal = waterDerivativeUnit(low);
  // B2 reuses the full model normal when only the solar derivatives fold.
  result.sunNormal = waterDerivativeCrossIsValid(sunCross) ? waterDerivativeUnit(sun) : result.normal;
  result.slope = -result.normal.xz / max(result.normal.y, 1e-4);
  vec3 covariance =
    relief * relief * (a.slopeCovariance + b.slopeCovariance) + gain * gain * (c.slopeCovariance + d.slopeCovariance);
  vec2 removedSlope = -fullCross.xz / max(fullCross.y, 1e-4) + lowCross.xz / max(lowCross.y, 1e-4);
  float detailVisibility = visibility * pow(clamp(vClipDepth, 0.0, 1.0), uDisplaceDepthAttenuation);
  float residual = max(1.0 - detailVisibility * detailVisibility, 0.0) * min(dot(removedSlope, removedSlope), 1e4);
  result.slopeVariance =
    (waterDerivativeVariance(covariance, fullDerivatives) + residual) * uNormalStrength * uNormalStrength;
  result.jacobian =
    sampleRawLayerJacobian(uDispDerivativeMap0, uLayerSize0, uLayerResolution.x, uLayerChoppiness0, uLayerContribute0) *
    sampleRawLayerJacobian(uDispDerivativeMap1, uLayerSize1, uLayerResolution.y, uLayerChoppiness1, uLayerContribute1) *
    sampleRawLayerJacobian(
      uDispDerivativeMap2,
      uLayerSize2,
      uLayerResolution.z,
      gain * uLayerChoppiness2,
      uLayerContribute2
    ) *
    sampleRawLayerJacobian(
      uDispDerivativeMap3,
      uLayerSize3,
      uLayerResolution.w,
      gain * uLayerChoppiness3,
      uLayerContribute3
    );
  return result;
}

SurfaceData calcSurfaceByLayerSize() {
  if (uUseCompleteDerivatives == 1) return calcCompleteDerivativeSurface();
  vec3 moments0 = sampleLayerSlopeMomentsByLayerSize(uGradientMap0, uLayerSize0, uLayerContribute0);
  vec3 moments1 = sampleLayerSlopeMomentsByLayerSize(uGradientMap1, uLayerSize1, uLayerContribute1);
  vec3 moments2 = sampleLayerSlopeMomentsByLayerSize(uGradientMap2, uLayerSize2, uLayerContribute2);
  vec3 moments3 = sampleLayerSlopeMomentsByLayerSize(uGradientMap3, uLayerSize3, uLayerContribute3);
  vec2 slope0 = moments0.xy;
  vec2 slope1 = moments1.xy;
  vec2 slope2 = moments2.xy;
  vec2 slope3 = moments3.xy;

  float relief = max(uLongWaveHeightStrength, 0.0);
  vec2 slopeLow = relief * (slope0 + slope1);
  float shortWaveGain = uShortWaveGainsInSpectrum == 1 ? 1.0 : max(uShortWaveNormalStrength, 0.0);
  vec2 slopeHigh = (slope2 + slope3) * shortWaveGain;

  float varMask = waterShortWaveDistanceMask();

  // NormalStrength 缩放
  // [DESIGN-WEIGHT:3][water-distance-normal-hierarchy]
  // 远场只淡出短波；大波仍决定反射方向，不能将整片海面拉成水平镜子。
  vec2 finalSlope = (slopeLow + (1.0 - varMask) * slopeHigh) * uNormalStrength;
  // vec2 finalSlope = slopeAll * uNormalStrength;

  // vec3 tangentX = vec3(1.0 + dDx_dx, grad.x, dDz_dx);
  // vec3 tangentZ = vec3(dDx_dz, grad.y, 1.0 + dDz_dz);
  // vec3 n = normalize(cross(tangentZ, tangentX));
  vec3 n = normalize(vec3(-finalSlope.x, 1, -finalSlope.y));

  float j0 = sampleLayerJacobianByLayerSize(uDispDerivativeMap0, uLayerSize0, uLayerContribute0);
  float j1 = sampleLayerJacobianByLayerSize(uDispDerivativeMap1, uLayerSize1, uLayerContribute1);
  float j2 = sampleLayerJacobianByLayerSize(uDispDerivativeMap2, uLayerSize2, uLayerContribute2);
  float j3 = sampleLayerJacobianByLayerSize(uDispDerivativeMap3, uLayerSize3, uLayerContribute3);

  float jacobian = j0 * j1 * j2 * j3;

  SurfaceData sd;
  sd.slope = finalSlope;
  sd.normal = n;
  sd.sunNormal = n;
  sd.validNormal = true;
  sd.macroNormal = normalize(vec3(-slopeLow.x * uNormalStrength, 1.0, -slopeLow.y * uNormalStrength));
  /**
 * * [DESIGN-WEIGHT:3][water-unresolved-slope-energy]
 *    * 不同随机级联的未解析变化按不相关近似相加。
 *    * 现有远场淡出会隐藏一部分短波均值，其变化量也应转入反射宽度，而非凭空消失。
 *    * 保留原法线计算，所以 A/B 改变的只有镜面宽度；模型不是严格的各向异性卷积。
 */
  float detailVisibility = (1.0 - varMask) * pow(clamp(vClipDepth, 0.0, 1.0), uDisplaceDepthAttenuation);
  // 短波均值放大 g 倍，其未解析方差也必须放大 g²，避免 AA 与法线脱节。
  float unresolvedVariance =
    relief * relief * (moments0.z + moments1.z) + (moments2.z + moments3.z) * shortWaveGain * shortWaveGain;
  float fadedSlopeEnergy = max(1.0 - detailVisibility * detailVisibility, 0.0) * dot(slopeHigh, slopeHigh);
  sd.slopeVariance = (unresolvedVariance + fadedSlopeEnergy) * uNormalStrength * uNormalStrength;
  sd.jacobian = jacobian;

  return sd;
}

// ============================================================
// 旧版 Beckmann 辅助函数（当前 main 的直射路径已使用下方 GGX）
//   f_r = D·F·G / ( 4·(n·l)·(n·v) )
//   这里 n 取 meso（中观）法线，分母的 (n·l) 换成 macro 法线以避免除零
// ============================================================

// ---- D：Beckmann 法线分布 ----
// D(h) = exp( ((n·h)^2 - 1) / (m^2 (n·h)^2) ) / ( π m^2 (n·h)^4 )
// 物理含义：微表面法线在 h 方向上的分布密度；m 越大表面越粗糙
// m -- roughness
float BeckmannNDF(float nDoth, float roughness) {
  float nh2 = nDoth * nDoth;
  float roughness2 = roughness * roughness;
  float expArg = (nh2 - 1.0) / (roughness2 * nh2); // = -tan²θ_h / m²
  return exp(expArg) / (PI * roughness2 * nh2 * nh2);
}

// ---- G：Smith-Beckmann 单侧 Λ(o)，Schlick 有理逼近 ----
// a = (h·o) / ( m · sqrt(1 - (h·o)^2) )
// Λ(o) ≈ (1 - 1.259a + 0.396a²) / (3.535a + 2.181a²)   when a < 1.6
//       ≈ 0                                             when a ≥ 1.6
// m -- roughness
// 物理含义：从 o 方向看，有多大比例的微表面被自身其它微表面遮蔽
float SmithMaskBeckmann(vec3 h, vec3 o, float m) {
  float hDoto = max(0.001, clamp(dot(h, o), 0.0, 1.0));
  float a = hDoto / (m * sqrt(max(1.0 - hDoto * hDoto, 1e-5)));

  float a2 = a * a;
  if (a >= SCHLICK_CUTOFF) return 0.0;
  return (1.0 - SCHLICK_A * a + SCHLICK_B * a2) / (SCHLICK_C * a + SCHLICK_D * a2);
}

// ---- F：粗糙度修正 Schlick Fresnel ----
// F0 = ((η-1)/(η+1))²
// F  = F0 + (1-F0) · (1-n·v)^(5·e^(-2.69m)) / (1 + 22.7·m^1.5)
// 物理含义：入射光在水面反射的比例，随 grazing angle 增大
float FresnelSchlickRough(vec3 normal, vec3 viewDir, float roughness, float eta) {
  float F0 = (eta - 1.0) / (eta + 1.0);
  F0 = F0 * F0;
  // float cosNV = max(dot(normal, viewDir), 0.0);
  float cosNV = max(dot(normal, viewDir), 0.1);
  float expo = 5.0 * exp(-FRESNEL_ROUGH_EXP * roughness); // 粗糙度让曲线变缓
  float num = pow(1.0 - cosNV, expo);
  float denom = 1.0 + FRESNEL_ENERGY_K * pow(roughness, FRESNEL_ENERGY_P); // 能量归一化
  return clamp(F0 + (1.0 - F0) * num / denom, 0.0, 1.0);
}

/**
 * 太阳直射的 GGX 微表面镜面项；roughness 与现有 GGX IBL 共用感知粗糙度 r。
 * @remarks
 * [DESIGN-WEIGHT:3][water-direct-specular-contract]
 * alpha=r*r；D=alpha²/(PI*(NdotH²*(alpha²-1)+1)²)。
 * height-correlated Smith visibility 已包含 G/(4*NdotV*NdotL)，末尾只乘一次 NdotL。
 * Fresnel 必须使用 VdotH（光在微表面的入射角），不能误用整个波面的 NdotV。
 * 几何背光或着色背光直接返回零，禁止把负 NdotL 夹成正数后继续照明。
 * 这些保护用于避免 NaN 和背光泄漏，不将峰值任意 clamp 成一片灰白色。
 */
vec3 cookTorranceSpecular(
  vec3 nMeso,
  vec3 nMacro,
  vec3 lightDir,
  vec3 viewDir,
  vec3 lightColor,
  float roughness,
  float eta,
  float shadow
) {
  float NoV = dot(nMeso, viewDir);
  float NoL = dot(nMeso, lightDir);
  if (NoV <= 0.0 || NoL <= 0.0 || dot(nMacro, lightDir) <= 0.0) return vec3(0.0);
  vec3 halfSum = lightDir + viewDir;
  float halfLengthSquared = dot(halfSum, halfSum);
  if (halfLengthSquared <= 1e-8) return vec3(0.0);
  vec3 halfDir = halfSum * inversesqrt(halfLengthSquared);
  float NoH = clamp(dot(nMeso, halfDir), 0.0, 1.0);
  float VoH = clamp(dot(viewDir, halfDir), 0.0, 1.0);
  float r = clamp(roughness, 0.04, 1.0);
  float alpha = r * r;
  float alphaSquared = alpha * alpha;
  // cross(N,H)² 保留镜面轴附近的精度，避免 1-NoH² 的消减误差。
  vec3 NxH = cross(nMeso, halfDir);
  float denominator = dot(NxH, NxH) + NoH * NoH * alphaSquared;
  float D = alphaSquared / (PI * denominator * denominator);
  float lambdaV = NoL * sqrt(NoV * NoV * (1.0 - alphaSquared) + alphaSquared);
  float lambdaL = NoV * sqrt(NoL * NoL * (1.0 - alphaSquared) + alphaSquared);
  float visibility = 0.5 / max(lambdaV + lambdaL, 1e-7);
  float ratio = (eta - 1.0) / (eta + 1.0);
  float F0 = ratio * ratio;
  float F = F0 + (1.0 - F0) * pow(1.0 - VoH, 5.0);
  return max(lightColor, vec3(0.0)) * D * visibility * F * NoL * clamp(shadow, 0.0, 1.0);
}

// ============================================================
// Subsurface Scattering (四项经验模型)
//
// k1：波峰峰值散射（逆光波峰透光）
//   k1 = σ_peak · H · (L·-V)^4 · (0.5 - 0.5·L·N)^3
// k2：视角体散射  k2 = σ_view · (V·N)^2
// k3：方向漫射    k3 = σ_sh   · (N·L)
// k4：环境散射    k4 = ρ_amb  （后面乘 ambientColor）
//
// 合成：
//   scatter = (k1·C_peak + k2·C_scat)·Li/(1+Λ(l))·S̃
//           +  k3·C_scat·Li·S̃
//           +  k4·C_amb
// ============================================================
vec3 subsurfaceScattering(
  vec3 nMeso,
  vec3 L,
  vec3 V,
  float waveHeight,
  vec3 lightColor,
  vec3 ambientColor,
  float shadow,
  float shadowLift,
  float lightMask
) {
  float LdotN = dot(L, nMeso);
  float LdotNegV = max(dot(L, -V), 0.0); // 保证 pow 的底数 ≥ 0 以防 NaN
  float VdotN = max(dot(V, nMeso), 0.0); // 保证 pow 的底数 ≥ 0 以防 NaN
  float NdotL = max(dot(nMeso, L), 0.0); // 保证 pow 的底数 ≥ 0 以防 NaN

  // 物理含义：波面越斜（normal 偏离 +Y 越多）→ 视线穿水路径越短 → 越亮、偏 peak
  // 波平区（缓坡或波顶 / 波谷的"平"处）→ 保持深色 scatter base
  float slopeProxy = clamp(1.0 - dot(nMeso, vec3(0.0, 1.0, 0.0)), 0.0, 1.0); // 波面倾斜度 ∈[0,1]
  // 这一点有多算波峰/陡坡 → 越接近 1，散射色越往青绿（peakColor）混
  // 由 smoothstep(0.02, 0.5, slopeProxy) 的两个阈值控制：
  //  - 下阈 0.02：slopeProxy 超过 0.02（很缓的坡）就开始变绿
  //  - 上阈 0.5：slopeProxy 到 0.5（很陡）就完全是 peakColor
  float waterDepthMask = smoothstep(0.02, 0.5, slopeProxy);
  vec3 scatterColor = mix(uScatterColor, uScatterPeakColor * 0.8, waterDepthMask); // k2/k3
  vec3 peakColor = mix(uScatterPeakColor, uScatterPeakColor * 1.2, waterDepthMask); // k1

  // vec3 scatterColor = uScatterColor;
  // vec3 peakColor = uScatterPeakColor;

  // k1：H 越高、越逆光（L·-V↑）、光越从背面穿来（L·N→-1）时越亮
  float k1 = uWavePeakScatterStrength * waveHeight * pow(LdotNegV, 4.0) * pow(0.5 - 0.5 * LdotN, 3.0);
  // float k1 = uWavePeakScatterStrength * waveHeight * pow(max(0.0, LdotNegV), 4.0) * pow(0.5 - 0.5 * LdotN, 3.0); // deprecated
  k1 = mix(0.0, k1, pow(clamp(vClipDepth, 0.0, 1.0), uDisplaceDepthAttenuation));

  // k2：视线越垂直穿过水体（V·N 大），散射越强
  float k2 = uScatterStrength * pow(VdotN, 2.0);
  // float k2 = uScatterStrength * pow(max(0.0, VdotN), 2.0); // deprecated

  // k3：类 Lambert，随光源入射角变化
  // float k3 = uScatterShadowStrength * clamp(NdotL, 0.3, 1.0);
  float k3 = uScatterShadowStrength * NdotL;

  // k4：恒定环境散射权重
  float k4 = uAmbientDensity;

  // 软化阴影：shadow=0 仍保留 shadowLift 的散射亮度
  float softShadow = clamp(shadow + shadowLift, 0.0, 1.0);

  // prettier-ignore
  vec3 scatter = (k1 * peakColor + k2 * scatterColor)
               * lightColor
               * (1.0 / (1.0 + lightMask))   // 光源端 masking
               * softShadow;

  scatter += k3 * scatterColor * lightColor * softShadow;
  scatter += k4 * ambientColor;
  return scatter;
}

// =====================================================================
// IBL specular（split-sum 近似）
// 物理：∫ L_i · f_spec · cos θ dω
//      ≈ [按 roughness 采 prefilteredEnv] · [BRDF LUT 给的 (scale, bias)]
//
// reflectDir = reflect(-V, N)        view 反射方向，用于 envmap 采样
// uRoughness                         材质粗糙度 ∈ [0, 1]
// NdotV                              视角与法线夹角余弦
// F0                                 水的菲涅尔基色（n=1.33 推出 ≈ 0.02）
// =====================================================================
vec3 calEnvReflect(vec3 normal, vec3 viewDir, vec3 reflectDir, float roughness) {
  if (uUseEnvironmentMap != 1) return vec3(0.0);

  roughness = clamp(roughness, 0.04, 1.0);
  float NdotV = clamp(dot(normal, viewDir), 0.0, 1.0);

  // ---- 1) 按 roughness 选 mip level ----
  // mip 0 = 完全镜面、mip max = 完全粗糙
  float lod = roughness * uMaxReflectionLod;
  vec3 prefilteredColor = textureCubeLodEXT(uPrefilteredEnvMap, reflectDir, lod).rgb;

  // ---- 2) 从 LUT 查 BRDF 积分的 (scale, bias) ----
  vec2 envBRDF = texture2D(uBRDFLUT, vec2(NdotV, roughness)).rg;

  // ---- 3) Fresnel F0：水的折射率 ----
  // n ≈ 1.33 → F0 = ((n-1)/(n+1))² ≈ 0.02
  vec3 F0 = vec3(waterOpticsF0());

  // ---- 4) split-sum 合成 ----
  // iblSpec = prefilteredColor · (F0 · scale + bias)
  // [DESIGN-WEIGHT:3][water-optics-fresnel-single-application]
  // split-sum 已包含 Fresnel，调用方不能再把返回值乘一次完整 F。
  return prefilteredColor * (F0 * envBRDF.x + envBRDF.y) * uEnvirLightStrength;
}

// ============================================================
// Foam mask：从 4 层 cascade 的 displacement.a 加权求和
// Jacobian 描述“局部压缩”，理论上 J≤0 才会破碎产生泡沫，
// 但实际渲染中用 J < bias 提前触发，从而得到稳定、连续且视觉合理的泡沫分布
// ============================================================
float calcFoamMaskByLayerSize(float shadow) {
  // float foam =
  //   uLayerContribute0 * texture2DLodEXT(uDisplacementMap0, vSampleWorldXZ / uLayerSize0, 0.0).a +
  //   uLayerContribute1 * texture2DLodEXT(uDisplacementMap1, vSampleWorldXZ / uLayerSize1, 0.0).a +
  //   uLayerContribute2 * texture2DLodEXT(uDisplacementMap2, vSampleWorldXZ / uLayerSize2, 0.0).a +
  //   uLayerContribute3 * texture2DLodEXT(uDisplacementMap3, vSampleWorldXZ / uLayerSize3, 0.0).a;

  float foam =
    uLayerContribute0 * texture2D(uDisplacementMap0, vSampleWorldXZ / uLayerSize0).a +
    uLayerContribute1 * texture2D(uDisplacementMap1, vSampleWorldXZ / uLayerSize1).a +
    uLayerContribute2 * texture2D(uDisplacementMap2, vSampleWorldXZ / uLayerSize2).a +
    uLayerContribute3 * texture2D(uDisplacementMap3, vSampleWorldXZ / uLayerSize3).a;
  foam = clamp(foam, 0.0, 1.0);
  // 阴影软化
  foam *= clamp(shadow + uShadowIntensity, 0.0, 1.0);
  return foam;
}

/**
 * 将原有泡沫历史与两种尺度的纹理交成覆盖；黑色纹理空洞必须完全露出水面。
 * @remarks
 * [DESIGN-WEIGHT:3][water-foam-texture-holes]
 * 纹理在此是覆盖遮罩，不作为 RGB 表面颜色，因此不做颜色解码。
 * 使用未偏移的采样坐标使纹理随该水面参数点移动；这不是泡沫速度场输运。
 * 第二组 UV 旋转并缩放，降低规则平铺；它不保证数学意义上的非重复纹理。
 */
float evaluateWaterFoamCoverage() {
  float history = calcFoamMaskByLayerSize(1.0);
  float threshold = max(uFoamCoverageThreshold, 0.0);
  float mask = smoothstep(threshold, threshold + max(uFoamCoverageSoftness, 0.001), history);
  vec2 uv = vSampleWorldXZ * uFoamUVScale;
  vec2 coarseUV =
    mat2(
       0.8, -0.6,
       0.6,  0.8
    ) *
      uv *
      0.23 +
    vec2(0.37, 0.61);
  vec3 grain = texture2D(uFoamMap, uv).rgb * texture2D(uFoamMap, coarseUV).rgb;
  // 两张灰度遮罩相乘会显著压暗；平方根只重映射覆盖对比，不是颜色 gamma 解码。
  float detail = smoothstep(0.12, 0.6, sqrt(max(dot(grain, vec3(0.2126, 0.7152, 0.0722)), 0.0)));
  return clamp(mask * detail * max(uFoamCoverageStrength, 0.0), 0.0, 1.0);
}

#ifdef OCEAN_OPEN_WATER
// Map a world-space horizontal ray step back to wave sampling coordinates.
vec3 openWaterScatter(vec3 macroNormal, vec3 viewDir, vec3 sunDir) {
  vec3 ray = refract(-viewDir, normalize(uNormalMatrix * macroNormal), 1.0 / uRefractiveIndex);
  vec2 stepXZ = ray.xz / max(-ray.y, 0.32);
  vec2 dx = dFdx(vWorldPosition.xz), dy = dFdy(vWorldPosition.xz);
  vec2 dqdx = dFdx(vSampleWorldXZ), dqdy = dFdy(vSampleWorldXZ);
  float det = dx.x * dy.y - dx.y * dy.x;
  vec2 stepQ = stepXZ;
  if (abs(det) > 1e-8) {
    vec2 axes = vec2(stepXZ.x*dy.y-stepXZ.y*dy.x, dx.x*stepXZ.y-dx.y*stepXZ.x)/det;
    stepQ = dqdx*axes.x + dqdy*axes.y;
  }
  stepQ *= min(1.0, 3.0 / max(0.0001,length(stepQ)));
  vec2 uv = vSampleWorldXZ / uEmeraldDomainSize;
  vec2 nearLight = texture2D(uEmeraldMask, uv + 0.95 * stepQ / uEmeraldDomainSize).rg;
  vec2 deepLight = texture2D(uEmeraldMask, uv + 2.9 * stepQ / uEmeraldDomainSize).rg;
  vec2 through = 0.4 * nearLight + 0.6 * deepLight;
  float forwardScatter = 0.27 + 0.73 * pow(max(dot(-viewDir,sunDir),0.0),2.0);
  vec3 sky = textureCubeLodEXT(uPrefilteredEnvMap, vec3(0.0,1.0,0.0), uMaxReflectionLod).rgb * uEnvirLightStrength;
  float solar = uOpticsUseSunScatter == 1 ? 2.25 * forwardScatter * through.x*through.x / (through.x+0.035) : 0.0;
  vec3 light = uOpticsScatteringAlbedo * (solar*uLightRadiance + 5.25*sky*through.y*through.y/(through.y+0.014));
  const vec3 luma = vec3(0.2126,0.7152,0.0722);
  light *= 0.58 + 0.46*smoothstep(0.025,0.11,dot(light,luma));
  return max(uLocalEmeraldStrength,0.0) * mix(vec3(dot(light,luma)),light,0.20);
}

// Estimate the missing light from neighbouring water for a below-horizon reflection.
vec3 neighbourReflection(vec3 ray, float cosine, float roughness, vec3 waterRadiance) {
  if (uUseEnvironmentMap == 0 || ray.y >= 0.0) return vec3(0.0);
  float elevation = clamp(-ray.y,0.0,1.0);
  vec3 up = normalize(vec3(ray.x,max(0.06,elevation),ray.z));
  float lod = roughness*uMaxReflectionLod;
  vec3 sky = textureCubeLodEXT(uPrefilteredEnvMap,up,min(uMaxReflectionLod,lod+0.8)).rgb;
  vec3 lower = textureCubeLodEXT(uPrefilteredEnvMap,ray,lod).rgb;
  float f0 = waterOpticsF0();
  float grazing = 0.5*(pow(1.0-0.50*elevation,5.0)+pow(1.0-min(1.0,1.18*elevation+0.02),5.0));
  vec3 adjacent = mix(max(waterRadiance,vec3(0.0)),sky,f0+(1.0-f0)*grazing);
  vec2 brdf = texture2D(uBRDFLUT,vec2(clamp(cosine,0.0,1.0),roughness)).rg;
  return max(vec3(0.0),adjacent-lower)*(f0*brdf.x+brdf.y)*uEnvirLightStrength*smoothstep(0.012,0.13,elevation);
}
#endif

void main() {
  // 1. 沿用 FFT 法线及原有远近过渡，先隔离水体光学的影响。
  SurfaceData surf = calcSurfaceByLayerSize();
  // 隐式导数纹理采样在逐片元 return 前执行；诊断和 Composite 共用同一份覆盖。
  float foamCoverage = 0.0;
#ifndef OCEAN_OPEN_WATER
  if (uUseFoam == 1 || uOpticsDebugMode == 14 || uOpticsDebugMode == 20) foamCoverage = evaluateWaterFoamCoverage();
#endif
  // 原始历史也在任何逐片元提前返回之前采样，保留 texture2D 的合法隐式导数。
  float foamHistory = uOpticsDebugMode == 19 ? calcFoamMaskByLayerSize(1.0) : 0.0;
  vec3 nMacro = vec3(0.0, 1.0, 0.0);
  vec3 normal = mix(surf.macroNormal, surf.normal, pow(clamp(vClipDepth, 0.0, 1.0), uDisplaceDepthAttenuation));
  normal = normalize(uNormalMatrix * normal);

  vec3 viewDirection = normalize(uCameraPos - vWorldPosition);

  /**
 * * 从位移后的真实三角形取得几何法线，FFT 梯度只提供着色细节。
 *    * [DESIGN-WEIGHT:3][water-optics-geometric-normal-orientation]
 *    * 屏幕导数须在所有片元一致执行，放在任何逐片元 return 之前。
 *    * 当前海面以变换后的 +Y 为空气侧参考，不把 gl_FrontFacing 当作介质标识。
 *    * TODO(water-optics-overturned-surface): 翻卷、背面及水下观察需要显式介质侧定义；
 *    * 当前保留无效诊断，不能使用 abs(dot) 或翻转观察方向假装已经支持这些情况。
 */
  vec3 airReferenceNormal = normalize(uNormalMatrix * nMacro);
  vec3 geometricCross = cross(dFdx(vWorldPosition), dFdy(vWorldPosition));
  float geometricLengthSquared = dot(geometricCross, geometricCross);
  vec3 geometricNormal =
    geometricLengthSquared > 1e-20
      ? geometricCross * inversesqrt(geometricLengthSquared)
      : airReferenceNormal;
  if (dot(geometricNormal, airReferenceNormal) < 0.0) geometricNormal = -geometricNormal;
  bool geometryValid = geometricLengthSquared > 1e-20 && dot(geometricNormal, viewDirection) > 0.0;
  if (!surf.validNormal) normal = geometricNormal;
  normal = constrainWaterShadingNormal(normal, geometricNormal, viewDirection);

  vec3 lightDirection = normalize(uLightDir);
  vec3 reflectionDirection = normalize(reflect(-viewDirection, normal));

  // 2. 所有片元先求光学结果，之后才允许逐片元提前 return。
  WaterOpticsResult optics = evaluateWaterOptics(vWorldPosition, normal, viewDirection);
  if (!geometryValid || !optics.valid) {
    // 普通画面丢弃不支持的片元，让既有背景保留；不能伪造“有效水体”颜色。
    // 诊断视图继续明确标出无效几何/求交，方便定位，不能借此宣称支持水下或翻卷。
    if (uOpticsDebugMode == 0) discard;
    gl_FragColor = vec4(1.0, 0.0, 1.0, 1.0);
    return;
  }

  WaterSunScatterResult sunScatter = evaluateWaterSunScatter(
    optics,
#ifdef OCEAN_OPEN_WATER
    0.0, // Bulk sunlight. Local departures come from the measured wave paths below.
#else
    vWaveHeight,
#endif
    airReferenceNormal,
    lightDirection,
    uLightRadiance
  );
#ifdef OCEAN_OPEN_WATER
  vec3 crestScatter = openWaterScatter(surf.macroNormal, viewDirection, lightDirection);
#else
  vec3 crestScatter = evaluateWaterCrestScatter(
    surf.jacobian,
    normal,
    viewDirection,
    lightDirection,
    airReferenceNormal,
    uLightRadiance
  );
#endif
  vec3 underwaterRadiance = optics.underwaterRadiance + sunScatter.radiance + crestScatter;
  #if defined(OCEAN_LOCAL_EMERALD) && !defined(OCEAN_OPEN_WATER)
  vec2 emeraldBranches = texture2D(uEmeraldMask, vSampleWorldXZ / uEmeraldDomainSize).rg;
  float emeraldMask = 1.0 - (1.0 - 0.5 * emeraldBranches.r) * (1.0 - emeraldBranches.g);
  vec3 emeraldDelta = evaluateLocalEmerald(optics, sunScatter, airReferenceNormal, lightDirection, uLightRadiance);
  underwaterRadiance += max(uLocalEmeraldStrength, 0.0) * emeraldMask * emeraldDelta;
  if (uOpticsDebugMode == 19) {
    gl_FragColor = vec4(emeraldBranches, 0.0, 1.0);
    return;
  }
  #endif
  if (uOpticsDebugMode == 18) {
    gl_FragColor = vec4(displayWaterOpticsRadiance(crestScatter), 1.0);
    return;
  }

  // 3. 数值诊断直接显示比例；不做曝光或 tone mapping。
  if (uOpticsDebugMode == 1) {
    gl_FragColor = vec4(vec3(clamp(optics.pathLength / 30.0, 0.0, 1.0)), 1.0);
    return;
  }
  if (uOpticsDebugMode == 2) {
    gl_FragColor = vec4(optics.transmittance, 1.0);
    return;
  }
  float interfaceFresnel = waterOpticsFresnel(normal, viewDirection);
  // 诊断与最终合成共用这一份值，避免诊断图好看但 Composite 用了另一条计算路径。
  vec3 waterToCamera = (1.0 - interfaceFresnel) * underwaterRadiance;
  if (uOpticsDebugMode == 6) {
    gl_FragColor = vec4(vec3(interfaceFresnel), 1.0);
    return;
  }
  if (uOpticsDebugMode == 17) {
    gl_FragColor = vec4(displayWaterOpticsRadiance(waterToCamera), 1.0);
    return;
  }

  // 4. 太阳和 IBL 共用 GGX 感知粗糙度；泡沫不暗中改变纯水的粗糙度。
  float waterRoughness = waterVarianceRoughness(uRoughness, surf.slopeVariance);
  if (uOpticsDebugMode == 15) {
    gl_FragColor = vec4(vec3(clamp(surf.slopeVariance, 0.0, 1.0)), 1.0);
    return;
  }
  if (uOpticsDebugMode == 16) {
    gl_FragColor = vec4(vec3(waterRoughness), 1.0);
    return;
  }
  vec3 sunNormal = normal;
  if (uUseCompleteDerivatives == 1) {
    // The sun's own short-wave scale follows the distance mask inside the model.
    vec3 sunWorld = surf.validNormal ? normalize(uNormalMatrix * surf.sunNormal) : geometricNormal;
    sunNormal = constrainWaterShadingNormal(sunWorld, geometricNormal, viewDirection);
  }
#ifdef OCEAN_OPEN_WATER
  float sunRoughness = clamp(uRoughness,0.04,1.0);
#else
  float sunRoughness = waterRoughness;
#endif
  vec3 directReflection = cookTorranceSpecular(
    sunNormal,
    geometricNormal,
    lightDirection,
    viewDirection,
    uLightRadiance,
    sunRoughness,
    uRefractiveIndex,
    1.0
  );
  vec3 environmentReflection = calEnvReflect(normal, viewDirection, reflectionDirection, waterRoughness);
#ifdef OCEAN_OPEN_WATER
  environmentReflection += neighbourReflection(reflectionDirection,dot(normal,viewDirection),waterRoughness,optics.underwaterRadiance);
#endif
  vec3 reflectedRadiance = directReflection + environmentReflection;

  // 5. 辐亮度诊断需要显示变换，但不叠加泡沫或空气雾。
  if (uOpticsDebugMode == 3) {
    gl_FragColor = vec4(displayWaterOpticsRadiance(optics.bottomRadiance), 1.0);
    return;
  }
  if (uOpticsDebugMode == 4) {
    gl_FragColor = vec4(displayWaterOpticsRadiance(underwaterRadiance), 1.0);
    return;
  }
  if (uOpticsDebugMode == 5) {
    gl_FragColor = vec4(displayWaterOpticsRadiance(reflectedRadiance), 1.0);
    return;
  }
  if (uOpticsDebugMode == 7) {
    gl_FragColor = vec4(displayWaterOpticsRadiance(environmentReflection), 1.0);
    return;
  }
  if (uOpticsDebugMode == 8) {
    gl_FragColor = vec4(displayWaterOpticsRadiance(directReflection), 1.0);
    return;
  }
  if (uOpticsDebugMode == 9) {
    gl_FragColor = vec4(displayWaterOpticsRadiance(optics.transmittance * optics.bottomRadiance), 1.0);
    return;
  }
  if (uOpticsDebugMode == 10) {
    vec3 scatteredRadiance =
      (vec3(1.0) - optics.transmittance) * max(uOpticsDeepScatterRadiance, vec3(0.0)) +
      sunScatter.radiance +
      crestScatter;
    gl_FragColor = vec4(displayWaterOpticsRadiance(scatteredRadiance), 1.0);
    return;
  }
  if (uOpticsDebugMode == 11) {
    gl_FragColor = vec4(displayWaterOpticsRadiance(sunScatter.radiance), 1.0);
    return;
  }
  if (uOpticsDebugMode == 12) {
    gl_FragColor = vec4(vec3(sunScatter.crestWeight), 1.0);
    return;
  }
  if (uOpticsDebugMode == 13) {
    gl_FragColor = vec4(vec3(clamp(sunScatter.lightPathLength / 10.0, 0.0, 1.0)), 1.0);
    return;
  }
  if (uOpticsDebugMode == 14) {
    gl_FragColor = vec4(vec3(foamCoverage), 1.0);
    return;
  }
  if (uOpticsDebugMode == 19) {
    gl_FragColor = vec4(vec3(foamHistory), 1.0);
    return;
  }

  // 6. 反射已包含各自的 Fresnel；这里只对水下贡献使用 1-F。
  vec3 color = reflectedRadiance + waterToCamera;

  // 7. 不透明泡沫覆盖水体；与透明水面的镜面反射是两种不同的受光方式。
#ifndef OCEAN_OPEN_WATER
  if (uUseFoam == 1 || uOpticsDebugMode == 20) {
    vec3 foamAmbient = textureCubeLodEXT(uPrefilteredEnvMap, normal, uMaxReflectionLod).rgb;
    float NdotL = max(dot(normal, lightDirection), 0.0);
    // 太阳使用 Lambert 的 1/PI；最粗环境 mip 只是环境漫射的近似，不是完整辐照度卷积。
    vec3 foamRadiance =
      uFoamColor * (max(uLightRadiance, vec3(0.0)) * NdotL / PI + foamAmbient * max(uEnvirLightStrength, 0.0));
    if (uOpticsDebugMode == 20) {
      gl_FragColor = vec4(displayWaterOpticsRadiance(foamCoverage * foamRadiance), 1.0);
      return;
    }
    color = mix(color, foamRadiance, foamCoverage);
  }

#endif

  // 8. 空气雾的距离与折射后的水中光程是两个不同的量。
  if (uUseFog == 1) {
    float cameraDistance = length(uCameraPos - vWorldPosition);
    float fogFactor = 1.0 - exp(-pow(cameraDistance * uFogDensity, uFogPower));
    color = mix(color, uFogColor, fogFactor);
  }

  // 9. 水下颜色已在本片元内完成合成，alpha=1，不依赖透明混合。
  gl_FragColor = vec4(displayWaterOpticsRadiance(color), 1.0);
}
