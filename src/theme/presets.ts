/**
 * 外观预设与导入导出：只覆盖外观相关的字段，不碰下载、推理、Agent、日志这些无关设置。
 * 预设是「一整套外观」的完整取值，套用后外观区每一项都回到确定状态，不留半套旧值。
 *
 * 明暗模式（theme / themeLightAt / themeDarkAt）**不在**外观字段里：它回答的是
 * 「现在用浅色还是深色」，和「界面长什么样」是两件事。早期版本把 theme 一起塞进预设，
 * 用户固定深色时点一下「宣纸」，主题就被悄悄改回「跟随系统」——这是切换逻辑的缺陷，不是设计。
 */
import type { AppSettings } from '../types'

/** 外观字段白名单：导出只写这些，导入也只认这些。 */
export const appearanceKeys = [
  'skin', 'tint', 'tintSeed', 'tintStrength',
  'material', 'materialDepth',
  'cornerRadius', 'density', 'uiFontSize',
  'contrast', 'codeTheme',
  'accent', 'accentDark', 'accentSplit',
] as const

export type AppearanceKey = (typeof appearanceKeys)[number]
export type AppearancePatch = Pick<AppSettings, AppearanceKey>

export interface AppearancePreset {
  id: string
  name: string
  description: string
  patch: AppearancePatch
}

/** 各枚举字段的合法取值；导入时逐项校验，认不出的值整份拒绝，不猜。 */
const enums: { [K in AppearanceKey]?: readonly string[] } = {
  skin: ['ink', 'glass'],
  tint: ['ink', 'paper', 'jade', 'dusk', 'ember', 'custom'],
  material: ['solid', 'mica', 'mica-alt', 'acrylic', 'blur'],
  cornerRadius: ['sharp', 'standard', 'round'],
  density: ['compact', 'standard', 'comfortable'],
  uiFontSize: ['small', 'standard', 'large'],
  contrast: ['standard', 'high'],
  codeTheme: ['follow', 'light', 'dark'],
}

const HEX = /^#[0-9a-fA-F]{6}$/

/** 出厂外观：预设与「恢复默认外观」都以它为基准。 */
export const defaultAppearance: AppearancePatch = {
  skin: 'ink',
  tint: 'ink',
  tintSeed: '#8a7fb0',
  tintStrength: 40,
  material: 'acrylic',
  materialDepth: 50,
  cornerRadius: 'standard',
  density: 'standard',
  uiFontSize: 'standard',
  contrast: 'standard',
  codeTheme: 'follow',
  accent: '#2e6bff',
  accentDark: '#4d86ff',
  accentSplit: false,
}

function preset(id: string, name: string, description: string, patch: Partial<AppearancePatch>): AppearancePreset {
  return { id, name, description, patch: { ...defaultAppearance, ...patch } }
}

export const appearancePresets: AppearancePreset[] = [
  preset('default', '墨', '墨色中性阶 + 靛蓝强调 + 亚克力标准通透，出厂观感。', {}),
  preset('paper', '宣纸', '暖调纸色底 + 琥珀强调 + 云母，长时间读文档不刺眼。', {
    tint: 'paper', material: 'mica', accent: '#b9760f', accentDark: '#b9760f',
  }),
  preset('jade', '青玉', '冷调青绿底 + 松绿强调 + 云母 Alt，壁纸纹理更明显。', {
    tint: 'jade', material: 'mica-alt', accent: '#2b8a5c', accentDark: '#2b8a5c',
  }),
  preset('contrast', '石墨高对比', '纯色材质 + 高对比 + 直角 + 紧凑，强光下最清楚。', {
    material: 'solid', contrast: 'high', cornerRadius: 'sharp', density: 'compact', accent: '#5a5f6b', accentDark: '#5a5f6b',
  }),
  preset('soft', '暮色宽松', '经典模糊 + 圆润圆角 + 宽松密度 + 大字号，偏休闲。', {
    tint: 'dusk', material: 'blur', materialDepth: 25, cornerRadius: 'round', density: 'comfortable', uiFontSize: 'large', accent: '#7a55e0', accentDark: '#7a55e0',
  }),
  preset('glass', '液态玻璃', 'iOS 27 风格：毛玻璃模糊 + 半透明层叠 + 动态光影 + 连续圆角。', {
    skin: 'glass', material: 'acrylic', materialDepth: 40, cornerRadius: 'round', density: 'comfortable',
  }),
]

/** 会话式导出包络：format / version 单独写，以后加字段时旧导入器仍能认。 */
export interface AppearanceExport {
  format: 'tianshu-appearance'
  version: number
  exportedAt: string
  appearance: AppearancePatch
}

export const appearanceExportFormat = 'tianshu-appearance'
export const appearanceExportVersion = 1

export function exportAppearance(settings: AppSettings): string {
  const appearance = {} as AppearancePatch
  for (const key of appearanceKeys) {
    // 逐键拷贝：settings 上可能有别的字段，不能整对象塞进导出包。
    ;(appearance as Record<string, unknown>)[key] = settings[key]
  }
  const payload: AppearanceExport = {
    format: appearanceExportFormat,
    version: appearanceExportVersion,
    exportedAt: new Date().toISOString(),
    appearance,
  }
  return JSON.stringify(payload, null, 2)
}

export type ParseResult = { ok: true; patch: AppearancePatch } | { ok: false; error: string }

/** 导入校验：任何一项认不出就整份拒绝并说明是哪一项，不做部分套用。 */
export function parseAppearance(text: string): ParseResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: '不是合法的 JSON 文件' }
  }
  if (!raw || typeof raw !== 'object') return { ok: false, error: '文件内容不是一份外观配置' }
  const envelope = raw as Partial<AppearanceExport>
  if (envelope.format !== appearanceExportFormat) return { ok: false, error: '不是栖坞导出的外观文件' }
  if (envelope.version !== appearanceExportVersion) {
    return { ok: false, error: `不支持的外观文件版本：${String(envelope.version)}` }
  }
  const source = envelope.appearance
  if (!source || typeof source !== 'object') return { ok: false, error: '文件里没有外观字段' }

  const patch = {} as Record<string, unknown>
  for (const key of appearanceKeys) {
    const value = (source as Record<string, unknown>)[key]
    // skin 是后加的维度：1 版导出包里没有这一项，缺它就按出厂的墨色皮肤算，不整份拒绝。
    if (value === undefined && key === 'skin') { patch[key] = 'ink'; continue }
    if (value === undefined) return { ok: false, error: `缺少字段：${key}` }
    let normalized = value
    const allowed = enums[key]
    if (allowed) {
      if (typeof value !== 'string' || !allowed.includes(value)) {
        return { ok: false, error: `字段 ${key} 的取值不合法：${String(value)}` }
      }
    } else if (key === 'tintSeed' || key === 'accent' || key === 'accentDark') {
      if (typeof value !== 'string' || !HEX.test(value)) return { ok: false, error: `字段 ${key} 不是 #RRGGBB` }
    } else if (key === 'materialDepth') {
      // 兼容 1 版导出包里的三档文本，读进来统一成 0–100。
      if (typeof value === 'string') {
        const legacy: Record<string, number> = { clear: 20, standard: 50, thick: 80 }
        normalized = legacy[value.trim().toLowerCase()]
      }
      if (typeof normalized !== 'number' || !Number.isInteger(normalized) || normalized < 0 || normalized > 100) {
        return { ok: false, error: '字段 materialDepth 必须是 0–100 的整数' }
      }
    } else if (key === 'tintStrength') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) {
        return { ok: false, error: '字段 tintStrength 必须是 0–100 的整数' }
      }
    } else if (key === 'accentSplit') {
      if (typeof value !== 'boolean') return { ok: false, error: '字段 accentSplit 必须是布尔值' }
    }
    patch[key] = normalized
  }
  return { ok: true, patch: patch as AppearancePatch }
}
