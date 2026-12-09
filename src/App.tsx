import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { initApi, api, takeInstallResult } from './api'
import { TitleBar } from './components/TitleBar'
import { Rail } from './components/Rail'
import { SplashScreen } from './components/SplashScreen'
import type { LaunchPhase } from './components/SplashScreen'
import { Guide } from './components/Guide'
import { UpdateBanner } from './components/UpdatePanel'
import { loadGuidePrefs, saveGuidePrefs } from './onboarding'
import { LIFT, useSurfaces } from './motion/surface'
import { motionOn, setMotionEnabled, transitionMode } from './motion/toggle'
import { PageStage, usePageSwap } from './motion/page'
import { rectOf, type MorphRect } from './motion/sweep'
import { LibraryPage } from './pages/LibraryPage'
import { ModelsPage } from './pages/ModelsPage'
import { ChatPage } from './pages/ChatPage'
import { DownloadsPage } from './pages/DownloadsPage'
import { SettingsPage } from './pages/SettingsPage'
import { pageKeys, type AgentProfileId, type AppSettings, type ChatModels, type DownloadJob, type HardwareProfile, type PageKey, type UpdateCheck } from './types'
import { tintSolids } from './theme/tint'
import { onAccent } from './theme/accent'

const defaultSettings: AppSettings = { theme: 'system', themeLightAt: '07:00', themeDarkAt: '19:00', tint: 'neutral', tintSeed: '#6f8fb3', tintStrength: 42, material: 'acrylic', materialDepth: 'standard', cornerRadius: 'standard', density: 'standard', uiFontSize: 'standard', contrast: 'standard', codeTheme: 'follow', focusBoost: false, largeTargets: false, relaxedText: false, announceChanges: false, skipLink: false, accent: '#3482ff', accentDark: '#277af7', accentSplit: false, backend: 'auto', autoCheckUpdate: true, autoDownloadUpdate: true, autoInstallOnQuit: true, updateChannel: 'stable', deltaUpdate: true, agentNetwork: false, closeToTray: true, downloadConcurrency: 1, downloadLimitKbps: 0, downloadMaxGb: 0, notifyDownloadComplete: true, inferenceContext: 0, inferenceGpuLayers: -1, inferenceThreads: 0, motion: true, pageTransition: 'oneshot', startupSplash: 'full', startupPage: 'library', chatSendKey: 'enter', chatFontSize: 'standard', chatFont: 'system', chatWrapLong: true, chatWorkDisplay: 'normal', defaultAgentMode: 'last', diagnosticLogEnabled: false, diagnosticLogMode: 'days', diagnosticLogDays: 7, diagnosticLogSizeMb: 100 }

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem('perchdock.ui')
    if (!raw) return defaultSettings
    const saved = JSON.parse(raw) as Partial<AppSettings> | null
    // 旧版本在这里存过 motion: 'oneshot' | 'ios'，统一归一成布尔
    return { ...defaultSettings, ...saved, motion: motionOn(saved?.motion), pageTransition: transitionMode(saved?.pageTransition) } as AppSettings
  } catch { return defaultSettings }
}

/** 点击原点：优先用真正被点的元素；定时器/引导没有元素时退回目标页的导航按钮。 */
function resolveOrigin(next: PageKey, origin?: HTMLElement | MorphRect | null): MorphRect | null {
  if (origin && !(origin instanceof HTMLElement)) return origin
  return rectOf(
    origin instanceof HTMLElement ? origin : document.querySelector<HTMLElement>(`[data-nav="${next}"]`),
    { relativeTo: document.querySelector<HTMLElement>('.main') },
  )
}

const pageLabels: Record<PageKey, string> = {
  library: '模型库',
  models: '我的模型',
  chat: '对话',
  downloads: '下载中心',
  settings: '设置',
}

function isPageKey(value: string | null): value is PageKey {
  return value !== null && pageKeys.includes(value as PageKey)
}

function resolveStartupPage(preference: AppSettings['startupPage']): PageKey {
  if (preference === 'chat') return 'chat'
  if (preference === 'last') {
    try {
      const last = localStorage.getItem('perchdock.lastPage')
      if (isPageKey(last)) return last
    } catch { /* 隐私模式忽略 */ }
  }
  return 'library'
}

function parseClock(value: string | undefined): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec((value ?? '').trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  return hour <= 23 && minute <= 59 ? hour * 60 + minute : null
}

/** 定时主题：浅色时段为 [浅色开始, 深色开始)，跨午夜时取补集；两个时间相同按浅色。 */
function scheduledTheme(lightAt: string, darkAt: string, now = new Date()): 'light' | 'dark' {
  const light = parseClock(lightAt)
  const dark = parseClock(darkAt)
  if (light === null || dark === null || light === dark) return 'light'
  const minutes = now.getHours() * 60 + now.getMinutes()
  const inLight = light < dark ? minutes >= light && minutes < dark : minutes >= light || minutes < dark
  return inLight ? 'light' : 'dark'
}

function effectiveTheme(theme: AppSettings['theme'], lightAt: string, darkAt: string): 'light' | 'dark' {
  if (theme === 'light' || theme === 'dark') return theme
  if (theme === 'scheduled') return scheduledTheme(lightAt, darkAt)
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function App() {
  // 左侧工作台折叠：只有展开/折叠两档，**不做拖拽调宽**（用户明确要求）。
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem('perchdock.railCollapsed') === '1' } catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('perchdock.railCollapsed', railCollapsed ? '1' : '0') } catch { /* 存不进去就算了 */ }
  }, [railCollapsed])

  // 首屏落点：?page= 调试链接优先，其次按本地的启动页设置预判；内核的设置回来后可能再落一次（走 jump，不演）。
  const [bootPage] = useState<PageKey>(() => {
    const value = new URLSearchParams(window.location.search).get('page')
    if (isPageKey(value)) return value
    return resolveStartupPage(loadSettings().startupPage)
  })
  // 主舞台：一次只挂一页；换页只给新页的内容播一次短促入场，不搬动卡片本身。
  const { page, seq, dir, instant, origin, go, jump, target } = usePageSwap(bootPage)
  const [settings, setSettings] = useState<AppSettings>(loadSettings)
  const [pageAnnouncement, setPageAnnouncement] = useState('')
  // 主题结算：system 跟系统偏好，scheduled 按本地时间；界面与原生标题栏都读这一个值。
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() =>
    effectiveTheme(settings.theme, settings.themeLightAt, settings.themeDarkAt))
  // 内核回来的设置一律归一后再进状态：旧版 sidecar 可能还回 motion: 'oneshot' 这种字符串。
  const adoptSettings = useCallback((next: AppSettings) =>
    setSettings(prev => ({ ...defaultSettings, ...prev, ...next, motion: motionOn(next.motion), pageTransition: transitionMode(next.pageTransition) })), [])
  // 当前 agent 形态放在 App：左上角切它，会话页与对话都跟着换（3.x 把它藏在会话页的输入框旁）。
  const [agent, setAgentState] = useState<AgentProfileId>(() => {
    if (settings.defaultAgentMode === 'office' || settings.defaultAgentMode === 'code') {
      return settings.defaultAgentMode
    }
    try { return localStorage.getItem('perchdock.agent') === 'office' ? 'office' : 'code' } catch { return 'code' }
  })
  const [hardware, setHardware] = useState<HardwareProfile | null>(null)
  const [jobs, setJobs] = useState<DownloadJob[]>([])
  const [backend, setBackend] = useState('本地推理')
  const [toastText, setToastText] = useState('')
  const [ready, setReady] = useState(false)
  const [bootError, setBootError] = useState('')
  const [bootAttempt, setBootAttempt] = useState(0)
  const [launchPhase, setLaunchPhase] = useState<LaunchPhase>('connect')
  const [splashDone, setSplashDone] = useState(false)
  // 上手清单：不再是一次性全屏引导，而是一张随时可收起的任务卡；四项完成状态由真实使用推导。
  const [guideOpen, setGuideOpen] = useState(false)
  // 侧栏 / 设置入口每点一次就递增：让已经收成圆钮的清单重新展开，而不是只亮一下。
  const [guideExpand, setGuideExpand] = useState(0)
  const [chatModels, setChatModels] = useState<ChatModels | null>(null)
  const [guideChatStarted, setGuideChatStarted] = useState(false)
  const [guideWorkspaceSeen, setGuideWorkspaceSeen] = useState<boolean>(() => {
    try { return localStorage.getItem('perchdock.guide.workspace') === '1' } catch { return false }
  })
  const [updateCheck, setUpdateCheck] = useState<UpdateCheck | null>(null)
  const [settingsJump, setSettingsJump] = useState<{ section: 'update' | 'updates'; id: number } | null>(null)
  const toastTimer = useRef<number | null>(null)
  const previousJobs = useRef<DownloadJob[]>([])
  const jobsSignature = useRef('')
  const startupPageApplied = useRef(false)
  const agentDefaultApplied = useRef(false)
  const agentUserSelected = useRef(false)

  useEffect(() => {
    if (!ready || startupPageApplied.current) return
    startupPageApplied.current = true
    const queryPage = new URLSearchParams(window.location.search).get('page')
    if (isPageKey(queryPage)) return
    const next = resolveStartupPage(settings.startupPage)
    if (next !== target()) jump(next)
  }, [ready, settings.startupPage, target, jump])

  // 固定形态只在启动时结算一次；设置页里改「默认 Agent」留给下一次启动。
  useEffect(() => {
    if (!ready || agentDefaultApplied.current) return
    agentDefaultApplied.current = true
    if (agentUserSelected.current) return
    if (settings.defaultAgentMode === 'office' || settings.defaultAgentMode === 'code') {
      setAgentState(settings.defaultAgentMode)
    }
  }, [ready, settings.defaultAgentMode])


  // 动效开关只有一个：开 = 换页入场 + 浮层动画，关 = 全部直接切换；不跟随系统「减少动态效果」。
  const motion = motionOn(settings.motion)
  useLayoutEffect(() => { setMotionEnabled(motion) }, [motion])

  // 只有用户主动换页才记「上次页面」；判断用引擎的目标页，不读闭包里的 page（定时器与引导会拿着旧的 goPage 调它）。
  // 第二个参数是点击原点：导航按钮把自己交出来，新页就从那颗按钮长出来。主舞台默认总是「长出来」，
  // 没有浏览器后退语义；真要缩回去时由调用方显式传 direction=-1。
  const goPage = useCallback((next: PageKey, origin?: HTMLElement | MorphRect | null, direction: 1 | -1 = 1) => {
    if (next === target()) return
    go(next, resolveOrigin(next, origin), direction)
    try { localStorage.setItem('perchdock.lastPage', next) } catch { /* 隐私模式忽略 */ }
  }, [target, go])

  const openLibrary = useCallback((origin?: HTMLElement | null) => goPage('library', origin), [goPage])
  const openModels = useCallback((origin?: HTMLElement | null) => goPage('models', origin), [goPage])

  function setAgent(next: AgentProfileId) {
    if (next === agent) return
    agentUserSelected.current = true
    setAgentState(next)
    try { localStorage.setItem('perchdock.agent', next) } catch { /* 隐私模式忽略 */ }
    toast(next === 'office' ? '已切到办公 agent：只读写工作区，不执行命令' : '已切到编程 agent：可按白名单执行命令，每次都要你点头')
  }

  const toast = useCallback((message: string) => {
    setToastText(message)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToastText(''), 3200)
  }, [])

  // 下载轮询每 2.2 秒一次：列表没变就不 setState，否则整个 App（含对话页几十条消息）每 2.2 秒重渲染一次。
  async function refreshDownloads() {
    try {
      const list = await api.downloads()
      const signature = JSON.stringify(list)
      if (signature === jobsSignature.current) return
      jobsSignature.current = signature
      setJobs(list)
      const running = list.some(job => job.state === 0)
      if (running) setBackend('本地推理')
    } catch { /* sidecar may still be booting */ }
  }

  useEffect(() => {
    let alive = true
    setReady(false)
    setBootError('')
    setLaunchPhase('connect')
    async function boot() {
      try {
        await initApi()
        if (!alive) return
        setLaunchPhase('probe')
        const [hw, list, saved] = await Promise.all([
          api.hardware(),
          api.downloads(),
          api.settings().catch(() => null),
        ])
        if (!alive) return
        if (saved) setSettings(prev => ({ ...prev, ...saved, motion: motionOn(saved.motion), pageTransition: transitionMode(saved.pageTransition) }))
        setHardware(hw)
        jobsSignature.current = JSON.stringify(list)
        setJobs(list)
        setLaunchPhase('ready')
        setReady(true)
      } catch (e) {
        if (!alive) return
        setBootError(e instanceof Error ? e.message : '本机内核没有响应')
        setLaunchPhase('error')
      }
    }
    void boot()
    return () => { alive = false }
  }, [bootAttempt])

  useEffect(() => {
    const interval = window.setInterval(() => { void refreshDownloads() }, 2200)
    return () => window.clearInterval(interval)
  }, [])

  // 有下载完成时模型清单会变：只在「完成数」变化时重读一次，不跟着 2.2 秒的进度轮询打后端。
  // 换页与重新打开清单时也补读一次：首次启动时后端可能还没探测完，不能把 0 当成最终答案。
  const completedDownloads = useMemo(() => jobs.filter(job => job.state === 1).length, [jobs])
  useEffect(() => {
    if (!ready) return
    let alive = true
    void api.chatModels()
      .then(models => { if (alive) setChatModels(models) })
      .catch(() => { /* 内核可能还在启动，下一次轮询会补上 */ })
    return () => { alive = false }
  }, [ready, completedDownloads, page, guideOpen])

  // 回访用户：会话里已经有消息，「发第一条消息」这项就不必从零算。
  useEffect(() => {
    if (!ready) return
    let alive = true
    void api.sessions(agent)
      .then(result => {
        if (!alive) return
        if (result.sessions.some(session => (session.turns?.length ?? 0) > 0)) setGuideChatStarted(true)
      })
      .catch(() => { /* 读不到就按未完成算，不影响使用 */ })
    return () => { alive = false }
  }, [ready, agent])

  // Ctrl+, 打开设置（Esc 返回由设置页自己处理）；不拦截输入框里的普通按键。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === ',') {
        event.preventDefault()
        goPage('settings')
        // 页面刚挂载时搜索框还不存在，等一拍再聚焦；已经在设置页时由设置页自己处理。
        window.setTimeout(() => document.querySelector<HTMLInputElement>('.settings-search')?.focus(), 80)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [goPage])

  // 下载从「进行中」变成「已完成」时提示一次；初始化时已有的历史不算新完成。
  useEffect(() => {
    const finished = jobs.filter(job =>
      job.state === 1 && previousJobs.current.some(previous => previous.id === job.id && (previous.state === 0 || previous.state === 4)))
    previousJobs.current = jobs
    if (finished.length === 0 || !settings.notifyDownloadComplete) return
    const name = finished[0].modelName || finished[0].fileName
    toast(finished.length === 1 ? `${name} 下载完成` : `${finished.length} 个模型下载完成`)
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow, UserAttentionType }) =>
        getCurrentWindow().requestUserAttention(UserAttentionType.Informational))
      .catch(() => { /* 浏览器预览或窗口不在前台时忽略 */ })
  }, [jobs, settings.notifyDownloadComplete])

  // 主题结算：system 跟系统偏好，scheduled 按本地时间。每 30 秒对齐一次；
  // 窗口从托盘恢复时立即补算，隐藏期间不跑计时也不影响结果。
  useEffect(() => {
    const apply = () => setResolvedTheme(
      effectiveTheme(settings.theme, settings.themeLightAt, settings.themeDarkAt))
    apply()
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => { if (settings.theme === 'system') apply() }
    media.addEventListener('change', onChange)
    const timer = window.setInterval(apply, 30_000)
    const onVisible = () => { if (!document.hidden) apply() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      media.removeEventListener('change', onChange)
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [settings.theme, settings.themeLightAt, settings.themeDarkAt])

  // 屏幕阅读器播报：设置页自己的分区播报由 SettingsPage 负责，避免进入设置时连播两条。
  useEffect(() => {
    if (!settings.announceChanges || page === 'settings') {
      setPageAnnouncement('')
      return
    }
    setPageAnnouncement(`已打开${pageLabels[page]}`)
  }, [page, settings.announceChanges])

  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = resolvedTheme
    // 深浅分套打开时，深色主题换用另一套强调色；关闭时两套都用 settings.accent。
    const accent = resolvedTheme === 'dark' && settings.accentSplit ? settings.accentDark : settings.accent
    root.style.setProperty('--accent', accent)
    // 浅色主题往深压、深色主题往白提，hover 才有方向感；soft/softer 用透明度跟随主题。
    const hover = resolvedTheme === 'light'
      ? `color-mix(in srgb, ${accent} 86%, #0b2a55)`
      : `color-mix(in srgb, ${accent} 88%, #ffffff)`
    root.style.setProperty('--accent-hover', hover)
    const highContrast = settings.contrast === 'high'
    const softAlpha = resolvedTheme === 'light' ? (highContrast ? 18 : 12) : (highContrast ? 30 : 20)
    const softerAlpha = resolvedTheme === 'light' ? (highContrast ? 10 : 6) : (highContrast ? 16 : 10)
    root.style.setProperty('--accent-soft',
      `color-mix(in srgb, ${accent} ${softAlpha}%, transparent)`)
    root.style.setProperty('--accent-softer',
      `color-mix(in srgb, ${accent} ${softerAlpha}%, transparent)`)
    root.style.setProperty('--on-accent', onAccent(accent))
    root.dataset.material = settings.material
    root.dataset.depth = settings.materialDepth
    root.dataset.radius = settings.cornerRadius
    root.dataset.density = settings.density
    root.dataset.font = settings.uiFontSize
    root.dataset.contrast = settings.contrast
    root.dataset.codeTheme = settings.codeTheme
    root.dataset.tint = settings.tint
    root.dataset.focus = settings.focusBoost ? 'strong' : 'standard'
    root.dataset.targets = settings.largeTargets ? 'large' : 'standard'
    root.dataset.text = settings.relaxedText ? 'relaxed' : 'standard'
    const solids = tintSolids(resolvedTheme, settings.tint, settings.tintSeed, settings.tintStrength)
    root.style.setProperty('--canvas-solid', solids.canvas)
    root.style.setProperty('--rail-solid', solids.rail)
    root.style.setProperty('--surface-solid', solids.surface)
  }, [
    settings.accent, settings.accentDark, settings.accentSplit, settings.contrast, settings.material, settings.materialDepth,
    settings.cornerRadius, settings.density, settings.uiFontSize,
    settings.tint, settings.tintSeed, settings.tintStrength, settings.codeTheme, resolvedTheme,
    settings.focusBoost, settings.largeTargets, settings.relaxedText,
  ])

  // 窗口材质只在材质、主题、通透度或色板真正变化时通知原生层，并且延后 260ms：
  // 色板拖动是高频操作，逐帧 invoke 会把整个窗口材质重设一遍，取色后明显卡一两秒。
  useEffect(() => {
    const tint = tintSolids(resolvedTheme, settings.tint, settings.tintSeed, settings.tintStrength).canvas
    const timer = window.setTimeout(() => {
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('set_material', {
          material: settings.material, theme: resolvedTheme, depth: settings.materialDepth, tint,
        }))
        .catch(() => { /* browser preview */ })
    }, 260)
    return () => window.clearTimeout(timer)
  }, [settings.material, settings.materialDepth, settings.tint, settings.tintSeed, settings.tintStrength, resolvedTheme])

  // 对话阅读区字体：界面保持系统字体，只有 chat-layout 用 --chat-font。
  // 目录字体和上传字体都先取成本地 Blob，再用 FontFace 注册，避免 token 进入 CSS。
  useEffect(() => {
    const root = document.documentElement
    const fallback = '"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", sans-serif'
    const misans = '"MiSans VF", "MiSans", "Segoe UI Variable Text", "Microsoft YaHei UI", sans-serif'
    let cancelled = false
    let face: FontFace | null = null
    let objectUrl: string | null = null
    const target = settings.chatFont === 'catalog:' || settings.chatFont === 'custom:'
      ? ''
      : settings.chatFont.startsWith('catalog:') ? settings.chatFont.slice('catalog:'.length)
      : settings.chatFont.startsWith('custom:') ? settings.chatFont.slice('custom:'.length)
      : ''
    root.style.setProperty('--chat-font', settings.chatFont === 'misans' ? misans : fallback)

    if (ready && target) {
      void (async () => {
        try {
          const blob = await api.fontBlob(target)
          if (cancelled) return
          objectUrl = URL.createObjectURL(blob)
          face = new FontFace('PerchDockSelectedFont', `url("${objectUrl}")`)
          await face.load()
          if (cancelled) return
          document.fonts.add(face)
          root.style.setProperty('--chat-font', `"PerchDockSelectedFont", ${misans}`)
        } catch {
          if (!cancelled) {
            root.style.setProperty('--chat-font', fallback)
            // 下载成功但字体没能注册：不能静默回退，字体库页面要能告诉用户并给重试入口。
            window.dispatchEvent(new CustomEvent('perchdock:font-failed', { detail: { id: target } }))
          }
        }
      })()
    }

    return () => {
      cancelled = true
      if (face) document.fonts.delete(face)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [ready, settings.chatFont])

  useEffect(() => {
    if (!ready) return
    const timer = window.setTimeout(() => {
      try { localStorage.setItem('perchdock.ui', JSON.stringify(settings)) } catch { /* ignore */ }
      void api.saveSettings(settings).catch(() => { /* offline is fine */ })
    }, 500)
    return () => window.clearTimeout(timer)
  }, [settings, ready])

  // 启动检查：等首屏稳定后再请求公开仓库，失败静默，不打断进入应用的流程。
  useEffect(() => {
    if (!ready || !settings.autoCheckUpdate) return
    let alive = true
    const timer = window.setTimeout(() => {
      void api.checkUpdate().then(check => {
        if (!alive || !check.available || !check.latestVersion) return
        let skipped = ''
        try { skipped = localStorage.getItem('perchdock.update.skipped') ?? '' } catch { /* 隐私模式忽略 */ }
        if (skipped === check.latestVersion && !check.forced) return
        // 主动延后提醒：到点之前不再弹同一条横幅。
        try {
          const snooze = JSON.parse(localStorage.getItem('perchdock.update.snooze') ?? '{}')
          if (!check.forced && snooze.version === check.latestVersion && Number(snooze.until) > Date.now()) return
        } catch { /* 隐私模式忽略 */ }
        setUpdateCheck(check)
      }).catch(() => { /* 离线或接口限流时不提示 */ })
    }, 1600)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [ready, settings.autoCheckUpdate])

  // 上次升级是否落地：版本对上静默清锁，对不上就提示“没装完”，避免用户以为已经升过。
  useEffect(() => {
    if (!ready) return
    let alive = true
    void takeInstallResult().then(result => {
      if (!alive || !result) return
      toast(`上次升级到 v${result.version} 没有完成，可在「设置 → 更新与公告」重试`)
    }).catch(() => { /* 浏览器预览或读锁失败时静默 */ })
    return () => { alive = false }
  }, [ready])

  // 升上去也要说一声；失败则把原因说清楚，避免用户只看到旧版本号和一条“已准备好”。
  useEffect(() => {
    if (!ready) return
    let alive = true
    void api.updateResult().then(result => {
      if (!alive || !result) return
      let seen = ''
      try { seen = localStorage.getItem('perchdock.update.toasted') ?? '' } catch { /* 隐私模式忽略 */ }
      if (seen === result.at) return
      try { localStorage.setItem('perchdock.update.toasted', result.at) } catch { /* 忽略 */ }
      if (result.ok) {
        toast(`已升级到 v${result.version}`)
        return
      }
      const reason = (result.reason ?? '').trim()
      toast(`上次升级到 v${result.version} 没有完成${reason ? `：${reason}` : ''}。可在「设置 → 更新与公告」重试`)
    }).catch(() => { /* 读不到结果就不提示 */ })
    return () => { alive = false }
  }, [ready])

  // 默认在应用运行时就把安装包下好：发现新版本 → 后台下载 → 校验完成后再提示“重启即可”。
  useEffect(() => {
    if (!ready || !updateCheck?.available) return
    if (!settings.autoCheckUpdate || !settings.autoDownloadUpdate) return
    const version = updateCheck.latestVersion ?? ''
    let failed: { version?: string; at?: number } = {}
    try { failed = JSON.parse(localStorage.getItem('perchdock.update.failed') ?? '{}') } catch { /* 隐私模式忽略 */ }
    // 同一版本失败过就退避 24 小时：避免每次开窗都重试几十兆下载；手动点下载不受影响。
    if (!updateCheck.forced && failed.version === version && typeof failed.at === 'number' && Date.now() - failed.at < 24 * 3600_000) return
    const markFailed = () => {
      try { localStorage.setItem('perchdock.update.failed', JSON.stringify({ version, at: Date.now() })) } catch { /* 忽略 */ }
    }
    let alive = true
    void api.updateDownload().then(state => {
      if (!alive) return
      if (state.state !== 'idle' && state.state !== 'failed') return
      if (state.state === 'failed') markFailed()
      return api.startUpdateDownload().then(() => { /* 进度由横幅轮询 */ })
    }).catch(() => { markFailed() })
    return () => { alive = false }
  }, [ready, updateCheck, settings.autoCheckUpdate, settings.autoDownloadUpdate])

  // 只自动出现一次：点过「不再显示」或已经看过就不再弹。侧栏入口始终可手动打开。
  useEffect(() => {
    if (!ready || !splashDone) return
    const prefs = loadGuidePrefs()
    if (prefs.seen || prefs.hidden) return
    saveGuidePrefs({ seen: true })
    const timer = window.setTimeout(() => setGuideOpen(true), 420)
    return () => window.clearTimeout(timer)
  }, [ready, splashDone])

  const finishSplash = useCallback(() => setSplashDone(true), [])
  const retryBoot = useCallback(() => setBootAttempt(value => value + 1), [])
  const openGuide = useCallback(() => {
    // 侧栏 / 设置入口要的是完整清单，不能只留一颗圆钮。
    saveGuidePrefs({ collapsed: false })
    setGuideExpand(value => value + 1)
    setGuideOpen(true)
  }, [])
  const closeGuide = useCallback(() => setGuideOpen(false), [])
  const markGuideChat = useCallback(() => setGuideChatStarted(true), [])
  const markGuideWorkspace = useCallback(() => {
    setGuideWorkspaceSeen(true)
    try { localStorage.setItem('perchdock.guide.workspace', '1') } catch { /* 隐私模式忽略 */ }
  }, [])

  const snoozeUpdate = useCallback((check: UpdateCheck, hours: number) => {
    try {
      localStorage.setItem('perchdock.update.snooze', JSON.stringify({ version: check.latestVersion, until: Date.now() + hours * 3600_000 }))
    } catch { /* 隐私模式忽略 */ }
    setUpdateCheck(null)
  }, [])

  const dismissUpdate = useCallback((check: UpdateCheck) => {
    try { localStorage.setItem('perchdock.update.skipped', check.latestVersion) } catch { /* 隐私模式忽略 */ }
    setUpdateCheck(null)
  }, [])

  const openUpdateSettings = useCallback(() => {
    setUpdateCheck(null)
    setSettingsJump({ section: 'update', id: Date.now() })
    goPage('settings')
  }, [goPage])

  const openReleaseNotes = useCallback(() => {
    setUpdateCheck(null)
    setSettingsJump({ section: 'updates', id: Date.now() })
    goPage('settings')
  }, [goPage])

  // 安装器拉不起来时的第三条路：不用现在装，退出应用时自动装（走壳层的退出即安装）。
  const enableQuitInstall = useCallback(() => {
    void api.saveSettings({ ...settings, autoInstallOnQuit: true })
      .then(next => {
        adoptSettings(next)
        toast('已开启：下次退出应用时会自动安装新版本')
      })
      .catch(() => toast('开启失败，可以在「设置 → 更新与公告」里手动打开'))
  }, [settings, adoptSettings])

  const running = useMemo(() => jobs.filter(job => job.state === 0 || job.state === 4).length, [jobs])

  const renderPage = (key: PageKey) => {
    switch (key) {
      case 'chat':
        return (
          <ChatPage
            toast={toast}
            agent={agent}
            sendKey={settings.chatSendKey}
            chatFontSize={settings.chatFontSize}
            chatWrapLong={settings.chatWrapLong}
            workDisplay={settings.chatWorkDisplay}
            announce={settings.announceChanges}
            onOpenLibrary={openLibrary}
            onOpenModels={openModels}
            onGuideChat={markGuideChat}
            onGuideWorkspace={markGuideWorkspace}
          />
        )
      case 'library':
        return <LibraryPage hardware={hardware} onHardware={() => { /* popover handled inside page */ }} jobs={jobs} toast={toast} />
      case 'models':
        return <ModelsPage toast={toast} onOpenChat={origin => goPage('chat', origin)} onOpenLibrary={openLibrary} />
      case 'downloads':
        return <DownloadsPage jobs={jobs} refresh={() => void refreshDownloads()} toast={toast} onOpenLibrary={openLibrary} />
      case 'settings':
        return <SettingsPage settings={settings} onChange={patch => setSettings(prev => ({ ...prev, ...patch }))} onReset={adoptSettings} hardware={hardware} onOpenGuide={openGuide} jumpTo={settingsJump} onJumpHandled={() => setSettingsJump(null)} />
    }
  }

  return (
    <div className="app" data-motion={motion ? 'on' : 'off'}>
      {ready && splashDone && settings.skipLink && <a className="skip-link" href="#main-content">跳到主要内容</a>}
      <div className="ambient" aria-hidden>
        <i /><i /><i />
      </div>
      <TitleBar page={page} agent={agent} onAgent={setAgent} />
      {ready && (
        <div className={`workspace ${railCollapsed ? 'rail-collapsed' : ''}`}>
          <Rail page={page} onNavigate={goPage} runningDownloads={running} backend={backend} onGuide={openGuide}
            collapsed={railCollapsed} onToggle={() => setRailCollapsed(v => !v)} />
          <main className="main shot-stage" id="main-content" tabIndex={-1}>
            <PageStage page={page} seq={seq} dir={dir} instant={instant} origin={origin} mode={settings.pageTransition}>
              {renderPage(page)}
            </PageStage>
          </main>
        </div>
      )}
      {!splashDone && (
        <SplashScreen
          phase={launchPhase}
          error={bootError}
          quick={settings.startupSplash === 'quick'}
          onRetry={retryBoot}
          onDone={finishSplash}
        />
      )}
      <UpdateBannerHost
        check={ready && splashDone ? updateCheck : null}
        announce={settings.announceChanges}
        onDismiss={dismissUpdate}
        onOpenSettings={openUpdateSettings}
        onOpenReleaseNotes={openReleaseNotes}
        onMessage={toast}
        onSnooze={snoozeUpdate}
        onEnableQuitInstall={enableQuitInstall}
        autoInstallOnQuit={settings.autoInstallOnQuit}
      />
      {ready && splashDone && guideOpen && (
        <Guide
          signals={{
            models: chatModels?.models.length ?? 0,
            loaded: chatModels?.loaded.length ?? 0,
            backend: chatModels?.backend ?? '',
            completedDownloads,
            downloading: running,
            chatStarted: guideChatStarted,
            workspaceSeen: guideWorkspaceSeen,
          }}
          onNavigate={goPage}
          onClose={closeGuide}
          expandToken={guideExpand}
        />
      )}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{pageAnnouncement}</div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{settings.announceChanges ? toastText : ''}</div>
      <Toast text={toastText} />
    </div>
  )
}

/** 顶部提示：入场退场都走同一条曲线；退场期间保留最后一次的文案，不清空。 */
function Toast({ text }: { text: string }) {
  const [setRef, present, leaving] = useSurfaces(text !== '', { from: LIFT })
  const last = useRef('')
  if (text) last.current = text
  if (!present) return null
  return <div className="toast" ref={setRef(0)} inert={leaving}>{last.current}</div>
}

/** 更新横幅：check 变 null 后先播退场再卸载，退场期间沿用最后一次的 check。 */
function UpdateBannerHost({ check, onDismiss, onSnooze, ...rest }: {
  check: UpdateCheck | null
  onDismiss: (check: UpdateCheck) => void
  onSnooze: (check: UpdateCheck, hours: number) => void
} & Omit<ComponentProps<typeof UpdateBanner>, 'check' | 'ref' | 'inert' | 'onDismiss' | 'onSnooze'>) {
  const [setRef, present, leaving] = useSurfaces(check !== null, { from: 'translateY(-8px)' })
  const last = useRef<UpdateCheck | null>(null)
  if (check) last.current = check
  if (!present || !last.current) return null
  const current = last.current
  return (
    <UpdateBanner
      {...rest}
      ref={setRef(0)}
      inert={leaving}
      check={current}
      onDismiss={() => onDismiss(current)}
      onSnooze={(hours) => onSnooze(current, hours)}
      forced={current.forced === true}
    />
  )
}
