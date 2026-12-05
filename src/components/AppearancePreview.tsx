import type { AppSettings } from '../types'
import { tintPresets } from '../theme/tint'

const themeNames: Record<AppSettings['theme'], string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
  scheduled: '定时',
}

const materialNames: Record<AppSettings['material'], string> = {
  mica: '云母',
  'mica-alt': '云母 Alt',
  acrylic: '亚克力',
  blur: '模糊',
  solid: '纯色',
}

const depthNames: Record<AppSettings['materialDepth'], string> = {
  clear: '通透',
  standard: '标准',
  thick: '厚实',
}

const contrastNames: Record<AppSettings['contrast'], string> = {
  standard: '标准',
  high: '高对比',
}

const radiusNames: Record<AppSettings['cornerRadius'], string> = {
  sharp: '直角',
  standard: '标准圆角',
  round: '圆润',
}

const densityNames: Record<AppSettings['density'], string> = {
  compact: '紧凑',
  standard: '标准密度',
  comfortable: '宽松',
}

const fontNames: Record<AppSettings['uiFontSize'], string> = {
  small: '小字号',
  standard: '标准字号',
  large: '大字号',
}

/**
 * 外观设置的实时预览：不读任何 props 里的颜色，全部用根节点上的外观令牌，
 * 所以主题、色板、材质、通透度、强调色、对比度、代码块配色都会自动反映。
 * 背景加一层强调色光晕，透明材质的 alpha 差异才看得出来。
 */
export function AppearancePreview({ settings }: { settings: AppSettings }) {
  const tintName = tintPresets.find(item => item.value === settings.tint)?.name ?? '自定义'
  const materialLabel = settings.material === 'solid'
    ? '纯色'
    : `${materialNames[settings.material]}·${depthNames[settings.materialDepth]}`
  // 只列与默认不同的骨架项，默认项不占位，避免摘要被撑成一长串。
  const frame = [
    settings.cornerRadius !== 'standard' ? radiusNames[settings.cornerRadius] : '',
    settings.density !== 'standard' ? densityNames[settings.density] : '',
    settings.uiFontSize !== 'standard' ? fontNames[settings.uiFontSize] : '',
  ].filter(Boolean)
  const summary = [
    themeNames[settings.theme],
    tintName,
    materialLabel,
    contrastNames[settings.contrast],
    ...frame,
  ].join(' · ')

  return (
    <div className="appearance-preview" aria-hidden="true">
      <div className="appearance-preview-head">
        <span>实时预览</span>
        <b>{summary}</b>
      </div>

      <div className="appearance-preview-window">
        <div className="appearance-preview-titlebar">
          <span className="appearance-preview-brand"><i />栖坞</span>
          <span className="appearance-preview-controls">—　□　×</span>
        </div>

        <div className="appearance-preview-body">
          <aside className="appearance-preview-rail">
            <i className="appearance-preview-logo" />
            <i className="appearance-preview-nav active" />
            <i className="appearance-preview-nav" />
            <i className="appearance-preview-nav" />
          </aside>

          <div className="appearance-preview-main">
            <div className="appearance-preview-col">
              <div className="appearance-preview-headrow">
                <div>
                  <b>模型库</b>
                  <span className="appearance-preview-sub">6 个模型 · 2 个下载中</span>
                </div>
                <span className="appearance-preview-cta">新建对话</span>
              </div>

              <div className="appearance-preview-card">
                <div className="appearance-preview-card-top">
                  <span>LLM</span>
                  <em>4.7 GB</em>
                </div>
                <b>Qwen3 8B Instruct</b>
                <div className="appearance-preview-bar"><i /></div>
              </div>

              <div className="appearance-preview-row">
                <i />
                <span>把这份周报压缩成三条</span>
                <em>12</em>
              </div>
            </div>

            <div className="appearance-preview-col">
              <div className="appearance-preview-code">
                <div className="appearance-preview-code-head">
                  <span>TS</span>
                  <span>复制</span>
                </div>
                <pre><code><span className="k">const</span>{' theme = '}<span className="s">'dark'</span>{';'}{'\n'}<span className="c">{'// 代码块跟随外观'}</span>{'\n'}<span className="k">run</span>{'({ accent, tint });'}</code></pre>
              </div>

              <div className="appearance-preview-chips">
                <span>强调色</span>
                <i className="accent" />
                <span>描边</span>
                <i className="line" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
