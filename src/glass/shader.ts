/*
 * 柔光玻璃主体着色器，移植自 softglass 的 SoftGlassBodyShader + GlassShaderCommon（Apache-2.0 参考实现）。
 *
 * SkSL → GLSL ES 3.00 的对应关系：
 *   float2/3/4 → vec2/3/4，half4 → vec4，`uniform shader` → `uniform sampler2D`，
 *   `shader.eval(texel)` → `texture(s, texel / texSize)`（参考实现用 LINEAR + CLAMP），
 *   `main(float2 fragCoord)` → 顶点着色器传下来的 `vLocal`（y 向下，与 Skia 局部系一致），
 *   预乘输出与参考实现一致：`vec4(rgb * a, a)`。
 *
 * 采样源是桌面壁纸的七级金字塔：refractionCol 取当前模糊档对应的两级混合，
 * bigCol 固定取最粗一级。几何量全部是物理像素。
 */

export const GLASS_VERTEX = `#version 300 es
precision highp float;

in vec2 aPos;
uniform vec4 uRect;    // 面板在 GL 画布上的矩形：x, y, w, h（y 向下）
uniform vec2 uCanvas;  // GL 画布尺寸
out vec2 vLocal;       // 面板局部坐标（y 向下），与 Skia 的 fragCoord 同义

void main() {
  vec2 px = uRect.xy + aPos * uRect.zw;
  vLocal = aPos * uRect.zw;
  vec2 ndc = vec2(px.x / uCanvas.x * 2.0 - 1.0, 1.0 - px.y / uCanvas.y * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`

const G2_SDF_HELPERS = `
vec2 g2Cubic(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  float mt = 1.0 - t;
  return mt * mt * mt * p0 + 3.0 * mt * mt * t * p1 + 3.0 * mt * t * t * p2 + t * t * t * p3;
}

vec2 g2CubicD1(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  float mt = 1.0 - t;
  return 3.0 * (mt * mt * (p1 - p0) + 2.0 * mt * t * (p2 - p1) + t * t * (p3 - p2));
}

vec2 g2CubicD2(vec2 p0, vec2 p1, vec2 p2, vec2 p3, float t) {
  return 6.0 * ((1.0 - t) * (p2 - 2.0 * p1 + p0) + t * (p3 - 2.0 * p2 + p1));
}

void g2CubicHit(vec2 q, vec2 p0, vec2 p1, vec2 p2, vec2 p3, out vec2 hit, out vec2 tan) {
  float t = 0.5;
  for (int i = 0; i < 6; i++) {
    vec2 b = g2Cubic(p0, p1, p2, p3, t);
    vec2 d1 = g2CubicD1(p0, p1, p2, p3, t);
    vec2 d2 = g2CubicD2(p0, p1, p2, p3, t);
    float f = dot(b - q, d1);
    float fp = dot(d1, d1) + dot(b - q, d2);
    if (fp < 1e-6) { break; }
    t = clamp(t - f / fp, 0.0, 1.0);
  }
  hit = g2Cubic(p0, p1, p2, p3, t);
  tan = g2CubicD1(p0, p1, p2, p3, t);
}

void g2Offer(vec2 q, vec2 hit, vec2 n, inout float best, inout vec2 bq, inout vec2 bn) {
  float d = length(q - hit);
  if (d < best) { best = d; bq = hit; bn = n; }
}
`

const G2_CORNER_SDF = `
float g2CornerSd(vec2 q, out vec2 nrm) {
  float best = 1e20;
  vec2 bq = vec2(0.0);
  vec2 bn = vec2(0.0, -1.0);
  vec2 n;

  g2Offer(q, vec2(max(q.x, uExt.x), 0.0), vec2(0.0, -1.0), best, bq, bn);
  g2Offer(q, vec2(0.0, max(q.y, uExt.y)), vec2(-1.0, 0.0), best, bq, bn);

  vec2 hit;
  vec2 tan;
  g2CubicHit(q, vec2(uExt.x, 0.0), uBezA.xy, uBezA.zw, uEnds.xy, hit, tan);
  n = vec2(-tan.y, tan.x) / max(length(tan), 1e-6);
  g2Offer(q, hit, n, best, bq, bn);

  g2CubicHit(q, uEnds.zw, uBezB.xy, uBezB.zw, vec2(0.0, uExt.y), hit, tan);
  n = vec2(-tan.y, tan.x) / max(length(tan), 1e-6);
  g2Offer(q, hit, n, best, bq, bn);

  vec2 v = q - uArc.xy;
  float rr = max(length(v), 1e-6);
  vec2 vs = uEnds.xy - uArc.xy;
  vec2 ve = uEnds.zw - uArc.xy;
  bool inSpan = (vs.x * v.y - vs.y * v.x) <= 0.0 && (v.x * ve.y - v.y * ve.x) <= 0.0;
  if (inSpan) {
    g2Offer(q, uArc.xy + v / rr * uArc.z, v / rr, best, bq, bn);
  } else if (length(q - uEnds.xy) <= length(q - uEnds.zw)) {
    g2Offer(q, uEnds.xy, v / rr, best, bq, bn);
  } else {
    g2Offer(q, uEnds.zw, v / rr, best, bq, bn);
  }

  nrm = bn;
  return dot(q - bq, bn) < 0.0 ? -best : best;
}
`

const G2_CAPSULE_SDF = `
float capsuleEndSd(vec2 q, out vec2 nrm) {
  float best = 1e20;
  vec2 bq = vec2(0.0);
  vec2 bn = vec2(0.0, 1.0);
  float r = uCapR;

  g2Offer(q, vec2(max(q.x, uCapEdge), r), vec2(0.0, 1.0), best, bq, bn);

  vec2 hit;
  vec2 tan;
  g2CubicHit(q, vec2(uCapEdge, r), uCapBez.xy, uCapBez.zw, uCapA, hit, tan);
  g2Offer(q, hit, vec2(tan.y, -tan.x) / max(length(tan), 1e-6), best, bq, bn);

  float rr = max(length(q), 1e-6);
  vec2 ae = vec2(-r, 0.0);
  bool inSpan = (uCapA.x * q.y - uCapA.y * q.x) >= 0.0 && (q.x * ae.y - q.y * ae.x) >= 0.0;
  if (inSpan) {
    g2Offer(q, q / rr * r, q / rr, best, bq, bn);
  } else if (length(q - uCapA) <= length(q - ae)) {
    g2Offer(q, uCapA, q / rr, best, bq, bn);
  } else {
    g2Offer(q, ae, q / rr, best, bq, bn);
  }

  nrm = bn;
  return dot(q - bq, bn) < 0.0 ? -best : best;
}
`

const GLASS_SDF = `
uniform vec2 uExt;
uniform vec4 uBezA;
uniform vec4 uBezB;
uniform vec4 uEnds;
uniform vec4 uArc;
uniform float uCapsule;
uniform float uCapEdge;
uniform vec4 uCapBez;
uniform vec2 uCapA;
uniform float uCapR;
uniform float uCapAxis;
` + G2_SDF_HELPERS + G2_CORNER_SDF + G2_CAPSULE_SDF + `
float glassSd(vec2 p, vec2 halfSize, float reach, out vec2 nrm) {
  if (uCapsule > 0.5) {
    bool vert = uCapAxis > 0.5;
    vec2 ps = vert ? p.yx : p;
    vec2 hs = vert ? halfSize.yx : halfSize;
    vec2 q = vec2(hs.x - uCapR - abs(ps.x), abs(ps.y));
    vec2 ln;
    float sd = capsuleEndSd(q, ln);
    vec2 n = vec2(ps.x < 0.0 ? ln.x : -ln.x, ps.y < 0.0 ? -ln.y : ln.y);
    nrm = vert ? n.yx : n;
    return sd;
  }
  vec2 ab = halfSize - abs(p);
  if (ab.x > uExt.x + reach) {
    nrm = vec2(0.0, p.y < 0.0 ? -1.0 : 1.0);
    return -ab.y;
  }
  if (ab.y > uExt.y + reach) {
    nrm = vec2(p.x < 0.0 ? -1.0 : 1.0, 0.0);
    return -ab.x;
  }
  vec2 ln;
  float sd = g2CornerSd(ab, ln);
  nrm = vec2(p.x < 0.0 ? ln.x : -ln.x, p.y < 0.0 ? ln.y : -ln.y);
  return sd;
}
`

const GLASS_LIQUID = `
uniform float uLiquid;
uniform float uLiquidAmountPx;
uniform float uLiquidDepth;
uniform float uLiquidDispersion;
uniform float uLiquidInnerX;

float liquidEdgeGate(float x) {
  if (uLiquid <= 0.5) { return 1.0; }
  return 1.0 - smoothstep(uLiquidInnerX * 0.55, uLiquidInnerX, x);
}

// 液态玻璃倒角：t = 0 在轮廓线上、t = 1 在倒角带内缘。
// 位移量在轮廓处最大、到内缘平滑归零（smoothstep 镜头剖面），方向 = 外法线 + 径向牵拉。
vec2 liquidRefractOffset(vec2 p, vec2 nrm, float t) {
  float f = 1.0 - clamp(t, 0.0, 1.0);
  float mag = f * f * (3.0 - 2.0 * f);
  vec2 radial = p / max(length(p), 1e-3);
  vec2 dir = nrm + uLiquidDepth * radial;
  return -mag * uLiquidAmountPx * dir / max(length(dir), 1e-4);
}
`

const GLASS_WALLPAPER = `
const vec3 GLASS_LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 sampleCoarse(vec2 texPx) {
  vec2 t = clamp(texPx * uLevelScaleCoarse, vec2(0.5), uTexSizeCoarse - 0.5);
  return texture(uWallpaperCoarse, t / uTexSizeCoarse).rgb;
}

vec3 sampleLevel(vec2 texPx) {
  vec2 ta = clamp(texPx * uLevelScaleA, vec2(0.5), uTexSizeA - 0.5);
  vec3 a = texture(uWallpaperA, ta / uTexSizeA).rgb;
  if (uBlendT <= 0.0) { return a; }
  vec2 tb = clamp(texPx * uLevelScaleB, vec2(0.5), uTexSizeB - 0.5);
  vec3 b = texture(uWallpaperB, tb / uTexSizeB).rgb;
  return mix(a, b, uBlendT);
}
`

const GLASS_COLOR_PROCESS = `
uniform vec3 uDarkerColor;
uniform float uBodyDensity;

float glassLuma(vec3 c) { return dot(c, GLASS_LUMA); }

vec3 glassDarker(vec3 c) {
  float k = mix(0.0, uDarker, smoothstep(uDarkerRange.x, uDarkerRange.y, glassLuma(c)));
  return mix(c, uDarkerColor, k);
}

vec3 glassAdjust(vec3 c, float sat, float bri) {
  float l = dot(c, vec3(0.2125, 0.7153, 0.0721));
  return mix(vec3(l), c, sat) + bri;
}

vec4 processGlassColor(vec3 refractCol, vec3 bigCol) {
  vec3 c = glassDarker(refractCol);
  float l = clamp(glassLuma(c), 0.0, 1.0);
  float lc = ((uLuminance.x * l + uLuminance.y) * l + uLuminance.z) * l + uLuminance.w;
  float curve = clamp(lc, 0.0, 1.0) / max(l, 0.01) * smoothstep(0.0, 0.1, l);
  c = c * mix(1.0, curve, uLuminanceAmount);
  c = glassAdjust(c, uSaturation, uBrightness);

  vec3 b = glassDarker(bigCol);
  b = glassAdjust(b, uBgSat, uBgBri);
  b = mix(b, vec3(1.0), uInnerWhite);

  float lumin = clamp(glassLuma(b), 0.0, 1.0);
  float tBurn = (uBurn <= 0.0) ? 1.0 : pow(lumin, uBurn);
  tBurn -= 0.5;
  float ratio = 0.8 * mix(lumin, 1.0, 1.587 * tBurn * tBurn * tBurn + 0.5) * uBodyDensity;

  vec3 gcr = mix(vec3(1.0), b, ratio);
  float m = (gcr.r + gcr.g + gcr.b) / 3.0;
  float gmask = smoothstep(0.0, 0.4, length(b - vec3(m)));
  gcr = mix(vec3(m), gcr, gmask);
  gcr = mix(gcr, uGlassColor.rgb, uGlassColor.a);

  float im = uInnerMix * ratio;
  c = mix(c * gcr, gcr, im);
  return vec4(clamp(c, vec3(0.0), vec3(1.0)), 1.0);
}
`

const GLASS_BODY_UNIFORMS = `
uniform vec2 uSize;
uniform vec2 uOrigin;

uniform sampler2D uWallpaperA;
uniform sampler2D uWallpaperB;
uniform sampler2D uWallpaperCoarse;
uniform vec4 uTexMap;
uniform vec2 uTexSizeA;
uniform vec2 uTexSizeB;
uniform vec2 uTexSizeCoarse;
uniform float uLevelScaleA;
uniform float uLevelScaleB;
uniform float uLevelScaleCoarse;
uniform float uBlendT;
uniform float uBackdropGain;

uniform float uEdgePx;
uniform float uEdgePow;
uniform float uInvEdgePow;
uniform float uThicknessPx;
uniform float uReflectOffsetPx;
uniform float uIOR;
uniform float uReflStrength;
uniform float uReflLighten;
uniform float uColorPow;
uniform vec4 uGlassColor;
uniform float uAlpha;
uniform float uHit;
uniform float uInnerBottom;
uniform float uEdgeHighlight;
uniform float uLightFalloff;
uniform vec3 uLightDir;
uniform float uAngleK;
uniform float uLightIntensity;
uniform float uLightOpposite;
uniform float uUnshade;
uniform float uUsePowGate;
uniform float uDebug;
uniform float uNmlZAAThreshold;

uniform float uDarker;
uniform vec2 uDarkerRange;
uniform vec4 uLuminance;
uniform float uLuminanceAmount;
uniform float uSaturation;
uniform float uBrightness;
uniform float uBgSat;
uniform float uBgBri;
uniform float uInnerWhite;
uniform float uInnerMix;
uniform float uBurn;
uniform float uSpecStrength;
uniform float uRimPx;
uniform float uVeilCut;
uniform float uIris;
uniform float uLens;
uniform float uOverlay;
uniform float uFilmAlpha;
uniform float uEdgeGlow;
uniform float uPrism;
uniform vec3 uPointer;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
`

const GLASS_BODY = `
float smooth5Map(float t) {
  t = mix(0.5, 1.0, t);
  t = clamp(t, 0.0, 1.0);
  t = t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  return (t - 0.5) * 2.0;
}

vec2 circleAt(float x) {
  float s = sqrt(clamp(x, 0.0, 1.0));
  float sr = max(s, 1e-2);
  float u = 0.5 + 0.5 * sr;
  return vec2(smooth5Map(s), 15.0 * u * u * (1.0 - u) * (1.0 - u) / sr);
}

float luma(vec3 c) { return dot(c, LUMA); }

// 预乘 alpha 的「盖在上面」：acc / a 进、acc / a 出；c 是非预乘颜色。
void glassOver(inout vec3 acc, inout float a, vec3 c, float sa) {
  sa = clamp(sa, 0.0, 1.0);
  acc = c * sa + acc * (1.0 - sa);
  a = sa + a * (1.0 - sa);
}

vec3 miRefract(vec3 I, vec3 N, float eta) {
  float d = dot(N, I);
  float k = 1.0 - eta * eta * (1.0 - d * d);
  if (k < 0.0) { return vec3(0.0); }
  return eta * I - (eta * d + sqrt(k)) * N;
}

vec4 hsvv(vec4 col, float lighten) {
  float v = luma(col.rgb);
  float w = smoothstep(0.0, 0.5, v);
  float k = mix(1.0 - v, v, w);
  float g = 1.0 + smoothstep(0.0, 1.0, lighten) * mix(0.75, 0.4, w);
  return vec4((col.rgb + k) * g - k, col.a);
}

float dynamicAdd(vec3 color) {
  return mix(0.5, mix(0.5, 1.0, smoothstep(0.2, 1.0, distance(vec3(1.0), color))), luma(color));
}

vec3 addLight(vec3 color, vec3 lightColor, float strength) {
  float w = 0.3 + 0.7 * clamp(1.9 - 2.15 * luma(color), 0.0, 1.0);
  return color + lightColor * strength * w;
}

float calculateLighting(vec3 normal, vec3 lightDir, float intensity) {
  float d = dot(normal, lightDir);
  float angleFactor = clamp(1.0 - sqrt(max(1.0 - d, 0.0)) * uAngleK, 0.0, 1.0);
  return max(d, 0.0) * intensity * angleFactor;
}

vec4 processLighting(vec4 color, vec3 normal, float x, float falloffEnd) {
  vec3 lightNormal = vec3(normal.x, -normal.y, normal.z);
  float l1 = calculateLighting(lightNormal, uLightDir, uLightIntensity);
  float l2 = calculateLighting(lightNormal, uLightDir * vec3(-1.0, -1.0, 1.0), uLightOpposite);
  float lightRatio = dynamicAdd(color.rgb);
  float mask = (falloffEnd >= 0.999)
    ? 1.0
    : 1.0 - smoothstep(0.0, max(falloffEnd, 1e-3), x);
  float lightenParam = (l1 + l2) * 2.0 * lightRatio * mask;
  return hsvv(color, lightenParam);
}

// 色散：红绿蓝三个通道按略不同的折射量取样（蓝光弯得最多），在明暗交界的边缘带出彩虹描边。
vec3 sampleLiquid(vec2 texPx, float texK, vec2 p, vec2 nrm, float t) {
  vec2 offset = liquidRefractOffset(p, nrm, t) * texK;
  float d = clamp(uLiquidDispersion, 0.0, 0.45);
  vec3 c;
  c.r = sampleLevel(texPx + offset * (1.0 - d)).r;
  c.g = sampleLevel(texPx + offset).g;
  c.b = sampleLevel(texPx + offset * (1.0 + d)).b;
  return c;
}

// 柔和的虹彩色带：一圈 cos 三通道相位差即可得到连续的黄橙红蓝紫。
vec3 spectralTint(float t) {
  return 0.5 + 0.5 * cos(6.2831853 * (t + vec3(0.0, 0.33, 0.67)));
}

in vec2 vLocal;
out vec4 fragColor;

void main() {
  vec2 fragCoord = vLocal;
  vec2 halfSize = uSize * 0.5;
  vec2 p = fragCoord - halfSize;
  vec2 nrm;
  float sd = glassSd(p, halfSize, uEdgePx + 2.0, nrm);
  if (sd > 0.0) { fragColor = vec4(0.0); return; }

  float x = clamp(-sd / max(uEdgePx, 1e-3), 0.0, 1.0);
  vec2 cd = circleAt(x);
  float circle = cd.x;
  float a = max(1.0 - circle, 1e-6);
  float w = (x >= 0.85)
    ? 1.0
    : (uEdgePow == 4.0 ? 1.0 - (a * a) * (a * a) : 1.0 - pow(a, uEdgePow));
  float nmlZ = (x >= 0.85) ? 1.0 : circle;

  bool inner = (1.0 - w) <= 0.000001;
  float g = inner ? 0.0 : uEdgePow * ((1.0 - w) / a) * cd.y;
  g = min(g, 64.0);

  float finalAlpha = inner ? 1.0 : smoothstep(0.0, uNmlZAAThreshold, nmlZ);

  vec2 nxy = inner ? vec2(0.0) : nrm * g;
  vec3 normal = inner
    ? vec3(0.0, 0.0, 1.0)
    : normalize(vec3(nxy.x, nxy.y, 1.0));

  vec2 texPx = (uOrigin + fragCoord) * uTexMap.xy + uTexMap.zw;
  float texK = uTexMap.x;

  if (uDebug > 0.5) {
    if (uDebug < 1.5) {
      fragColor = vec4(x, x, x, 1.0);
    } else if (uDebug < 2.5) {
      fragColor = vec4(inner ? 0.0 : 1.0, inner ? 1.0 : 0.0, 0.0, 1.0);
    } else {
      fragColor = vec4(sampleLevel(texPx), 1.0);
    }
    return;
  }

  float dpx = max(-sd, 0.0);
  float bevel = clamp(x / max(uLiquidInnerX, 1e-3), 0.0, 1.0);

  // ── Apple Liquid Glass 覆盖层（uOverlay = 1）─────────────────────────────
  // 背景不再由着色器猜：DWM 亚克力把窗口背后真正的那一块画面（包括压在后头的应用）
  // 模糊、染色后透上来；这里只画玻璃本身——很薄的透明膜、倒角厚度、细棱线、高光与克制色散。
  if (uOverlay > 0.5) {
    if (uSpecStrength <= 0.0) {
      fragColor = vec4(uGlassColor.rgb * finalAlpha, finalAlpha);
      return;
    }
    float lightFill = smoothstep(0.55, 0.9, glassLuma(uGlassColor.rgb));
    float dark = 1.0 - lightFill;
    // Apple Liquid Glass 的膜更清透：深色只略增厚，避免叠成乳白 / 灰塑料。
    float film = uFilmAlpha * mix(1.0, 1.30, dark);
    vec3 acc = uGlassColor.rgb * film;
    float alpha = film;
    float lens = step(0.5, uLens);
    float rim = max(uRimPx, 1.0);
    float thick = min(uEdgePx * 0.52, 40.0);
    vec2 L2 = normalize(vec2(-0.52, -0.85));
    float facing = clamp(dot(nrm, L2) * 0.5 + 0.5, 0.0, 1.0);
    float lit = smoothstep(0.08, 0.92, facing);
    float shade = 1.0 - smoothstep(0.02, 0.88, facing);
    vec2 q = fragCoord / max(uSize, vec2(1.0));

    // 1) 膜面：极淡的左上环境反光 + 底边内反射，不铺乳白底；选中透镜内区更清透，带一点曲面提亮。
    if (lens < 0.5) {
      float elbow = smoothstep(0.88, 0.0, q.x * 0.56 + q.y * 1.08);
      glassOver(acc, alpha, vec3(0.985, 0.992, 1.0), elbow * 0.075);
      glassOver(acc, alpha, vec3(1.0), q.y * q.y * 0.024);
    } else {
      float dome = smoothstep(0.0, 0.68, 1.0 - q.y);
      glassOver(acc, alpha, vec3(1.0), dome * 0.032);
    }

    // 指针交互高光：指针在玻璃表面滑动时一颗柔光跟着走（iOS 26 玻璃接触反馈），只影响膜面、
    // 不盖正文；静止时强度为 0，画面与旧版一致。
    if (uPointer.z > 0.0) {
      vec2 pd = (q - uPointer.xy) * vec2(1.0, 1.42);
      float pr2 = dot(pd, pd);
      float core = exp(-pr2 * 5.2);
      float halo = exp(-pr2 * 1.55);
      float pSt = uPointer.z * uSpecStrength * mix(0.82, 1.22, lens);
      glassOver(acc, alpha, vec3(1.0), (core * 0.105 + halo * 0.030) * pSt);
    }

    // 2) 倒角厚度：背光侧深色折射带 + 一圈薄内影（亮背景也能看出内轮廓）+ 受光侧宽柔光与内圈焦散。
    float darkBand = (1.0 - smoothstep(rim, thick * 0.95, dpx)) * shade;
    glassOver(acc, alpha, vec3(0.02, 0.025, 0.04), darkBand * 0.34 * uEdgeGlow);
    float innerShade = (1.0 - smoothstep(rim * 0.6, thick * 1.15, dpx)) * (0.10 + 0.14 * shade);
    glassOver(acc, alpha, vec3(0.02, 0.03, 0.05), innerShade * 0.30 * uEdgeGlow);
    float glowWide = exp(-pow(dpx / max(thick * 0.68, 1.0), 1.3)) * lit;
    glassOver(acc, alpha, vec3(1.0), glowWide * 0.22 * uEdgeGlow);
    float caustic = exp(-pow((dpx - thick * 0.32) / max(thick * 0.27, 1.0), 2.0)) * lit;
    glassOver(acc, alpha, vec3(1.0), caustic * 0.22 * uEdgeGlow);

    // 3) 折射色散：Apple 的玻璃边缘是近无色的细亮带，只留一丝冷暖偏折，不再整圈彩虹。
    float hueT = fract(atan(nrm.y, nrm.x) / 6.2831853 + 0.58);
    vec3 pr = mix(vec3(1.0), spectralTint(hueT), 0.36);
    float pMask = smoothstep(rim * 0.55, rim * 1.6, dpx)
      * (1.0 - smoothstep(rim * 2.0, rim * 5.2 + thick * 0.16, dpx));
    pMask *= (0.30 + 0.70 * lit) * (0.55 + 0.45 * lens);
    glassOver(acc, alpha, pr, pMask * uPrism * 0.68);

    // 4) 轮廓：整圈极细暗线托出形状（背光侧更深），再盖一圈 1–2px 的无色镜面白线。
    float darkLine = (1.0 - smoothstep(rim * 0.45, rim * 1.35, dpx)) * mix(0.45, 1.0, shade);
    glassOver(acc, alpha, vec3(0.02, 0.025, 0.04), darkLine * 0.32 * uSpecStrength);
    float rimW = rim * mix(0.64, 1.22, lit);
    float line = 1.0 - smoothstep(rimW * 0.44, rimW, dpx);
    glassOver(acc, alpha, vec3(1.0), line * mix(0.32, 1.0, lit) * uSpecStrength);

    // 5) 第二道细棱线（玻璃内壁反射）与背光侧返光。
    float innerLine = exp(-pow((dpx - rim * 2.5) / max(rim * 0.62, 0.75), 2.0));
    glassOver(acc, alpha, vec3(1.0), innerLine * mix(0.08, 0.46, lit) * uSpecStrength);
    float backGlint = exp(-pow((dpx - rim * 3.0) / max(rim * 1.0, 1.0), 2.0));
    glassOver(acc, alpha, vec3(1.0), backGlint * shade * 0.26 * uSpecStrength);

    // 6) 选中透镜：顶部弧形高光 + 左上热点 + 底部反射亮弧（折射光在凸透镜下缘汇聚），像凸起水滴。
    if (lens > 0.5) {
      float topGloss = exp(-pow((q.y - 0.15) / 0.078, 2.0))
        * smoothstep(0.04, 0.24, q.x) * (1.0 - smoothstep(0.72, 0.96, q.x));
      glassOver(acc, alpha, vec3(1.0), topGloss * 0.33 * uSpecStrength);
      vec2 hp = (q - vec2(0.27, 0.19)) * vec2(1.0, 1.8);
      float hotspot = exp(-pow(length(hp) / 0.148, 2.0));
      glassOver(acc, alpha, vec3(1.0), hotspot * 0.25 * uSpecStrength);
      float lowerSoft = exp(-pow((q.y - 0.84) / 0.12, 2.0))
        * smoothstep(0.14, 0.48, q.x) * (1.0 - smoothstep(0.66, 0.94, q.x));
      glassOver(acc, alpha, vec3(1.0), lowerSoft * 0.06 * uSpecStrength);
      float lowerArc = exp(-pow((dpx - rim * 1.7) / max(rim * 0.85, 0.8), 2.0)) * shade;
      glassOver(acc, alpha, vec3(1.0), lowerArc * 0.20 * uSpecStrength);
    } else {
      float topSoft = exp(-pow(dpx / max(rim * 2.2, 1.0), 2.0)) * lit;
      glassOver(acc, alpha, vec3(1.0), topSoft * 0.17 * uSpecStrength);
    }

    float outA = clamp(alpha * finalAlpha * uAlpha, 0.0, 1.0);
    fragColor = vec4(acc * finalAlpha * uAlpha, outA);
    return;
  }

  // 1) 折射取样：外缘倒角带按液态透镜剖面弯折壁纸，并带轻微 RGB 色散；选中气泡内区再轻轻放大。
  vec3 refractionCol;
  if (!inner && uLiquid > 0.5) {
    refractionCol = sampleLiquid(texPx, texK, p, nrm, bevel);
    // 倒角折进来的颜色往珠光灰收一点：暖色壁纸上不至于在边缘烧出一圈土黄描边。
    float rL = glassLuma(refractionCol);
    refractionCol = mix(refractionCol, vec3(rL) * 1.10 + 0.04, 0.56 * smoothstep(0.0, 0.7, bevel));
  } else if (uLens > 0.5 && uLiquid > 0.5) {
    vec2 radial = p / max(length(p), 1e-3);
    float mag = clamp(length(p) / max(min(halfSize.x, halfSize.y), 1.0), 0.0, 1.2);
    vec2 offset = radial * mag * uLiquidAmountPx * 0.22;
    float d = clamp(uLiquidDispersion, 0.0, 0.35) * 0.35;
    vec3 lc;
    lc.r = sampleLevel(texPx + offset * (1.0 - d)).r;
    lc.g = sampleLevel(texPx + offset).g;
    lc.b = sampleLevel(texPx + offset * (1.0 + d)).b;
    refractionCol = lc;
  } else {
    refractionCol = sampleLevel(texPx);
  }
  refractionCol *= uBackdropGain;

  // 2) 清透底：折射取到的是壁纸本身，只用粗采样叠一点磨砂体；不再用深灰暗化把玻璃搅浑。
  vec3 base = refractionCol;
  vec3 diffuse = sampleCoarse(texPx) * uBackdropGain;
  diffuse = mix(diffuse, vec3(1.0), clamp(uInnerWhite * 0.45, 0.0, 0.70));
  float frost = clamp(uBodyDensity * (0.06 + 0.16 * uInnerMix), 0.0, 0.42);
  base = mix(base, diffuse, frost);

  // 3) 遮罩：浅色主题用滤色抬亮（保留底下的色相与明暗），深色主题混向深烟玻璃；
  //    滤色之后再做饱和度提鲜，不然白纱会把壁纸颜色洗成灰泥。高对比直接给表面实色。
  float edgeGate = liquidEdgeGate(x);
  float veil = uUnshade * (1.0 - (inner ? 0.0 : uVeilCut * edgeGate));
  float lightFill = smoothstep(0.55, 0.9, glassLuma(uGlassColor.rgb));
  // 浅色主题的可读性地板：壁纸暗处多抬一点（像 Apple 的 light glass，不让面板随背景一块儿发黑），
  // 亮处维持原遮罩保住通透与色相。
  if (lightFill > 0.0) {
    float darkLift = smoothstep(0.62, 0.22, glassLuma(base));
    // 倒角带让开大部分补白：边缘保持清透折射，中心才有可读性地板。
    float liftMask = 1.0 - 0.85 * edgeGate;
    veil = mix(veil, 1.0, darkLift * 0.56 * liftMask);
  }
  vec3 veiled = mix(base, uGlassColor.rgb, clamp(veil, 0.0, 1.0));
  vec3 screened = 1.0 - (1.0 - base) * (1.0 - uGlassColor.rgb * clamp(veil, 0.0, 1.0));
  if (uSpecStrength <= 0.0) {
    base = uGlassColor.rgb;
  } else {
    base = mix(veiled, screened, lightFill);
    base = glassAdjust(base, uSaturation, uBrightness);
  }

  // 底部轻微反射光，给玻璃体一点厚度。
  float tEdge = smoothstep(0.0, 1.0, fragCoord.y / max(uSize.y, 1.0));
  base += tEdge * tEdge * uInnerBottom;

  // 极淡的左上环境反光：让大面板表面有玻璃的朝向感，而不是一块死平的塑料板。
  if (uSpecStrength > 0.0) {
    vec2 sq = fragCoord / max(uSize, vec2(1.0));
    float sheen = smoothstep(0.86, 0.02, sq.x * 0.62 + sq.y * 1.08) * 0.055 * uSpecStrength;
    base = 1.0 - (1.0 - base) * (1.0 - sheen);
  }

  // 4) 边缘：朝向（左上受光）、棱线暗边与圆润的高光带。
  float lit = 0.0;
  if (!inner) {
    vec2 L2 = normalize(vec2(-0.48, -0.88));
    lit = clamp(dot(nrm, L2) * 0.5 + 0.5, 0.0, 1.0);
    lit = smoothstep(0.12, 0.92, lit);
    float depthShade = (1.0 - lit) * (1.0 - smoothstep(0.0, 0.50, bevel)) * 0.08;
    base *= 1.0 - depthShade * uSpecStrength;
  }

  // 5) 穹顶柔光：只给选中透镜一层很淡的左上反光，普通面板不再蒙一层塑料光的雾。
  if (uSpecStrength > 0.0 && uLens > 0.5) {
    vec2 q = fragCoord / max(uSize, vec2(1.0));
    float topGloss = exp(-pow((q.y - 0.17) / 0.10, 2.0))
      * smoothstep(0.02, 0.24, q.x) * (1.0 - smoothstep(0.78, 0.99, q.x));
    float soft = exp(-pow((q.y + q.x * 0.14 - 0.24) / 0.20, 2.0));
    float gloss = (topGloss * 0.24 + soft * 0.07) * uSpecStrength;
    base = 1.0 - (1.0 - base) * (1.0 - clamp(gloss, 0.0, 0.50));
  }

  // 6) 倒角虹彩：紧贴棱线的细窄柔彩，沿周向连续过渡；普通面板很淡，选中透镜更明显，不做厚彩虹描边。
  if (!inner && uIris > 0.0 && uSpecStrength > 0.0) {
    float arc = smoothstep(0.76, 0.32, bevel) * smoothstep(0.03, 0.15, bevel);
    float hueT = fract(atan(nrm.y, nrm.x) / 6.2831853 + 0.58 + bevel * 0.22);
    vec3 tint = spectralTint(hueT);
    tint = mix(vec3(1.0), tint, 0.82);
    float amt = clamp(arc * (0.35 + 0.65 * lit) * uIris * 1.5, 0.0, 0.48);
    base = 1.0 - (1.0 - base) * (1.0 - tint * amt);
  }

  // 7) 镜面亮边：贴轮廓的细白线 + 受光侧内圈柔光；背光侧更细更淡，并留一条细暗边表现玻璃厚度。
  if (!inner && uSpecStrength > 0.0) {
    float rim = uRimPx;
    float contact = (1.0 - smoothstep(0.0, rim * 1.15, dpx)) * (1.0 - lit) * 0.16;
    base *= 1.0 - contact * uSpecStrength;
    float rimW = rim * mix(0.70, 1.18, lit);
    float line = 1.0 - smoothstep(rimW * 0.52, rimW, dpx);
    float innerLine = (1.0 - smoothstep(rim * 1.5, rim * 2.7, dpx))
      * smoothstep(rim * 0.7, rim * 1.3, dpx) * lit * 0.24;
    float innerGlow = exp(-dpx / max(rim * 1.7, 1.0)) * lit * 0.11;
    float spec = (line * mix(0.50, 0.95, lit) + innerLine * 1.0 + innerGlow * 1.2) * uSpecStrength;
    base = mix(base, vec3(1.0), clamp(spec, 0.0, 0.92));
  }

  base *= uAlpha * finalAlpha;
  fragColor = vec4(base * (uAlpha * finalAlpha), uAlpha * finalAlpha);
}
`

export const GLASS_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
` + GLASS_SDF + GLASS_LIQUID + GLASS_BODY_UNIFORMS + GLASS_WALLPAPER + GLASS_COLOR_PROCESS + GLASS_BODY
