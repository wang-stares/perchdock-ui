/*
 * 材质档 → 着色器参数。
 *
 * 基线取 softglass 的 SoftGlassStyle 默认值（Apache-2.0 参考实现），材质档只改「玻璃体浓度 /
 * 饱和度 / 内区混色 / 采样模糊半径」这四项，保持「越透越薄」的次序：
 *   blur < acrylic < mica < mica-alt < solid。
 * 纯色材质没有壁纸可透，采样源换成画布纯色（见 layer.ts），折射与边光仍照常工作。
 * 高对比把玻璃让位给可读性：关掉边光与反射，用表面色覆盖大部分 RGB。
 */

export type MaterialKind = 'blur' | 'acrylic' | 'mica' | 'mica-alt' | 'solid'

export interface GlassStyle {
  edgePow: number
  thickness: number
  reflectOffset: number
  refractIOR: number
  reflectionStrength: number
  reflectionLighten: number
  colorPow: number
  glassColor: [number, number, number, number]
  alpha: number
  innerBottom: number
  edgeHighlight: boolean
  edgeLightFalloff: number
  lightDirection: [number, number, number]
  lightAngleRange: number
  lightIntensity: number
  lightOppositeIntensity: number
  bgColorSaturation: number
  bgColorBrightness: number
  luminanceValues: [number, number, number, number]
  luminanceAmount: number
  saturation: number
  brightness: number
  innerColorWhite: number
  innerColorMix: number
  bodyDensity: number
  burn: number
  darker: number
  darkerColor: [number, number, number]
  darkerRange: [number, number]
  smallBlurRadius: number
  backdropGain: number
  unshade: number
  usePowGate: boolean
  /** 边缘液态折射：轮廓处最大取样位移 = edgePx × liquidAmount */
  liquidAmount: number
  /** 径向牵拉：位移方向混入多少「指向中心」，越大越像水珠 / 透镜 */
  liquidDepth: number
  /** 色散：RGB 三个通道取样位移的分离比例 */
  liquidDispersion: number
  /** 镜面亮边：贴轮廓细白线 + 内侧柔光；0 = 关掉（高对比） */
  specStrength: number
  /** 倒角带让出多少遮罩（0–1）：只在轮廓附近透出折射与色散，面板中心保持磨砂底色 */
  veilCut: number
  /** 倒角内圈的虹彩弧强度：模拟白光在液态玻璃凸缘里的色散，0 = 关掉（高对比） */
  iris: number
  /** 由 DWM 亚克力提供窗口背后的真实模糊与染色，着色器只画透明覆盖层（纯色材质为 false，仍走取样实色分支） */
  nativeBackdrop: boolean
  /** 覆盖层内区薄膜不透明度（浅色；深色在着色器里乘 1.30），决定玻璃档位的厚薄 */
  filmAlpha: number
  /** 倒角厚度光的整体倍率（越厚的材质，边缘的折光、暗带与柔光越强） */
  edgeGlow: number
  /** 棱线内侧的近无色折射亮带强度（只留一丝冷暖偏折，不做整圈彩虹） */
  prism: number
}

const BASE: GlassStyle = {
  edgePow: 4,
  thickness: 96,
  reflectOffset: 600,
  refractIOR: 3,
  reflectionStrength: 0.8,
  reflectionLighten: 1,
  colorPow: 1.2,
  glassColor: [1, 1, 1, 0.1],
  alpha: 1,
  innerBottom: 0.05,
  edgeHighlight: true,
  edgeLightFalloff: 1,
  lightDirection: [-0.42, 0.74, -1.15],
  lightAngleRange: 1,
  lightIntensity: 1.6,
  lightOppositeIntensity: 0.8,
  bgColorSaturation: 0,
  bgColorBrightness: 0,
  luminanceValues: [0, 2, 0.5, 0.8],
  luminanceAmount: 0.12,
  saturation: 1.24,
  brightness: 0.01,
  innerColorWhite: 0.35,
  innerColorMix: 0.35,
  bodyDensity: 0.72,
  burn: 0,
  darker: 0.02,
  darkerColor: [0.06, 0.06, 0.07],
  darkerRange: [0.6, 1],
  smallBlurRadius: 9,
  backdropGain: 1,
  unshade: 0.46,
  usePowGate: true,
  liquidAmount: 1.38,
  liquidDepth: 0.58,
  liquidDispersion: 0.09,
  specStrength: 1.0,
  veilCut: 0.58,
  iris: 0.045,
  nativeBackdrop: true,
  filmAlpha: 0.085,
  edgeGlow: 1,
  prism: 0.100,
}

type Delta = Partial<GlassStyle>

/*
 * 材质档：越厚越亮越磨砂（blur → solid），玻璃体浓度、饱和度与倒角折射依次收敛。
 * 遮罩（unshade）走 Apple 液态玻璃的「清透 + 可读性地板」：浅色主题用较低的滤色遮罩保住壁纸色块，
 * 暗处再由 shader 的 darkLift 自适应补白；倒角带让出大部分遮罩（veilCut）露出清透折射与中性珠光，
 * 强色散与径向牵拉留给选中透镜气泡。
 */
const MATERIAL: Record<MaterialKind, Delta> = {
  blur: { bodyDensity: 0.58, saturation: 1.30, innerColorMix: 0.28, smallBlurRadius: 7, brightness: 0.02, unshade: 0.40, liquidAmount: 1.50, liquidDispersion: 0.10, liquidDepth: 0.65, iris: 0.05, filmAlpha: 0.085, edgeGlow: 1.00, prism: 0.140 },
  acrylic: { bodyDensity: 0.70, saturation: 1.25, innerColorMix: 0.34, smallBlurRadius: 9, brightness: 0.01, unshade: 0.46, liquidAmount: 1.38, liquidDispersion: 0.09, liquidDepth: 0.58, iris: 0.045, filmAlpha: 0.115, edgeGlow: 1.08, prism: 0.120 },
  mica: { bodyDensity: 0.80, saturation: 1.18, innerColorMix: 0.40, smallBlurRadius: 11, brightness: 0.01, unshade: 0.52, liquidAmount: 1.22, liquidDispersion: 0.07, liquidDepth: 0.50, iris: 0.040, filmAlpha: 0.145, edgeGlow: 1.16, prism: 0.100 },
  'mica-alt': { bodyDensity: 0.90, saturation: 1.12, innerColorMix: 0.48, smallBlurRadius: 14, brightness: 0.01, unshade: 0.58, liquidAmount: 1.04, liquidDispersion: 0.06, liquidDepth: 0.42, iris: 0.035, filmAlpha: 0.175, edgeGlow: 1.24, prism: 0.082 },
  solid: { bodyDensity: 1, saturation: 1.0, innerColorMix: 0.50, smallBlurRadius: 16, brightness: 0, unshade: 0.95, liquidAmount: 0.80, liquidDispersion: 0.04, liquidDepth: 0.30, iris: 0.03, nativeBackdrop: false, filmAlpha: 0, edgeGlow: 0, prism: 0 },
}

/**
 * 玻璃本色（对应 softglass 的 ThemeFill）：`unshade` 用一个纯色覆盖掉一部分 RGB，
 * 画在光照之后，所以它同时把边光压掉同样的比例——这是「可读性」的旋钮。
 * 浅色主题盖白，深色主题盖深灰；不盖的话，壁纸暗处会把浅色主题的面板整片压黑，正文读不出来。
 */
const LIGHT_FILL: [number, number, number] = [1, 1, 1]
const DARK_FILL: [number, number, number] = [0.07, 0.07, 0.075]

/** 高对比：关掉边光与反射，用表面色覆盖大部分 RGB。 */
const HIGH_CONTRAST: Delta = {
  bodyDensity: 1,
  unshade: 0.9,
  edgeHighlight: false,
  reflectionStrength: 0,
  reflectionLighten: 0,
  innerColorMix: 0.5,
  saturation: 1,
  brightness: 0,
  innerBottom: 0,
  liquidAmount: 0.3,
  liquidDispersion: 0.01,
  specStrength: 0,
  veilCut: 0,
  iris: 0,
}

export interface StyleInputs {
  material: MaterialKind
  dark: boolean
  highContrast: boolean
  /** 通透度滑块 0–100，50 为默认；纯色材质恒为 50。 */
  depth: number
  /** 表面实色（`--surface-solid`），高对比与纯色材质用。 */
  surface: [number, number, number]
}

export function resolveStyle(input: StyleInputs): GlassStyle {
  const style: GlassStyle = { ...BASE, ...MATERIAL[input.material] }
  const fill = input.dark ? DARK_FILL : LIGHT_FILL
  style.glassColor = [fill[0], fill[1], fill[2], 0.1]
  if (input.dark && !style.nativeBackdrop) {
    // 纯色实底在深色下略压饱和度，避免旧取样分支偏亮。
    style.saturation *= 0.86
    style.unshade = Math.min(style.unshade + 0.08, 0.86)
  }
  if (input.material === 'solid') {
    style.glassColor = [input.surface[0], input.surface[1], input.surface[2], 0.1]
  }
  if (input.highContrast) {
    Object.assign(style, HIGH_CONTRAST)
    style.glassColor = [input.surface[0], input.surface[1], input.surface[2], 1]
  }
  // 通透度滑块：向 0 收紧遮罩、向 100 压实底色。纯色材质不跟滑块走。
  // 覆盖层分支（nativeBackdrop）不读 bodyDensity / unshade，这里让膜厚跟着滑块走，
  // 否则着色器模式下拖动「通透度」除了原生 tint 外没有任何膜面反馈。
  if (input.material !== 'solid') {
    const shift = (Math.min(Math.max(input.depth, 0), 100) - 50) / 50
    style.bodyDensity = Math.min(Math.max(style.bodyDensity + shift * 0.12, 0.12), 1)
    style.unshade = Math.min(Math.max(style.unshade + shift * 0.06, 0), 0.86)
    style.filmAlpha = Math.min(Math.max(style.filmAlpha * (1 + shift * 0.5), 0), 0.30)
  }
  return style
}

/**
 * 导航选中气泡的透镜变体：径向牵拉、折射位移与色散都再抬一档，底色更清透、边光更亮——
 * 读成一颗凸起的水滴透镜，而不是一块扁平的半透明底。高对比不套用（玻璃让位给可读性）。
 */
export function lensVariant(base: GlassStyle): GlassStyle {
  return {
    ...base,
    unshade: Math.max(base.unshade - 0.12, 0.24),
    bodyDensity: Math.max(base.bodyDensity - 0.08, 0.20),
    saturation: base.saturation * 1.10 + 0.04,
    brightness: base.brightness + 0.03,
    innerColorWhite: Math.min(base.innerColorWhite + 0.15, 1),
    innerColorMix: Math.min(base.innerColorMix + 0.10, 0.8),
    lightIntensity: base.lightIntensity * 1.2,
    lightOppositeIntensity: base.lightOppositeIntensity * 1.2,
    reflectionStrength: Math.max(base.reflectionStrength, 0.9),
    reflectionLighten: Math.max(base.reflectionLighten, 1.0),
    innerBottom: Math.max(base.innerBottom, 0.10),
    liquidAmount: 1.92,
    liquidDepth: 1.05,
    liquidDispersion: 0.24,
    specStrength: Math.min(Math.max(base.specStrength, 1.0), 1.15),
    veilCut: 0.64,
    iris: 0.26,
    filmAlpha: base.filmAlpha * 0.88,
    edgeGlow: base.edgeGlow * 1.42,
    prism: Math.min(base.prism * 1.55 + 0.025, 0.20),
  }
}

/**
 * 浮起的小控件（搜索框、分段开关、按钮、胶囊导航、标签气泡）的变体：
 * Apple 的工具栏 / 分段控件比内容面板更「实」一档，背景只留柔和色晕而不是整片壁纸；
 * 内容大卡片保持清透膜，小控件加厚膜面 + 边光 + 亮带，保证图标与 12px 标签压得住颜色。
 * 高对比不套用（玻璃让位给描边）。
 */
export function chromeVariant(base: GlassStyle): GlassStyle {
  return {
    ...base,
    filmAlpha: Math.min(base.filmAlpha * 1.65 + 0.030, 0.26),
    edgeGlow: base.edgeGlow * 1.16,
    prism: Math.min(base.prism * 1.20, 0.19),
    specStrength: Math.max(base.specStrength, 1.04),
  }
}

/**
 * 浮层变体（弹出菜单、确认框、更新横幅、标签气泡）：底下压着可读正文时不能再透。
 * CSS 降级路径的 `--glass-sheet-float` 已是 98% 近实心；着色器路径也把膜面抬到 98.5%，
 * 只留一点壁纸色温与倒角高光读成厚玻璃，避免背后页面文字透上来和浮层文字打架。
 */
export function floatVariant(base: GlassStyle): GlassStyle {
  return {
    ...base,
    filmAlpha: Math.max(base.filmAlpha, 0.985),
    edgeGlow: base.edgeGlow * 1.08,
    prism: Math.min(base.prism * 0.75, 0.08),
    specStrength: Math.max(base.specStrength, 1.02),
  }
}

/** 倒角带宽度（物理像素）：大面板封顶 36，小控件按短边收窄，否则倒角会把整块吃掉。 */
export function edgeWidthFor(width: number, height: number): number {
  // 0.22：细长面板（导航胶囊 60px 宽）不至于整条都落进倒角带，中心仍留得下一段干净的玻璃；
  // 大卡片封顶 36 物理像素（约 24 CSS 像素），折射与棱线只占一圈窄倒角，避免厚边把面板读成塑料框。
  return Math.min(Math.max(Math.min(width, height) * 0.22, 11), 36)
}

export function smooth5Vertical(x: number): number {
  let t = 0.5 + 0.5 * Math.sqrt(Math.min(Math.max(x, 0), 1))
  t = Math.min(Math.max(t, 0), 1)
  t = t * t * t * (t * (t * 6 - 15) + 10)
  return (t - 0.5) * 2
}

/** 折射带允许的最大深度（占 edgeWidth 的比例），即 shader 中 `inner` 的切换点。 */
export function liquidBandLimitRatio(edgePow: number): number {
  const exponent = -6 / Math.max(edgePow, 0.05)
  const target = 1 - Math.pow(10, exponent)
  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) * 0.5
    if (smooth5Vertical(mid) < target) lo = mid
    else hi = mid
  }
  return Math.min((lo + hi) * 0.5, 0.85)
}

/** 解析 CSS 颜色（`#rgb` / `#rrggbb` / `rgb()` / `rgba()`）为 0–1 的 RGB。 */
export function parseColor(value: string): [number, number, number] | null {
  const v = value.trim()
  if (!v) return null
  if (v.startsWith('#')) {
    const hex = v.slice(1)
    if (hex.length === 3) {
      return [parseInt(hex[0] + hex[0], 16) / 255, parseInt(hex[1] + hex[1], 16) / 255, parseInt(hex[2] + hex[2], 16) / 255]
    }
    if (hex.length >= 6) {
      return [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255]
    }
    return null
  }
  const m = /rgba?\(([^)]+)\)/.exec(v)
  if (!m) return null
  const parts = m[1].split(/[\s,/]+/).filter(Boolean)
  if (parts.length < 3) return null
  const channel = (s: string): number => (s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s) / 255)
  return [channel(parts[0]), channel(parts[1]), channel(parts[2])]
}




