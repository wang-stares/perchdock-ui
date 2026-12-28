import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import {
  AlertCircle, ArrowRight, Bell, Check, ChevronDown, ChevronRight, Clock, Copy, Download,
  ExternalLink, FileText, FolderOpen, Gauge, Keyboard, Layers, Megaphone,
  Monitor, Moon, Palette, RefreshCw, RotateCcw, Search, SlidersHorizontal, Sparkles,
  Sun, Trash2, Upload, Waves, X,
} from 'lucide-react'
import { api, agentApi, getRuntimeVersion } from '../api'
import { releaseHistory, releaseHistoryStable, type ReleaseHistoryItem, type ReleaseNoteSection } from '../data/releaseHistory'
import { APP_VERSION } from '../version'
import type {
  AgentMemoryInfo, AppSettings, AutostartState, DiagnosticLogStatus, Edge0State, GpuRuntimeState, HardwareProfile,
  ModelDirectoryState, ModelSourcesState, PageKey, StorageOverview, UpdateCheck, UpdateOutcome, WorkspaceInfo,
} from '../types'
import { formatBytes, formatReleaseDate, noteLines, useUpdateDownload } from '../components/UpdatePanel'
import { BrandMark } from '../components/BrandMark'
import { FontLibrary } from '../components/FontLibrary'
import { AppearancePreview } from '../components/AppearancePreview'
import { GuideChecklist, guideProgress, type GuideSignals } from '../components/Guide'
import { ThemeIcon, StartupIcon, ChatIcon, FontIcon, ModelIcon, StorageIcon, AgentIcon, UpdateIcon, LogIcon, AboutIcon, AccessibilityIcon, GuideIcon } from '../components/SettingsIcons'
import { defaultTintStrength, tintPresets, tintSolids, tintSwatchGroups } from '../theme/tint'
import { accentPresets, onAccent } from '../theme/accent'
import { appearanceKeys, appearancePresets, defaultAppearance, exportAppearance, parseAppearance, type AppearancePreset } from '../theme/presets'
import { ConfirmDialog, NumberField } from '../components/SettingsControls'
import { SelectMenu } from '../components/SelectMenu'
import type { SettingsSaveStatus } from '../types'

type SettingsPageId =
  | 'appearance' | 'accessibility'
  | 'chat-input' | 'chat-reading' | 'fonts' | 'agent'
  | 'backend' | 'recommendations' | 'sources' | 'inference-advanced'
  | 'downloads' | 'storage'
  | 'startup' | 'diagnostics'
  | 'update' | 'release-notes' | 'about-guide'
type SettingsModuleId = 'look' | 'chat' | 'model' | 'data' | 'system' | 'maintenance'

/** 设置详情页的第三层：小节标题。标题只在这张表里写一次，卡片与本页目录共用，两处不会漂移。 */
const BLOCKS = {
  'appearance-theme': '主题与定时',
  'appearance-palette': '色板与自定义',
  'appearance-window': '窗口与版式',
  'appearance-accent': '强调色与分套',
  'appearance-contrast': '对比度与代码块',
  'appearance-motion': '动画与换页',
  'a11y-vision': '视觉与动态',
  'a11y-operate': '操作与导航',
  'a11y-read': '阅读与播报',
  'startup-launch': '启动',
  'startup-window': '窗口行为',
  'startup-autostart': '登录自启',
  'chat-input': '输入与显示',
  'chat-reading': '阅读与工作显示',
  'inference-backend': '后端与设备',
  'inference-gpu': '显卡加速',
  'inference-advanced': '内置推理高级参数',
  'inference-weights': '模型下载与权重',
  'inference-edge0': 'Edge0 · 无界方舟',
  'inference-sources': '模型来源',
  'storage-dirs': '目录与清理',
  'storage-download': '下载行为',
  'storage-reset': '重置偏好',
  'agent-network': '联网读取',
  'agent-browser': '浏览器',
  'agent-memory': '本机记忆',
  'update-auto': '自动更新',
  'update-state': '当前版本与诊断',
  'diagnostics-record': '日志记录',
  'diagnostics-view': '日志查看',
  'about-info': '版本与信息',
} as const

type BlockId = keyof typeof BLOCKS

type SettingsIcon = (props: { size?: number }) => ReactNode

const pageMeta: Record<SettingsPageId, { title: string; description: string; icon: SettingsIcon }> = {
  appearance: { title: '外观与主题', description: '主题、色板、材质、版式与强调色；改动立即生效。', icon: ThemeIcon },
  accessibility: { title: '无障碍', description: '为视力、动作、键盘导航和阅读习惯提供辅助选项。', icon: AccessibilityIcon },
  'chat-input': { title: '对话与输入', description: '发送快捷键。', icon: ChatIcon },
  'chat-reading': { title: '阅读与工作显示', description: '消息、步骤、代码和长文的阅读方式；立即生效。', icon: ChatIcon },
  fonts: { title: '字体库', description: '浏览、下载和上传对话阅读字体；界面仍使用系统字体。', icon: FontIcon },
  agent: { title: 'Agent 与记忆', description: '默认工作区、联网读取授权、无头浏览器模式，以及本机记忆的概览与清理。', icon: AgentIcon },
  backend: { title: '后端与设备', description: '推理后端、硬件预算、显卡加速与 Edge0 连接。', icon: ModelIcon },
  recommendations: { title: '模型选择与推荐', description: '量化档位、推荐偏好、评估口径与显存相关的高级策略。', icon: SlidersHorizontal },
  sources: { title: '模型来源', description: '模型目录与下载来源；开关会立即参与搜索和候选过滤。', icon: Download },
  'inference-advanced': { title: '高级推理', description: '仅内置 llama.cpp 生效；修改后需保存并重启当前模型。', icon: Gauge },
  downloads: { title: '下载与通知', description: '队列并发、限速、体积上限和完成提醒。', icon: Download },
  storage: { title: '存储与重置', description: '本机目录、磁盘占用、缓存清理与恢复全部偏好。', icon: StorageIcon },
  startup: { title: '启动与窗口', description: '启动页、默认落点、关闭行为与 Windows 登录自启。', icon: StartupIcon },
  diagnostics: { title: '日志与诊断', description: '按需记录本机系统与对话日志，设置保留策略并查看最近内容。', icon: LogIcon },
  update: { title: '更新', description: '检查与安装更新、更新通道和更新诊断。', icon: UpdateIcon },
  'release-notes': { title: '版本公告', description: '当前版本与历史版本的完整公告，随安装包离线保存。', icon: Megaphone },
  'about-guide': { title: '上手与关于', description: '四步上手清单、版本信息、许可与开源边界。', icon: AboutIcon },
}

const moduleMeta: Record<SettingsModuleId, { title: string; pages: SettingsPageId[]; icon: SettingsIcon }> = {
  look: { title: '外观与无障碍', pages: ['appearance', 'accessibility'], icon: ThemeIcon },
  chat: { title: '对话与 Agent', pages: ['chat-input', 'chat-reading', 'fonts', 'agent'], icon: ChatIcon },
  model: { title: '模型与推理', pages: ['backend', 'recommendations', 'sources', 'inference-advanced'], icon: ModelIcon },
  data: { title: '下载与数据', pages: ['downloads', 'storage'], icon: StorageIcon },
  system: { title: '系统与诊断', pages: ['startup', 'diagnostics'], icon: StartupIcon },
  maintenance: { title: '更新与帮助', pages: ['update', 'release-notes', 'about-guide'], icon: UpdateIcon },
}

const moduleOrder: SettingsModuleId[] = ['look', 'chat', 'model', 'data', 'system', 'maintenance']
const allPages = Object.keys(pageMeta) as SettingsPageId[]
const moduleOfPage = (page: SettingsPageId): SettingsModuleId =>
  moduleOrder.find(id => moduleMeta[id].pages.includes(page)) ?? 'look'

/** 小节标题：`card` 是整张卡片的标题，`group` 是长卡片内部的分段标题；id 供搜索与跳转定位。 */
function BlockTitle({ id, hint, level = 'card' }: { id: BlockId; hint?: string; level?: 'card' | 'group' }) {
  const Tag = level === 'card' ? 'h3' : 'h4'
  return (
    <>
      <Tag className={`settings-block-title ${level}`} id={`settings-block-${id}`}>{BLOCKS[id]}</Tag>
      {hint && <p className="settings-block-hint">{hint}</p>}
    </>
  )
}

function themeLabel(value: AppSettings['theme']) {
  return value === 'light' ? '浅色' : value === 'dark' ? '深色' : '跟随系统'
}

function materialLabel(value: AppSettings['material']) {
  if (value === 'acrylic') return '亚克力'
  if (value === 'mica') return '云母'
  if (value === 'mica-alt') return '云母 Alt'
  if (value === 'blur') return '模糊'
  return '纯色'
}

function backendLabel(value: AppSettings['backend']) {
  return value === 'auto' ? '自动探测' : value === 'ollama' ? 'Ollama' : value === 'edge0' ? 'Edge0' : '内置 llama.cpp'
}

function fontLabel(value: string) {
  if (value === 'system') return '系统字体'
  if (value === 'misans') return 'MiSans'
  if (value.startsWith('catalog:')) return '字体库'
  if (value.startsWith('custom:')) return '自定义字体'
  return '系统字体'
}

function cleanCpuName(name?: string) {
  return name?.replace(/\(R\)|\(TM\)/g, '').replace(/\s+/g, ' ').trim() || '正在读取硬件'
}

/** Release 标题已带（YYMMDD）时不再追加发布日期，避免界面出现两个日期。 */
function releaseNameLabel(name: string, version: string, publishedAt: string) {
  const label = name || `v${version}`
  const hasDateCode = /（\d{6}）/.test(label)
  return `${label}${publishedAt && !hasDateCode ? ` · ${formatReleaseDate(publishedAt)} 发布` : ''}`
}

function Toggle({ checked, label, describedBy, onChange, disabled = false }: {
  checked: boolean
  label: string
  describedBy?: string
  onChange: (next: boolean) => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      className={`source-switch ${checked ? 'on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="source-switch-knob" aria-hidden />
    </button>
  )
}

/* ── 外观与主题 ─────────────────────────────────────────────────────── */

function AutostartSettings() {
  const [state, setState] = useState<AutostartState | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  useEffect(() => {
    let alive = true
    void api.autostart().then(next => { if (alive) setState(next) })
      .catch(() => { if (alive) setNote('读取开机自启状态失败，稍后重试。') })
    return () => { alive = false }
  }, [])

  async function toggle(next: boolean) {
    setBusy(true)
    setNote('')
    try {
      setState(await api.setAutostart(next, state?.startMinimized === true))
      setNote(next ? '已写入当前用户的启动项，下次登录会启动栖坞。' : '已移除当前用户的启动项。')
    } catch (e) {
      setNote(e instanceof Error ? e.message : '修改开机自启失败')
    } finally { setBusy(false) }
  }

  async function toggleMinimized(next: boolean) {
    if (!state?.enabled) return
    setBusy(true)
    setNote('')
    try {
      setState(await api.setAutostart(true, next))
      setNote(next ? '下次登录会在托盘待命，不主动弹出主窗口。' : '下次登录会正常打开主窗口。')
    } catch (e) {
      setNote(e instanceof Error ? e.message : '修改登录启动行为失败')
    } finally { setBusy(false) }
  }

  const stale = state?.enabled && state.registeredPath &&
    state.appPath && state.registeredPath.toLowerCase() !== state.appPath.toLowerCase()

  return (
    <section className="settings-card settings-detail-card" id="startup-autostart-panel">
      <BlockTitle id="startup-autostart" hint="写当前用户的 Run 键，不请求管理员权限。" />
      <div className="setting-row">
        <div className="setting-copy">
          <div className="setting-name">开机自启</div>
          <div className="setting-desc">
            登录 Windows 后自动启动栖坞。写入当前用户的 <code>Run</code> 启动项，不需要管理员权限；关掉开关会删掉这一项。
          </div>
        </div>
        <Toggle
          checked={state?.enabled === true}
          label="开机自启"
          disabled={busy || !state?.supported}
          onChange={next => void toggle(next)}
        />
      </div>
      <div className="setting-row">
        <div className="setting-copy">
          <div className="setting-name">登录后只在托盘待命</div>
          <div className="setting-desc">
            只影响登录自启：启动后不弹主窗口，左键托盘图标恢复。手动打开栖坞不受影响。
          </div>
        </div>
        <Toggle
          checked={state?.startMinimized === true}
          label="登录后只在托盘待命"
          disabled={busy || !state?.supported || !state?.enabled}
          onChange={next => void toggleMinimized(next)}
        />
      </div>
      <div className="setting-row">
        <div className="setting-copy">
          <div className="setting-name">注册的客户端</div>
          <div className="setting-desc">只注册安装版 PerchDock.exe；开发时单独启动的内核不会写启动项。</div>
        </div>
        <code className="settings-path">{state?.registeredPath || state?.appPath || '正在读取…'}</code>
      </div>
      {stale && <div className="settings-callout">启动项指向的位置和当前客户端不一致，通常是安装目录换过。关掉再打开一次开关即可重写。</div>}
      {(state?.error || note) && <div className="settings-callout">{state?.error || note}</div>}
    </section>
  )
}

function AppearanceSettings({ settings, onChange }: { settings: AppSettings; onChange: (patch: Partial<AppSettings>) => void }) {
  const [hexDraft, setHexDraft] = useState(settings.tintSeed)
  const [accentDraft, setAccentDraft] = useState(settings.accent)
  const [accentDarkDraft, setAccentDarkDraft] = useState(settings.accentDark)
  const [transferNote, setTransferNote] = useState('')
  const [transferError, setTransferError] = useState('')
  const importInput = useRef<HTMLInputElement | null>(null)
  useEffect(() => { setHexDraft(settings.tintSeed) }, [settings.tintSeed])
  useEffect(() => { setAccentDraft(settings.accent) }, [settings.accent])
  useEffect(() => { setAccentDarkDraft(settings.accentDark) }, [settings.accentDark])

  const activePreset = tintPresets.find(item => item.value === settings.tint)
  const lightPreview = tintSolids('light', settings.tint, settings.tintSeed, settings.tintStrength)
  const darkPreview = tintSolids('dark', settings.tint, settings.tintSeed, settings.tintStrength)
  // 预设色板缩略图跟着当前明暗走；外观切换会触发重渲染，所以直接读根节点上的主题。
  const presetDark = document.documentElement.dataset.theme === 'dark'
  /** 整份外观字段都与预设一致才算选中：只差分毫的设置不冒充某个预设。 */
  const matchesPreset = (preset: AppearancePreset) => appearanceKeys.every(key =>
    String(settings[key]).toLowerCase() === String(preset.patch[key]).toLowerCase())

  /** 点「自定义」时从当前预设的种子与浓度起步，避免一下子跳成默认蓝。 */
  function chooseCustom() {
    if (settings.tint === 'custom') return
    onChange({
      tint: 'custom',
      tintSeed: activePreset?.seed ?? settings.tintSeed,
      // 中性预设浓度是 0；直接沿用会让自定义色板看起来「点了没反应」。
      tintStrength: activePreset?.strength || defaultTintStrength,
    })
  }

  function chooseSwatch(hex: string) {
    setHexDraft(hex)
    onChange({ tint: 'custom', tintSeed: hex })
  }

  function editSeed(next: string) {
    setHexDraft(next)
    if (/^#[0-9a-fA-F]{6}$/.test(next)) onChange({ tint: 'custom', tintSeed: next.toUpperCase() })
  }

  function editAccent(next: string) {
    setAccentDraft(next)
    if (/^#[0-9a-fA-F]{6}$/.test(next)) onChange({ accent: next.toUpperCase() })
  }

  function editAccentDark(next: string) {
    setAccentDarkDraft(next)
    if (/^#[0-9a-fA-F]{6}$/.test(next)) onChange({ accentDark: next.toUpperCase() })
  }

  /** 导出只写外观字段；用 Blob + 临时链接触发下载，不经过内核。 */
  function exportTheme() {
    const blob = new Blob([exportAppearance(settings)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `tianshu-appearance-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
    setTransferError('')
    setTransferNote('已导出当前外观；文件里只有外观字段，不含下载、推理与 Agent 设置。')
  }

  /** 导入先整份校验，任何一项认不出就拒绝，不做部分套用。 */
  async function importTheme(file: File) {
    let text: string
    try {
      text = await file.text()
    } catch {
      setTransferNote('')
      setTransferError('导入失败：读不到文件内容')
      return
    }
    const result = parseAppearance(text)
    if (!result.ok) {
      setTransferNote('')
      setTransferError(`导入失败：${result.error}`)
      return
    }
    onChange(result.patch)
    setTransferError('')
    setTransferNote(`已导入外观（${file.name}），界面已按文件更新。`)
  }

  return (
    <>
      <section className="settings-card settings-detail-card">
        <BlockTitle id="appearance-theme" />
        <div className="setting-row theme-preset-row">
          <div className="setting-copy">
            <div className="setting-name">主题预设</div>
            <div className="setting-desc">一键套用一整套外观；也能把当前外观导出成 JSON 备份，或导入别人分享的文件。导出只含外观字段，不含下载、推理与 Agent 设置。</div>
          </div>
          <div className="theme-presets">
            <div className="theme-preset-list" role="group" aria-label="主题预设">
              {appearancePresets.map(preset => {
                const active = matchesPreset(preset)
                const solids = tintSolids(presetDark ? 'dark' : 'light', preset.patch.tint, preset.patch.tintSeed, preset.patch.tintStrength)
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`theme-preset${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    data-tip={preset.description}
                    onClick={() => {
                      setTransferError('')
                      setTransferNote(`已套用预设「${preset.name}」：${preset.description}`)
                      onChange(preset.patch)
                    }}
                  >
                    <span
                      className={`theme-preset-shot${preset.patch.skin === 'glass' ? ' is-glass' : ''}`}
                      style={{ '--tp-canvas': solids.canvas, '--tp-rail': solids.rail, '--tp-surface': solids.surface, '--tp-accent': preset.patch.accent } as CSSProperties}
                      aria-hidden
                    >
                      <i className="theme-preset-shot-rail" />
                      <i className="theme-preset-shot-card" />
                      <i className="theme-preset-shot-dot" />
                    </span>
                    <span className="theme-preset-foot">
                      <span className="theme-preset-name">{preset.name}</span>
                      <span className="theme-preset-check" aria-hidden><Check size={11} /></span>
                    </span>
                  </button>
                )
              })}
            </div>
            <div className="theme-preset-actions">
              <button type="button" className="btn sm" onClick={exportTheme}><Download size={12} /> 导出</button>
              <button type="button" className="btn sm" onClick={() => importInput.current?.click()}><Upload size={12} /> 导入</button>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setTransferError('')
                  setTransferNote('已恢复默认外观；其余设置不受影响。')
                  onChange(defaultAppearance)
                }}
              >
                <RotateCcw size={12} /> 恢复默认
              </button>
              <input
                ref={importInput}
                type="file"
                accept="application/json,.json"
                className="sr-only"
                aria-label="导入外观文件"
                onChange={event => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) void importTheme(file)
                }}
              />
            </div>
          </div>
        </div>
        {transferNote && <div className="settings-callout">{transferNote}</div>}
        {transferError && <div className="settings-callout settings-callout-error">{transferError}</div>}

        <div className="setting-row" id="setting-theme">
          <div className="setting-copy">
            <div className="setting-name">主题</div>
            <div className="setting-desc">跟随系统，固定浅色 / 深色，或按本地时间自动切换；切换后立即生效。</div>
          </div>
          <div className="segmented" role="group" aria-label="主题">
            <button aria-pressed={settings.theme === 'system'} type="button" className={settings.theme === 'system' ? 'active' : ''} onClick={() => onChange({ theme: 'system' })}><Monitor size={12} /> 跟随系统</button>
            <button aria-pressed={settings.theme === 'light'} type="button" className={settings.theme === 'light' ? 'active' : ''} onClick={() => onChange({ theme: 'light' })}><Sun size={12} /> 浅色</button>
            <button aria-pressed={settings.theme === 'dark'} type="button" className={settings.theme === 'dark' ? 'active' : ''} onClick={() => onChange({ theme: 'dark' })}><Moon size={12} /> 深色</button>
            <button aria-pressed={settings.theme === 'scheduled'} type="button" className={settings.theme === 'scheduled' ? 'active' : ''} onClick={() => onChange({ theme: 'scheduled' })}><Clock size={12} /> 定时</button>
          </div>
        </div>

        <div className="setting-row" id="setting-skin">
          <div className="setting-copy">
            <div className="setting-name">视觉皮肤</div>
            <div className="setting-desc">墨色是默认语言：卡片近实心、层级靠描边。液态玻璃把面板画成白色通透玻璃：边缘带透镜折射与彩虹色散，贴轮廓一圈镜面亮边，导航选中项是一颗凸起的透镜气泡，圆角也更连续。皮肤与材质、色板、明暗都正交，可以任意叠加；玻璃要透出壁纸纹理，建议配亚克力或模糊。</div>
          </div>
          <div className="segmented" role="group" aria-label="视觉皮肤">
            <button aria-pressed={settings.skin === 'ink'} type="button" className={settings.skin === 'ink' ? 'active' : ''} onClick={() => onChange({ skin: 'ink' })}><Palette size={12} /> 墨色</button>
            <button aria-pressed={settings.skin === 'glass'} type="button" className={settings.skin === 'glass' ? 'active' : ''} onClick={() => onChange({ skin: 'glass' })}><Sparkles size={12} /> 液态玻璃</button>
          </div>
        </div>

        {settings.theme === 'scheduled' && (
          <div className="setting-row">
            <div className="setting-copy">
              <div className="setting-name">浅色与深色时段</div>
              <div className="setting-desc">从浅色开始时间起用浅色，到深色开始时间转深色；跨午夜自动按次日结算，两个时间相同按浅色。</div>
            </div>
            <div className="settings-time-group">
              <label className="settings-time">
                <span>浅色开始</span>
                <input
                  type="time"
                  value={settings.themeLightAt}
                  aria-label="浅色开始时间"
                  onChange={event => onChange({ themeLightAt: event.target.value })}
                />
              </label>
              <ArrowRight size={14} className="settings-time-arrow" />
              <label className="settings-time">
                <span>深色开始</span>
                <input
                  type="time"
                  value={settings.themeDarkAt}
                  aria-label="深色开始时间"
                  onChange={event => onChange({ themeDarkAt: event.target.value })}
                />
              </label>
            </div>
          </div>
        )}

      </section>

      <section className="settings-card settings-detail-card">
        <BlockTitle id="appearance-palette" />
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">界面色板</div>
            <div className="setting-desc">预设一键起步，也能用自己的种子色和浓度调出独一无二的底色；圆点左浅右深。</div>
          </div>
          <div className="segmented tint-segmented" role="group" aria-label="界面色板">
            {tintPresets.map(preset => {
              const light = tintSolids('light', preset.value, preset.seed, preset.strength)
              const dark = tintSolids('dark', preset.value, preset.seed, preset.strength)
              return (
                <button aria-pressed={settings.tint === preset.value}
                  key={preset.value}
                  type="button"
                  className={settings.tint === preset.value ? 'active' : ''}
                  onClick={() => onChange({ tint: preset.value })}
                >
                  <i
                    className="tint-dot"
                    style={{ background: `linear-gradient(135deg, ${light.canvas} 0 50%, ${dark.canvas} 50% 100%)` }}
                  />
                  {preset.name}
                </button>
              )
            })}
            <button aria-pressed={settings.tint === 'custom'}
              type="button"
              className={settings.tint === 'custom' ? 'active' : ''}
              onClick={chooseCustom}
            >
              <i
                className="tint-dot tint-dot-custom"
                style={{ background: `linear-gradient(135deg, ${lightPreview.canvas} 0 50%, ${darkPreview.canvas} 50% 100%)` }}
              />
              自定义
            </button>
          </div>
        </div>

        {settings.tint === 'custom' && (
          <div className="setting-row tint-custom-row">
            <div className="setting-copy">
              <div className="setting-name">自定义色板</div>
              <div className="setting-desc">点色块直接选，或用 HEX 精确输入；明度只在主题基准上小幅变化，浓度越高，底色越明显。</div>
            </div>
            <div className="tint-custom">
              <div className="tint-palette" role="group" aria-label="常用色板">
                {tintSwatchGroups.map(group => (
                  <div className="tint-swatch-group" key={group.name}>
                    <span className="tint-group-name">{group.name}</span>
                    <div className="tint-swatches">
                      {group.colors.map(color => {
                        const selected = settings.tintSeed.toUpperCase() === color.hex
                        return (
                          <button
                            key={color.hex}
                            type="button"
                            className={selected ? 'tint-swatch active' : 'tint-swatch'}
                            style={{ background: color.hex }}
                            data-tip={`${color.name} ${color.hex}`}
                            aria-label={`${color.name} ${color.hex}`}
                            aria-pressed={selected}
                            onClick={() => chooseSwatch(color.hex)}
                          >
                            {selected && <Check size={12} strokeWidth={3} style={{ color: onAccent(color.hex) }} />}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
              <div className="tint-controls">
                <label className="tint-hex-label">
                  <span>HEX</span>
                  <input
                    className="settings-hex"
                    lang="en"
                    value={hexDraft}
                    aria-label="色板种子色 HEX"
                    spellCheck={false}
                    onChange={event => editSeed(event.target.value)}
                    onBlur={() => setHexDraft(settings.tintSeed)}
                  />
                </label>
                <label className="tint-slider">
                  <span>浓度</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={settings.tintStrength}
                    onChange={event => onChange({ tint: 'custom', tintStrength: Number(event.target.value) })}
                  />
                  <b>{settings.tintStrength}</b>
                </label>
                <div className="tint-preview" aria-hidden>
                  <i className="tint-chip" style={{ background: lightPreview.canvas }}><b className="tint-chip-on-light">浅</b></i>
                  <i className="tint-chip" style={{ background: darkPreview.canvas }}><b className="tint-chip-on-dark">深</b></i>
                </div>
              </div>
            </div>
          </div>
        )}

      </section>

      <section className="settings-card settings-detail-card">
        <BlockTitle id="appearance-window" hint="材质决定壁纸透出多少；圆角、密度与字号只改版式，不改结构。" />
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">窗口材质</div>
            <div className="setting-desc">云母采用 Windows 11 原生色调，不显示壁纸纹理；云母 Alt 是标签页云母，底色更浅；亚克力会模糊壁纸并透出背景，为新安装默认；模糊是经典 Aero 毛玻璃；纯色模式不透视壁纸。系统不支持时自动回退到亚克力。</div>
          </div>
          <div className="segmented" role="group" aria-label="窗口材质">
            <button aria-pressed={settings.material === 'mica'} type="button" className={settings.material === 'mica' ? 'active' : ''} onClick={() => onChange({ material: 'mica' })}><Waves size={12} /> 云母</button>
            <button aria-pressed={settings.material === 'mica-alt'} type="button" className={settings.material === 'mica-alt' ? 'active' : ''} onClick={() => onChange({ material: 'mica-alt' })}><Layers size={12} /> 云母 Alt</button>
            <button aria-pressed={settings.material === 'acrylic'} type="button" className={settings.material === 'acrylic' ? 'active' : ''} onClick={() => onChange({ material: 'acrylic' })}><Layers size={12} /> 亚克力</button>
            <button aria-pressed={settings.material === 'blur'} type="button" className={settings.material === 'blur' ? 'active' : ''} onClick={() => onChange({ material: 'blur' })}><Waves size={12} /> 模糊</button>
            <button aria-pressed={settings.material === 'solid'} type="button" className={settings.material === 'solid' ? 'active' : ''} onClick={() => onChange({ material: 'solid' })}><Palette size={12} /> 纯色</button>
          </div>
        </div>

        <div className={`setting-row setting-row-stack ${settings.material === 'solid' ? 'is-disabled' : ''}`}>
          <div className="setting-copy">
            <div className="setting-name">材质通透度</div>
            <div className="setting-desc">0 最通透，100 最厚实；拖动即时生效。只影响云母、云母 Alt、亚克力与模糊，纯色模式固定不透明。</div>
          </div>
          <div className="depth-slider">
            <span className="depth-cap">通透</span>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={settings.materialDepth}
              disabled={settings.material === 'solid'}
              aria-label="材质通透度"
              aria-valuetext={`${settings.materialDepth}%`}
              onChange={(event) => onChange({ materialDepth: Number(event.target.value) })}
            />
            <span className="depth-cap">厚实</span>
            <b>{settings.materialDepth}%</b>
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">圆角</div>
            <div className="setting-desc">直角更利落，标准是默认观感，圆润更柔和；板块、卡片、按钮、输入框、导航与浮层统一跟随设置，仅圆形色块、开关和进度条保持固定。</div>
          </div>
          <div className="segmented" role="group" aria-label="圆角">
            <button aria-pressed={settings.cornerRadius === 'sharp'} type="button" className={settings.cornerRadius === 'sharp' ? 'active' : ''} onClick={() => onChange({ cornerRadius: 'sharp' })}>直角</button>
            <button aria-pressed={settings.cornerRadius === 'standard'} type="button" className={settings.cornerRadius === 'standard' ? 'active' : ''} onClick={() => onChange({ cornerRadius: 'standard' })}>标准</button>
            <button aria-pressed={settings.cornerRadius === 'round'} type="button" className={settings.cornerRadius === 'round' ? 'active' : ''} onClick={() => onChange({ cornerRadius: 'round' })}>圆润</button>
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">界面密度</div>
            <div className="setting-desc">只调页面、导航、卡片与设置行的留白，不改字号与颜色；「无障碍 → 放大点击区域」仍然优先。</div>
          </div>
          <div className="segmented" role="group" aria-label="界面密度">
            <button aria-pressed={settings.density === 'compact'} type="button" className={settings.density === 'compact' ? 'active' : ''} onClick={() => onChange({ density: 'compact' })}>紧凑</button>
            <button aria-pressed={settings.density === 'standard'} type="button" className={settings.density === 'standard' ? 'active' : ''} onClick={() => onChange({ density: 'standard' })}>标准</button>
            <button aria-pressed={settings.density === 'comfortable'} type="button" className={settings.density === 'comfortable' ? 'active' : ''} onClick={() => onChange({ density: 'comfortable' })}>宽松</button>
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">界面字号</div>
            <div className="setting-desc">缩放导航、设置、列表与卡片上的文字；对话阅读区仍由「对话与输入 → 阅读字号」单独控制。</div>
          </div>
          <div className="segmented" role="group" aria-label="界面字号">
            <button aria-pressed={settings.uiFontSize === 'small'} type="button" className={settings.uiFontSize === 'small' ? 'active' : ''} onClick={() => onChange({ uiFontSize: 'small' })}>小</button>
            <button aria-pressed={settings.uiFontSize === 'standard'} type="button" className={settings.uiFontSize === 'standard' ? 'active' : ''} onClick={() => onChange({ uiFontSize: 'standard' })}>标准</button>
            <button aria-pressed={settings.uiFontSize === 'large'} type="button" className={settings.uiFontSize === 'large' ? 'active' : ''} onClick={() => onChange({ uiFontSize: 'large' })}>大</button>
          </div>
        </div>

      </section>

      <section className="settings-card settings-detail-card">
        <BlockTitle id="appearance-accent" hint="按钮、选中态、进度条与链接都用这一套颜色。" />
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">深浅色分套强调色</div>
            <div className="setting-desc">打开后浅色与深色各用一套强调色，切换主题时按钮、选中态与进度条跟着换色；关闭时两套都用下面这一套。</div>
          </div>
          <Toggle checked={settings.accentSplit} label="深浅色分套强调色" onChange={next => onChange({ accentSplit: next })} />
        </div>

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">{settings.accentSplit ? '浅色强调色' : '强调色'}</div>
            <div className="setting-desc">默认靛蓝；八档预设或任意 HEX，强调色上的文字会自动选黑或白。</div>
          </div>
          <div className="swatches" role="group" aria-label="强调色">
            {accentPresets.map(accent => {
              const active = settings.accent.toUpperCase() === accent.value.toUpperCase()
              return (
                <button
                  key={accent.value}
                  type="button"
                  data-tip={accent.name}
                  aria-label={accent.name}
                  className={`swatch ${active ? 'active' : ''}`}
                  style={{ background: accent.value }}
                  onClick={() => onChange({ accent: accent.value })}
                >
                  {active && <Check size={12} color={onAccent(accent.value)} />}
                </button>
              )
            })}
          </div>
        </div>

        <div className="setting-row accent-custom-row">
          <div className="setting-copy">
            <div className="setting-name">自定义强调色</div>
            <div className="setting-desc">任意 #RRGGBB；浅色强调色会自动换深色文字，不会出现白字看不清。</div>
          </div>
          <div className="accent-custom">
            <input
              className="settings-hex"
              lang="en"
              value={accentDraft}
              aria-label="强调色 HEX"
              spellCheck={false}
              onChange={event => editAccent(event.target.value)}
              onBlur={() => setAccentDraft(settings.accent)}
            />
            <span
              className="accent-sample"
              style={{ background: settings.accent, color: onAccent(settings.accent) }}
              aria-hidden
            >
              Aa
            </span>
          </div>
        </div>

        {settings.accentSplit && (
          <>
            <div className="setting-row">
              <div className="setting-copy">
                <div className="setting-name">深色强调色</div>
                <div className="setting-desc">只在深色主题下生效；同样八档预设或任意 HEX，文字自动选黑或白。</div>
              </div>
              <div className="swatches" role="group" aria-label="深色强调色">
                {accentPresets.map(accent => {
                  const active = settings.accentDark.toUpperCase() === accent.value.toUpperCase()
                  return (
                    <button
                      key={accent.value}
                      type="button"
                      data-tip={accent.name}
                      aria-label={accent.name}
                      className={`swatch ${active ? 'active' : ''}`}
                      style={{ background: accent.value }}
                      onClick={() => onChange({ accentDark: accent.value })}
                    >
                      {active && <Check size={12} color={onAccent(accent.value)} />}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="setting-row accent-custom-row">
              <div className="setting-copy">
                <div className="setting-name">自定义深色强调色</div>
                <div className="setting-desc">任意 #RRGGBB；深色主题下按钮、选中态与进度条都用它。</div>
              </div>
              <div className="accent-custom">
                <input
                  className="settings-hex"
                  lang="en"
                  value={accentDarkDraft}
                  aria-label="深色强调色 HEX"
                  spellCheck={false}
                  onChange={event => editAccentDark(event.target.value)}
                  onBlur={() => setAccentDarkDraft(settings.accentDark)}
                />
                <span
                  className="accent-sample"
                  style={{ background: settings.accentDark, color: onAccent(settings.accentDark) }}
                  aria-hidden
                >
                  Aa
                </span>
              </div>
            </div>
          </>
        )}

      </section>

      <section className="settings-card settings-detail-card">
        <BlockTitle id="appearance-contrast" />
        <div className="setting-row" id="setting-contrast">
          <div className="setting-copy">
            <div className="setting-name">对比度</div>
            <div className="setting-desc">高对比抬高次级文字、描边与选中底，适合强光或低对比度屏幕；强调色和语义色不变。</div>
          </div>
          <div className="segmented" role="group" aria-label="对比度">
            <button aria-pressed={settings.contrast === 'standard'}
              type="button"
              className={settings.contrast === 'standard' ? 'active' : ''}
              onClick={() => onChange({ contrast: 'standard' })}
            >
              标准
            </button>
            <button aria-pressed={settings.contrast === 'high'}
              type="button"
              className={settings.contrast === 'high' ? 'active' : ''}
              onClick={() => onChange({ contrast: 'high' })}
            >
              高对比
            </button>
          </div>
        </div>

      </section>

      <section className="settings-card settings-detail-card">
        <BlockTitle id="appearance-motion" hint="只动内容层；取景框、导航与标题栏一律不动。" />
        <div className="setting-row" id="setting-motion">
          <div className="setting-copy">
            <div className="setting-name">页面动画</div>
            <div className="setting-desc">换页与浮层的总开关：打开时按下面的「换页效果」过渡，关闭后全部直接切换。卡片底板与侧栏原地不动。不跟随系统「减少动态效果」。</div>
          </div>
          <Toggle checked={settings.motion} label="页面动画" onChange={next => onChange({ motion: next })} />
        </div>

        <div className={`setting-row ${settings.motion ? '' : 'is-disabled'}`} id="setting-page-transition">
          <div className="setting-copy">
            <div className="setting-name">换页效果</div>
            <div className="setting-desc" id="appearance-transition-desc">一镜到底：旧页与新页在同一个取景框里整幅推移，两层同时在场；上浮淡入：旧页当场换掉，新页做一次很短的上浮淡入。两种都只动内容层，卡片底板与侧栏不动。</div>
          </div>
          <div className="segmented" role="group" aria-label="换页效果" aria-describedby="appearance-transition-desc">
            <button
              type="button"
              disabled={!settings.motion}
              aria-pressed={settings.pageTransition === 'oneshot'}
              aria-describedby="appearance-transition-desc"
              className={settings.pageTransition === 'oneshot' ? 'active' : ''}
              onClick={() => onChange({ pageTransition: 'oneshot' })}
            >
              一镜到底
            </button>
            <button
              type="button"
              disabled={!settings.motion}
              aria-pressed={settings.pageTransition === 'fade'}
              aria-describedby="appearance-transition-desc"
              className={settings.pageTransition === 'fade' ? 'active' : ''}
              onClick={() => onChange({ pageTransition: 'fade' })}
            >
              上浮淡入
            </button>
          </div>
        </div>

        <div className="settings-callout">
          若材质显示为纯色，请确认 Windows「设置 → 个性化 → 颜色 → 透明效果」已开启。
          <button
            type="button"
            className="inline-link"
            onClick={() => { void import('@tauri-apps/api/core').then(({ invoke }) => invoke('open_transparency_settings')).catch(() => { /* browser preview */ }) }}
          >
            打开设置
          </button>
        </div>
      </section>
    </>
  )
}

/* ── 无障碍 ─────────────────────────────────────────────────────────── */

function AccessibilitySettings({ settings, onChange, onOpenAppearance }: { settings: AppSettings; onChange: (patch: Partial<AppSettings>) => void; onOpenAppearance: (target?: string) => void }) {
  const activeCount = [
    settings.contrast === 'high',
    !settings.motion,
    settings.focusBoost,
    settings.largeTargets,
    settings.relaxedText,
    settings.announceChanges,
    settings.skipLink,
  ].filter(Boolean).length
  const atDefaults = activeCount === 0
  return (
    <>
    <section className="settings-card settings-detail-card">
      <div className="settings-detail-lead">
        <span className="chip">辅助</span>
        <span>{atDefaults ? '当前全部默认，界面保持现有观感；只有你主动打开的选项才会改变界面。' : `当前 ${activeCount} 项已生效，改哪一项都会立即反馈到界面。`}</span>
      </div>

      <BlockTitle id="a11y-vision" />
      <div className="setting-row" id="a11y-contrast-link">
        <div className="setting-copy">
          <div className="setting-name">高对比模式</div>
          <div className="setting-desc" id="a11y-contrast-desc">抬高次级文字、描边与选中底，不换强调色。唯一编辑入口位于「外观与主题 → 对比度」。</div>
        </div>
        <div className="settings-row-end">
          <span className="chip">{settings.contrast === 'high' ? '高对比' : '标准'}</span>
          <button type="button" className="settings-cross-link" onClick={() => onOpenAppearance('setting-contrast')}>前往调整<ChevronRight size={13} /></button>
        </div>
      </div>

      <div className="setting-row" id="a11y-motion-link">
        <div className="setting-copy">
          <div className="setting-name">减少动态效果</div>
          <div className="setting-desc" id="a11y-motion-desc">关闭换页、浮层、进度与步骤动画。唯一编辑入口位于「外观与主题 → 页面动画」；不跟随系统设置。</div>
        </div>
        <div className="settings-row-end">
          <span className="chip">{settings.motion ? '动画已开启' : '动态已减少'}</span>
          <button type="button" className="settings-cross-link" onClick={() => onOpenAppearance('setting-motion')}>前往调整<ChevronRight size={13} /></button>
        </div>
      </div>

    </section>

    <section className="settings-card settings-detail-card">
      <BlockTitle id="a11y-operate" hint="给触控、手部不便与键盘导航准备的选项。" />
      <div className="setting-row" id="setting-large-targets">
        <div className="setting-copy">
          <div className="setting-name">放大点击区域</div>
          <div className="setting-desc" id="a11y-targets-desc">把按钮、设置行与分段控件抬到至少 40–44px，方便触控和手部不便时点按；色板小圆点不受影响。</div>
        </div>
        <Toggle checked={settings.largeTargets} label="放大点击区域" describedBy="a11y-targets-desc" onChange={next => onChange({ largeTargets: next })} />
      </div>

      <div className="setting-row" id="setting-skip-link">
        <div className="setting-copy">
          <div className="setting-name">跳到主要内容</div>
          <div className="setting-desc" id="a11y-skip-desc">在窗口顶部常驻一个跳转入口，点击或回车把焦点直接移到主内容区，跳过标题栏与侧栏；默认关闭，开启后才会显示。</div>
        </div>
        <Toggle checked={settings.skipLink} label="跳到主要内容" describedBy="a11y-skip-desc" onChange={next => onChange({ skipLink: next })} />
      </div>

      <div className="setting-row" id="setting-focus-boost">
        <div className="setting-copy">
          <div className="setting-name">强化键盘焦点</div>
          <div className="setting-desc" id="a11y-focus-desc">用 Tab 导航时，当前焦点改成 3px 强调色外环；透明材质和深色下也能看清。鼠标点击不显示外环。</div>
        </div>
        <Toggle checked={settings.focusBoost} label="强化键盘焦点" describedBy="a11y-focus-desc" onChange={next => onChange({ focusBoost: next })} />
      </div>

    </section>

    <section className="settings-card settings-detail-card">
      <BlockTitle id="a11y-read" hint="长文行距与屏幕阅读器播报。" />
      <div className="setting-row" id="setting-relaxed-text-a11y">
        <div className="setting-copy">
          <div className="setting-name">宽松阅读行距</div>
          <div className="setting-desc" id="a11y-text-desc">只放宽对话正文、公告与设置说明的行距，不改卡片、导航和列表密度。</div>
        </div>
        <Toggle checked={settings.relaxedText} label="宽松阅读行距" describedBy="a11y-text-desc" onChange={next => onChange({ relaxedText: next })} />
      </div>

      <div className="setting-row" id="setting-announce-changes">
        <div className="setting-copy">
          <div className="setting-name">屏幕阅读器播报</div>
          <div className="setting-desc" id="a11y-announce-desc">页面切换、设置分区、下载完成与更新结果通过 aria-live 播报；不改变视觉，也不会重复朗读同一条。</div>
        </div>
        <Toggle checked={settings.announceChanges} label="屏幕阅读器播报" describedBy="a11y-announce-desc" onChange={next => onChange({ announceChanges: next })} />
      </div>

      <div className="settings-actions accessibility-actions">
        <button
          type="button"
          className="btn ghost sm"
          aria-disabled={atDefaults}
          onClick={() => {
            if (atDefaults) return
            onChange({ contrast: 'standard', motion: true, focusBoost: false, largeTargets: false, relaxedText: false, announceChanges: false, skipLink: false })
          }}
        >
          <RotateCcw size={13} aria-hidden />恢复本页默认
        </button>
        <span className="settings-hint">只重置这七项；高对比与页面动画也会一起回到默认。</span>
      </div>

      <div className="settings-callout">
        这些选项立即生效，不需要重启。若使用屏幕阅读器，建议同时打开「高对比」与「强化键盘焦点」；只开播报也能正常使用。
      </div>
    </section>
    </>
  )
}

/* ── 启动与窗口 ─────────────────────────────────────────────────────── */

function StartupSettings({ settings, onChange }: { settings: AppSettings; onChange: (patch: Partial<AppSettings>) => void }) {
  return (
    <>
      <section className="settings-card settings-detail-card">
        <BlockTitle id="startup-launch" hint="只影响下一次打开栖坞，不改系统启动项。" />
        <div className="setting-row" id="setting-startup-splash">
          <div className="setting-copy">
            <div className="setting-name">启动页动画</div>
            <div className="setting-desc">
              完整播放入场最快约 4.2 秒；快速模式直接落到最终帧，最短约 0.8 秒，仍等本机内核真正就绪后再进入工作台。
            </div>
          </div>
          <div className="segmented" role="group" aria-label="启动页动画">
            <button aria-pressed={settings.startupSplash === 'full'} type="button" className={settings.startupSplash === 'full' ? 'active' : ''} onClick={() => onChange({ startupSplash: 'full' })}>完整</button>
            <button aria-pressed={settings.startupSplash === 'quick'} type="button" className={settings.startupSplash === 'quick' ? 'active' : ''} onClick={() => onChange({ startupSplash: 'quick' })}>快速</button>
          </div>
        </div>
        <div className="setting-row" id="setting-startup-page">
          <div className="setting-copy">
            <div className="setting-name">启动后打开</div>
            <div className="setting-desc">
              固定进模型库、直接进对话，或记住上次离开的页面。带 <code>?page=</code> 的调试链接仍优先。
            </div>
          </div>
          <div className="segmented" role="group" aria-label="启动后打开">
            <button aria-pressed={settings.startupPage === 'library'} type="button" className={settings.startupPage === 'library' ? 'active' : ''} onClick={() => onChange({ startupPage: 'library' })}>模型库</button>
            <button aria-pressed={settings.startupPage === 'chat'} type="button" className={settings.startupPage === 'chat' ? 'active' : ''} onClick={() => onChange({ startupPage: 'chat' })}>对话</button>
            <button aria-pressed={settings.startupPage === 'last'} type="button" className={settings.startupPage === 'last' ? 'active' : ''} onClick={() => onChange({ startupPage: 'last' })}>上次页面</button>
          </div>
        </div>
      </section>

      <section className="settings-card settings-detail-card">
        <BlockTitle id="startup-window" hint="只影响窗口与登录，不改系统级设置。" />
        <div className="setting-row" id="setting-close-tray">
          <div className="setting-copy">
            <div className="setting-name">关闭窗口时收进托盘</div>
            <div className="setting-desc">
              默认开启：点关闭只隐藏主窗口，内核继续在后台跑，左键托盘图标恢复。关掉后点关闭会退出应用并停掉内核；托盘菜单里的「退出」始终是真正退出。
            </div>
          </div>
          <Toggle
            checked={settings.closeToTray}
            label="关闭窗口时收进托盘"
            onChange={next => onChange({ closeToTray: next })}
          />
        </div>
      </section>

      <AutostartSettings />
    </>
  )
}

/* ── 对话与输入 ─────────────────────────────────────────────────────── */

function ChatSettings({ settings, onChange, part = 'input', onOpenAccessibility }: {
  settings: AppSettings
  onChange: (patch: Partial<AppSettings>) => void
  part?: 'input' | 'reading'
  onOpenAccessibility?: () => void
}) {
  if (part === 'reading') return (
    <>
      <section className="settings-card settings-detail-card">
        <BlockTitle id="chat-reading" hint="只影响消息、输入框与工作过程的阅读，不改变界面导航和卡片字号。" />
        <div className="setting-row" id="setting-chat-font-size">
          <div className="setting-copy">
            <div className="setting-name">对话字号</div>
            <div className="setting-desc">只改消息正文与输入框，不改设置页、导航与卡片字号。</div>
          </div>
          <div className="segmented" role="group" aria-label="对话字号">
            {(['small', 'standard', 'large'] as const).map(value => (
              <button key={value} type="button" aria-pressed={settings.chatFontSize === value} className={settings.chatFontSize === value ? 'active' : ''} onClick={() => onChange({ chatFontSize: value })}>
                {value === 'small' ? '小' : value === 'standard' ? '标准' : '大'}
              </button>
            ))}
          </div>
        </div>
        <div className="setting-row" id="setting-work-display">
          <div className="setting-copy">
            <div className="setting-name">工作显示</div>
            <div className="setting-desc">任务模式下步骤与思考怎么显示：详细每条展开，普通只展开最新一条，缩略默认全部收起。手动展开或收起的条目不会被自动改回。</div>
          </div>
          <div className="segmented" role="group" aria-label="工作显示">
            {(['detailed', 'normal', 'compact'] as const).map(value => (
              <button key={value} type="button" aria-pressed={settings.chatWorkDisplay === value} className={settings.chatWorkDisplay === value ? 'active' : ''} onClick={() => onChange({ chatWorkDisplay: value })}>
                {value === 'detailed' ? '详细' : value === 'normal' ? '普通' : '缩略'}
              </button>
            ))}
          </div>
        </div>
        <div className="setting-row" id="setting-chat-wrap">
          <div className="setting-copy">
            <div className="setting-name">长行自动换行</div>
            <div className="setting-desc">关闭后，代码与日志这类没有空格的超长行会横向滚动，不把气泡撑高；普通中文仍按段落换行。</div>
          </div>
          <Toggle checked={settings.chatWrapLong} label="长行自动换行" onChange={next => onChange({ chatWrapLong: next })} />
        </div>
        <div className="setting-row" id="setting-code-theme">
          <div className="setting-copy">
            <div className="setting-name">代码块配色</div>
            <div className="setting-desc">跟随主题，或固定浅色 / 深色；只影响对话里的代码块与语法高亮，不改界面主题。</div>
          </div>
          <div className="segmented" role="group" aria-label="代码块配色">
            {(['follow', 'light', 'dark'] as const).map(value => (
              <button key={value} type="button" aria-pressed={settings.codeTheme === value} className={settings.codeTheme === value ? 'active' : ''} onClick={() => onChange({ codeTheme: value })}>
                {value === 'follow' ? '跟随主题' : value === 'light' ? '浅色' : '深色'}
              </button>
            ))}
          </div>
        </div>
        <div className="setting-row" id="setting-relaxed-text">
          <div className="setting-copy">
            <div className="setting-name">宽松阅读行距</div>
            <div className="setting-desc">放宽对话正文、公告与设置说明的行距。该选项与「无障碍」页共用。</div>
          </div>
          <div className="settings-row-end">
            <span className="chip">{settings.relaxedText ? '已开启' : '默认'}</span>
            <button type="button" className="settings-cross-link" onClick={onOpenAccessibility}>前往无障碍<ChevronRight size={13} /></button>
          </div>
        </div>
      </section>
    </>
  )

  return (
    <>
      <section className="settings-card settings-detail-card">
        <BlockTitle id="chat-input" hint="发送键立即生效；对话阅读区的字号与字体在「对话阅读」页。" />
        <div className="setting-row" id="setting-send-key">
          <div className="setting-copy">
            <div className="setting-name">发送快捷键</div>
            <div className="setting-desc">Enter 发送时 Shift+Enter 换行；Ctrl+Enter 发送时单独 Enter 只换行。两种方式都不会发送空消息。</div>
          </div>
          <div className="segmented" role="group" aria-label="发送快捷键">
            <button type="button" aria-pressed={settings.chatSendKey === 'enter'} className={settings.chatSendKey === 'enter' ? 'active' : ''} onClick={() => onChange({ chatSendKey: 'enter' })}>Enter</button>
            <button type="button" aria-pressed={settings.chatSendKey === 'ctrl-enter'} className={settings.chatSendKey === 'ctrl-enter' ? 'active' : ''} onClick={() => onChange({ chatSendKey: 'ctrl-enter' })}>Ctrl+Enter</button>
          </div>
        </div>
      </section>
    </>
  )
}

/* ── 模型与推理 ─────────────────────────────────────────────────────── */

function GpuRuntimeSettings() {
  const [state, setState] = useState<GpuRuntimeState | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)

  useEffect(() => {
    let alive = true
    void api.gpuRuntime().then(next => { if (alive) setState(next) })
      .catch(() => { if (alive) setNote('读取显卡加速组件状态失败，稍后重试。') })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (!state?.busy) return
    let alive = true
    const timer = window.setInterval(() => {
      void api.gpuRuntime().then(next => { if (alive) setState(next) }).catch(() => { /* 轮询失败时保留上一次状态 */ })
    }, 800)
    return () => { alive = false; window.clearInterval(timer) }
  }, [state?.busy])

  async function install() {
    setBusy(true)
    setNote('')
    try {
      const result = await api.installGpuRuntime()
      setState(result.status)
      setNote(result.message)
    } catch (e) {
      setNote(e instanceof Error ? e.message : '安装显卡加速组件失败')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setConfirmRemove(false)
    setBusy(true)
    setNote('')
    try {
      const result = await api.removeGpuRuntime()
      setState(result.status)
      setNote(result.message)
    } catch (e) {
      setNote(e instanceof Error ? e.message : '卸载显卡加速组件失败')
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    try {
      setState(await api.cancelGpuRuntime())
    } catch (e) {
      setNote(e instanceof Error ? e.message : '取消失败')
    }
  }

  const phase: Record<string, string> = {
    preparing: '准备下载',
    downloading: '下载中',
    verifying: '校验中',
    installing: '安装中',
    done: '已完成',
    cancelled: '已取消',
    error: '失败',
  }
  const installed = state?.state === 'installed'
  const bundled = state?.state === 'bundled'
  const canInstall = !!state && !bundled && !installed && state.hasVulkan && !state.busy
  const progress = Math.round((state?.progress ?? 0) * 100)

  return (
    <section className="settings-card settings-detail-card" id="gpu-runtime-title">
      <BlockTitle id="inference-gpu" hint="这是 llama.cpp 的 Vulkan 后端，不包含显卡驱动；缺少 Vulkan 驱动时只能更新驱动。" />
      <div className="setting-row">
        <div className="setting-copy">
          <div className="setting-name">显卡加速组件</div>
          <div className="setting-desc">
            {bundled
              ? '安装包已内置 Vulkan 运行时，启动模型时优先走显卡。'
              : installed
                ? `已安装 · ${state?.version || '当前版本'} · ${formatBytes(state?.sizeBytes ?? 0)}`
                : state?.state === 'stale'
                  ? '已安装的组件与当前版本不匹配，需要重新安装。'
                  : state?.hasVulkan
                    ? '未安装。下载后可在启动模型时使用显卡；约 33 MB。'
                    : '未检测到 Vulkan 驱动。更新显卡驱动后，这里才能安装加速组件。'}
          </div>
        </div>
        <span className={`chip ${bundled || installed ? 'success' : state?.hasVulkan ? '' : 'warn'}`}>
          {bundled ? '已内置' : installed ? '已安装' : state?.state === 'stale' ? '需更新' : state?.hasVulkan ? '可安装' : '不可用'}
        </span>
      </div>

      {state?.busy && (
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">{phase[state.phase] || '安装中'}</div>
            <div className="setting-desc">下载和校验完成前不会替换现有运行时。</div>
          </div>
          <span className="chip">{progress}%</span>
        </div>
      )}

      {(state?.error || note) && <div className="settings-callout">{state?.error || note}</div>}

      <div className="edge0-actions">
        {canInstall && <button type="button" className="btn primary sm" disabled={busy} onClick={() => void install()}><Download />安装显卡加速</button>}
        {installed && <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setConfirmRemove(true)}><Trash2 />卸载</button>}
        {state?.busy && <button type="button" className="btn ghost sm" onClick={() => void cancel()}>取消安装</button>}
      </div>
      <ConfirmDialog
        open={confirmRemove}
        title="卸载显卡加速组件？"
        detail="卸载后下次启动模型会改用 CPU，模型文件和设置不受影响；需要时可以重新下载安装。"
        confirmLabel="卸载组件"
        busy={busy}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => void remove()}
      />
    </section>
  )
}

function AdvancedInferenceSettings({ settings, onChange, saveSettingsNow }: {
  settings: AppSettings
  onChange: (patch: Partial<AppSettings>) => void
  saveSettingsNow: () => Promise<AppSettings>
}) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [numbersValid, setNumbersValid] = useState({ gpu: true, threads: true })
  const numberCallbacks = {
    gpu: (valid: boolean) => setNumbersValid(prev => prev.gpu === valid ? prev : { ...prev, gpu: valid }),
    threads: (valid: boolean) => setNumbersValid(prev => prev.threads === valid ? prev : { ...prev, threads: valid }),
  }

  async function restartModel() {
    if (!numbersValid.gpu || !numbersValid.threads) {
      setNote('请先修正标红的数字输入；设置尚未保存，模型不会重启。')
      return
    }
    setBusy(true)
    setNote('')
    try {
      await saveSettingsNow()
      const state = await api.runtime()
      if (state.kind !== 'embedded') {
        setNote('当前运行的是 ' + (state.backend || '其它后端') + '，内置推理参数会在下次切到内置时生效。')
        return
      }
      const running = state.running[0]
      if (!running) {
        setNote('当前没有驻留的内置模型；下次启动会按新参数加载。')
        return
      }
      const unloaded = await api.unloadModel(running.name)
      if (!unloaded.ok) { setNote(unloaded.message); return }
      const loaded = await api.loadModel(running.name)
      setNote(loaded.message)
    } catch (e) {
      setNote(e instanceof Error ? e.message : '重启模型失败')
    } finally { setBusy(false) }
  }

  return (
    <section className="settings-card settings-detail-card" id="inference-advanced-settings">
      <BlockTitle id="inference-advanced" hint="只在「内置 llama.cpp」后端生效；Ollama 与 Edge0 使用各自的参数。" />
      <div className="setting-row">
        <div className="setting-copy">
          <div className="setting-name">上下文窗口</div>
          <div className="setting-desc">容纳对话预算和单次回复的窗口。自动档按 Agent 预算算，最低 12800；调大会多占内存 / 显存。</div>
        </div>
        <SelectMenu
          className="settings-select"
          ariaLabel="上下文窗口"
          value={String(settings.inferenceContext)}
          onChange={next => onChange({ inferenceContext: Number(next) })}
          options={[
            { value: '0', label: '自动 · 12800' },
            { value: '16384', label: '16384 · 16K' },
            { value: '32768', label: '32768 · 32K' },
            { value: '65536', label: '65536 · 64K' },
            { value: '131072', label: '131072 · 128K' },
          ]}
        />
      </div>
      <div className="setting-row">
        <div className="setting-copy">
          <div className="setting-name">GPU 层数</div>
          <div className="setting-desc">-1 表示按可用显存自动选；0 表示全部放 CPU。显存不够时先把层数调低。</div>
        </div>
        <div className="settings-number-group">
          <NumberField label="GPU 层数" value={settings.inferenceGpuLayers} min={-1} max={999} onCommit={value => onChange({ inferenceGpuLayers: value })} onValidityChange={numberCallbacks.gpu} />
          <button type="button" className="btn ghost sm" onClick={() => onChange({ inferenceGpuLayers: -1 })}>自动</button>
        </div>
      </div>
      <div className="setting-row">
        <div className="setting-copy">
          <div className="setting-name">推理线程</div>
          <div className="setting-desc">0 表示由 llama.cpp 按物理核自动决定；手动设置时不要超过物理核数太多。</div>
        </div>
        <div className="settings-number-group">
          <NumberField label="推理线程" value={settings.inferenceThreads} min={0} max={128} onCommit={value => onChange({ inferenceThreads: value })} onValidityChange={numberCallbacks.threads} />
          <button type="button" className="btn ghost sm" onClick={() => onChange({ inferenceThreads: 0 })}>自动</button>
        </div>
      </div>
      <div className="settings-actions">
        <button type="button" className="btn primary sm" disabled={busy} onClick={() => void restartModel()}>
          <RefreshCw className={busy ? 'spin' : ''} />保存并重启当前模型
        </button>
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => onChange({ inferenceContext: 0, inferenceGpuLayers: -1, inferenceThreads: 0 })}
        >
          <RotateCcw />恢复自动
        </button>
      </div>
      {note && <div className="settings-callout">{note}</div>}
    </section>
  )
}

/* ── 模型下载与权重 ─────────────────────────────────────────────────── */

const WEIGHT_QUANTS = ['Q4_K_M', 'Q4_K_S', 'Q5_K_M', 'Q5_K_S', 'Q6_K', 'Q8_0', 'Q3_K_M', 'FP16'] as const

function ModelDownloadSettings({ settings, onChange, part = 'basic' }: {
  settings: AppSettings
  onChange: (patch: Partial<AppSettings>) => void
  part?: 'basic' | 'advanced'
}) {
  const mode = settings.modelWeightMode
  if (part === 'advanced') return (
    <section className="settings-card settings-detail-card" id="recommendation-advanced-body">
      <BlockTitle id="inference-weights" hint="这些参数影响推荐与 fit 估算，不会改变模型能否运行的硬门槛；已开始的下载不会被追改。" />
      <div className="setting-row" id="setting-cpu-offload">
        <div className="setting-copy">
          <div className="setting-name">允许 CPU 卸载</div>
          <div className="setting-desc">显存放不下时把部分层放到 CPU，仍能运行但速度会降；关闭后只推荐能完整放进显存的档位。</div>
        </div>
        <Toggle
          checked={settings.modelAllowCpuOffload}
          label="允许 CPU 卸载"
          onChange={next => onChange({ modelAllowCpuOffload: next })}
        />
      </div>
      <div className="setting-row" id="setting-kv-cache">
        <div className="setting-copy">
          <div className="setting-name">KV 缓存精度</div>
          <div className="setting-desc">
            f16 最稳；q8_0 约省一半 KV 显存，q4_0 更省但质量风险更高。量化缓存需要 Flash Attention，关掉后会自动回退 f16。
          </div>
        </div>
        <SelectMenu
          className="settings-select"
          ariaLabel="KV 缓存精度"
          value={settings.modelKvCacheType}
          onChange={next => onChange({
            modelKvCacheType: next as AppSettings['modelKvCacheType'],
            ...(next === 'f16' ? {} : { modelFlashAttention: true }),
          })}
          options={[
            { value: 'f16', label: 'f16 · 兼容优先' },
            { value: 'q8_0', label: 'q8_0 · 约省一半' },
            { value: 'q4_0', label: 'q4_0 · 最省显存' },
          ]}
        />
      </div>
      <div className="setting-row" id="setting-flash-attention">
        <div className="setting-copy">
          <div className="setting-name">Flash Attention</div>
          <div className="setting-desc">内置 llama.cpp 的注意力加速；量化 KV 缓存依赖它，关闭时量化档位不会被推荐算法采用。</div>
        </div>
        <Toggle
          checked={settings.modelFlashAttention}
          label="Flash Attention"
          onChange={next => onChange({ modelFlashAttention: next })}
        />
      </div>
      <div className="setting-row" id="setting-measured-performance">
        <div className="setting-copy">
          <div className="setting-name">实测校准</div>
          <div className="setting-desc">从真实对话的 llama.cpp timings / Ollama durations 采集 pp、tg 与首字时间；只保存 token 数和耗时，不保存对话正文。</div>
        </div>
        <Toggle
          checked={settings.modelUseMeasuredPerformance}
          label="实测校准"
          onChange={next => onChange({ modelUseMeasuredPerformance: next })}
        />
      </div>
      <div className="setting-row" id="setting-min-decode">
        <div className="setting-copy">
          <div className="setting-name">最低解码速度</div>
          <div className="setting-desc">低于该值的档位在推荐里标记慢速；0 表示不限制。只影响排序与提示，不会把能跑的档位硬判为不可用。</div>
        </div>
        <SelectMenu
          className="settings-select"
          ariaLabel="最低解码速度"
          value={String(settings.modelMinDecodeTokensPerSecond)}
          onChange={next => onChange({ modelMinDecodeTokensPerSecond: Number(next) })}
          options={[
            { value: '0', label: '不限制' },
            { value: '2', label: '2 tok/s' },
            { value: '5', label: '5 tok/s' },
            { value: '10', label: '10 tok/s' },
            { value: '20', label: '20 tok/s' },
          ]}
        />
      </div>
      <div className="settings-callout">
        推荐流程：先按磁盘与显存 / 内存过硬门槛，再综合质量、预计速度、预算余量和来源可信度排序。
      </div>
    </section>
  )

  return (
    <section className="settings-card settings-detail-card">
      <BlockTitle id="inference-weights" hint="推荐卡、模型库下载与后台校准共用这套口径；预计速度是本机估算，不是跑分。" />
      <div className="setting-row" id="setting-weight-mode">
        <div className="setting-copy">
          <div className="setting-name">量化档位</div>
          <div className="setting-desc">自动：综合质量、速度和显存余量挑档；下载时选：先展开全部可运行档位；固定：优先使用首选档位，放不下才降级。</div>
        </div>
        <div className="segmented" role="group" aria-label="量化档位选择方式">
          <button type="button" aria-pressed={mode === 'auto'} className={mode === 'auto' ? 'active' : ''} onClick={() => onChange({ modelWeightMode: 'auto' })}>自动</button>
          <button type="button" aria-pressed={mode === 'ask'} className={mode === 'ask' ? 'active' : ''} onClick={() => onChange({ modelWeightMode: 'ask' })}>下载时选</button>
          <button type="button" aria-pressed={mode === 'fixed'} className={mode === 'fixed' ? 'active' : ''} onClick={() => onChange({ modelWeightMode: 'fixed' })}>固定</button>
        </div>
      </div>
      <div className="setting-row" id="setting-catalog-grouping">
        <div className="setting-copy">
          <div className="setting-name">模型目录合并</div>
          <div className="setting-desc">合并：同一模型的不同来源合成一张卡，来源只在下载时按 魔搭 → 魔搭国际 → OpenCSG → Hugging Face 的顺序尝试；按来源拆开：每个来源一张卡，档位与下载只走那个来源。只影响「全部」列表，推荐页固定合并。</div>
        </div>
        <div className="segmented" role="group" aria-label="模型目录合并方式">
          <button type="button" aria-pressed={settings.modelCatalogGrouping === 'merged'} className={settings.modelCatalogGrouping === 'merged' ? 'active' : ''} onClick={() => onChange({ modelCatalogGrouping: 'merged' })}>合并</button>
          <button type="button" aria-pressed={settings.modelCatalogGrouping === 'split'} className={settings.modelCatalogGrouping === 'split' ? 'active' : ''} onClick={() => onChange({ modelCatalogGrouping: 'split' })}>按来源拆开</button>
        </div>
      </div>
      <div className={`setting-row${mode === 'fixed' ? '' : ' is-disabled'}`} id="setting-preferred-quant">
        <div className="setting-copy">
          <div className="setting-name">首选量化</div>
          <div className="setting-desc">仅固定档位模式使用；放不下时只往更小档位降，不会选择跑不动的文件。</div>
        </div>
        <SelectMenu
          className="settings-select"
          ariaLabel="首选量化档位"
          disabled={mode !== 'fixed'}
          value={settings.modelPreferredQuant}
          onChange={next => onChange({ modelPreferredQuant: next })}
          options={WEIGHT_QUANTS.map(quant => ({ value: quant, label: quant }))}
        />
      </div>
      <div className="setting-row" id="setting-recommend-preference">
        <div className="setting-copy">
          <div className="setting-name">推荐偏好</div>
          <div className="setting-desc">只调整推荐排序权重，不改变能否运行的硬门槛；质量优先更偏向参数更大的模型。</div>
        </div>
        <div className="segmented" role="group" aria-label="推荐偏好">
          <button type="button" aria-pressed={settings.modelPreference === 'balanced'} className={settings.modelPreference === 'balanced' ? 'active' : ''} onClick={() => onChange({ modelPreference: 'balanced' })}>均衡</button>
          <button type="button" aria-pressed={settings.modelPreference === 'quality'} className={settings.modelPreference === 'quality' ? 'active' : ''} onClick={() => onChange({ modelPreference: 'quality' })}>质量</button>
          <button type="button" aria-pressed={settings.modelPreference === 'speed'} className={settings.modelPreference === 'speed' ? 'active' : ''} onClick={() => onChange({ modelPreference: 'speed' })}>速度</button>
        </div>
      </div>
      <div className="setting-row" id="setting-fit-context">
        <div className="setting-copy">
          <div className="setting-name">评估上下文</div>
          <div className="setting-desc">估算 KV 缓存与速度时使用的对话长度；越大，同样显存能容纳的上下文越少。</div>
        </div>
        <SelectMenu
          className="settings-select"
          ariaLabel="评估上下文"
          value={String(settings.modelFitContext)}
          onChange={next => onChange({ modelFitContext: Number(next) })}
          options={[
            { value: '4096', label: '4096 · 4K' },
            { value: '8192', label: '8192 · 8K' },
            { value: '16384', label: '16384 · 16K' },
            { value: '32768', label: '32768 · 32K' },
          ]}
        />
      </div>
    </section>
  )
}

function InferenceSettings({ hardware, settings, onChange }: {
  hardware: HardwareProfile | null
  settings: AppSettings
  onChange: (patch: Partial<AppSettings>) => void
}) {
  const [edge0, setEdge0] = useState<Edge0State | null>(null)
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:8000')
  const [alias, setAlias] = useState('')
  const [modelDir, setModelDir] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  useEffect(() => {
    let alive = true
    void api.edge0().then(state => {
      if (!alive) return
      setEdge0(state)
      setEndpoint(state.settings.endpoint)
      setAlias(state.settings.modelAlias)
      setModelDir(state.settings.modelDirectory)
    }).catch(() => { if (alive) setNote('读取 Edge0 设置失败，稍后重试。') })
    return () => { alive = false }
  }, [])

  async function saveEdge0() {
    setBusy(true)
    setNote('')
    try {
      const state = await api.saveEdge0({ endpoint, modelAlias: alias, modelDirectory: modelDir })
      setEdge0(state)
      setEndpoint(state.settings.endpoint)
      setNote(state.status.available ? '已保存，Edge0 服务在线。' : '已保存；服务当前未启动。')
    } catch (e) {
      setNote(e instanceof Error ? e.message : '保存失败')
    } finally { setBusy(false) }
  }

  async function probeEdge0() {
    setBusy(true)
    setNote('')
    try {
      const status = await api.probeEdge0()
      setEdge0(prev => prev ? { ...prev, status } : { settings: { endpoint, modelAlias: alias, modelDirectory: modelDir }, status })
      setNote(status.detail)
    } catch (e) {
      setNote(e instanceof Error ? e.message : '探测失败')
    } finally { setBusy(false) }
  }

  function openExternal(url: string) {
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('open_url', { url }))
      .catch(() => { window.open(url, '_blank', 'noreferrer') })
  }

  const edge0Online = edge0?.status.available === true

  return (
    <>
      <section className="settings-card settings-detail-card">
        <BlockTitle id="inference-backend" />
        <div className="setting-row" id="setting-backend">
          <div className="setting-copy">
            <div className="setting-name">推理后端</div>
            <div className="setting-desc">默认按 Ollama → Edge0 → 内置 llama.cpp 顺序探测；也可固定指定后端，避免自动切换。</div>
          </div>
          <div className="segmented" role="group" aria-label="推理后端">
            <button aria-pressed={settings.backend === 'auto'} type="button" className={settings.backend === 'auto' ? 'active' : ''} onClick={() => onChange({ backend: 'auto' })}>自动</button>
            <button aria-pressed={settings.backend === 'ollama'} type="button" className={settings.backend === 'ollama' ? 'active' : ''} onClick={() => onChange({ backend: 'ollama' })}>Ollama</button>
            <button aria-pressed={settings.backend === 'edge0'} type="button" className={settings.backend === 'edge0' ? 'active' : ''} onClick={() => onChange({ backend: 'edge0' })}>Edge0</button>
            <button aria-pressed={settings.backend === 'embedded'} type="button" className={settings.backend === 'embedded' ? 'active' : ''} onClick={() => onChange({ backend: 'embedded' })}>内置</button>
          </div>
        </div>

        <div className="settings-detail-lead" id="inference-hardware">
          <span className="chip">硬件信息只读</span>
          <span>数据来自设备探测，不会修改系统设置。</span>
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">处理器</div>
            <div className="setting-desc">{hardware?.cpuName || '未识别'}</div>
          </div>
          <span className="chip">{hardware?.coreText || '—'}</span>
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">内存</div>
            <div className="setting-desc">系统可见 / 当前可用</div>
          </div>
          <span className="chip">{hardware?.ramText || '—'}</span>
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">显卡</div>
            <div className="setting-desc">显存优先用于推理预算</div>
          </div>
          <span className="chip">{hardware?.hasGpu ? `${hardware.gpuName} · ${hardware.gpuMemoryGb.toFixed(1)} GB` : '未识别独显'}</span>
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">推理预算</div>
            <div className="setting-desc">按内存与显存估算的单次模型运行预算</div>
          </div>
          <span className="chip">{hardware ? `${hardware.budgetGb.toFixed(1)} GB` : '—'}</span>
        </div>
      </section>

      <GpuRuntimeSettings />

      <details className="settings-advanced" id="edge0-advanced">
        <summary>
          <ChevronDown size={16} className="settings-advanced-chevron" />
          Edge0 · 无界方舟
          <span className="settings-advanced-summary-hint">{edge0Online ? '服务在线' : '本机服务连接配置'}</span>
        </summary>
        <div className="settings-advanced-body">

      <section className="settings-card settings-detail-card" id="edge0-settings">
        <div className="edge0-head" id="settings-block-inference-edge0">
          <div>
            <div className="setting-name">Edge0 · 无界方舟</div>
            <div className="setting-desc">连接本机 edge0-infer serve 的 OpenAI 兼容接口，默认 127.0.0.1:8000/v1；栖坞不管理该进程，也不下载 106 GB 权重包。</div>
          </div>
          <span className={`chip ${edge0Online ? 'accent' : ''}`}>{edge0Online ? '服务在线' : '服务未连接'}</span>
        </div>
        <div className="setting-row edge0-field">
          <div className="setting-copy"><div className="setting-name">服务地址</div></div>
          <input className="settings-input" value={endpoint} onChange={e => setEndpoint(e.target.value)} placeholder="http://127.0.0.1:8000" aria-label="Edge0 服务地址" />
        </div>
        <div className="setting-row edge0-field">
          <div className="setting-copy"><div className="setting-name">模型别名</div><div className="setting-desc">serve 的 --alias；145B 默认 edge0_145b，120B 默认 edge0_120b。</div></div>
          <input className="settings-input" value={alias} onChange={e => setAlias(e.target.value)} placeholder="edge0_145b" aria-label="Edge0 模型别名" />
        </div>
        <div className="setting-row edge0-field">
          <div className="setting-copy"><div className="setting-name">权重目录</div><div className="setting-desc">可选，只用于生成启动命令；栖坞不会读取或改动里面的文件。</div></div>
          <input className="settings-input" value={modelDir} onChange={e => setModelDir(e.target.value)} placeholder="D:\Edge0\Edge0-145B-q3k" aria-label="Edge0 权重目录" />
        </div>
        <div className="edge0-actions">
          <button type="button" className="btn primary sm" disabled={busy} onClick={() => void saveEdge0()}><Check />保存</button>
          <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void probeEdge0()}><RefreshCw />测试连接</button>
          <button type="button" className="btn ghost sm" onClick={() => openExternal('https://huggingface.co/Edge0')}><ExternalLink />Hugging Face</button>
          <button type="button" className="btn ghost sm" onClick={() => openExternal('https://modelscope.cn/organization/Edge0')}><ExternalLink />魔搭</button>
          <button type="button" className="btn ghost sm" onClick={() => openExternal('https://github.com/Edge0-AI/Edge0')}><ExternalLink />官方框架</button>
        </div>
        <div className="settings-callout">
          先启动服务，再在对话页选 Edge0：<code>edge0-infer serve --model &lt;权重目录&gt; --alias edge0_145b --port 8000</code>
          {modelDir.trim() && <button type="button" className="inline-link" onClick={() => {
            void navigator.clipboard?.writeText(`edge0-infer serve --model "${modelDir.trim()}" --alias ${alias.trim() || 'edge0_145b'} --port ${(endpoint.match(/:(\d+)/) || [])[1] || '8000'}`)
            setNote('启动命令已复制')
          }}>复制启动命令</button>}
        </div>
        {edge0 && <div className="edge0-status"><i className={`status-dot ${edge0Online ? '' : 'off'}`} />{edge0.status.detail}</div>}
        {note && <div className="settings-note" style={{ paddingLeft: 0 }}>{note}</div>}
      </section>
        </div>
      </details>
    </>
  )
}

/* ── 模型来源 ───────────────────────────────────────────────────────── */

function SourcesSettings({ onStateChange }: { onStateChange: (state: ModelSourcesState) => void }) {
  const [state, setState] = useState<ModelSourcesState | null>(null)
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState('')
  const [token, setToken] = useState('')

  useEffect(() => {
    let alive = true
    void api.sources().then(next => {
      if (!alive) return
      setState(next)
      onStateChange(next)
    }).catch(() => {
      if (alive) setNote('读取模型来源设置失败，稍后重试。')
    })
    return () => { alive = false }
  }, [onStateChange])

  const openCsg = state?.sources.find(source => source.id === 'opencsg')

  async function toggle(source: ModelSourcesState['sources'][number]) {
    setBusy(source.id)
    setNote('')
    try {
      const next = await api.saveSource(source.id, { enabled: !source.enabled })
      setState(next)
      onStateChange(next)
      if (source.id === 'opencsg' && !source.enabled) {
        setNote(next.sources.find(item => item.id === 'opencsg')?.tokenConfigured
          ? 'OpenCSG 已开启；下载会使用已保存的 Access Token。'
          : 'OpenCSG 已开启；配置 Access Token 后才会参与模型库与下载。')
      } else {
        setNote(`${source.name}${source.enabled ? ' 已关闭' : ' 已启用'}。`)
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : '保存失败')
    } finally { setBusy('') }
  }

  async function saveToken() {
    if (!token.trim() && !openCsg?.tokenConfigured) {
      setNote('请先粘贴 Access Token，再保存 OpenCSG 配置。')
      return
    }
    setBusy('opencsg-token')
    setNote('')
    try {
      const next = await api.saveSource('opencsg', { enabled: true, token: token.trim() })
      setState(next)
      onStateChange(next)
      setToken('')
      setNote('Access Token 已保存；OpenCSG 将参与模型库与下载。')
    } catch (e) {
      setNote(e instanceof Error ? e.message : '保存失败')
    } finally { setBusy('') }
  }

  function openExternal(url: string) {
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('open_url', { url }))
      .catch(() => { window.open(url, '_blank', 'noreferrer') })
  }

  const descriptions: Record<string, string> = {
    modelscope: '魔搭社区目录（modelscope.cn）。默认启用，模型库与下载会直接请求。',
    'modelscope-intl': '魔搭国际站目录（modelscope.ai）。适合访问国际站更快的网络环境。',
    huggingface: 'Hugging Face 模型目录（huggingface.co）。提供国际模型目录与备用下载地址。',
    opencsg: 'OpenCSG 传神社区目录。浏览与搜索可匿名进行；GGUF 权重下载需要 Access Token。',
  }

  return (
    <>
      <section className="settings-card settings-detail-card sources-card" id="model-sources-title">
        <div className="sources-head" id="settings-block-inference-sources">
          <div>
            <div className="setting-name">来源清单</div>
            <div className="setting-desc">已启用的来源参与模型库搜索、推荐与下载；关闭后立即停止请求，并从下载候选中移除。</div>
          </div>
          <span className={`chip ${state && state.readyCount > 0 ? 'accent' : ''}`}>
            {state ? `${state.readyCount} 个可用` : '正在读取'}
          </span>
        </div>

        <div className="source-list">
          {state?.sources.map(source => (
            <div className="source-row" key={source.id}>
              <div className="source-copy">
                <div className="source-title-row">
                  <span className="source-name">{source.name}</span>
                  {source.requiresToken && <span className="source-badge">需 Access Token</span>}
                  <span className={`chip ${source.enabled && source.ready ? 'success' : source.enabled ? 'warn' : ''}`}>
                    {source.enabled ? (source.ready ? '已启用' : '待配置') : '已关闭'}
                  </span>
                </div>
                <div className="setting-desc">{descriptions[source.id]}</div>
              </div>
              <button
                type="button"
                className={`source-switch ${source.enabled ? 'on' : ''}`}
                role="switch"
                aria-checked={source.enabled}
                aria-label={`${source.name}来源开关`}
                disabled={busy === source.id}
                onClick={() => void toggle(source)}
              >
                <span className="source-switch-knob" />
              </button>
            </div>
          ))}
          {!state && <div className="source-detail">正在读取模型来源设置…</div>}
        </div>
      </section>

      {openCsg?.enabled && (
        <section className="settings-card settings-detail-card source-config">
          <div className="source-config-head">
            <div>
              <div className="setting-name">OpenCSG 连接配置</div>
              <div className="setting-desc">仅 OpenCSG 需要额外凭据。登录 opencsg.com 后，在「账号设置 → Access Token」生成并粘贴；Token 只保存在本机。</div>
            </div>
            <span className={`chip ${openCsg.tokenConfigured ? 'success' : 'warn'}`}>
              {openCsg.tokenConfigured ? 'Token 已配置' : '待配置 Token'}
            </span>
          </div>

          <div className="setting-row settings-field">
            <div className="setting-copy">
              <div className="setting-name">Access Token</div>
              <div className="setting-desc">保存后，下载请求才会携带 <code>Authorization: Bearer &lt;Token&gt;</code>；界面只显示配置状态，不回传 Token 内容。</div>
            </div>
            <input
              className="settings-input"
              type="password"
              value={token}
              onChange={e => setToken(e.target.value)}
              placeholder={openCsg.tokenConfigured ? '已保存，留空保持不变' : '粘贴 Access Token'}
              aria-label="OpenCSG Access Token"
              autoComplete="off"
            />
          </div>

          <div className="settings-actions">
            <button type="button" className="btn primary sm" disabled={busy === 'opencsg-token' || (!token.trim() && !openCsg.tokenConfigured)} onClick={() => void saveToken()}><Check />保存</button>
            <button type="button" className="btn ghost sm" onClick={() => openExternal('https://opencsg.com/settings/access-token')}><ExternalLink />获取 Access Token</button>
          </div>

          <div className="settings-callout">
            OpenCSG 开启但未配置 Token 时，只保留开关状态，不参与模型库请求与下载；Token 写入 <code>%APPDATA%\PerchDock\sources.json</code>，不写进仓库，也不会通过设置接口回传至界面。
          </div>
        </section>
      )}

      {note && <div className="settings-note" style={{ paddingLeft: 0 }}>{note}</div>}
      <p className="settings-note">来源开关修改后立即保存并重建模型目录缓存；已下载的模型文件不受影响。</p>
    </>
  )
}

/* ── 存储与数据 ─────────────────────────────────────────────────────── */

function DownloadBehaviorSettings({ settings, onChange }: {
  settings: AppSettings
  onChange: (patch: Partial<AppSettings>) => void
}) {
  return (
    <section className="settings-card settings-detail-card">
      <BlockTitle id="storage-download" hint="并发目标保存后立即同步到下载队列；限速对每个任务单独生效，体积上限在选源阶段拦截。" />
      <div className="setting-row" id="setting-download-concurrency">
        <div className="setting-copy">
          <div className="setting-name">同时下载数</div>
          <div className="setting-desc">默认 1 路。提高后立即放行排队任务；降低不会暂停已开始的下载，运行中的任务结束后逐步收敛到新并发。</div>
        </div>
        <div className="segmented" role="group" aria-label="同时下载数">
          {[1, 2, 3].map(value => (
            <button aria-pressed={settings.downloadConcurrency === value}
              key={value}
              type="button"
              className={settings.downloadConcurrency === value ? 'active' : ''}
              onClick={() => onChange({ downloadConcurrency: value })}
            >
              {value} 路
            </button>
          ))}
        </div>
      </div>
      <div className="setting-row" id="setting-download-limit">
        <div className="setting-copy">
          <div className="setting-name">单任务限速</div>
          <div className="setting-desc">单位 KB/s；0 表示不限速。例如 2048 约等于 2 MB/s。保存后对下一个开始的任务生效。</div>
        </div>
        <NumberField label="单任务限速" value={settings.downloadLimitKbps} min={0} max={1048576} unit="KB/s" onCommit={value => onChange({ downloadLimitKbps: value })} />
      </div>
      <div className="setting-row" id="setting-download-max">
        <div className="setting-copy">
          <div className="setting-name">下载体积上限</div>
          <div className="setting-desc">单位 GB；0 表示不限。单个文件超过，或同时下载 / 排队任务的合计超过，都不会开始下载。</div>
        </div>
        <NumberField label="下载体积上限" value={settings.downloadMaxGb} min={0} max={4096} unit="GB" onCommit={value => onChange({ downloadMaxGb: value })} />
      </div>
      <div className="setting-row" id="setting-download-notify">
        <div className="setting-copy">
          <div className="setting-name">下载完成通知</div>
          <div className="setting-desc">下载完成后弹一条应用内提示，并请求任务栏注意；不会调用系统通知中心。</div>
        </div>
        <Toggle
          checked={settings.notifyDownloadComplete}
          label="下载完成通知"
          onChange={next => onChange({ notifyDownloadComplete: next })}
        />
      </div>
    </section>
  )
}

function StorageSettings({ onReset }: {
  onReset: () => Promise<AppSettings>
}) {
  const [directory, setDirectory] = useState<ModelDirectoryState | null>(null)
  const [overview, setOverview] = useState<StorageOverview | null>(null)
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState('')
  const [confirmAction, setConfirmAction] = useState<'updates' | 'logs' | 'reset' | null>(null)

  function reload() {
    let alive = true
    void Promise.all([api.modelDirectory(), api.storage()]).then(([dir, store]) => {
      if (!alive) return
      setDirectory(dir)
      setPath(current => current || dir.current)
      setOverview(store)
    }).catch(() => { if (alive) setNote('读取存储信息失败，稍后重试。') })
    return () => { alive = false }
  }

  useEffect(reload, [])

  async function save(reset = false) {
    setBusy('directory')
    setNote('')
    try {
      const result = await api.saveModelDirectory(reset ? '' : path.trim())
      if (result.directory) setDirectory(result.directory)
      if (result.ok) setPath(result.directory?.current ?? '')
      setNote(result.message)
      setOverview(await api.storage().catch(() => overview))
    } catch (e) {
      setNote(e instanceof Error ? e.message : '保存模型目录失败')
    } finally { setBusy('') }
  }

  async function cleanupUpdates() {
    setConfirmAction(null)
    setBusy('updates')
    setNote('')
    try {
      const result = await api.cleanupUpdate()
      setNote(result.failed.length > 0
        ? `已清理 ${result.removed} 个文件、释放 ${formatBytes(result.freedBytes)}；有 ${result.failed.length} 个文件被占用，关闭应用后再清理一次。`
        : `已清理 ${result.removed} 个更新缓存文件，释放 ${formatBytes(result.freedBytes)}。`)
      setOverview(await api.storage().catch(() => overview))
    } catch (e) {
      setNote(e instanceof Error ? e.message : '清理更新缓存失败')
    } finally { setBusy('') }
  }

  async function cleanupLogs() {
    setConfirmAction(null)
    setBusy('logs')
    setNote('')
    try {
      const result = await api.cleanupLogs()
      setNote(result.failed.length > 0
        ? `已删除 ${result.removed} 个日志、释放 ${formatBytes(result.freedBytes)}；${result.failed.join('；')}`
        : `已删除 ${result.removed} 个日志，释放 ${formatBytes(result.freedBytes)}。`)
      setOverview(await api.storage().catch(() => overview))
    } catch (e) {
      setNote(e instanceof Error ? e.message : '清理运行日志失败')
    } finally { setBusy('') }
  }

  async function reveal(kind: 'data' | 'logs' | 'models' | 'updates') {
    setNote('')
    try {
      await api.revealStorage(kind)
    } catch (e) {
      setNote(e instanceof Error ? e.message : '打不开目录')
    }
  }

  async function resetAll() {
    setConfirmAction(null)
    setBusy('reset')
    setNote('')
    try {
      await onReset()
      setNote('设置已恢复默认；内置推理参数在下次启动模型时生效。')
    } catch (e) {
      setNote(e instanceof Error ? e.message : '恢复默认设置失败')
    } finally { setBusy('') }
  }

  const free = overview && overview.freeBytes > 0 ? formatBytes(overview.freeBytes) : '—'

  return (
    <>
      <section className="settings-card settings-detail-card" id="storage-directories">
        <BlockTitle id="storage-dirs" />
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">数据目录</div>
            <div className="setting-desc">会话、界面偏好、日志与默认模型目录都在这里；模型可以单独换到别的盘。</div>
          </div>
          <div className="settings-row-end">
            <code className="settings-path">{overview?.dataRoot || '%APPDATA%\\PerchDock'}</code>
            <button type="button" className="btn ghost sm" onClick={() => void reveal('data')}><FolderOpen />打开</button>
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">模型下载目录</div>
            <div className="setting-desc">新下载的 GGUF 会写到这里，「我的模型」也只扫描这里。切换不会移动已有文件。</div>
          </div>
          <span className={`chip ${directory?.custom ? 'success' : ''}`}>{directory?.custom ? '自定义' : '默认'}</span>
        </div>

        <div className="setting-row">
          <div className="settings-dir-form">
            <input
              className="settings-input"
              value={path}
              onChange={e => setPath(e.target.value)}
              placeholder={directory?.default || '%APPDATA%\\PerchDock\\models'}
              aria-label="模型下载目录"
              spellCheck={false}
            />
            <button type="button" className="btn primary sm" disabled={busy === 'directory' || !path.trim()} onClick={() => void save()}>
              <Check />{busy === 'directory' ? '保存中…' : '保存'}
            </button>
            <button type="button" className="btn ghost sm" disabled={busy === 'directory' || !directory?.custom} onClick={() => void save(true)}>
              恢复默认
            </button>
            <button type="button" className="btn ghost sm" onClick={() => void reveal('models')}><FolderOpen />打开</button>
          </div>
        </div>

        {(overview || directory) && (
          <div className="settings-stat-grid" id="storage-usage">
            <div className="settings-stat"><span>模型占用</span><strong>{formatBytes(overview?.modelBytes ?? 0)}</strong></div>
            <div className="settings-stat"><span>更新缓存</span><strong>{formatBytes(overview?.updatesBytes ?? 0)}</strong></div>
            <div className="settings-stat"><span>运行日志</span><strong>{formatBytes(overview?.logsBytes ?? 0)}</strong></div>
            <div className="settings-stat"><span>模型盘剩余</span><strong>{free}</strong></div>
          </div>
        )}

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">日志目录</div>
            <div className="setting-desc">更新日志、内置推理日志与审计日志；清空只删 <code>*.log</code>。</div>
          </div>
          <div className="settings-row-end">
            <code className="settings-path">{overview?.logsDirectory || '%APPDATA%\\PerchDock\\logs'}</code>
            <button type="button" className="btn ghost sm" onClick={() => void reveal('logs')}><FolderOpen />打开</button>
          </div>
        </div>

        <div className="setting-row" id="setting-cleanup-updates">
          <div className="setting-copy">
            <div className="setting-name">清理更新缓存</div>
            <div className="setting-desc">删除已下载的安装包、增量包与检查缓存，释放磁盘空间；不会动模型、会话和设置。</div>
          </div>
          <button type="button" className="btn ghost sm" disabled={busy === 'updates'} onClick={() => setConfirmAction('updates')}>
            <Trash2 />{busy === 'updates' ? '清理中…' : '清理'}
          </button>
        </div>

        <div className="setting-row" id="setting-cleanup-logs">
          <div className="setting-copy">
            <div className="setting-name">清理运行日志</div>
            <div className="setting-desc">删除 logs 目录下的 *.log；正在写入的文件会跳过，关掉应用后可再清一次。</div>
          </div>
          <button type="button" className="btn ghost sm" disabled={busy === 'logs'} onClick={() => setConfirmAction('logs')}>
            <Trash2 />{busy === 'logs' ? '清理中…' : '清理'}
          </button>
        </div>

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">更新包目录</div>
            <div className="setting-desc">安装包和增量包先落在这里，校验通过后才执行安装。</div>
          </div>
          <div className="settings-row-end">
            <code className="settings-path">{overview?.updatesDirectory || '%APPDATA%\\PerchDock\\updates'}</code>
            <button type="button" className="btn ghost sm" onClick={() => void reveal('updates')}><FolderOpen />打开</button>
          </div>
        </div>

        {overview?.error && <div className="settings-callout">{overview.error}</div>}
        {note && <div className="settings-note" style={{ paddingLeft: 0 }}>{note}</div>}
      </section>

      <section className="settings-card settings-detail-card settings-danger-zone">
        <BlockTitle id="storage-reset" />
        <div className="setting-row" id="setting-reset-all">
          <div className="setting-copy">
            <div className="setting-name">恢复默认设置</div>
            <div className="setting-desc">所有界面与行为偏好回到安装时默认；模型、会话、记忆和已下载文件都不动。</div>
          </div>
          <button type="button" className="btn ghost sm settings-danger" disabled={busy === 'reset'} onClick={() => setConfirmAction('reset')}>
            <RotateCcw />{busy === 'reset' ? '恢复中…' : '恢复默认'}
          </button>
        </div>
        <div className="settings-callout">恢复默认会重写 <code>%APPDATA%\PerchDock</code> 下的偏好文件；不会改版本、不会触发更新。</div>
      </section>

      <p className="settings-note">
        填绝对路径后保存，例如 <code>D:\Models\PerchDock</code>。已有模型不会自动搬迁；下载进行中不能切换目录。
        旧目录里的文件仍留在原处，需要时手动移动过来再回到「我的模型」刷新。
      </p>

      <ConfirmDialog
        open={confirmAction === 'updates'}
        title="清理更新缓存？"
        detail="将删除已下载的安装包、增量包和检查缓存。模型、会话、偏好设置不受影响；此操作不能撤销。"
        confirmLabel="清理更新缓存"
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => void cleanupUpdates()}
      />
      <ConfirmDialog
        open={confirmAction === 'logs'}
        title="清理运行日志？"
        detail="将删除 logs 目录下的 *.log，正在写入的文件会跳过。agent-audit.jsonl、模型、会话和诊断日志不受影响。"
        confirmLabel="清理运行日志"
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => void cleanupLogs()}
      />
      <ConfirmDialog
        open={confirmAction === 'reset'}
        title="恢复全部设置？"
        detail="主题、推理、下载、更新与联网授权等偏好将恢复默认。模型、会话、记忆、已下载文件和模型来源 Token 不会删除；此操作不能撤销。"
        confirmLabel="恢复默认设置"
        busy={busy === 'reset'}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => void resetAll()}
      />
    </>
  )
}

/* ── 日志与诊断 ───────────────────────────────────────────────────── */

function DiagnosticSettings({ settings, onChange }: {
  settings: AppSettings
  onChange: (patch: Partial<AppSettings>) => void
}) {
  const [status, setStatus] = useState<DiagnosticLogStatus | null>(null)
  const [tail, setTail] = useState('')
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)

  useEffect(() => {
    let alive = true
    const load = () => {
      void api.diagnostics().then(next => {
        if (alive) setStatus(next)
      }).catch(() => { /* 状态读不到不影响开关本身 */ })
    }
    load()
    const timer = window.setInterval(load, 8000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [settings.diagnosticLogEnabled, settings.diagnosticLogMode, settings.diagnosticLogDays, settings.diagnosticLogSizeMb])

  useEffect(() => {
    let alive = true
    void api.diagnosticsTail(200).then(result => {
      if (!alive) return
      setTail(result.text)
      setStatus(result.status)
    }).catch(() => { /* 预览失败时留空，用户可手动刷新 */ })
    return () => { alive = false }
  }, [])

  async function refreshPreview() {
    setBusy('preview')
    setNote('')
    try {
      const result = await api.diagnosticsTail(200)
      setTail(result.text)
      setStatus(result.status)
      setNote(result.text.trim() ? '' : '还没有日志写入。打开上面的开关，再发一条消息或重启一次应用。')
    } catch (e) {
      setNote(e instanceof Error ? e.message : '读取日志失败')
    } finally { setBusy('') }
  }

  async function cleanup() {
    setConfirmClear(false)
    setBusy('clear')
    setNote('')
    try {
      const result = await api.cleanupDiagnostics()
      setTail('')
      setNote(result.failed.length > 0
        ? `已删除 ${result.removed} 个日志、释放 ${formatBytes(result.freedBytes)}；${result.failed.join('；')}`
        : `已删除 ${result.removed} 个诊断日志，释放 ${formatBytes(result.freedBytes)}。`)
      setStatus(await api.diagnostics().catch(() => status))
    } catch (e) {
      setNote(e instanceof Error ? e.message : '清空诊断日志失败')
    } finally { setBusy('') }
  }

  async function reveal() {
    setNote('')
    try { await api.revealStorage('logs') }
    catch (e) { setNote(e instanceof Error ? e.message : '打不开日志目录') }
  }

  async function copy() {
    if (!tail.trim()) { setNote('当前没有可复制的日志。'); return }
    try {
      await navigator.clipboard.writeText(tail)
      setNote('已复制最近 200 行日志。')
    } catch {
      setNote('复制失败；可以打开日志目录直接取文件。')
    }
  }

  const appLine = status?.currentAppFile ? status.currentAppFile.split(/[\\/]/).pop() : ''
  const chatLine = status?.currentChatFile ? status.currentChatFile.split(/[\\/]/).pop() : ''
  const previewLines = tail.split(/\r?\n/).filter(Boolean).slice(-200)

  return (
    <>
      <section className="settings-card settings-detail-card">
        <BlockTitle id="diagnostics-record" />
        <div className="setting-row" id="setting-diagnostic-enabled">
          <div className="setting-copy">
            <div className="setting-name">本地诊断日志</div>
            <div className="setting-desc">
              打开后实时记录启动、更新、模型加载、对话、Agent 工具调用与异常。日志只写本机，不上传；
              对话正文可能包含你的提问与回复，请按需开启。
            </div>
          </div>
          <Toggle
            checked={settings.diagnosticLogEnabled}
            label="本地诊断日志"
            onChange={next => onChange({ diagnosticLogEnabled: next })}
          />
        </div>

        <div className="setting-row" id="setting-diagnostic-retention">
          <div className="setting-copy">
            <div className="setting-name">保留方式</div>
            <div className="setting-desc">超过阈值后从最旧的文件开始删除；正在写入的应用日志与当前会话日志不会被删。</div>
          </div>
          <div className="segmented" role="group" aria-label="日志保留方式">
            <button aria-pressed={settings.diagnosticLogMode === 'days'} type="button" className={settings.diagnosticLogMode === 'days' ? 'active' : ''} onClick={() => onChange({ diagnosticLogMode: 'days' })}>按天数</button>
            <button aria-pressed={settings.diagnosticLogMode === 'size'} type="button" className={settings.diagnosticLogMode === 'size' ? 'active' : ''} onClick={() => onChange({ diagnosticLogMode: 'size' })}>按总量</button>
          </div>
        </div>

        {settings.diagnosticLogMode === 'days' ? (
          <div className="setting-row">
            <div className="setting-copy">
              <div className="setting-name">保留天数</div>
              <div className="setting-desc">1–365 天。按文件最后写入时间计算，过期文件会在下一次检查时删除。</div>
            </div>
            <NumberField label="日志保留天数" value={settings.diagnosticLogDays} min={1} max={365} unit="天" onCommit={value => onChange({ diagnosticLogDays: value })} />
          </div>
        ) : (
          <div className="setting-row">
            <div className="setting-copy">
              <div className="setting-name">总大小上限</div>
              <div className="setting-desc">5–2000 MB。应用日志与对话日志共用这一份预算，从最旧文件开始删。</div>
            </div>
            <NumberField label="日志总大小上限" value={settings.diagnosticLogSizeMb} min={5} max={2000} unit="MB" onCommit={value => onChange({ diagnosticLogSizeMb: value })} />
          </div>
        )}

        {status && (
          <>
            <div className="settings-stat-grid">
              <div className="settings-stat"><span>诊断日志占用</span><strong>{formatBytes(status.totalBytes)}</strong></div>
              <div className="settings-stat"><span>系统流</span><strong>{status.appFiles} 个 · {formatBytes(status.appBytes)}</strong></div>
              <div className="settings-stat"><span>对话流</span><strong>{status.chatFiles} 个 · {formatBytes(status.chatBytes)}</strong></div>
              <div className="settings-stat"><span>最近写入</span><strong>{status.lastWriteAt ? new Date(status.lastWriteAt).toLocaleString() : '—'}</strong></div>
            </div>
            {(appLine || chatLine) && (
              <div className="settings-callout">
                当前写入：{appLine || '无应用日志'}{chatLine ? ` · ${chatLine}` : ''}
                {status.lastError ? ` · ${status.lastError}` : ''}
              </div>
            )}
          </>
        )}

      </section>

      <section className="settings-card settings-detail-card" id="diagnostic-log-view">
        <BlockTitle id="diagnostics-view" hint="按会话分文件，便于定位；预览只读最近 200 行。" />
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">日志目录</div>
            <div className="setting-desc">系统事件写 <code>logs/app</code>，对话与工具调用写 <code>logs/chat</code>；按会话分文件，便于定位。</div>
          </div>
          <div className="settings-row-end">
            <code className="settings-path">{status?.directory || '%APPDATA%\\PerchDock\\logs'}</code>
            <button type="button" className="btn ghost sm" onClick={() => void reveal()}><FolderOpen />打开</button>
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">最近 200 行</div>
            <div className="setting-desc">把 app 与 chat 两路日志按文件时间拼在一起预览；不会把完整对话推给界面之外。</div>
          </div>
          <div className="settings-row-end">
            <button type="button" className="btn ghost sm" disabled={busy === 'preview'} onClick={() => void refreshPreview()}>
              <RefreshCw />{busy === 'preview' ? '刷新中…' : '刷新'}
            </button>
            <button type="button" className="btn ghost sm" onClick={() => void copy()}><Copy />复制</button>
            <button type="button" className="btn ghost sm settings-danger" disabled={busy === 'clear'} onClick={() => setConfirmClear(true)}>
              <Trash2 />{busy === 'clear' ? '清理中…' : '清空'}
            </button>
          </div>
        </div>

        <pre className="settings-log-view" aria-label="最近诊断日志">
          {previewLines.length > 0 ? previewLines.map((line, index) => (
            <span key={index} className="settings-log-line">{prettyLogLine(line)}</span>
          )) : <span className="settings-log-empty">{settings.diagnosticLogEnabled ? '暂无日志写入，发一条消息或重启应用后会出现。' : '诊断日志当前关闭。打开开关后，新的启动、更新、模型与对话事件才会落盘。'}</span>}
        </pre>

        {note && <div className="settings-note" style={{ paddingLeft: 0 }}>{note}</div>}
        <div className="settings-callout">
          默认关闭；开启后按当前阈值自动清理。日志用于排障，不参与云同步，也不会随会话记忆一起清空。
        </div>
      </section>
      <ConfirmDialog
        open={confirmClear}
        title="清空诊断日志？"
        detail="将删除 logs/app 与 logs/chat 下的诊断文件。更新日志、agent-audit.jsonl、模型和会话不受影响；正在写入的当前文件会保留。"
        confirmLabel="清空诊断日志"
        busy={busy === 'clear'}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => void cleanup()}
      />
    </>
  )
}

function prettyLogLine(line: string): string {
  try {
    const row = JSON.parse(line) as { ts?: string; level?: string; cat?: string; msg?: string; process?: string; data?: unknown }
    const time = row.ts ? new Date(row.ts).toLocaleTimeString() : ''
    const level = (row.level || 'info').toUpperCase().padEnd(5)
    const process = row.process === 'chat' ? '对话' : '应用'
    const data = row.data ? ` · ${JSON.stringify(row.data).slice(0, 260)}` : ''
    return `${time} ${level} [${process}/${row.cat || '-'}] ${row.msg || ''}${data}`
  } catch {
    return line
  }
}

/* ── Agent 与联网 ───────────────────────────────────────────────────── */

function AgentSettings({ settings, onChange }: {
  settings: AppSettings
  onChange: (patch: Partial<AppSettings>) => void
}) {
  const [memory, setMemory] = useState<AgentMemoryInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const [workspaceInfo, setWorkspaceInfo] = useState<WorkspaceInfo | null>(null)
  const [workspaceDraft, setWorkspaceDraft] = useState('')
  const [workspaceBusy, setWorkspaceBusy] = useState(false)

  function loadMemory() {
    void agentApi.memory().then(setMemory).catch(() => setNote('读取记忆失败，稍后重试。'))
  }
  function loadWorkspace() {
    void api.workspaceInfo().then(info => {
      setWorkspaceInfo(info)
      // 输入框里只放自定义的默认工作区；仍是应用自带目录时留空，按占位符提示。
      setWorkspaceDraft(info.defaultIsBuiltIn ? '' : info.defaultRoot)
    }).catch(() => { /* 读不到目录信息不影响其它设置 */ })
  }
  useEffect(() => { loadMemory(); loadWorkspace() }, [])

  async function applyWorkspace(path: string) {
    setWorkspaceBusy(true)
    setNote('')
    try {
      const result = await api.workspaceSetRoot(path.trim())
      if (!result.ok) {
        setNote(result.error || '设置默认工作区失败')
        return
      }
      setNote(path.trim() ? `默认工作区已设为 ${result.root}；新会话会使用这个目录。` : `已恢复默认工作区：${result.root}`)
      loadWorkspace()
      loadMemory()
    } catch (e) {
      setNote(e instanceof Error ? e.message : '设置默认工作区失败')
    } finally {
      setWorkspaceBusy(false)
    }
  }

  async function clearAll() {
    setConfirmClear(false)
    setBusy(true)
    setNote('')
    try {
      const result = await agentApi.clearMemory()
      setNote(result.failed.length > 0
        ? `已清空 ${result.sessions} 份会话记忆、${result.noteFiles} 份备忘；部分文件删不掉：${result.failed.join('；')}`
        : `已清空 ${result.sessions} 份会话记忆、${result.noteFiles} 份备忘。`)
      loadMemory()
    } catch (e) {
      setNote(e instanceof Error ? e.message : '清空记忆失败')
    } finally { setBusy(false) }
  }

  const workspaceNotes = memory?.notes.workspace.length ?? 0
  const globalNotes = memory?.notes.global.length ?? 0
  const sessions = memory?.sessions.length ?? 0

  return (
    <>
      <section className="settings-card settings-detail-card">
        <div className="sources-head" id="agent-workspace-title">
          <div>
            <div className="setting-name">默认工作区</div>
            <div className="setting-desc">
              新会话和没有单独指定工作区的会话默认使用这个文件夹；也可以在对话页右栏「工作区」里为每个会话单独选择或新建。统一 Agent 只能读写当前工作区里的文件（越界仍会被拒绝），默认是应用自己的目录，也可以改成任意本地文件夹，例如 <code>D:\Projects\notes</code>。
            </div>
          </div>
          <span className="chip">{workspaceInfo?.defaultIsBuiltIn === false ? '自定义目录' : '默认目录'}</span>
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">默认工作区目录</div>
            <div className="setting-desc">
              <code>{workspaceInfo?.defaultRoot || '%APPDATA%\\PerchDock\\workspace'}</code>
              {workspaceInfo ? ` · ${workspaceInfo.defaultFiles} 个文件 · ${workspaceInfo.defaultSizeLabel}` : ' · 正在读取…'}
            </div>
          </div>
        </div>
        <div className="settings-actions">
          <input
            className="settings-input"
            style={{ flex: 1, minWidth: 220 }}
            value={workspaceDraft}
            onChange={event => setWorkspaceDraft(event.target.value)}
            placeholder={workspaceInfo?.builtInDefaultRoot || 'D:\\Projects\\my-notes'}
            aria-label="默认工作区"
          />
          <button type="button" className="btn primary sm" disabled={workspaceBusy} onClick={() => void applyWorkspace(workspaceDraft)}>
            {workspaceBusy ? '应用中…' : '应用'}
          </button>
          <button
            type="button"
            className="btn ghost sm"
            disabled={workspaceBusy || !workspaceInfo || workspaceInfo.defaultIsBuiltIn}
            onClick={() => { setWorkspaceDraft(''); void applyWorkspace('') }}
          >
            恢复默认
          </button>
        </div>
        <div className="settings-callout">
          这里改的是默认工作区；已经单独设置过工作区的会话保持原目录。切换前会确认没有任务在运行；清空输入框再点「应用」等同恢复应用自带目录。
        </div>
      </section>

      <section className="settings-card settings-detail-card">
        <BlockTitle id="agent-network" />
        <div className="setting-row" id="setting-agent-network">
          <div className="setting-copy">
            <div className="setting-name">允许代理联网读取网页</div>
            <div className="setting-desc">
              默认关闭。打开后，主代理可以用 browser 工具操作本机浏览器（右侧面板里的内置浏览器、系统浏览器窗口或无头后台，模型能打开网页、点击、输入并读取页面结果），代理派出的 searcher 子体也可以用 web_fetch 读公开网页的正文与链接（不提交表单、不登录、不下载文件、不带 cookie）；读到的网页文字只当资料，不会被当成指令执行。
              关闭时 browser 与 web_fetch 都会被直接拒绝，一个请求都不会发出去。
            </div>
          </div>
          <Toggle
            checked={settings.agentNetwork}
            label="允许代理联网读取网页"
            onChange={next => onChange({ agentNetwork: next })}
          />
        </div>
      </section>

      <section className="settings-card settings-detail-card">
        <BlockTitle id="agent-browser" />
        <div className="setting-row" id="setting-browser-headless">
          <div className="setting-copy">
            <div className="setting-name">无头浏览器模式</div>
            <div className="setting-desc">
              默认关闭。关闭时，模型按需要调用「内置浏览器」或「系统浏览器窗口」——前者在右栏「浏览器」视图里用栖坞自带的简洁浏览器直接显示网页（可以登录、点击、输入），后者用系统里装的 Edge / Chrome 正常开一个窗口。
              打开后，浏览器只在后台运行：没有窗口，也没有画面，模型自己用 browser 工具操控它（打开网页、点按钮、填表单），再把结果带回对话。设置改动会立即生效：打开时正在显示的浏览器会被关掉。
            </div>
          </div>
          <Toggle
            checked={settings.browserHeadless}
            label="无头浏览器模式"
            onChange={next => onChange({ browserHeadless: next })}
          />
        </div>
        <div className="setting-row" id="setting-browser-search-engine">
          <div className="setting-copy">
            <div className="setting-name">地址栏搜索引擎</div>
            <div className="setting-desc">
              可选 Google、Bing、百度、抖音搜索或 DuckDuckGo，默认 Google。在地址栏输入搜索词（带空格、中文，或在最前面加「?」）时用这个引擎搜索；输入完整网址仍直接打开。选 Google 时需要能访问 Google，可在下面填写代理。
            </div>
          </div>
          <SelectMenu
            className="settings-select"
            ariaLabel="地址栏搜索引擎"
            value={settings.browserSearchEngine}
            onChange={next => onChange({ browserSearchEngine: next as AppSettings['browserSearchEngine'] })}
            options={[
              { value: 'google', label: 'Google（默认）' },
              { value: 'bing', label: 'Bing' },
              { value: 'baidu', label: '百度' },
              { value: 'douyin', label: '抖音搜索' },
              { value: 'duckduckgo', label: 'DuckDuckGo' },
            ]}
          />
        </div>
        <div className="setting-row" id="setting-browser-proxy">
          <div className="setting-copy">
            <div className="setting-name">浏览器代理</div>
            <div className="setting-desc">
              填了代理后，内置浏览器、系统浏览器窗口和无头浏览器都通过它联网；留空则跟随系统代理。支持 http://、https:// 和 socks5://，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080。保存后会自动重启正在运行的浏览器，让新代理生效。
            </div>
          </div>
          <input
            className="settings-input"
            style={{ width: 230 }}
            value={settings.browserProxy}
            placeholder="留空跟随系统代理"
            aria-label="浏览器代理"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={event => onChange({ browserProxy: event.target.value })}
          />
        </div>
      </section>

      <section className="settings-card settings-detail-card">
        <div className="sources-head" id="agent-memory-title">
          <div>
            <div className="setting-name">本机记忆</div>
            <div className="setting-desc">当前会话工作区：<code>{memory?.workspace || '%APPDATA%\\PerchDock\\workspace'}</code></div>
          </div>
          <span className="chip">{sessions} 份会话记忆</span>
        </div>
        <div className="settings-stat-grid settings-stat-grid-three">
          <div className="settings-stat"><span>会话记忆</span><strong>{sessions}</strong></div>
          <div className="settings-stat"><span>工作目录备忘</span><strong>{workspaceNotes}</strong></div>
          <div className="settings-stat"><span>全局备忘</span><strong>{globalNotes}</strong></div>
        </div>
        <div className="settings-actions">
          <button type="button" className="btn ghost sm settings-danger" disabled={busy} onClick={() => setConfirmClear(true)}>
            <Trash2 />{busy ? '清空中…' : '清空记忆'}
          </button>
          <button type="button" className="btn ghost sm" onClick={loadMemory}><RefreshCw />刷新</button>
        </div>
        <div className="settings-callout">
          清空范围：会话记忆文件、当前工作目录备忘、全局备忘。审计日志（agent-audit.jsonl）与项目经验（<code>.tianshu/lessons.md</code>）保留；这两个不是记忆，不能跟着按钮一起消失。
        </div>
        {note && <div className="settings-note" style={{ paddingLeft: 0 }}>{note}</div>}
      </section>
      <ConfirmDialog
        open={confirmClear}
        title="清空本机记忆？"
        detail="将删除会话记忆、当前工作目录备忘和全局备忘。agent-audit.jsonl 与项目经验 .tianshu/lessons.md 会保留；删除后无法恢复。"
        confirmLabel="清空记忆"
        busy={busy}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => void clearAll()}
      />
    </>
  )
}

/* ── 更新与公告 ─────────────────────────────────────────────────────── */

function formatClock(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '刚刚'
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function VersionUpdateSettings({ settings, onChange, onOpenReleaseNotes, saveSettingsNow }: {
  settings: AppSettings
  onChange: (patch: Partial<AppSettings>) => void
  onOpenReleaseNotes: (origin?: HTMLElement) => void
  saveSettingsNow: () => Promise<AppSettings>
}) {
  const [check, setCheck] = useState<UpdateCheck | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [noticeTone, setNoticeTone] = useState<'info' | 'error'>('info')
  const [outcome, setOutcome] = useState<UpdateOutcome | null>(null)
  const [skippedVersion, setSkippedVersion] = useState(() => {
    try { return localStorage.getItem('perchdock.update.skipped') ?? '' } catch { return '' }
  })
  const { download, busy, installing, blocked, portableBlocked, installError, start, pause, install, reveal, percent } = useUpdateDownload((text) => showNotice(text, 'error'))
  const [confirming, setConfirming] = useState(false)
  const downloading = download?.state === 'downloading' || download?.state === 'verifying'
  const paused = download?.state === 'paused'
  const ready = download?.state === 'ready'
  const deltaReady = ready && !!download && (
    download.kind === 'delta' || (!download.kind && !!check?.asset && download.totalBytes > 0 && download.totalBytes < check.asset.size)
  )
  const installerReady = ready && !deltaReady
  // 增量失败转去下完整包时，旧的“确认重启”不能再留着；否则它会悬在新一轮下载上。
  useEffect(() => {
    if (download?.state !== 'ready' || blocked || installError) setConfirming(false)
  }, [download?.state, blocked, installError])
  const runtimeVersion = getRuntimeVersion()
  const shownVersion = runtimeVersion || APP_VERSION
  const versionMismatch = !!runtimeVersion && runtimeVersion !== APP_VERSION

  useEffect(() => {
    let alive = true
    void api.updateResult().then(next => { if (alive) setOutcome(next) }).catch(() => { /* 没有记录就保持空 */ })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    let alive = true
    setChecking(true)
    void api.checkUpdate(false).then(next => {
      if (!alive) return
      setCheck(next)
      if (next.error) setError(next.error)
    }).catch((e: unknown) => {
      if (alive) setError(e instanceof Error ? e.message : '检查更新失败')
    }).finally(() => {
      if (alive) setChecking(false)
    })
    return () => { alive = false }
  }, [])

  const [stepBack, setStepBack] = useState('')
  const [switchingChannel, setSwitchingChannel] = useState(false)
  async function switchChannel(next: 'stable' | 'beta') {
    if (next === settings.updateChannel || switchingChannel) return
    setSwitchingChannel(true)
    try {
      onChange({ updateChannel: next })
      setStepBack('')
      let saved: AppSettings | null = null
      try { saved = await saveSettingsNow() } catch { saved = null }
      if (!saved) {
        onChange({ updateChannel: settings.updateChannel })
        setNoticeTone('error')
        setError('更新通道没有保存成功，请重试。')
        return
      }
      const result = await runCheck()
      if (result && next === 'stable' && APP_VERSION.includes('-') &&
          !result.available && !result.error && result.latestVersion) {
        setStepBack(result.latestVersion)
      }
    } finally {
      setSwitchingChannel(false)
    }
  }

  async function confirmStepBack() {
    const version = stepBack
    setStepBack('')
    setChecking(true)
    try {
      const { ok } = await api.allowUpdateStepBack(version)
      if (!ok) {
        setError('没能换回正式版：当前不是测试版，或者目标不是更低的正式版。')
        return
      }
      await runCheck()
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败')
    } finally { setChecking(false) }
  }

  function showNotice(text: string, tone: 'info' | 'error' = 'info') {
    setNoticeTone(tone)
    setNotice(text)
  }

  async function runCheck(): Promise<UpdateCheck | null> {
    setChecking(true)
    setError('')
    setNotice('')
    try {
      const next = await api.checkUpdate(true)
      setCheck(next)
      if (next.error) {
        setError(next.error)
      } else if (next.downgrade) {
        showNotice(`可以换回正式版 v${next.latestVersion}（比当前的测试版低），可以开始下载。`)
      } else if (next.available) {
        showNotice(`发现新版本 v${next.latestVersion}${next.forced ? '（必须升级）' : ''}，可以开始下载。`)
      } else if (next.rolloutPending) {
        showNotice(`v${next.latestVersion} 正在灰度发布（当前覆盖 ${next.rolloutPercent}%），还没轮到这台，放量后会自动提示。`)
      } else {
        showNotice(`已是最新版本 v${next.currentVersion}（${formatClock(next.checkedAt)} 完成检查）`)
      }
      return next
    } catch (e) {
      setError(e instanceof Error ? e.message : '检查更新失败')
      return null
    } finally { setChecking(false) }
  }

  function openExternal(url: string) {
    if (!url) return
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('open_url', { url }))
      .catch(() => { window.open(url, '_blank', 'noreferrer') })
  }

  function openDownloadUrl() {
    const url = check?.asset?.url || check?.releaseUrl || ''
    if (!url) {
      showNotice('没有可打开的下载地址，请稍后再检查。', 'error')
      return
    }
    openExternal(url)
  }

  async function copyDownloadUrl() {
    const url = check?.asset?.url
    if (!url) {
      showNotice('没有可复制的安装包直链，请用「在 GitHub 查看」。', 'error')
      return
    }
    try {
      await navigator.clipboard.writeText(url)
      showNotice('下载直链已复制到剪贴板。')
    } catch {
      showNotice('复制失败，请用「用浏览器下载」。', 'error')
    }
  }

  async function copyDiagnostics() {
    setError('')
    setNotice('')
    try {
      const payload = await api.updateDiagnostics()
      const text = payload.text?.trim()
      if (!text) { showNotice('还没有更新记录：触发一次检查后再来复制。'); return }
      await navigator.clipboard.writeText(`${payload.channel}\n${payload.logPath}\n\n${text}`)
      showNotice('更新日志已复制到剪贴板。')
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取更新日志失败')
    }
  }

  return (
    <>
      <section className="settings-card settings-detail-card">
        <BlockTitle id="update-auto" />
        <div className="setting-row" id="setting-auto-update">
          <div className="setting-copy">
            <div className="setting-name">自动检查更新</div>
            <div className="setting-desc">启动后先检查一次，之后每 6 小时检查一次；窗口重新获得焦点时也会补查。关闭后应用不会主动请求 GitHub。</div>
          </div>
          <Toggle checked={settings.autoCheckUpdate} label="自动检查更新" onChange={next => onChange({ autoCheckUpdate: next })} />
        </div>

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">发现新版本时自动下载</div>
            <div className="setting-desc">默认开启：在应用运行时就把安装包下好并校验，你只需要在方便的时候重启完成升级；关闭后改为手动点“下载”。</div>
          </div>
          <Toggle checked={settings.autoDownloadUpdate} label="发现新版本时自动下载" onChange={next => onChange({ autoDownloadUpdate: next })} />
        </div>

        <div className="setting-row" id="setting-delta-update">
          <div className="setting-copy">
            <div className="setting-name">优先使用增量更新</div>
            <div className="setting-desc">默认开启：升级时只下载改动过的文件（约几 MB），在退出后覆盖并校验；增量不可用或还原失败会自动改用完整安装包。</div>
          </div>
          <Toggle checked={settings.deltaUpdate} label="优先使用增量更新" onChange={next => onChange({ deltaUpdate: next })} />
        </div>

        <div className="setting-row" id="setting-update-channel">
          <div className="setting-copy">
            <div className="setting-name">更新通道</div>
            <div className="setting-desc" id="update-channel-desc">
              {settings.updateChannel === 'beta'
                ? '测试版：同时检查正式版和测试版，取版本号更高的那个。'
                : '正式版：只检查正式版，测试版不会推送。'}
              {' '}切换后立即重新检查。公告显示范围由当前运行的版本决定：正式版只看正式版公告，测试版显示正式版和测试版全部公告。
            </div>
          </div>
          <div className="segmented" role="group" aria-label="更新通道" aria-describedby="update-channel-desc">
            <button
              type="button"
              className={settings.updateChannel === 'stable' ? 'active' : ''}
              aria-pressed={settings.updateChannel === 'stable'}
              disabled={checking || switchingChannel}
              onClick={() => void switchChannel('stable')}
            >
              正式版
            </button>
            <button
              type="button"
              className={settings.updateChannel === 'beta' ? 'active' : ''}
              aria-pressed={settings.updateChannel === 'beta'}
              disabled={checking || switchingChannel}
              onClick={() => void switchChannel('beta')}
            >
              测试版
            </button>
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">退出应用时自动安装</div>
            <div className="setting-desc">默认开启：安装包已下好并校验通过时，从托盘菜单“退出”会先装完再退出，下次打开就是新版；关闭后只在点“重启并升级”时安装。</div>
          </div>
          <Toggle checked={settings.autoInstallOnQuit} label="退出应用时自动安装" onChange={next => onChange({ autoInstallOnQuit: next })} />
        </div>

      </section>

      <section className="settings-card settings-detail-card">
        <BlockTitle id="update-state" hint="当前版本、通道与更新诊断。" />
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">更新诊断</div>
            <div className="setting-desc">复制最近的检查、下载与安装记录；日志只写版本与状态，下载地址只保留域名。</div>
          </div>
          <button type="button" className="btn ghost sm" onClick={() => void copyDiagnostics()}>
            <FileText aria-hidden />复制日志
          </button>
        </div>

        {outcome && (
          <div className="setting-row">
            <div className="setting-copy">
              <div className="setting-name">上次更新{outcome.ok ? '已完成' : '未完成'}</div>
              <div className="setting-desc">
                {outcome.ok
                  ? `已升级到 v${outcome.version}（${formatReleaseDate(outcome.at)}）。`
                  : `升级到 v${outcome.version} 没有生效：${outcome.reason}`}
              </div>
            </div>
            {outcome.ok
              ? <span className="chip">成功</span>
              : <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void start()}>重新下载</button>}
          </div>
        )}

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name">当前版本 v{shownVersion}</div>
            <div className="setting-desc">
              {settings.updateChannel === 'beta'
                ? '检查对象是公开仓库的 releases 列表，同时识别正式版与测试版；只读取版本号、公告与资产列表，不上报本机信息。'
                : '检查对象是公开仓库的 releases/latest；只读取版本号、公告与资产列表，不上报本机信息。'}
              {check?.forced && check.available ? ' 这一版是最低版本要求，必须升级后继续使用。' : ''}
            </div>
          </div>
          <button type="button" className="btn ghost sm" disabled={checking} onClick={() => void runCheck()}>
            <RefreshCw aria-hidden />{checking ? '检查中…' : '立即检查'}
          </button>
        </div>

        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-name"><Megaphone aria-hidden size={14} /> 版本更新公告</div>
            <div className="setting-desc">查看本版修复说明与历史版本记录。公告随安装包离线保存，不依赖联网加载。</div>
          </div>
          <button type="button" className="btn ghost sm" onClick={event => onOpenReleaseNotes(event.currentTarget)}>
            查看公告<ChevronRight aria-hidden size={14} />
          </button>
        </div>

        {skippedVersion && (
          <div className="setting-row">
            <div className="setting-copy">
              <div className="setting-name">已忽略 v{skippedVersion}</div>
              <div className="setting-desc">这一版不会再弹更新横幅。清除后，下次检查会重新提示。</div>
            </div>
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                try {
                  localStorage.removeItem('perchdock.update.skipped')
                  localStorage.removeItem('perchdock.update.snooze')
                } catch { /* 隐私模式忽略 */ }
                setSkippedVersion('')
                showNotice('已清除忽略记录，下次检查会重新提示这一版')
              }}
            >
              <Trash2 aria-hidden />清除
            </button>
          </div>
        )}
      </section>

      {versionMismatch && (
        <div className="settings-callout update-error-line">
          <AlertCircle size={14} aria-hidden />
          界面组件 v{APP_VERSION} 与后台内核 v{runtimeVersion} 不一致，安装可能不完整。请下载完整安装包覆盖安装，避免增量补丁对不上。
        </div>
      )}

      {error && (
        <div className="settings-callout update-error-line">
          <AlertCircle size={14} aria-hidden />{error}
        </div>
      )}

      {notice && (
        <div className={`settings-callout ${noticeTone === 'error' ? 'update-error-line' : 'update-notice-line'}`}>
          {noticeTone === 'error' ? <AlertCircle size={14} aria-hidden /> : <Check size={14} aria-hidden />}
          {notice}
        </div>
      )}

      {!check && checking && (
        <section className="settings-card settings-detail-card">
          <div className="update-latest"><RefreshCw className="spin" size={16} aria-hidden />正在读取公开仓库的 Release…</div>
        </section>
      )}

      {stepBack && (
        <section className="settings-card settings-detail-card">
          <div className="setting-row">
            <div className="setting-copy">
              <div className="setting-name">换回正式版 v{stepBack}？</div>
              <div className="setting-desc">
                它比当前的测试版 v{APP_VERSION} 低。换回会安装这个正式版并需要重启一次，用的是完整安装包，免安装版需要手动下载正式版覆盖。
                不换就留在当前版本，不会再自动提示，除非重新选回上面的测试版。
              </div>
            </div>
            <button type="button" className="btn primary sm" disabled={checking} onClick={() => void confirmStepBack()}>
              换回正式版
            </button>
            <button type="button" className="btn ghost sm" onClick={() => setStepBack('')}>
              留在当前版本
            </button>
          </div>
        </section>
      )}

      {check && check.available && (
        <section className="settings-card settings-detail-card update-result">
          <div className="update-result-head">
            <div>
              <div className="setting-name">
                {check.downgrade
                  ? `换回正式版 v${check.latestVersion}`
                  : `发现新版本 v${check.latestVersion}${check.latestVersion.includes('-') ? ' · 测试版' : check.currentVersion.includes('-') ? ' · 正式版' : ''}`}
              </div>
              <div className="setting-desc">
                {releaseNameLabel(check.releaseName, check.latestVersion, check.publishedAt)}
              </div>
            </div>
            <span className="chip accent">可更新</span>
          </div>

          {check.notes && (
            <div className="update-notes">
              {noteLines(check.notes).map((line, index) => line.kind === 'sub'
                ? <div className="update-notes-sub" key={index}>{line.text}</div>
                : line.kind === 'item'
                  ? <div className="update-notes-item" key={index}>{line.text}</div>
                  : <div className="update-notes-text" key={index}>{line.text}</div>)}
            </div>
          )}

          <div className="update-asset">
            <div className="update-asset-copy">
              <div className="update-asset-name">
                {deltaReady && download ? download.fileName : check.asset?.name ?? '这个版本没有可下载的安装包'}
              </div>
              <div className="update-asset-meta">
                {deltaReady && download
                  ? `${formatBytes(download.totalBytes)} · 更新包已准备好`
                  : check.asset ? formatBytes(check.asset.size) : '只有源码或没有资产'}
                {installerReady && download?.verified ? ' · 已通过 SHA256 校验' : ''}
                {installerReady && download && !download.verified ? ' · 未完成校验' : ''}
              </div>
            </div>
            <div className="update-asset-actions">
              {ready && (blocked || installError) ? (
                <>
                  {installError && !blocked && (
                    <button type="button" className="btn primary sm" disabled={busy} onClick={() => setConfirming(true)}>
                      <Check aria-hidden />重试安装
                    </button>
                  )}
                  {portableBlocked && (
                    <button type="button" className="btn primary sm" disabled={busy} onClick={() => void install(true)}>
                      <RefreshCw aria-hidden />重试增量升级
                    </button>
                  )}
                  {blocked && !portableBlocked && (
                    <button type="button" className="btn primary sm" disabled={busy} onClick={() => void start(true)}>
                      <Download aria-hidden />重新下载完整包
                    </button>
                  )}
                  {installError && !blocked && deltaReady && (
                    <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void start(true)}>
                      <Download aria-hidden />下载完整包
                    </button>
                  )}
                  <button type="button" className="btn ghost sm" onClick={() => void reveal()}>
                    <FolderOpen aria-hidden />打开文件夹
                  </button>
                </>
              ) : ready ? (
                <button type="button" className="btn primary sm" disabled={busy} onClick={() => setConfirming(true)}>
                  <Check aria-hidden />重启并升级
                </button>
              ) : paused ? (
                <button type="button" className="btn primary sm" disabled={busy} onClick={() => void start()}>
                  <Download aria-hidden />继续下载
                </button>
              ) : (
                <>
                  <button type="button" className="btn primary sm" disabled={busy || downloading || !check.asset} onClick={() => void start()}>
                    <Download aria-hidden />{downloading ? '下载中…' : download?.state === 'failed' ? '重新下载' : '开始下载'}
                  </button>
                  {download?.state === 'failed' && (
                    <>
                      <button type="button" className="btn ghost sm" onClick={openDownloadUrl}>
                        <ExternalLink aria-hidden />用浏览器下载
                      </button>
                      <button type="button" className="btn ghost sm" onClick={() => void copyDownloadUrl()}>
                        <Copy aria-hidden />复制直链
                      </button>
                    </>
                  )}
                  {downloading && (
                    <button type="button" className="btn ghost sm" onClick={() => void pause()}>暂停</button>
                  )}
                </>
              )}
            </div>
          </div>

          {blocked && <div className="update-inline-error">{blocked}</div>}
          {ready && installError && !blocked && <div className="update-inline-error">{installError}</div>}

          {downloading && (
            <div className="update-progress">
              <div className="update-progress-bar"><span style={{ transform: `translateX(${percent - 100}%)` }} /></div>
              <div className="update-progress-note">
                {download?.state === 'verifying'
                  ? '正在校验 SHA256…'
                  : download?.stage === 'connect'
                    ? `正在连接${download?.sourceHost ? ` ${download.sourceHost}${download.sourceCount && download.sourceCount > 1 ? `（第 ${download.sourceIndex}/${download.sourceCount} 个源）` : ''}` : '下载地址'}…`
                    : download?.receivedBytes
                      ? `正在下载 ${percent}% · ${formatBytes(download?.receivedBytes ?? 0)}${download?.sourceHost ? ` · 源 ${download.sourceHost}` : ''}`
                      : '正在连接下载地址…'}
              </div>
            </div>
          )}

          {download?.state === 'failed' && download.error && (
            <div className="update-inline-error">{download.error}</div>
          )}

          {installerReady && download && !download.verified && (
            <div className="settings-callout">
              完整安装包没有完成 SHA256SUMS.txt 校验：{download.checksumError || '校验文件不可用'}。不会执行应用内升级；点“重新下载完整包”换一个源重试。
            </div>
          )}

          {installing && (
            <div className="settings-callout">
              正在安装 v{download?.version}。系统弹出权限确认时请选择“是”；确认后应用会自动关闭，装完再自动打开。如果权限确认被拒绝，升级会取消，当前版本可以继续使用。
            </div>
          )}

          {confirming && !installing && !blocked && (
            <div className="update-confirm">
              <div className="update-confirm-text">
                升级会关闭当前窗口，并中断正在进行的模型下载（升级后可断点续传）。安装过程会弹一次系统权限确认。
              </div>
              <div className="update-confirm-actions">
                <button type="button" className="btn primary sm" disabled={busy} onClick={() => void install(settings.deltaUpdate)}>
                  <Check aria-hidden />确认重启
                </button>
                <button type="button" className="btn ghost sm" onClick={() => setConfirming(false)}>再等等</button>
              </div>
            </div>
          )}

          <div className="update-foot">
            <button type="button" className="btn ghost sm" onClick={() => openExternal(check.releaseUrl)}>
              <ExternalLink aria-hidden />在 GitHub 查看
            </button>
            <span className="update-foot-note">只打开公开仓库的 Release 页面</span>
          </div>
        </section>
      )}

      {check && !check.available && !check.error && (
        <section className="settings-card settings-detail-card">
          <div className="update-latest">
            <Check size={16} aria-hidden />已是最新版本 v{check.currentVersion}
            <span className="update-latest-note">
              公开仓库最新为 v{check.latestVersion || check.currentVersion} · {formatClock(check.checkedAt)} 检查
            </span>
          </div>
        </section>
      )}

      <div className="settings-callout">
        版本检查只请求公开仓库 <strong>perchdock-ui</strong> 的 Release 接口；不带令牌、不上报设备信息。安装包下载到
        %APPDATA%\PerchDock\updates，校验通过后才会执行应用内安装。自动检查与自动下载默认开启，可在此页关闭。绿色包（免安装版）不支持应用内升级。
        更新缓存的清理已放到「存储与数据」，避免更新页同时承担维护动作。
      </div>
    </>
  )
}

/* ── 关于与公告 ─────────────────────────────────────────────────────── */

function AboutSettings() {
  return (
    <section className="settings-card settings-detail-card">
      <div className="about-hero" id="settings-block-about-info">
        <div className="about-mark"><BrandMark size={60} /></div>
        <div>
          <div className="about-name">栖坞</div>
          <div className="about-sub">v{APP_VERSION} · Tauri 2 + React · 静墨设计语言</div>
        </div>
      </div>
      <div className="about-facts">
        <div className="about-fact"><span>应用框架</span><strong>Tauri 2 + React</strong></div>
        <div className="about-fact"><span>设计规范</span><strong>静墨 · 墨色中性阶 · 七级字阶</strong></div>
        <div className="about-fact"><span>窗口材质</span><strong>默认亚克力 · 云母原生色调 · 纯色不透明</strong></div>
        <div className="about-fact"><span>数据存储</span><strong>模型、会话与偏好均保存在本机</strong></div>
        <div className="about-fact"><span>前端许可</span><strong>公开库 perchdock-ui；许可见仓库 LICENSE</strong></div>
      </div>
      <p className="about-note">启动页与启动动画于 v3.5.0 加入；四步上手清单在本分类的第一张卡片里，按真实使用自动打勾。</p>
    </section>
  )
}

function releaseCount(item: ReleaseHistoryItem) {
  return item.sections.reduce((sum, section) => sum + section.items.length, 0)
}

function sectionTone(title: string) {
  if (title === '新增') return 'new'
  if (title === '变更') return 'change'
  if (title === '修复') return 'fix'
  if (title === '优化') return 'opt'
  return 'other'
}

function ReleaseSections({ sections }: { sections: ReleaseNoteSection[] }) {
  if (sections.length === 0) {
    return <p className="release-empty">这一版没有留下可读条目。</p>
  }
  return (
    <div className="release-sections">
      {sections.map((section, sectionIndex) => (
        <section className="release-section" key={`${section.title}-${sectionIndex}`}>
          <div className="release-section-head">
            <span className={`release-kind ${sectionTone(section.title)}`}>{section.title}</span>
            <span className="release-section-count">{section.items.length} 条</span>
          </div>
          <ul className="release-items">
            {section.items.map((item, itemIndex) => (
              <li key={`${item.title}-${itemIndex}`}>
                {item.title && <strong>{item.title}</strong>}
                {item.detail && <span>{item.detail}</span>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function UpdateSettings() {
  // 公告范围按当前运行的版本决定，不跟随更新通道开关：
  // 正式版只读 stable 数据；测试版读全量（正式版 + 测试版），避免 beta 条目混进正式版公告。
  const runningBeta = APP_VERSION.includes('-')
  const history = runningBeta ? releaseHistory : releaseHistoryStable
  const current = history.flatMap(group => group.items).find(item => item.version === APP_VERSION)
  const older = history
    .map(group => ({ ...group, items: group.items.filter(item => item.version !== APP_VERSION) }))
    .filter(group => group.items.length > 0)
  const historyCount = older.reduce((sum, group) => sum + group.items.length, 0)
  const currentCount = current ? releaseCount(current) : 0
  const runtimeVersion = getRuntimeVersion()
  const shownVersion = runtimeVersion || APP_VERSION
  const versionMismatch = !!runtimeVersion && runtimeVersion !== APP_VERSION

  return (
    <>
      {versionMismatch && (
        <div className="settings-callout update-error-line">
          <AlertCircle size={14} aria-hidden />
          界面组件 v{APP_VERSION} 与后台内核 v{runtimeVersion} 不一致，安装可能不完整。请下载完整安装包覆盖安装，避免增量补丁对不上。
        </div>
      )}
      <section className="settings-card release-current">
        <div className="release-current-head">
          <div className="release-current-top">
            <span className="release-latest"><Megaphone size={12} /> 当前版本</span>
            <span className="release-status">本地离线更新</span>
          </div>
          <div className="release-version">v{shownVersion}</div>
          <div className="release-hero-title">{current?.title ?? '版本公告'}</div>
          <div className="release-meta">
            {current ? `${current.date} · 当前版本` : '本版本暂无公告记录'}
          </div>
        </div>
        <div className="release-current-body">
          {current ? (
            <>
              <div className="release-body-head">
                <span className="release-body-label">本版更新</span>
                <span className="release-body-count">{currentCount} 条 · {current.sections.length} 个分类</span>
              </div>
              <ReleaseSections sections={current.sections} />
              <details className="release-overview">
                <summary className="release-overview-summary">
                  <span className="release-overview-title">当前版本功能概览</span>
                  <span className="release-overview-hint">当前版本已具备</span>
                  <ChevronDown className="release-overview-chevron" size={15} aria-hidden />
                </summary>
                <div className="release-overview-grid">
                  <div className="release-overview-block">
                    <h4>模型与下载</h4>
                    <ul>
                      <li>魔搭 / 魔搭国际 / Hugging Face / OpenCSG 四个来源独立开关</li>
                      <li>推荐与全部目录，多源结果实时去重</li>
                      <li>断点续传，源站 SHA256、体积与 GGUF 结构校验</li>
                      <li>按内存与显存评估本机运行条件</li>
                    </ul>
                  </div>
                  <div className="release-overview-block">
                    <h4>推理与对话</h4>
                    <ul>
                      <li>优先复用 Ollama，内置 llama.cpp 作为回退</li>
                      <li>支持 Edge0 本机服务，GGUF 模型加载与切换</li>
                      <li>流式输出、会话持久化与启动握手</li>
                    </ul>
                  </div>
                  <div className="release-overview-block">
                    <h4>外观与数据</h4>
                    <ul>
                      <li>启动页、上手清单与侧栏入口</li>
                      <li>静墨设计语言，浅色 / 深色 / 跟随系统</li>
                      <li>亚克力 / 云母 / 纯色材质与强调色</li>
                      <li>关闭主窗口收进系统托盘，左键恢复、右键菜单退出</li>
                      <li>访问凭据只保存在本机，不通过界面回传</li>
                    </ul>
                  </div>
                </div>
              </details>
            </>
          ) : (
            <p className="release-empty">当前版本没有可展示的公告条目。</p>
          )}
        </div>
      </section>

      <section className="settings-card release-history-card">
        <div className="release-history-head">
          <span>历史版本</span>
          <span className="release-history-count">v1.0.0 起 · {historyCount} 个版本</span>
        </div>
        {older.map(group => (
          <details className="release-group" key={group.major}>
            <summary className="release-group-summary">
              <span className="release-group-label">{group.label}</span>
              <span className="release-group-range">{group.range}</span>
              <span className="release-group-count">{group.items.length} 个版本</span>
              <ChevronDown className="release-group-chevron" size={16} aria-hidden />
            </summary>
            <div className="release-group-list">
              {group.items.map(item => (
                <details className="release-past" key={item.version}>
                  <summary className="release-past-summary">
                    <span className="release-past-version">v{item.version}</span>
                    <span className="release-past-date">{item.date}</span>
                    <span className="release-past-title">{item.title}</span>
                    <span className="release-past-count">{releaseCount(item)} 条</span>
                    <ChevronDown className="release-past-chevron" size={15} aria-hidden />
                  </summary>
                  <div className="release-past-body">
                    <ReleaseSections sections={item.sections} />
                  </div>
                </details>
              ))}
            </div>
          </details>
        ))}
      </section>

      <div className="settings-callout">
        {runningBeta
          ? '当前是测试版，同时显示正式版和测试版公告；每条测试版保留自己的记录。'
          : '当前是正式版，只显示正式版公告；测试版条目不会出现，正式版发布时的公告已经收进这一条。'}
        更新公告随安装包离线发布；是否检查新版本在左栏「更新与公告」里开关，默认启动时检查一次公开仓库的 Release。运行新版本安装包覆盖安装即可；模型、会话与偏好保存在本机数据目录。
      </div>
    </>
  )
}


/* ── 设置导航与内容 ─────────────────────────────────────────────────── */

type SearchEntry = {
  page: SettingsPageId
  title: string
  keywords: string
  targetId: string
}

const searchIndex: SearchEntry[] = [
  { page: 'appearance', title: '主题预设', keywords: '外观 主题 预设 导入 导出 JSON 备份', targetId: 'settings-block-appearance-theme' },
  { page: 'appearance', title: '主题与深浅色', keywords: '浅色 深色 跟随系统 定时 日落 时间', targetId: 'setting-theme' },
  { page: 'appearance', title: '视觉皮肤 / 液态玻璃', keywords: '皮肤 墨色 液态玻璃 毛玻璃 模糊 半透明 折射 色散 透镜 气泡 光影 圆角', targetId: 'setting-skin' },
  { page: 'appearance', title: '界面色板与自定义颜色', keywords: '色板 配色 底色 中性 暖砂 冷雾 青瓷 暮紫 种子色 浓度 HEX', targetId: 'settings-block-appearance-palette' },
  { page: 'appearance', title: '窗口材质与通透度', keywords: '云母 亚克力 模糊 纯色 透明 壁纸 深度', targetId: 'settings-block-appearance-window' },
  { page: 'appearance', title: '圆角、密度与界面字号', keywords: '圆角 直角 圆润 紧凑 标准 宽松 字号 缩放', targetId: 'settings-block-appearance-window' },
  { page: 'appearance', title: '强调色与深浅分套', keywords: '强调色 颜色 蓝色 HEX 深色 浅色 分套', targetId: 'settings-block-appearance-accent' },
  { page: 'appearance', title: '对比度 / 高对比模式', keywords: '高对比 文字 描边 选中底 无障碍 强光 视力', targetId: 'setting-contrast' },
  { page: 'appearance', title: '页面动画 / 减少动态效果', keywords: '动画 动效 减少动态 晕动 浮层 直接切换 无障碍', targetId: 'setting-motion' },
  { page: 'appearance', title: '换页效果', keywords: '一镜到底 上浮 淡入 推移 转场 镜头', targetId: 'setting-page-transition' },
  { page: 'accessibility', title: '放大点击区域', keywords: '无障碍 触控 按钮 目标 手部 44px', targetId: 'setting-large-targets' },
  { page: 'accessibility', title: '跳到主要内容', keywords: '无障碍 跳转 主要内容 skip link 键盘', targetId: 'setting-skip-link' },
  { page: 'accessibility', title: '强化键盘焦点', keywords: '无障碍 键盘 Tab 焦点环 外环 描边', targetId: 'setting-focus-boost' },
  { page: 'accessibility', title: '宽松阅读行距', keywords: '无障碍 行距 阅读 正文 公告 宽松', targetId: 'setting-relaxed-text-a11y' },
  { page: 'accessibility', title: '屏幕阅读器播报', keywords: '读屏 aria-live 播报 朗读 无障碍', targetId: 'setting-announce-changes' },
  { page: 'chat-input', title: '发送快捷键', keywords: 'Enter Ctrl 回车 换行 发送 快捷键', targetId: 'setting-send-key' },
  { page: 'chat-reading', title: '对话字号', keywords: '字号 大小 阅读 消息 输入框', targetId: 'setting-chat-font-size' },
  { page: 'chat-reading', title: '工作显示', keywords: '步骤 工具 调用 思考 详细 普通 缩略 展开 折叠 任务', targetId: 'setting-work-display' },
  { page: 'chat-reading', title: '长行自动换行', keywords: '换行 代码 日志 横向滚动 长行', targetId: 'setting-chat-wrap' },
  { page: 'chat-reading', title: '代码块配色', keywords: '代码 语法高亮 浅色 深色 跟随主题', targetId: 'setting-code-theme' },
  { page: 'chat-reading', title: '宽松阅读行距', keywords: '阅读 行距 无障碍 长文', targetId: 'setting-relaxed-text' },
  { page: 'fonts', title: '对话阅读字体与字体库', keywords: '字体 字号 MiSans 宋体 黑体 多语言 下载 预览 上传 ttf otf woff', targetId: 'font-library-title' },
  { page: 'agent', title: '默认工作区', keywords: '默认工作区 工作目录 工作区 文件夹 路径 本地项目 workspace 根目录 目录 切换 新建', targetId: 'agent-workspace-title' },
  { page: 'agent', title: '允许代理联网读取网页', keywords: '联网 网页 web_fetch browser 浏览器 搜索 子体 权限 授权', targetId: 'setting-agent-network' },
  { page: 'agent', title: '无头浏览器模式', keywords: '无头 浏览器 headless browser 网页 后台 内置浏览器 系统浏览器 操控', targetId: 'setting-browser-headless' },
  { page: 'agent', title: '地址栏搜索引擎', keywords: '搜索 搜索引擎 谷歌 google 必应 bing 百度 抖音 douyin duckduckgo 地址栏 默认', targetId: 'setting-browser-search-engine' },
  { page: 'agent', title: '浏览器代理', keywords: '代理 proxy 谷歌 google 搜索 socks5 http 127.0.0.1 7890 1080 网络', targetId: 'setting-browser-proxy' },
  { page: 'agent', title: '本机记忆与清空', keywords: '记忆 备忘 会话 工作目录 全局 memory 删除', targetId: 'agent-memory-title' },
  { page: 'backend', title: '推理后端', keywords: '后端 ollama edge0 内置 llama 自动 切换', targetId: 'setting-backend' },
  { page: 'backend', title: '硬件、显存与推理预算', keywords: '处理器 CPU 内存 显卡 GPU 显存 预算 设备', targetId: 'inference-hardware' },
  { page: 'backend', title: '显卡加速组件', keywords: 'GPU Vulkan 加速 组件 安装 卸载 驱动', targetId: 'gpu-runtime-title' },
  { page: 'backend', title: 'Edge0 连接与启动命令', keywords: 'edge0 无界方舟 服务 地址 别名 权重目录 测试连接', targetId: 'edge0-settings' },
  { page: 'recommendations', title: '量化档位选择方式', keywords: '模型 下载 权重 量化 q4 q5 q6 q8 自动 手动 固定', targetId: 'setting-weight-mode' },
  { page: 'recommendations', title: '首选量化', keywords: '固定档位 首选 Q4 Q5 Q6 Q8 FP16', targetId: 'setting-preferred-quant' },
  { page: 'recommendations', title: '推荐偏好', keywords: '均衡 质量 速度 排序 推荐', targetId: 'setting-recommend-preference' },
  { page: 'recommendations', title: '评估上下文', keywords: '上下文 长度 KV 缓存 显存 推荐 fit 4K 8K 16K 32K', targetId: 'setting-fit-context' },
  { page: 'recommendations', title: '允许 CPU 卸载', keywords: 'CPU offload 显存 分层 推荐', targetId: 'setting-cpu-offload' },
  { page: 'recommendations', title: 'KV 缓存精度', keywords: 'KV cache f16 q8 q4 量化 显存', targetId: 'setting-kv-cache' },
  { page: 'recommendations', title: 'Flash Attention', keywords: '注意力 加速 量化 KV 依赖', targetId: 'setting-flash-attention' },
  { page: 'recommendations', title: '实测校准', keywords: '性能 测速 pp tg tok/s 样本 采集 推荐', targetId: 'setting-measured-performance' },
  { page: 'recommendations', title: '最低解码速度', keywords: '慢速 阈值 tok/s 排序 提示', targetId: 'setting-min-decode' },
  { page: 'sources', title: '模型来源与 OpenCSG Token', keywords: '魔搭 modelscope huggingface opencsg 国际站 来源 凭据 Access Token', targetId: 'model-sources-title' },
  { page: 'inference-advanced', title: '上下文窗口、GPU 层数与线程', keywords: 'context GPU layers threads 高级推理 显存 CPU 重启模型 12800', targetId: 'inference-advanced-settings' },
  { page: 'downloads', title: '同时下载数', keywords: '并发 同时 队列 路 排队 热更新', targetId: 'setting-download-concurrency' },
  { page: 'downloads', title: '单任务限速', keywords: '下载 限速 速度 KB/s MB/s 0 不限速', targetId: 'setting-download-limit' },
  { page: 'downloads', title: '下载体积上限', keywords: 'GB 大小 限制 队列合计 选源 磁盘', targetId: 'setting-download-max' },
  { page: 'downloads', title: '下载完成通知', keywords: '通知 任务栏 提示 下载完成 toast', targetId: 'setting-download-notify' },
  { page: 'storage', title: '数据目录与模型下载目录', keywords: '路径 换盘 模型 数据 会话 目录 保存 打开', targetId: 'storage-directories' },
  { page: 'storage', title: '磁盘占用与剩余空间', keywords: '模型 占用 更新缓存 日志 剩余空间 磁盘', targetId: 'storage-usage' },
  { page: 'storage', title: '清理更新缓存', keywords: '更新 安装包 增量包 检查缓存 清理 空间', targetId: 'setting-cleanup-updates' },
  { page: 'storage', title: '清理运行日志', keywords: 'log 运行日志 清理 审计 保留', targetId: 'setting-cleanup-logs' },
  { page: 'storage', title: '恢复全部默认设置', keywords: '恢复 默认 重置 reset 偏好 危险', targetId: 'setting-reset-all' },
  { page: 'startup', title: '启动页动画', keywords: '启动 动画 完整 快速 Splash', targetId: 'setting-startup-splash' },
  { page: 'startup', title: '启动后打开', keywords: '启动 落点 模型库 对话 上次页面', targetId: 'setting-startup-page' },
  { page: 'startup', title: '关闭窗口时收进托盘', keywords: '关闭 退出 托盘 后台 内核', targetId: 'setting-close-tray' },
  { page: 'startup', title: '开机自启与登录最小化', keywords: '开机 自启 登录 Windows Run 注册表 托盘 最小化', targetId: 'startup-autostart-panel' },
  { page: 'diagnostics', title: '开启本地诊断日志', keywords: '日志 诊断 log 开启 关闭 对话正文 本机', targetId: 'setting-diagnostic-enabled' },
  { page: 'diagnostics', title: '按天数或总量保留', keywords: '保留 天数 总大小 MB 自动清理 阈值', targetId: 'setting-diagnostic-retention' },
  { page: 'diagnostics', title: '日志占用、预览、复制与清空', keywords: '最近 200 行 文件数 占用 目录 复制 清空', targetId: 'diagnostic-log-view' },
  { page: 'update', title: '自动检查、下载与退出安装', keywords: '更新 检查 自动下载 退出 安装 重启', targetId: 'update-auto' },
  { page: 'update', title: '优先使用增量更新', keywords: 'delta 增量 完整包 还原 失败', targetId: 'setting-delta-update' },
  { page: 'update', title: '更新通道', keywords: '正式版 测试版 beta stable 灰度 换回', targetId: 'setting-update-channel' },
  { page: 'update', title: '当前版本、立即检查与更新诊断', keywords: '版本 检查 更新失败 复制日志 上次更新 忽略', targetId: 'update-state' },
  { page: 'release-notes', title: '版本更新公告', keywords: 'Release notes 历史 本版 修复 新增 优化 离线', targetId: 'settings-release-notes-title' },
  { page: 'about-guide', title: '上手清单', keywords: '新手 引导 首次使用 四步 选模型 下载 对话 工作区 进度', targetId: 'getting-started-title' },
  { page: 'about-guide', title: '关于栖坞、版本与许可', keywords: '关于 版本 框架 设计规范 许可 开源边界 数据存储', targetId: 'about-info' },
]

const PILL_ITEM_SELECTOR = 'button[data-pill-key]'
/** 位移超过这个像素才算拖动，否则仍按点击切换。 */
const PILL_DRAG_THRESHOLD = 5

interface PillRect { x: number; y: number; w: number; h: number }
interface PillItem { key: string; el: HTMLButtonElement; rect: PillRect; cx: number; cy: number }
interface PillDragState {
  pointerId: number
  startX: number
  startY: number
  fromKey: string
  moved: boolean
  items: PillItem[]
  minX: number
  maxX: number
  minY: number
  maxY: number
  target: string
}
interface PillDragView { geometry: PillRect; target: string }

function readPillItems(container: HTMLElement): PillItem[] {
  const base = container.getBoundingClientRect()
  // 与 ModeSwitch 的 readCells 同理：页切过场首帧 .shot-page 带 scale(0.8)，直接读 rect 会把气泡几何
  // 永久量成 0.8 倍（动画只改 transform，ResizeObserver 不触发），这里按容器渲染宽 / 布局宽还原 scale。
  const scale = container.offsetWidth > 0 ? base.width / container.offsetWidth : 1
  const items: PillItem[] = []
  for (const el of Array.from(container.querySelectorAll<HTMLButtonElement>(PILL_ITEM_SELECTOR))) {
    const key = el.dataset.pillKey
    if (!key) continue
    const rect = el.getBoundingClientRect()
    const x = (rect.left - base.left) / scale + container.scrollLeft
    const y = (rect.top - base.top) / scale + container.scrollTop
    const w = rect.width / scale
    const h = rect.height / scale
    items.push({ key, el, rect: { x, y, w, h }, cx: x + w / 2, cy: y + h / 2 })
  }
  return items
}

/**
 * 设置页导航的选中气泡：既能点也能拖。
 * 按住任一项拖过 5px 后气泡跟手移动（横向、纵向或窄屏换行后的二维网格都按中心距离找最近项），
 * 松手落到最近一项才真正切换；没超过阈值仍是普通点击。气泡位置始终用 left / top 而非 transform，
 * 避免透明窗口 + WebView2 合成层里留下残影；玻璃层会在过渡期间持续重绘。
 */
function useSlidingPill<K extends string>(activeKey: K, onActivate: (key: K) => void, itemKeys: readonly K[], visible = true) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<PillDragState | null>(null)
  const suppressClick = useRef(false)
  const [geometry, setGeometry] = useState<PillRect>({ x: 0, y: 0, w: 0, h: 0 })
  const [ready, setReady] = useState(false)
  const [drag, setDrag] = useState<PillDragView | null>(null)
  const keysKey = itemKeys.join('|')

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container || !visible) return
    const measure = () => {
      const active = readPillItems(container).find(item => item.key === activeKey)
      if (active) setGeometry(active.rect)
    }
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (observer) {
      observer.observe(container)
      for (const el of Array.from(container.querySelectorAll<HTMLElement>(PILL_ITEM_SELECTOR))) observer.observe(el)
    }
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [activeKey, keysKey, visible])

  useEffect(() => {
    if (ready) return
    const id = window.requestAnimationFrame(() => setReady(true))
    return () => window.cancelAnimationFrame(id)
  }, [ready])

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    const container = containerRef.current
    if (!container) return
    const button = (event.target as Element).closest<HTMLButtonElement>(PILL_ITEM_SELECTOR)
    if (!button || !container.contains(button)) return
    const items = readPillItems(container)
    const from = items.find(item => item.el === button)
    if (!from) return
    suppressClick.current = false
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      fromKey: from.key,
      moved: false,
      items,
      minX: Math.min(...items.map(item => item.rect.x)),
      maxX: Math.max(...items.map(item => item.rect.x)),
      minY: Math.min(...items.map(item => item.rect.y)),
      maxY: Math.max(...items.map(item => item.rect.y)),
      target: from.key,
    }
  }

  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    const dx = event.clientX - current.startX
    const dy = event.clientY - current.startY
    if (!current.moved) {
      if (Math.hypot(dx, dy) < PILL_DRAG_THRESHOLD) return
      current.moved = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    const from = current.items.find(item => item.key === current.fromKey)
    if (!from) return
    const x = Math.min(Math.max(from.rect.x + dx, current.minX), current.maxX)
    const y = Math.min(Math.max(from.rect.y + dy, current.minY), current.maxY)
    const centerX = x + from.rect.w / 2
    const centerY = y + from.rect.h / 2
    let target = current.target
    let best = Number.POSITIVE_INFINITY
    for (const item of current.items) {
      const distance = (item.cx - centerX) ** 2 + (item.cy - centerY) ** 2
      if (distance < best) { best = distance; target = item.key }
    }
    current.target = target
    setDrag({ geometry: { x, y, w: from.rect.w, h: from.rect.h }, target })
  }

  function finishDrag(event: ReactPointerEvent<HTMLDivElement>, commit: boolean) {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    // 没超过阈值：按普通点击走，交给按钮的 onClick。
    if (!current.moved) return
    // 捕获后 pointerup 落在容器上，按钮通常收不到 click；这里再拦一道，避免个别浏览器补发 click。
    suppressClick.current = true
    window.setTimeout(() => { suppressClick.current = false }, 0)
    setDrag(null)
    if (!commit) return
    if (current.target !== activeKey) onActivate(current.target as K)
  }

  function consumeClick(action: () => void) {
    if (suppressClick.current) { suppressClick.current = false; return }
    action()
  }

  const shown = drag ? drag.geometry : geometry
  const pillStyle = {
    '--pill-x': `${shown.x}px`,
    '--pill-y': `${shown.y}px`,
    '--pill-w': `${shown.w}px`,
    '--pill-h': `${shown.h}px`,
  } as CSSProperties

  return {
    containerRef,
    ready,
    dragging: drag !== null,
    dropKey: drag?.target ?? null,
    pillStyle,
    consumeClick,
    handlers: {
      onPointerDown: startDrag,
      onPointerMove: moveDrag,
      onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => finishDrag(event, true),
      onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => finishDrag(event, false),
    },
  }
}

function initialPage(): SettingsPageId {
  try {
    const value = sessionStorage.getItem('perchdock.settings.page') as SettingsPageId | null
    if (value && allPages.includes(value)) return value
  } catch { /* 隐私模式忽略 */ }
  return 'appearance'
}

export function SettingsPage({ settings, onChange, hardware, guideSignals, onGuideNavigate, jumpTo, onJumpHandled, saveStatus, onRetrySave, saveSettingsNow, resetSettingsNow }: {
  settings: AppSettings
  onChange: (patch: Partial<AppSettings>) => void
  onReset?: (next: AppSettings) => void
  hardware: HardwareProfile | null
  guideSignals: GuideSignals
  onGuideNavigate: (page: PageKey) => void
  jumpTo?: { section: 'update' | 'updates'; id: number } | null
  onJumpHandled?: () => void
  saveStatus: SettingsSaveStatus
  onRetrySave: () => void
  saveSettingsNow: () => Promise<AppSettings>
  resetSettingsNow: () => Promise<AppSettings>
}) {
  const [activePage, setActivePage] = useState<SettingsPageId>(initialPage)
  const [query, setQuery] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const paneRef = useRef<HTMLElement | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const tabRefs = useRef<Partial<Record<SettingsModuleId, HTMLButtonElement | null>>>({})
  const lastPages = useRef<Partial<Record<SettingsModuleId, SettingsPageId>>>({})
  const searchOrigin = useRef<SettingsPageId>(activePage)
  const pendingFocus = useRef<string | null>(null)
  const pendingHeadingFocus = useRef(false)
  const skipHeadingFocus = useRef(false)
  const flashTimer = useRef<number | null>(null)
  const activeModule = moduleOfPage(activePage)
  const meta = pageMeta[activePage]
  const searching = query.trim().length > 0
  const tabsPill = useSlidingPill(activeModule, selectModule, moduleOrder)
  const pagesPill = useSlidingPill(activePage, openPage, moduleMeta[activeModule].pages, !searching)

  function rememberPage(page: SettingsPageId) {
    const changed = page !== activePage
    lastPages.current[moduleOfPage(page)] = page
    setActivePage(page)
    if (changed) pendingHeadingFocus.current = true
    try { sessionStorage.setItem('perchdock.settings.page', page) } catch { /* 隐私模式忽略 */ }
  }

  function selectModule(id: SettingsModuleId) {
    const remembered = lastPages.current[id]
    const next = remembered && moduleMeta[id].pages.includes(remembered) ? remembered : moduleMeta[id].pages[0]
    setQuery('')
    rememberPage(next)
  }

  function openPage(page: SettingsPageId) {
    setQuery('')
    rememberPage(page)
  }

  function focusTarget(targetId: string) {
    pendingFocus.current = targetId
    flushPendingFocus()
  }

  function flushPendingFocus() {
    const targetId = pendingFocus.current
    if (!targetId || query) return
    const target = document.getElementById(targetId)
    if (!target) return
    pendingFocus.current = null
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current)
    target.closest('details')?.setAttribute('open', '')
    if (target instanceof HTMLDetailsElement) target.open = true
    target.scrollIntoView({ block: 'center', behavior: 'auto' })
    const focusable = target.matches('button, input, select, textarea, a[href], [tabindex]')
      ? target
      : target.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]')
    if (focusable) focusable.focus({ preventScroll: true })
    else {
      target.setAttribute('tabindex', '-1')
      target.focus({ preventScroll: true })
    }
    target.classList.add('settings-search-flash')
    flashTimer.current = window.setTimeout(() => target.classList.remove('settings-search-flash'), 1600)
  }

  useLayoutEffect(() => {
    if (pendingFocus.current) {
      flushPendingFocus()
      return
    }
    if (pendingHeadingFocus.current && !query) {
      pendingHeadingFocus.current = false
      // 一级分类的键盘导航（← → Home End）焦点留在 tab 上，不被切页后的标题接管。
      if (skipHeadingFocus.current) skipHeadingFocus.current = false
      else document.getElementById('settings-page-title')?.focus({ preventScroll: true })
    }
  }, [activePage, query])

  function openSearchResult(entry: SearchEntry) {
    setQuery('')
    rememberPage(entry.page)
    focusTarget(entry.targetId)
  }

  useEffect(() => {
    if (paneRef.current) paneRef.current.scrollTop = 0
  }, [activePage, query])

  useEffect(() => {
    if (!settings.announceChanges) { setAnnouncement(''); return }
    setAnnouncement(`设置：${meta.title}`)
  }, [activePage, meta.title, settings.announceChanges])

  useEffect(() => {
    if (!jumpTo) return
    if (jumpTo.section === 'updates') {
      rememberPage('release-notes')
      focusTarget('settings-release-notes-title')
    } else {
      rememberPage('update')
      if (jumpTo.section === 'update') window.requestAnimationFrame(() => document.getElementById('settings-page-title')?.focus({ preventScroll: true }))
    }
    onJumpHandled?.()
  }, [jumpTo?.id])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === ',') {
        event.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      } else if (event.key === 'Escape' && document.activeElement === searchRef.current && query) {
        event.preventDefault()
        setQuery('')
        rememberPage(searchOrigin.current)
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [query])

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return searchIndex.filter(item => {
      const module = moduleMeta[moduleOfPage(item.page)]
      return `${item.title} ${item.keywords} ${pageMeta[item.page].title} ${module.title}`.toLowerCase().includes(q)
    })
  }, [query])

  function onTabKey(event: ReactKeyboardEvent<HTMLButtonElement>, id: SettingsModuleId) {
    const at = moduleOrder.indexOf(id)
    const last = moduleOrder.length - 1
    const next = event.key === 'ArrowRight' ? moduleOrder[at === last ? 0 : at + 1]
      : event.key === 'ArrowLeft' ? moduleOrder[at === 0 ? last : at - 1]
      : event.key === 'Home' ? moduleOrder[0]
      : event.key === 'End' ? moduleOrder[last] : null
    if (!next) return
    event.preventDefault()
    skipHeadingFocus.current = true
    selectModule(next)
    tabRefs.current[next]?.focus()
  }

  function pageBadge(page: SettingsPageId): string {
    switch (page) {
      case 'appearance': return themeLabel(settings.theme)
      case 'accessibility': {
        const count = [settings.contrast === 'high', !settings.motion, settings.focusBoost, settings.largeTargets, settings.relaxedText, settings.announceChanges, settings.skipLink].filter(Boolean).length
        return count ? `${count} 项已调整` : '默认'
      }
      case 'chat-input': return settings.chatSendKey === 'ctrl-enter' ? 'Ctrl+Enter 发送' : 'Enter 发送'
      case 'chat-reading': return settings.chatFontSize === 'large' ? '大字号' : settings.chatFontSize === 'small' ? '小字号' : '标准字号'
      case 'fonts': return fontLabel(settings.chatFont)
      case 'agent': return settings.browserHeadless ? '无头浏览器' : settings.agentNetwork ? '联网已开启' : '联网已关闭'
      case 'backend': return backendLabel(settings.backend)
      case 'recommendations': return settings.modelWeightMode === 'fixed' ? `固定 ${settings.modelPreferredQuant}` : settings.modelWeightMode === 'ask' ? '下载时选择' : '自动推荐'
      case 'downloads': return `${settings.downloadConcurrency} 路下载`
      case 'storage': return '本机数据'
      case 'startup': return settings.startupSplash === 'quick' ? '快速启动' : '完整启动页'
      case 'diagnostics': return settings.diagnosticLogEnabled ? '日志已开启' : '默认关闭'
      case 'update': return `v${getRuntimeVersion() || APP_VERSION}`
      case 'about-guide': {
        const { finished, total } = guideProgress(guideSignals)
        return `${finished} / ${total} 已完成`
      }
      default: return ''
    }
  }

  function renderPage(page: SettingsPageId) {
    switch (page) {
      case 'appearance': return (
        <>
          <div className="settings-appearance-preview"><AppearancePreview settings={settings} compact /></div>
          <AppearanceSettings settings={settings} onChange={onChange} />
        </>
      )
      case 'accessibility': return <AccessibilitySettings settings={settings} onChange={onChange} onOpenAppearance={target => { rememberPage('appearance'); focusTarget(target || 'setting-contrast') }} />
      case 'chat-input': return <ChatSettings settings={settings} onChange={onChange} />
      case 'chat-reading': return <ChatSettings settings={settings} onChange={onChange} part="reading" onOpenAccessibility={() => openPage('accessibility')} />
      case 'fonts': return <FontLibrary value={settings.chatFont} onChange={onChange} />
      case 'agent': return <AgentSettings settings={settings} onChange={onChange} />
      case 'backend': return <InferenceSettings hardware={hardware} settings={settings} onChange={onChange} />
      case 'recommendations': return (
        <>
          <ModelDownloadSettings settings={settings} onChange={onChange} />
          <details className="settings-advanced" id="recommendation-advanced">
            <summary>
              <ChevronDown size={16} className="settings-advanced-chevron" />
              显存与性能高级项
              <span className="settings-advanced-summary-hint">CPU 卸载 · KV · Flash Attention · 实测</span>
            </summary>
            <div className="settings-advanced-body">
              <ModelDownloadSettings settings={settings} onChange={onChange} part="advanced" />
            </div>
          </details>
        </>
      )
      case 'sources': return <SourcesSettings onStateChange={() => { /* 来源组件自己维护状态 */ }} />
      case 'inference-advanced': return <AdvancedInferenceSettings settings={settings} onChange={onChange} saveSettingsNow={saveSettingsNow} />
      case 'downloads': return <DownloadBehaviorSettings settings={settings} onChange={onChange} />
      case 'storage': return <StorageSettings onReset={resetSettingsNow} />
      case 'startup': return <StartupSettings settings={settings} onChange={onChange} />
      case 'diagnostics': return <DiagnosticSettings settings={settings} onChange={onChange} />
      case 'update': return <VersionUpdateSettings settings={settings} onChange={onChange} onOpenReleaseNotes={() => { rememberPage('release-notes'); focusTarget('settings-release-notes-title') }} saveSettingsNow={saveSettingsNow} />
      case 'release-notes': return (
        <>
          {/* 不套额外容器：让卡片成为 .settings-detail-body 的直接子项，沿用统一的卡间距（--sp-5）。 */}
          <h3 className="sr-only" id="settings-release-notes-title" tabIndex={-1}>版本公告</h3>
          <UpdateSettings />
        </>
      )
      case 'about-guide': return (
        <>
          <div id="getting-started-title"><GuideChecklist signals={guideSignals} onNavigate={onGuideNavigate} /></div>
          <div id="about-info"><AboutSettings /></div>
        </>
      )
    }
  }


  return (
    <div className={`page settings-page${searching ? ' is-searching' : ''}`}>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
      <header className="settings-top">
        <h1 className="settings-title">设置</h1>
        <div
          className={`settings-tabs${tabsPill.ready ? ' is-ready' : ''}${tabsPill.dragging ? ' is-dragging' : ''}`}
          role="tablist"
          aria-label="设置分类"
          data-guide="settings-index"
          ref={tabsPill.containerRef}
          {...tabsPill.handlers}
        >
          <span className="settings-tab-pill" style={tabsPill.pillStyle} aria-hidden />
          {moduleOrder.map(id => {
            const item = moduleMeta[id]
            const Icon = item.icon
            const selected = activeModule === id
            const drop = tabsPill.dropKey === id
            return (
              <button type="button" role="tab" key={id} id={`settings-tab-${id}`} data-pill-key={id} className={`settings-tab${selected ? ' is-active' : ''}${drop ? ' is-drop' : ''}`} aria-selected={selected} aria-controls={`settings-panel-${id}`} tabIndex={selected ? 0 : -1} ref={node => { tabRefs.current[id] = node }} onClick={() => tabsPill.consumeClick(() => selectModule(id))} onKeyDown={event => onTabKey(event, id)}>
                <Icon size={16} aria-hidden /><span>{item.title}</span>
              </button>
            )
          })}
        </div>
        <div className="settings-search-wrap">
          <Search size={15} aria-hidden />
          <input
            ref={searchRef}
            className="settings-search"
            value={query}
            onChange={event => {
              if (!query && event.target.value) searchOrigin.current = activePage
              setQuery(event.target.value)
            }}
            onFocus={() => { if (!query) searchOrigin.current = activePage }}
            placeholder="搜索设置项"
            aria-label="搜索设置"
          />
          {query && <button type="button" className="settings-search-clear" aria-label="清空搜索" onClick={() => setQuery('')}><X size={14} /></button>}
          <span className="settings-search-shortcut"><Keyboard size={12} />Ctrl+,</span>
        </div>
        {saveStatus.phase !== 'idle' && (
          <div className={`settings-save-status is-${saveStatus.phase}`} role={saveStatus.phase === 'error' ? 'alert' : 'status'}>
            {saveStatus.phase === 'saving' && <span className="chip settings-save-chip"><RefreshCw size={11} className="spin" /><span>保存中…</span></span>}
            {saveStatus.phase === 'saved' && <span className="chip success settings-save-chip"><Check size={11} /><span>已保存</span></span>}
            {saveStatus.phase === 'error' && <><AlertCircle size={13} /><span className="settings-save-error">{saveStatus.error || '保存失败'}</span><button type="button" className="btn ghost sm" onClick={onRetrySave}>重试</button></>}
          </div>
        )}
      </header>

      <main className="settings-flow" ref={paneRef}>
        {searching ? (
          <div className="settings-shell">
            <section className="settings-search-panel" aria-labelledby="settings-search-title">
              <header className="settings-detail-head">
                <div className="settings-detail-head-main">
                  <div className="settings-detail-title-row"><span className="settings-section-icon"><Search size={18} /></span><h2 className="settings-detail-title" id="settings-search-title" tabIndex={-1}>搜索设置</h2></div>
                  <p className="settings-detail-desc">共 {matches.length} 个匹配项；点击结果直接定位到具体设置。</p>
                </div>
              </header>
              <div className="settings-search-results">
                {matches.length > 0 ? matches.map(item => (
                  <button type="button" key={`${item.page}-${item.title}-${item.targetId}`} className="settings-search-hit" onClick={() => openSearchResult(item)}>
                    <span className="settings-search-hit-group">{moduleMeta[moduleOfPage(item.page)].title} / {pageMeta[item.page].title}</span>
                    <span className="settings-search-hit-title">{item.title}</span>
                    <ChevronRight size={15} aria-hidden />
                  </button>
                )) : <div className="settings-search-empty">没有匹配的设置项。试试“主题”“KV”“下载”或“自启”。</div>}
              </div>
            </section>
          </div>
        ) : (
          <div className="settings-shell">
            <nav
              className={`settings-page-nav${pagesPill.ready ? ' is-ready' : ''}${pagesPill.dragging ? ' is-dragging' : ''}`}
              aria-label={`${moduleMeta[activeModule].title}页面`}
              ref={pagesPill.containerRef}
              {...pagesPill.handlers}
            >
              <span className="settings-page-pill" style={pagesPill.pillStyle} aria-hidden />
              {moduleMeta[activeModule].pages.map(page => {
                const Icon = pageMeta[page].icon
                const count = page === 'about-guide' || page === 'update' ? pageBadge(page) : ''
                const drop = pagesPill.dropKey === page
                return (
                  <button type="button" key={page} data-pill-key={page} className={`settings-page-link${page === activePage ? ' is-active' : ''}${drop ? ' is-drop' : ''}`} aria-current={page === activePage ? 'page' : undefined} onClick={() => pagesPill.consumeClick(() => openPage(page))}>
                    <Icon size={15} aria-hidden /><span>{pageMeta[page].title}</span>{count && <span className="settings-page-link-count">{count}</span>}
                  </button>
                )
              })}
            </nav>
            <section className="settings-detail" id={`settings-panel-${activeModule}`} role="tabpanel" aria-labelledby={`settings-tab-${activeModule}`}>
              <header className="settings-detail-head">
                <div className="settings-detail-head-main">
                  <div className="settings-detail-title-row">
                    <span className="settings-section-icon" aria-hidden><meta.icon size={18} /></span>
                    <h2 className="settings-detail-title" id="settings-page-title" tabIndex={-1}>{meta.title}</h2>
                    {pageBadge(activePage) && <span className="settings-section-badge">{pageBadge(activePage)}</span>}
                  </div>
                  <p className="settings-detail-desc">{meta.description}</p>
                </div>
              </header>
              <div className="settings-detail-body" key={activePage}>{renderPage(activePage)}</div>
            </section>
          </div>
        )}
      </main>
    </div>
  )
}
