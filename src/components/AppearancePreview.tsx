import type { AppSettings } from '../types'
import { tintPresets } from '../theme/tint'

const themeNames: Record<AppSettings['theme'], string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
  scheduled: '定时',
}

const skinNames: Record<AppSettings['skin'], string> = {
  ink: '墨色',
  glass: '液态玻璃',
}

const materialNames: Record<AppSettings['material'], string> = {
  mica: '云母',
  'mica-alt': '云母 Alt',
  acrylic: '亚克力',
  blur: '模糊',
  solid: '纯色',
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
export function AppearancePreview({ settings, compact = false }: { settings: AppSettings; compact?: boolean }) {
  const tintName = tintPresets.find(item => item.value === settings.tint)?.name ?? '自定义'
  const materialLabel = settings.material === 'solid'
    ? '纯色'
    : `${materialNames[settings.material]} · 通透度 ${settings.materialDepth}%`
  // 只列与默认不同的骨架项，默认项不占位，避免摘要被撑成一长串。
  const frame = [
    settings.cornerRadius !== 'standard' ? radiusNames[settings.cornerRadius] : '',
    settings.density !== 'standard' ? densityNames[settings.density] : '',
    settings.uiFontSize !== 'standard' ? fontNames[settings.uiFontSize] : '',
  ].filter(Boolean)
  const summary = [
    themeNames[settings.theme],
    // 皮肤只在不是出厂默认时才占位：默认就是墨色，写出来只是噪音。
    settings.skin !== 'ink' ? skinNames[settings.skin] : '',
    tintName,
    materialLabel,
    contrastNames[settings.contrast],
    ...frame,
  ].filter(Boolean).join(' · ')

  // 紧凑态（设置页右上）不再塞一个缩到 320px 的假应用：两列布局在里面必被裁掉，
  // 也看不清材质。这里只留一块「窗口 → 导航 → 卡片」的样张，尺寸够读、层次一眼能分。
  if (compact) {
    return (
      <div className="appearance-preview compact" aria-hidden="true">
        <div className="appearance-preview-head">
          <span>实时预览</span>
        </div>
        <p className="appearance-preview-summary">{summary}</p>
        <div className="apv-stage">
          <div className="apv-window">
            <div className="apv-rail">
              <i className="apv-logo" />
              <i className="apv-dot is-on" />
              <i className="apv-dot" />
              <i className="apv-dot" />
            </div>
            <div className="apv-main">
              <div className="apv-head">
                <b>模型库</b>
                <span className="apv-badge">预览</span>
              </div>
              <div className="apv-card">
                <span className="apv-label">卡片</span>
                <b className="apv-title">Qwen3 8B</b>
                <p className="apv-text">正文压在壁纸上也清楚。</p>
                <div className="apv-actions">
                  <span className="apv-chip">4.2 GB</span>
                  <span className="apv-btn">下载</span>
                </div>
              </div>
              <div className="apv-meter"><i /></div>
            </div>
          </div>
        </div>
        <div className="apv-foot">
          <span>窗口</span>
          <i />
          <span>导航</span>
          <i />
          <span>卡片</span>
        </div>
      </div>
    )
  }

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
