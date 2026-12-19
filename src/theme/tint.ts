/**
 * 界面色板：预设只提供种子色与浓度，真正的三块中性底由这里统一推导。
 *
 * 做法：种子色贡献色相与饱和度，明度围绕主题基准只做小幅变化，
 * 所以任意色相、任意浓度下正文对比度都稳；浓度只控制「染得多明显」。
 * 中性（浓度 0）直接回基础灰，与 global.css 的中性兜底逐字节一致。
 */

export type TintPreset = 'ink' | 'paper' | 'jade' | 'dusk' | 'ember' | 'custom'

export interface TintPresetInfo {
  value: Exclude<TintPreset, 'custom'>
  name: string
  seed: string
  strength: number
}

export interface TintChoice {
  seed: string
  strength: number
}

export interface TintSolids {
  canvas: string
  rail: string
  surface: string
}

/**
 * 色板预设：种子色只贡献色相与饱和度，明度由 tintSolids 围绕主题基准推导，
 * 所以任意色板下正文对比度都稳。新语言默认「墨」——纯中性，和墨色文字阶同源。
 */
export const tintPresets: TintPresetInfo[] = [
  { value: 'ink', name: '墨', seed: '#808080', strength: 0 },
  { value: 'paper', name: '宣纸', seed: '#c2a678', strength: 38 },
  { value: 'jade', name: '青玉', seed: '#6aa58c', strength: 40 },
  { value: 'dusk', name: '暮色', seed: '#8a7fb0', strength: 40 },
  // 余烬原来落在 h≈19°，和宣纸的 h≈37° 挨得太近：近白底上两块底只差 1–2 个色阶，
  // 换色板等于没换。往红移一档（h≈13°）后两套暖色才分得开。
  { value: 'ember', name: '余烬', seed: '#b8553a', strength: 36 },
]

export interface TintSwatch {
  name: string
  hex: string
}

export interface TintSwatchGroup {
  name: string
  colors: TintSwatch[]
}

/** 自定义色板的常用色：按冷暖分组，都是中等明度的种子色，浓度变化后仍能保持正文对比度。 */
export const tintSwatchGroups: TintSwatchGroup[] = [
  {
    name: '中性',
    colors: [
      { name: '雾灰', hex: '#8A8F98' },
      { name: '暖灰', hex: '#A79E92' },
      { name: '砂白', hex: '#C9C2B8' },
      { name: '石板', hex: '#6E7681' },
      { name: '石墨', hex: '#4B5563' },
      { name: '炭青', hex: '#2F3545' },
    ],
  },
  {
    name: '暖色',
    colors: [
      { name: '宣纸', hex: '#C2A678' },
      { name: '琥珀', hex: '#D08A4A' },
      { name: '陶土', hex: '#C26B4A' },
      { name: '余烬', hex: '#B8553A' },
      { name: '朱砂', hex: '#C24E4E' },
      { name: '玫瑰', hex: '#A85A72' },
    ],
  },
  {
    name: '冷色',
    colors: [
      { name: '冷雾', hex: '#6F8FB3' },
      { name: '湖蓝', hex: '#5B8DB8' },
      { name: '靛蓝', hex: '#4F7FD0' },
      { name: '紫罗兰', hex: '#6C6FB8' },
      { name: '暮色', hex: '#8A7FB0' },
      { name: '青灰', hex: '#5F7F8F' },
    ],
  },
  {
    name: '自然',
    colors: [
      { name: '青玉', hex: '#6AA58C' },
      { name: '森绿', hex: '#5E9B6E' },
      { name: '苔绿', hex: '#7C9A52' },
      { name: '橄榄', hex: '#9A9A4E' },
      { name: '松石', hex: '#4E9B8A' },
      { name: '海盐', hex: '#7FA8A0' },
    ],
  },
]

export const defaultTintSeed = '#8a7fb0'
export const defaultTintStrength = 40

/* 中性基准与 global.css 的 :root / [data-theme="dark"] 逐字节一致：色板浓度为 0 时直接回它。 */
const NEUTRAL_LIGHT: TintSolids = { canvas: '#f6f6f4', rail: '#fcfcfb', surface: '#ffffff' }
const NEUTRAL_DARK: TintSolids = { canvas: '#151514', rail: '#1b1b1a', surface: '#212120' }

/*
 * 三块底的明度台阶：中性档的 HSL 明度。色板在此基础上按浓度下压 / 上抬，
 * 三档之间始终保留固定间距——早期实现里 rail 与 surface 用同一条明度公式，
 * 浅色下只要浓度不为 0，两块底就逐字节相同，导航与卡片的层级直接塌陷。
 */
const LIGHT_STEP = { canvas: 0.9608, rail: 0.9863, surface: 1 }
const DARK_STEP = { canvas: 0.0804, rail: 0.1039, surface: 0.1275 }

/** 浅色：浓度把三档一起往下压，越靠下的层压得越少，保证 rail 永远比 surface 暗一档。 */
const LIGHT_PRESS = { canvas: 0.045, rail: 0.03, surface: 0.018 }
/** 深色：浓度把三档一起往上抬，让色相在暗底上有表达空间。 */
const DARK_RAISE = { canvas: 0.012, rail: 0.016, surface: 0.02 }
/** 饱和度衰减：画布最浓、卡片最淡，层级不靠明度也能分出来。 */
const SATURATION_FALLOFF = { canvas: 1, rail: 0.72, surface: 0.55 }

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function hexToRgb(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!match) return null
  const value = Number.parseInt(match[1], 16)
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  const delta = max - min
  if (delta === 0) return [0, 0, l]
  const s = delta / (1 - Math.abs(2 * l - 1))
  let h: number
  if (max === rn) h = ((gn - bn) / delta) % 6
  else if (max === gn) h = (bn - rn) / delta + 2
  else h = (rn - gn) / delta + 4
  return [((h * 60) % 360 + 360) % 360, s, l]
}

function hslToHex(h: number, s: number, l: number): string {
  const saturation = clamp(s, 0, 1)
  const lightness = clamp(l, 0, 1)
  const c = (1 - Math.abs(2 * lightness - 1)) * saturation
  const hp = (((h % 360) + 360) % 360) / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  let r = 0
  let g = 0
  let b = 0
  if (hp < 1) [r, g, b] = [c, x, 0]
  else if (hp < 2) [r, g, b] = [x, c, 0]
  else if (hp < 3) [r, g, b] = [0, c, x]
  else if (hp < 4) [r, g, b] = [0, x, c]
  else if (hp < 5) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const m = lightness - c / 2
  const to = (value: number) => Math.round((value + m) * 255).toString(16).padStart(2, '0')
  return `#${to(r)}${to(g)}${to(b)}`
}

/** 预设直接取预设里的种子与浓度；自定义才读用户值，非法值回落默认。 */
export function resolveTint(tint: TintPreset, seed: string, strength: number): TintChoice {
  const preset = tintPresets.find(item => item.value === tint)
  if (preset) return { seed: preset.seed, strength: preset.strength }
  return {
    seed: hexToRgb(seed) ? seed.trim().toUpperCase() : defaultTintSeed,
    strength: Number.isFinite(strength) ? clamp(Math.round(strength), 0, 100) : defaultTintStrength,
  }
}

/** 由种子色与浓度推导浅色 / 深色的画布、导航、卡片三块纯色底。 */
export function tintSolids(
  theme: 'light' | 'dark',
  tint: TintPreset,
  seed: string,
  strength: number,
): TintSolids {
  const choice = resolveTint(tint, seed, strength)
  if (choice.strength <= 0) return theme === 'light' ? NEUTRAL_LIGHT : NEUTRAL_DARK

  const rgb = hexToRgb(choice.seed)
  if (!rgb) return theme === 'light' ? NEUTRAL_LIGHT : NEUTRAL_DARK
  const [h, s] = rgbToHsl(...rgb)
  const k = choice.strength / 100

  if (theme === 'light') {
    // 浅色底接近纯白，HSL 的饱和度在高明度下几乎染不出来：浓度同时压明度、放大饱和度权重。
    // 三档明度各压各的，rail 与 surface 的间距不随浓度收窄到 0。
    const saturation = Math.min(s * k * 3, 0.85)
    return {
      canvas: hslToHex(h, saturation * SATURATION_FALLOFF.canvas, LIGHT_STEP.canvas - k * LIGHT_PRESS.canvas),
      rail: hslToHex(h, saturation * SATURATION_FALLOFF.rail, LIGHT_STEP.rail - k * LIGHT_PRESS.rail),
      surface: hslToHex(h, saturation * SATURATION_FALLOFF.surface, LIGHT_STEP.surface - k * LIGHT_PRESS.surface),
    }
  }

  // 深色底没有「接近纯白」的限制，色相直接靠饱和度表达；早期权重把五套色板压到
  // 两两只差 1–6 个色阶，深色下换色板等于没换。
  const saturation = Math.min(s * (0.55 + k * 1.1), 0.7)
  return {
    canvas: hslToHex(h, saturation * SATURATION_FALLOFF.canvas, DARK_STEP.canvas + k * DARK_RAISE.canvas),
    rail: hslToHex(h, saturation * SATURATION_FALLOFF.rail, DARK_STEP.rail + k * DARK_RAISE.rail),
    surface: hslToHex(h, saturation * SATURATION_FALLOFF.surface, DARK_STEP.surface + k * DARK_RAISE.surface),
  }
}
