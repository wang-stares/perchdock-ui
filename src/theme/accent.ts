/**
 * 强调色预设按「墨色中性阶」校准：全部落在中明度带，
 * 这样同一套 --accent-soft / --accent-softer 派生在八档下观感一致，
 * 不会出现某个预设的选中底明显比其他档亮或暗。
 *
 * 三档（靛蓝 / 松绿 / 霁蓝）按 WCAG 4.5:1 重新定点：强调色上的文字只有白与近黑两种选择，
 * 落在 L∈(0.1833, 0.2003) 的强调色选谁都到不了 4.5:1，只能把色值本身挪出这个区间。
 * 微调只动明度、不动色相，色相与原来的档位一致。
 */
export interface AccentPreset {
  name: string
  value: string
}

export const accentPresets: AccentPreset[] = [
  { name: '靛蓝', value: '#2e6bff' },
  { name: '墨青', value: '#0e8f86' },
  { name: '绛紫', value: '#7a55e0' },
  { name: '朱砂', value: '#d2453a' },
  { name: '琥珀', value: '#b9760f' },
  { name: '松绿', value: '#2a865a' },
  { name: '墨灰', value: '#5a5f6b' },
  { name: '霁蓝', value: '#1f7db5' },
]

export const defaultAccent = '#2e6bff'
export const defaultAccentDark = '#4d86ff'
const DEFAULT_ACCENT = defaultAccent
const HEX = /^#([0-9a-fA-F]{6})$/

/** 强调色上的两种候选文字色：白与近黑。 */
const ON_ACCENT_LIGHT = '#ffffff'
const ON_ACCENT_DARK = '#101114'

function channels(hex: string): [number, number, number] | null {
  const match = HEX.exec(hex.trim())
  if (!match) return null
  const value = Number.parseInt(match[1], 16)
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

/** WCAG 相对亮度（sRGB 线性化）；非法值按默认蓝算，避免把文字刷成黑色。 */
export function relativeLuminance(hex: string): number {
  const rgb = channels(hex) ?? channels(DEFAULT_ACCENT)!
  const linear = rgb.map(value => {
    const channel = value / 255
    return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

/** WCAG 对比度；两个颜色都按 #RRGGBB 算。 */
function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/**
 * 强调色上的文字颜色：白与近黑里取对比度更高的那个。
 *
 * 旧实现按相对亮度 0.35 一刀切，导致琥珀（3.71:1）、墨青（3.97:1）、松绿（4.29:1）
 * 和出厂深色蓝 #4d86ff（3.40:1）全部选了白字——这四档本该用近黑。
 * 直接比对比度不需要记阈值：白字达标要 L≤0.1833，近黑达标要 L≥0.2003，
 * 落在两者之间的强调色选谁都到不了 4.5:1，取高的那个仍然是最优解。
 */
export function onAccent(hex: string): typeof ON_ACCENT_LIGHT | typeof ON_ACCENT_DARK {
  return contrastRatio(ON_ACCENT_LIGHT, hex) >= contrastRatio(ON_ACCENT_DARK, hex)
    ? ON_ACCENT_LIGHT
    : ON_ACCENT_DARK
}

/**
 * 强调色当文字 / 图标用时的安全色。
 *
 * 强调色本身落在中明度带（L≈0.11–0.24），当文字时到不了 4.5:1——
 * 出厂蓝 #2e6bff 在纯白上只有 4.47:1，八档预设里琥珀（0.233）更差。
 * 这里按「强调色文字可能落在的最不利底色」往黑（浅色主题）或往白（深色主题）逐步混，直到达标。
 *
 * 最不利底色有两种，取更不利的那一侧：
 *   - 卡片：96% 的 `--surface` 叠在最透档薄画布上（浅色约 #f5f5f4，深色约 #262625）；
 *   - 选中底：`--accent-soft`（12% / 20% 强调色混在 `--surface-solid` 上）。
 * 用户自定义的强调色同样走这条路径，不会因为取了个浅黄就把文字刷到看不见。
 */
export function accentInk(hex: string, theme: 'light' | 'dark'): string {
  const card = theme === 'light' ? '#f5f5f4' : '#262625'
  const soft = mixHex(hex, theme === 'light' ? '#ffffff' : '#212120', theme === 'light' ? 0.12 : 0.20)
  const ground = theme === 'light'
    ? (relativeLuminance(soft) < relativeLuminance(card) ? soft : card)
    : (relativeLuminance(soft) > relativeLuminance(card) ? soft : card)
  const toward = theme === 'light' ? '#000000' : '#ffffff'
  if (contrastRatio(hex, ground) >= 4.5) return hex
  for (let step = 1; step <= 100; step++) {
    const mixed = mixHex(hex, toward, step / 100)
    if (contrastRatio(mixed, ground) >= 4.5) return mixed
  }
  return toward
}

/** 两个 #RRGGBB 按比例线性混；ratio 是「第二个颜色」占的份额。 */
function mixHex(from: string, to: string, ratio: number): string {
  const a = channels(from) ?? channels(DEFAULT_ACCENT)!
  const b = channels(to) ?? channels(DEFAULT_ACCENT)!
  return '#' + a
    .map((value, index) => Math.round(value + (b[index] - value) * ratio).toString(16).padStart(2, '0'))
    .join('')
}
