import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { initApi, api, takeInstallResult } from './api'
import { initBrowserHost, reconfigureBrowserHost } from './browserHost'
import { TitleBar } from './components/TitleBar'
import { CapsuleNav } from './components/CapsuleNav'
import { SplashScreen } from './components/SplashScreen'
import type { LaunchPhase } from './components/SplashScreen'
import { UpdateBanner } from './components/UpdatePanel'
import { LIFT, useSurfaces } from './motion/surface'
import { motionOn, setMotionEnabled, transitionMode } from './motion/toggle'
import { PageStage, usePageSwap } from './motion/page'
import { rectOf, type MorphRect } from './motion/sweep'
import { cachedNavOrigin, refreshOriginCache, scheduleOriginCacheRefresh } from './motion/originCache'
import { LibraryPage } from './pages/LibraryPage'
import { ModelsPage } from './pages/ModelsPage'
import { ChatPage } from './pages/ChatPage'
import { StatsPage } from './pages/StatsPage'
import { DownloadsPage } from './pages/DownloadsPage'
import { SettingsPage } from './pages/SettingsPage'
import { pageKeys, type AgentProfileId, type AppSettings, type ChatModels, type DownloadJob, type HardwareProfile, type PageKey, type SettingsSaveStatus, type UpdateCheck } from './types'
import { tintSolids } from './theme/tint'
import { onAccent, accentInk } from './theme/accent'
import { TipLayer } from './components/TipLayer'

const defaultSettings: AppSettings = { theme: 'system', themeLightAt: '07:00', themeDarkAt: '19:00', tint: 'ink', tintSeed: '#8a7fb0', tintStrength: 40, material: 'acrylic', materialDepth: 50, cornerRadius: 'standard', density: 'standard', uiFontSize: 'standard', contrast: 'standard', codeTheme: 'follow', focusBoost: false, largeTargets: false, relaxedText: false, announceChanges: false, skipLink: false, accent: '#2e6bff', accentDark: '#4d86ff', accentSplit: false, backend: 'auto', autoCheckUpdate: true, autoDownloadUpdate: true, autoInstallOnQuit: true, updateChannel: 'stable', deltaUpdate: true, agentNetwork: false, browserHeadless: false, browserSearchEngine: 'google', browserProxy: '', closeToTray: true, downloadConcurrency: 1, downloadLimitKbps: 0, downloadMaxGb: 0, notifyDownloadComplete: true, inferenceContext: 0, inferenceGpuLayers: -1, inferenceThreads: 0, motion: true, pageTransition: 'oneshot', modelWeightMode: 'auto', modelPreference: 'balanced', modelPreferredQuant: 'Q4_K_M', modelFitContext: 8192, modelAllowCpuOffload: true, modelKvCacheType: 'f16', modelFlashAttention: true, modelUseMeasuredPerformance: true, modelMinDecodeTokensPerSecond: 0, modelCatalogGrouping: 'merged', startupSplash: 'full', startupPage: 'library', chatSendKey: 'enter', chatFontSize: 'standard', chatFont: 'system', chatWrapLong: true, chatWorkDisplay: 'normal', defaultAgentMode: 'last', diagnosticLogEnabled: false, diagnosticLogMode: 'days', diagnosticLogDays: 7, diagnosticLogSizeMb: 100 }

// 自动检查：启动后先查一次，之后每 6 小时一次；窗口重新获得焦点时最多每 30 分钟补查一次。
// 定时检查走 force=true 绕开 24 小时落盘缓存，但仍带 ETag，仓库没变时 GitHub 回 304 不耗配额。
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const AUTO_CHECK_FOCUS_MS = 30 * 60 * 1000

function normalizeDepth(value: unknown): number {
  if (typeof value === 'string') {
    const legacy: Record<string, number> = { clear: 20, standard: 50, thick: 80 }
    const mapped = legacy[value.trim().toLowerCase()]
    if (mapped !== undefined) return mapped
  }
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numeric) ? Math.max(0, Math.min(100, Math.round(numeric))) : 50
}

/**
 * 旧色板名迁到新语言：老用户设置里存的是 neutral / sand / mist / celadon / plum，
 * 新语言换成 ink / paper / jade / dusk / ember。不迁的话旧值会被判成非法、整份回落到出厂默认，
 * 用户会发现自己调过的外观一夜回到解放前。
 */
const legacyTint: Record<string, AppSettings['tint']> = {
  neutral: 'ink', sand: 'paper', mist: 'jade', celadon: 'jade', plum: 'dusk',
}

function migrateAppearance(saved: Partial<AppSettings> | null): Partial<AppSettings> {
  if (!saved) return {}
  const next = { ...saved }
  if (typeof saved.tint === 'string' && legacyTint[saved.tint]) next.tint = legacyTint[saved.tint]
  return next
}

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem('perchdock.ui')
    if (!raw) return defaultSettings
    const saved = migrateAppearance(JSON.parse(raw) as Partial<AppSettings> | null)
    // 旧版本在这里存过 motion: 'oneshot' | 'ios'，统一归一成布尔
    return {
      ...defaultSettings,
      ...saved,
      materialDepth: normalizeDepth(saved?.materialDepth),
      motion: motionOn(saved?.motion),
      pageTransition: transitionMode(saved?.pageTransition),
    } as AppSettings
  } catch { return defaultSettings }
}

const SETTINGS_SAVE_DEBOUNCE_MS = 450

function cacheSettings(next: AppSettings): void {
  try { localStorage.setItem('perchdock.ui', JSON.stringify(next)) } catch { /* 隐私模式忽略 */ }
}

/** 服务端回包先兼容旧字段；preserveCurrent 仅用于普通 PUT，reset 不继承重置前的整份旧值。 */
function normalizeServerSettings(next: AppSettings, preserveCurrent?: AppSettings): AppSettings {
  return {
    ...defaultSettings,
    ...preserveCurrent,
    ...migrateAppearance(next),
    materialDepth: normalizeDepth(next.materialDepth),
    motion: motionOn(next.motion),
    pageTransition: transitionMode(next.pageTransition),
  } as AppSettings
}

function settingsError(error: unknown, fallback: string): Error {
  const detail = error instanceof Error ? error.message.trim() : ''
  return new Error(detail ? `${fallback}：${detail}` : fallback)
}

interface SettingsSaveWaiter {
  resolve: (settings: AppSettings) => void
  reject: (error: Error) => void
}

/** 点击原点：优先用真正被点的元素；定时器/引导没有元素时退回目标页的导航按钮。 */
function resolveOrigin(next: PageKey, origin?: HTMLElement | MorphRect | null): MorphRect | null {
  if (origin && !(origin instanceof HTMLElement)) return origin
  const el = origin instanceof HTMLElement ? origin : document.querySelector<HTMLElement>(`[data-nav="${next}"]`)
  // 导航按钮的矩形在布局完成后已缓存；点击事件里直接用快照，不再触发同步强制布局。
  const navKey = el?.dataset.nav
  if (navKey && el?.classList.contains('nav-item')) {
    const cached = cachedNavOrigin(navKey)
    if (cached) return cached
  }
  return rectOf(el, { relativeTo: document.querySelector<HTMLElement>('.main') })
}

const pageLabels: Record<PageKey, string> = {
  library: '模型库',
  models: '我的模型',
  chat: '对话',
  stats: '统计',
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
  const [saveStatus, setSaveStatus] = useState<SettingsSaveStatus>({ phase: 'idle' })
  const settingsRef = useRef(settings)
  const settingsRevision = useRef(0)
  const savedRevision = useRef(0)
  const saveTimer = useRef<number | null>(null)
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve())
  const saveTasks = useRef(new Map<number, Promise<AppSettings>>())
  const lastFailedOperation = useRef<'put' | 'reset'>('put')

  const applySettingsSnapshot = useCallback((next: AppSettings) => {
    const normalized = normalizeServerSettings(next)
    settingsRef.current = normalized
    setSettings(normalized)
    cacheSettings(normalized)
    return normalized
  }, [])

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    // 重置失败后如果用户已经改了值，重试应保存最新偏好，而不是再次重置。
    lastFailedOperation.current = 'put'
    const next = { ...settingsRef.current, ...patch }
    settingsRevision.current += 1
    settingsRef.current = next
    setSettings(next)
    cacheSettings(next)
  }, [])

  const enqueueSettingsSave = useCallback((force = false): Promise<AppSettings> => {
    const revision = settingsRevision.current
    if (!force && savedRevision.current >= revision) return Promise.resolve(settingsRef.current)
    const existing = saveTasks.current.get(revision)
    if (existing) return existing

    const snapshot = settingsRef.current
    const task = saveQueue.current.catch(() => undefined).then(async () => {
      if (revision === settingsRevision.current) setSaveStatus({ phase: 'saving' })
      try {
        const saved = await api.saveSettings(snapshot)
        // 缺字段的旧内核响应不能把新前端字段抹掉；服务端返回的已支持字段仍以归一化结果为准。
        const normalized = normalizeServerSettings(saved, settingsRef.current)
        savedRevision.current = Math.max(savedRevision.current, revision)
        if (revision === settingsRevision.current) {
          settingsRef.current = normalized
          setSettings(normalized)
          cacheSettings(normalized)
          setSaveStatus({ phase: 'saved' })
        }
        return normalized
      } catch (error) {
        const failure = settingsError(error, '设置保存失败')
        if (revision === settingsRevision.current) {
          lastFailedOperation.current = 'put'
          setSaveStatus({ phase: 'error', error: failure.message })
        }
        throw failure
      } finally {
        saveTasks.current.delete(revision)
      }
    })
    saveTasks.current.set(revision, task)
    saveQueue.current = task.catch(() => undefined)
    return task
  }, [])

  const flushSettings = useCallback(async () => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    // 等待期间用户可能又改了值：关键动作必须等调用时的最新修订也完成，
    // 不能让较早的那次 PUT 成功后就提前重启模型或切换更新通道。
    for (let attempt = 0; attempt < 8; attempt++) {
      const revision = settingsRevision.current
      if (savedRevision.current >= revision) return settingsRef.current
      await enqueueSettingsSave()
      if (savedRevision.current >= settingsRevision.current) return settingsRef.current
      // 本轮请求之后又有修订：循环为最新快照排队，直到关键动作前的值全部落盘。
    }
    throw new Error('设置仍在保存，请稍后重试')
  }, [enqueueSettingsSave])

  const resetSettingsNow = useCallback(async () => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    const revision = settingsRevision.current + 1
    settingsRevision.current = revision
    setSaveStatus({ phase: 'saving' })
    const task = saveQueue.current.catch(() => undefined).then(async () => {
      try {
        const saved = await api.resetSettings()
        const normalized = normalizeServerSettings(saved)
        savedRevision.current = revision
        if (revision === settingsRevision.current) applySettingsSnapshot(normalized)
        setSaveStatus({ phase: 'saved' })
        return normalized
      } catch (error) {
        const failure = settingsError(error, '恢复默认设置失败')
        lastFailedOperation.current = 'reset'
        if (revision === settingsRevision.current) setSaveStatus({ phase: 'error', error: failure.message })
        throw failure
      }
    })
    saveQueue.current = task.catch(() => undefined)
    return task
  }, [applySettingsSnapshot])

  const retrySettingsSave = useCallback(() => {
    const operation = lastFailedOperation.current
    const task = operation === 'reset' ? resetSettingsNow() : enqueueSettingsSave(true)
    void task.catch(() => { /* 错误已经显示在设置页 */ })
  }, [enqueueSettingsSave, resetSettingsNow])

  // 主题结算：system 跟系统偏好，scheduled 按本地时间；界面与原生标题栏都读这一个值。
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() =>
    effectiveTheme(settings.theme, settings.themeLightAt, settings.themeDarkAt))
  const [systemTransparency, setSystemTransparency] = useState(true)
  // 5.1.0 起只有统一 Agent：办公与编程合并，不再有形态切换，所有会话回到同一张列表。
  const agent: AgentProfileId = 'agent'
  const [hardware, setHardware] = useState<HardwareProfile | null>(null)
  const [jobs, setJobs] = useState<DownloadJob[]>([])
  const [backend, setBackend] = useState('本地推理')
  const [toastText, setToastText] = useState('')
  const [chatWorking, setChatWorking] = useState(false)
  const [ready, setReady] = useState(false)
  const [bootError, setBootError] = useState('')
  const [bootAttempt, setBootAttempt] = useState(0)
  const [launchPhase, setLaunchPhase] = useState<LaunchPhase>('connect')
  const [splashDone, setSplashDone] = useState(false)
  // 导航展开态：只有收起 / 展开两档，记住用户上次的选择。
  const [navExpanded, setNavExpanded] = useState<boolean>(() => {
    try { return localStorage.getItem('perchdock.navExpanded') === '1' } catch { return false }
  })
  const toggleNav = useCallback(() => {
    setNavExpanded(value => {
      const next = !value
      try { localStorage.setItem('perchdock.navExpanded', next ? '1' : '0') } catch { /* 隐私模式忽略 */ }
      return next
    })
  }, [])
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
  const chatModelsSignature = useRef('')
  const startupPageApplied = useRef(false)

  /** 自动检查的展示口径：只在真有可安装更新时亮横幅；忽略/延后的版本不反复弹。 */
  const acceptUpdateCheck = useCallback((check: UpdateCheck) => {
    if (check.error) return
    if (!check.available || !check.latestVersion) {
      setUpdateCheck(null)
      return
    }
    let skipped = ''
    try { skipped = localStorage.getItem('perchdock.update.skipped') ?? '' } catch { /* 隐私模式忽略 */ }
    if (skipped === check.latestVersion && !check.forced) {
      setUpdateCheck(null)
      return
    }
    // 主动延后提醒：到点之前不再弹同一条横幅。
    try {
      const snooze = JSON.parse(localStorage.getItem('perchdock.update.snooze') ?? '{}')
      if (!check.forced && snooze.version === check.latestVersion && Number(snooze.until) > Date.now()) {
        setUpdateCheck(null)
        return
      }
    } catch { /* 隐私模式忽略 */ }
    setUpdateCheck(check)
  }, [])

  useEffect(() => {
    if (!ready || startupPageApplied.current) return
    startupPageApplied.current = true
    const queryPage = new URLSearchParams(window.location.search).get('page')
    if (isPageKey(queryPage)) return
    const next = resolveStartupPage(settings.startupPage)
    if (next !== target()) jump(next)
  }, [ready, settings.startupPage, target, jump])

  // 动效开关只有一个：开 = 换页入场 + 浮层动画，关 = 全部直接切换；不跟随系统「减少动态效果」。
  const motion = motionOn(settings.motion)
  useLayoutEffect(() => { setMotionEnabled(motion) }, [motion])

  const toast = useCallback((message: string) => {
    setToastText(message)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToastText(''), 3200)
  }, [])

  // 只有用户主动换页才记「上次页面」；判断用引擎的目标页，不读闭包里的 page（定时器与引导会拿着旧的 goPage 调它）。
  // 第二个参数是点击原点：导航按钮把自己交出来，新页就从那颗按钮长出来。主舞台默认总是「长出来」，
  // 没有浏览器后退语义；真要缩回去时由调用方显式传 direction=-1。
  // AI 正在工作（对话页发送中）时禁止换页：切页会卸载 ChatPage 并取消当前执行，先提示用户等结束或手动停止。
  const goPage = useCallback((next: PageKey, origin?: HTMLElement | MorphRect | null, direction: 1 | -1 = 1) => {
    if (next === target()) return
    if (chatWorking) {
      toast('AI 正在工作中，完成或先停止后再切换页面')
      return
    }
    go(next, resolveOrigin(next, origin), direction)
    try { localStorage.setItem('perchdock.lastPage', next) } catch { /* 隐私模式忽略 */ }
  }, [target, go, chatWorking, toast])

  const openLibrary = useCallback((origin?: HTMLElement | null) => goPage('library', origin), [goPage])
  const openModels = useCallback((origin?: HTMLElement | null) => goPage('models', origin), [goPage])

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
        if (saved) {
          const normalized = normalizeServerSettings(saved, settingsRef.current)
          settingsRef.current = normalized
          setSettings(normalized)
          cacheSettings(normalized)
        }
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
  // 换页原点几何缓存：应用就绪、窗口缩放、导航宽度过渡和字体就绪后刷新，点击时不再现读布局。
  useEffect(() => {
    if (!ready) return
    refreshOriginCache()
    const onResize = () => scheduleOriginCacheRefresh()
    window.addEventListener('resize', onResize)
    const stage = document.querySelector<HTMLElement>('.main.shot-stage')
    const aside = document.querySelector<HTMLElement>('.capsule')
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null
    if (observer) {
      if (stage) observer.observe(stage)
      if (aside) observer.observe(aside)
    }
    void document.fonts?.ready.then(() => scheduleOriginCacheRefresh()).catch(() => { /* 字体读不到不影响 */ })
    return () => {
      window.removeEventListener('resize', onResize)
      observer?.disconnect()
    }
  }, [ready])

  const completedDownloads = useMemo(() => jobs.filter(job => job.state === 1).length, [jobs])
  useEffect(() => {
    if (!ready) return
    let alive = true
    void api.chatModels()
      .then(models => {
        if (!alive) return
        // 换页会补读一次清单；内容没变就别换引用——否则 App 整体重渲染，刚挂上的页面
        // 会在这 300ms 过场里再整页算一遍，正好把过场帧卡掉。
        const signature = JSON.stringify(models)
        if (signature === chatModelsSignature.current) return
        chatModelsSignature.current = signature
        setChatModels(models)
      })
      .catch(() => { /* 内核可能还在启动，下一次轮询会补上 */ })
    return () => { alive = false }
  }, [ready, completedDownloads, page])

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

  // 内置浏览器宿主：默认模式先在后台把隐藏的 WebView2 子视图建好，模型工具随时可以接上；
// 无头模式只用后台 Edge / Chrome，不为了一个用不到的窗口多拉一份 WebView2。
  useEffect(() => {
    if (!ready || settings.browserHeadless) return
    void initBrowserHost()
  }, [ready, settings.browserHeadless])

  // 浏览器代理改动：等设置落盘后重建内嵌 WebView2 宿主（新代理参数在创建时生效），再关掉旧会话，
  // 面板里的浏览器会自动按新代理重新连接；无头 / 系统窗口模式也会在下次启动时用上新代理。
  const browserProxyApplied = useRef(settings.browserProxy)
  useEffect(() => {
    if (!ready || browserProxyApplied.current === settings.browserProxy) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          await flushSettings()
          if (cancelled) return
          if (!settings.browserHeadless) await reconfigureBrowserHost()
          await api.browserClose().catch(() => undefined)
          if (!cancelled) browserProxyApplied.current = settings.browserProxy
        } catch { /* 设置没保存成功就保留旧代理，下次改动再试 */ }
      })()
    }, 650)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [ready, settings.browserHeadless, settings.browserProxy, flushSettings])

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

  // Windows「透明效果」关闭时，DWM 会把原生材质压成纯色；设置页据此提示，材质回调随开关重跑。
  const refreshSystemTransparency = useCallback(() => {
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<boolean>('get_system_transparency'))
      .then(enabled => setSystemTransparency(enabled !== false))
      .catch(() => { /* 浏览器预览：按系统透明效果开启处理 */ })
  }, [])
  useEffect(() => {
    refreshSystemTransparency()
    const onFocus = () => refreshSystemTransparency()
    const onVisible = () => { if (!document.hidden) refreshSystemTransparency() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refreshSystemTransparency])

  // 屏幕阅读器播报：设置页自己的分区播报由 SettingsPage 负责，避免进入设置时连播两条。
  useEffect(() => {
    if (!settings.announceChanges || page === 'settings') {
      setPageAnnouncement('')
      return
    }
    setPageAnnouncement(`已打开${pageLabels[page]}`)
  }, [page, settings.announceChanges])

  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = resolvedTheme
    const solids = tintSolids(resolvedTheme, settings.tint, settings.tintSeed, settings.tintStrength)
    // 深浅分套打开时，深色主题换用另一套强调色；关闭时两套都用 settings.accent。
    const accent = resolvedTheme === 'dark' && settings.accentSplit ? settings.accentDark : settings.accent
    root.style.setProperty('--accent', accent)
    // 强调色当文字 / 图标用时要单独压一档：强调色本身落在中明度带，对卡片底到不了 4.5:1。
    root.style.setProperty('--accent-text', accentInk(accent, resolvedTheme))
    // 浅色主题往深压、深色主题往白提，hover 才有方向感；soft/softer 用透明度跟随主题。
    // 浅色这一侧压的是中性黑：旧实现固定混入 #0b2a55，琥珀、松绿这类暖/绿色强调色的
    // hover 会往蓝里偏，压完像换了个颜色。
    const hover = resolvedTheme === 'light'
      ? `color-mix(in srgb, ${accent} 86%, #000000)`
      : `color-mix(in srgb, ${accent} 88%, #ffffff)`
    root.style.setProperty('--accent-hover', hover)
    const highContrast = settings.contrast === 'high'
    const softAlpha = resolvedTheme === 'light' ? (highContrast ? 18 : 12) : (highContrast ? 30 : 20)
    const softerAlpha = resolvedTheme === 'light' ? (highContrast ? 10 : 6) : (highContrast ? 16 : 10)
    // 选中底是实底，不是半透明：画布打到 54% 之后，12% 的强调色压在薄画布上等于没有底，
    // 强调色文字与图标直接掉到 1.1:1。实底既保可读，也让「选中」在任何材质下都看得见。
    root.style.setProperty('--accent-soft',
      `color-mix(in srgb, ${accent} ${softAlpha}%, ${solids.surface})`)
    root.style.setProperty('--accent-softer',
      `color-mix(in srgb, ${accent} ${softerAlpha}%, transparent)`)
    root.style.setProperty('--on-accent', onAccent(accent))
    root.dataset.material = settings.material
    // 通透度是无级 0–100：50 为默认，向 0 收紧遮罩、向 100 压实底色。
    // 摆幅按「这一层扛着多少文字」分配：画布压着整页标题与说明（±4%），胶囊导航只有图标（±10%），
    // 卡片装着正文与元信息（±3%）、抬起层（±2%）。卡片摆幅从 ±12% 收到 ±3%：
    // 96% 的卡片再薄 12% 就剩 84%，元信息在薄画布上会掉到 3.7:1。
    // 纯色材质的底本来就不透明，偏移必须归零：theme.css 的合成表达式会把它加进 alpha，
    // 不归零等于让「纯色」跟着通透度滑块变透。
    const depth = settings.material === 'solid' ? 50 : Math.max(0, Math.min(100, settings.materialDepth))
    root.dataset.materialDepth = String(depth)
    const depthShift = (depth - 50) / 50
    root.style.setProperty('--depth-canvas', `${depthShift * 4}%`)
    root.style.setProperty('--depth-rail', `${depthShift * 10}%`)
    root.style.setProperty('--depth-surface', `${depthShift * 3}%`)
    root.style.setProperty('--depth-raised', `${depthShift * 2}%`)
    root.style.setProperty('--depth-soft', `${depthShift * 0.06}`)
    root.dataset.radius = settings.cornerRadius
    root.dataset.density = settings.density
    root.dataset.font = settings.uiFontSize
    root.dataset.contrast = settings.contrast
    root.dataset.codeTheme = settings.codeTheme
    root.dataset.focus = settings.focusBoost ? 'strong' : 'standard'
    root.dataset.targets = settings.largeTargets ? 'large' : 'standard'
    root.dataset.text = settings.relaxedText ? 'relaxed' : 'standard'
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
  }, [settings.material, settings.materialDepth, settings.tint, settings.tintSeed, settings.tintStrength, resolvedTheme, systemTransparency])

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
    if (savedRevision.current >= settingsRevision.current) return
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      void enqueueSettingsSave().catch(() => { /* 错误显示在设置页，并保留最新值供重试 */ })
    }, SETTINGS_SAVE_DEBOUNCE_MS)
    return () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    }
  }, [settings, ready, enqueueSettingsSave])

  // 自动检查：启动后先查一次，之后每 6 小时一次；窗口重新获得焦点时补查，但 30 分钟内不重复。
  // 定时那一路用 force=true 绕开 24 小时落盘缓存；服务端仍带 ETag，仓库没变时回 304，不额外耗匿名配额。
  useEffect(() => {
    if (!ready || !settings.autoCheckUpdate) return
    let alive = true
    let last = 0
    let periodic = 0

    const run = async (force: boolean, minGap = 0) => {
      if (!alive || document.visibilityState === 'hidden') return
      const now = Date.now()
      if (minGap > 0 && now - last < minGap) return
      last = now
      try {
        const check = await api.checkUpdate(force)
        if (alive) acceptUpdateCheck(check)
      } catch { /* 离线或接口限流时不打断使用 */ }
    }

    const first = window.setTimeout(() => { void run(false) }, 1600)
    const schedule = () => {
      periodic = window.setTimeout(() => {
        void run(true).finally(() => { if (alive) schedule() })
      }, AUTO_CHECK_INTERVAL_MS)
    }
    schedule()

    const onFocus = () => {
      // 焦点补查最多每 30 分钟一次；force 绕开 24 小时落盘缓存，但 ETag 没变时仍是 304。
      if (document.visibilityState !== 'hidden') void run(true, AUTO_CHECK_FOCUS_MS)
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      alive = false
      window.clearTimeout(first)
      window.clearTimeout(periodic)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [ready, settings.autoCheckUpdate, settings.updateChannel, acceptUpdateCheck])

  // 切通道后旧横幅属于另一条通道，必须先撤掉；设置页会立刻按新通道重查。
  useEffect(() => {
    setUpdateCheck(null)
  }, [settings.updateChannel])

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
  }, [ready, updateCheck, settings.autoCheckUpdate, settings.autoDownloadUpdate, settings.updateChannel])

  const finishSplash = useCallback(() => setSplashDone(true), [])
  const retryBoot = useCallback(() => setBootAttempt(value => value + 1), [])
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

  const openReleaseNotes = useCallback(() => {
    setUpdateCheck(null)
    setSettingsJump({ section: 'updates', id: Date.now() })
    goPage('settings')
  }, [goPage])

  // 安装器拉不起来时的第三条路：不用现在装，退出应用时自动装（走壳层的退出即安装）。
  const enableQuitInstall = useCallback(() => {
    updateSettings({ autoInstallOnQuit: true })
    void flushSettings()
      .then(() => toast('已开启：下次退出应用时会自动安装新版本'))
      .catch(() => toast('开启失败，可以在「设置 → 更新」里手动打开'))
  }, [updateSettings, flushSettings])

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
            onBusyChange={setChatWorking}
          />
        )
      case 'library':
        return <LibraryPage hardware={hardware} settings={settings} onChange={updateSettings} onHardware={() => { /* popover handled inside page */ }} jobs={jobs} toast={toast} />
      case 'models':
        return <ModelsPage toast={toast} onOpenChat={origin => goPage('chat', origin)} onOpenLibrary={openLibrary} />
      case 'stats':
        return <StatsPage />
      case 'downloads':
        return <DownloadsPage jobs={jobs} refresh={() => void refreshDownloads()} toast={toast} onOpenLibrary={openLibrary} />
      case 'settings':
        return (
          <SettingsPage
            settings={settings}
            onChange={updateSettings}
            systemTransparency={systemTransparency}
            hardware={hardware}
            saveStatus={saveStatus}
            onRetrySave={retrySettingsSave}
            saveSettingsNow={flushSettings}
            resetSettingsNow={resetSettingsNow}
            guideSignals={{
              models: chatModels?.models.length ?? 0,
              loaded: chatModels?.loaded.length ?? 0,
              backend: chatModels?.backend ?? '',
              completedDownloads,
              downloading: running,
              chatStarted: guideChatStarted,
              workspaceSeen: guideWorkspaceSeen,
            }}
            onGuideNavigate={goPage}
            jumpTo={settingsJump}
            onJumpHandled={() => setSettingsJump(null)}
          />
        )
    }
  }

  return (
    <div className="app" data-motion={motion ? 'on' : 'off'}>
      {ready && splashDone && settings.skipLink && <a className="skip-link" href="#main-content">跳到主要内容</a>}
      <div className="ambient" aria-hidden>
        <i /><i /><i />
      </div>
      <TitleBar page={page} />
      {ready && (
        <div className="workspace" data-nav={navExpanded ? 'open' : 'closed'}>
          <CapsuleNav page={page} onNavigate={goPage} runningDownloads={running} backend={backend} expanded={navExpanded} locked={chatWorking} onToggle={toggleNav} />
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
        onOpenReleaseNotes={openReleaseNotes}
        onMessage={toast}
        onSnooze={snoozeUpdate}
        onEnableQuitInstall={enableQuitInstall}
        autoInstallOnQuit={settings.autoInstallOnQuit}
      />
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{pageAnnouncement}</div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{settings.announceChanges ? toastText : ''}</div>
      <Toast text={toastText} />
      <TipLayer />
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
