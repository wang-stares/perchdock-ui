import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Archive, ArchiveRestore, ArrowUp, Bot, Boxes, ChevronDown, ChevronRight, CircleStop, Download, FolderTree, ImagePlus, Lock, Loader2, MessageSquarePlus, MoreHorizontal, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Pencil, Pin, Play, Power, Search, Sparkles, Target, Trash2, Upload, Wrench, X } from 'lucide-react'
import { surface, surfaceReset, useSurfaces } from '../motion/surface'
import { agentApi, api, streamAgent, streamChat } from '../api'
import { WorkspacePanel } from '../components/WorkspacePanel'
import { MarkdownBody } from '../components/MarkdownBody'
import { ThinkingRow, WorkTimeline } from '../components/WorkTimeline'
import type { AgentProfileId, AgentConfirm, GoalSnapshot, AgentEvent, AgentMemoryInfo, AgentWindowInfo, AgentTodoItem, AgentToolItem, ChatModels, ChatResult, ChatImagePayload, StoredSession, StoredTurn, WorkDisplayMode } from '../types'

interface UiMessage { role: 'user' | 'assistant'; content: string; thinking?: string; meta?: string; turnIndex?: number; images?: string[]; aborted?: boolean }

/** 输入框里待发送的一张图：base64 给接口，data URL 给预览。 */
interface AttachedImage { id: string; name: string; mime: string; base64: string; url: string }

const starters = [
  '帮我把工作目录里的文件整理成一份清单',
  '看看工作目录里有什么，再写一份 README',
  '读一下 notes.md，把待办事项补全',
]

const MAX_IMAGES = 4
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

function subStatusLabel(status: string) {
  return status === 'running' ? '进行中'
    : status === 'completed' ? '完成'
      : status === 'partial' ? '部分完成'
        : status === 'budget_exhausted' ? '轮次用完'
          : status === 'timeout' ? '时间用完'
            : status === 'cancelled' ? '被停止'
              : status === 'rejected' ? '被拒绝'
                : status === 'failed' ? '出错' : status
}

/** done 帧 stop 值到中文文案的映射；未命中兜底原样展示。键同时覆盖连字符写法与服务端枚举名小写写法。 */
const STOP_LABELS: Record<string, string> = {
  cancelled: '被停止',
  'round-limit': '轮次用完',
  roundlimit: '轮次用完',
  'repeated-failure': '连续失败',
  repeatedfailure: '连续失败',
  looping: '在打转',
  'goal-blocked': '目标被挡住',
  goalblocked: '目标被挡住',
  'plan-approved': '等你批准计划',
  planapproved: '等你批准计划',
}

function stopLabel(stop: string) {
  return STOP_LABELS[stop] ?? stop
}

function toUi(turns: StoredTurn[]): UiMessage[] {
  const out: UiMessage[] = []
  turns.forEach((turn, index) => {
    if (turn.role !== 1 && turn.role !== 2) return
    out.push({
      role: turn.role === 1 ? 'user' : 'assistant',
      content: turn.content,
      thinking: turn.thinking,
      aborted: turn.role === 2 && turn.aborted === true,
      // 撤销锚点要的是原始 Turns 下标，不是过滤后的消息序号。
      turnIndex: index,
    })
  })
  return out
}
function timeLabel(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

/** 会话列表的固定次序：置顶在前，同档按最近更新倒序。服务端已经排过，前端再排一次是为了本地改完马上生效。 */
function sortSessions(list: StoredSession[]) {
  return [...list].sort((left, right) => {
    const pinned = Number(Boolean(right.pinned)) - Number(Boolean(left.pinned))
    if (pinned !== 0) return pinned
    return (Date.parse(right.updatedAt) || 0) - (Date.parse(left.updatedAt) || 0)
  })
}

/** 导出文件名只去掉 Windows 不认的字符，不把中文标题改写成拼音。 */
function sessionFileStem(title: string) {
  const cleaned = title.replace(/[\\/:*?"<>|\r\n]/g, '_').trim().slice(0, 40)
  return cleaned || '未命名会话'
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  // WebView2 在点击后才开始读 blob；立刻 revoke 会让下载得到空文件。
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const todoMark: Record<AgentTodoItem['status'], string> = { pending: '○', in_progress: '◐', completed: '●' }

const memoryRowStyle: CSSProperties = { display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 'calc(12.5px * var(--ui-font-scale, 1))' }
const memoryScopeStyle: CSSProperties = { flex: 'none', fontSize: 'calc(11px * var(--ui-font-scale, 1))', color: 'var(--text-3)', paddingTop: 1 }

function memoryTime(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

// 对话页是全应用最重的一页：下载轮询、toast、更新检查都会引起 App 重渲染。
// 这里用 memo 把它隔开——只要 agent 与四项偏好没变，父级重渲染不再带着整页消息一起重算。
export const ChatPage = memo(function ChatPage({ toast, agent, sendKey, chatFontSize, chatWrapLong, announce, workDisplay = 'normal', onOpenLibrary, onOpenModels, onGuideChat, onGuideWorkspace }: {
  toast: (message: string) => void
  // 当前 agent 形态由标题栏左上角决定（4.0.0 阶段 0）；本页只消费它，不再自带开关。
  agent: AgentProfileId
  sendKey: 'enter' | 'ctrl-enter'
  chatFontSize: 'small' | 'standard' | 'large'
  chatWrapLong: boolean
  announce: boolean
  /** 工作显示档位：详细 / 普通 / 缩略；不传按普通处理。 */
  workDisplay?: WorkDisplayMode
  onOpenLibrary: (origin?: HTMLElement) => void
  onOpenModels: (origin?: HTMLElement) => void
  /** 上手清单：发出第一条消息 / 打开过工作区时各通知一次，由 App 记进度。 */
  onGuideChat?: () => void
  onGuideWorkspace?: () => void
}) {
  const [sessions, setSessions] = useState<StoredSession[]>([])
  const [activeId, setActiveId] = useState<string>('')
  const [sessionQuery, setSessionQuery] = useState('')
  const [editingSessionId, setEditingSessionId] = useState('')
  const [editingTitle, setEditingTitle] = useState('')
  // Escape 先置位，紧随其后的 blur 不再把已经取消的标题提交上去。
  const renameCancelRef = useRef(false)
  // Enter 已经提交后，输入框卸载触发的 blur 不能再发第二次。
  const renameBusyRef = useRef(false)
  const importInputRef = useRef<HTMLInputElement | null>(null)
  const [messages, setMessages] = useState<UiMessage[]>([])
  const [models, setModels] = useState<ChatModels | null>(null)
  // 新会话在「同时驻了好几种」时才需要用户点一份；会话一旦绑上就不再听这个选择。
  const [chosenModel, setChosenModel] = useState('')
  const [loaded, setLoaded] = useState<string[]>([])
  const [runModel, setRunModel] = useState('')   // 本次执行真正用的那一份（run 帧给的）
  // 会话列折叠：与左栏一样只有展开/折叠两档，**没有拖拽调宽的边框**。
  const [sessionsCollapsed, setSessionsCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem('perchdock.sessionsCollapsed') === '1' } catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('perchdock.sessionsCollapsed', sessionsCollapsed ? '1' : '0') } catch { /* 忽略 */ }
  }, [sessionsCollapsed])
  // 折叠/展开期间临时打开栅格列过渡；平时关掉，避免拖右栏宽度时被过渡拖慢。
  // 用 DOM 类而不是 state：class 切换不触发整页重渲染，长会话列表不会在动画首尾各重算一次。
  const layoutRef = useRef<HTMLDivElement | null>(null)
  const sessionsMoveTimer = useRef<number | null>(null)
  const toggleSessions = (next: boolean) => {
    if (next === sessionsCollapsed) return
    const layout = layoutRef.current
    layout?.classList.add('sessions-moving')
    setSessionsCollapsed(next)
    if (sessionsMoveTimer.current) window.clearTimeout(sessionsMoveTimer.current)
    sessionsMoveTimer.current = window.setTimeout(() => {
      layout?.classList.remove('sessions-moving')
      sessionsMoveTimer.current = null
    }, 220)
  }
  useEffect(() => () => {
    if (sessionsMoveTimer.current) window.clearTimeout(sessionsMoveTimer.current)
  }, [])
  // 每行的操作收进一个浮层菜单；同时只开一个，点外面 / Esc / 滚动都会收起。
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [sessionMenu, setSessionMenu] = useState<{ id: string; left: number; top: number; above: boolean } | null>(null)
  const sessionMenuRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!sessionMenu) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('[data-session-menu-trigger]')) return
      if (target instanceof Node && sessionMenuRef.current?.contains(target)) return
      setSessionMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSessionMenu(null)
    }
    const onScroll = () => setSessionMenu(null)
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onScroll)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onScroll)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [sessionMenu])

  // 切形态、收起会话列、切会话时，行菜单都不该留在屏幕上。
  useEffect(() => { setSessionMenu(null) }, [agent, sessionsCollapsed, activeId])
  const [input, setInput] = useState('')
  const [images, setImages] = useState<AttachedImage[]>([])
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const [sending, setSending] = useState(false)
  // 正在撤销的锚点下标；null = 没有撤销在进行。
  const [undoing, setUndoing] = useState<number | null>(null)
  const [streamText, setStreamText] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<ChatResult | null>(null)
  // 后端这次实际留给历史的 token 预算：以前界面写死 8192，后端窗口小的时候显示的数会比真正能用的大。
  const [contextBudget, setContextBudget] = useState(8192)
  const [loading, setLoading] = useState(true)
  const [agentMode, setAgentMode] = useState(false)
  // 形态就是左上角选中的那个 agent；这里留一个同名局部量，是为了不改下面几十处引用。
  const profile = agent
  const [planOnly, setPlanOnly] = useState<boolean>(() => {
    try { return localStorage.getItem('tianshu.agentPlanOnly') === '1' } catch { return false }
  })
  const [timeline, setTimeline] = useState<AgentToolItem[]>([])
  // 本轮思考文本：工作显示里作为第一条步骤，run 帧与发送时清空。
  const [runThinking, setRunThinking] = useState('')
  // 这一轮的过程块插在第几条消息之前：用户消息的下一条，也就是本轮回答的位置。
  const [processAt, setProcessAt] = useState(-1)
  const [todo, setTodo] = useState<AgentTodoItem[]>([])
  const [confirm, setConfirm] = useState<AgentConfirm | null>(null)
  const [runId, setRunId] = useState('')
  const [stopNote, setStopNote] = useState('')
  // 刚刚被用户批准的那份计划（文件路径）。不为空时输入框上多一个「按计划执行」：
  // 交计划与动手是两步，第二步得由用户发起，否则计划态与执行态的边界又没了。
  const [approvedPlan, setApprovedPlan] = useState('')
  const [memory, setMemory] = useState<AgentMemoryInfo | null>(null)
  // 长时程目标（4.0.0 阶段 3）：状态、预算与验收清单都在内核算，界面只呈现与发起动作。
  // 子任务卡：started 时进列表，ended 时更新状态与耗时（子体的中间过程不进时间线，避免刷屏）
  const [subtasks, setSubtasks] = useState<{ taskId: string; label: string; status: string; detail: string; ms: number; ok: boolean; phase: string }[]>([])
  // 右栏两个视图：概览 / 工作区。选择记在本地，用户在哪里看过文件就停在哪里。
  const [rightView, setRightView] = useState<'overview' | 'workspace'>(() => {
    try { return localStorage.getItem('perchdock.rightView') === 'workspace' ? 'workspace' : 'overview' } catch { return 'overview' }
  })
  // 右栏可拖宽、可折成图标条：把「面板挤掉编辑区」这种抱怨挡在前面（各家被骂最多的就是不能调宽）
  const [inspectorWidth, setInspectorWidth] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem('perchdock.inspectorWidth') ?? 0)
      return raw >= 300 && raw <= 760 ? raw : 340
    } catch { return 340 }
  })
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() => {
    try { return localStorage.getItem('perchdock.inspectorOpen') !== '0' } catch { return true }
  })
  // 窄窗（最小 980）放不下右栏时改成抽屉：覆盖在对话区上方，不挤栅格，也不再把入口禁用。
  // drawerOpen 本身不持久化——窗口回到宽屏时它会自动并回右栏。
  const [drawerOpen, setDrawerOpen] = useState(false)
  const draggingRef = useRef(false)

  function persistInspector(width: number, open: boolean) {
    try {
      localStorage.setItem('perchdock.inspectorWidth', String(Math.round(width)))
      localStorage.setItem('perchdock.inspectorOpen', open ? '1' : '0')
    } catch { /* 隐私模式忽略 */ }
  }
  const [goal, setGoal] = useState<GoalSnapshot | null>(null)
  const [goalSuspended, setGoalSuspended] = useState(false)   // 这一轮是计划态，目标没被加载
  const [goalDraft, setGoalDraft] = useState('')
  const [goalAcceptance, setGoalAcceptance] = useState('')
  const [goalTurns, setGoalTurns] = useState(10)
  const [goalMinutes, setGoalMinutes] = useState(25)
  const [goalOpen, setGoalOpen] = useState(false)
  const [evidence, setEvidence] = useState<string[]>([])
  const [goalError, setGoalError] = useState('')
  // 这次执行的窗口安排：开跑时先给「要了多少」，结束时补上后端实际给了多少。
  const [windowInfo, setWindowInfo] = useState<AgentWindowInfo | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  // 用户已经按过停止：防止停止按钮连点、以及停止后 done 又补一条完整回答。
  const stopRequestedRef = useRef(false)
  // 停止时已经把半句留在界面里；done 再来时不能再追加一遍。
  const stoppedWithTextRef = useRef(false)
  const messageListRef = useRef<HTMLDivElement | null>(null)
  // 只有用户没往上翻时才贴底；往上读历史时不再被拽回来。
  const stickToBottom = useRef(true)
  // 流式文本先写 ref，再按 32ms 合并进 state：一个 token 一次 setState 会让整页每帧重渲染。
  const streamBuf = useRef('')
  const streamTimer = useRef<number | null>(null)
  const scrollFrame = useRef<number | null>(null)
  // 本轮从点发送开始计时：过程块顶部的「用时」算上模型思考，不只算工具本身。
  const runStartRef = useRef(0)

  // 拖拽选择守卫：按住左键在消息区选文字期间，暂停「流式写 DOM」与「自动滚底」。
  // WebView2/Chromium 在拖拽选择期间变更 DOM + 程序化写 scrollTop 有触发输入卡死的已知回归
  // （crbug 559347435 / 559795247；节点在拖拽中被移除的旧例 crbug 41327805），ADM 桌面端踩过同一类问题。
  // 守卫期间只攒缓冲，抬键 / 失焦 / 10 秒兜底后补一次，终态不丢。
  // 边界：工具卡与终稿消息照常落（React 按 key 原地更新，不整块重建消息区），
  // 这里只挡最危险的三类写——流式正文、思考增量、scrollTop。
  const selectingRef = useRef(false)
  const selectTimer = useRef<number | null>(null)
  const pendingThinking = useRef('')
  const pendingScroll = useRef(false)

  function beginSelectGuard() {
    if (selectingRef.current) return
    selectingRef.current = true
    if (selectTimer.current !== null) window.clearTimeout(selectTimer.current)
    // mouseup 丢了也有兜底：10 秒后自动收守卫，不会把流式输出永久卡住。
    selectTimer.current = window.setTimeout(endSelectGuard, 10000)
  }

  function endSelectGuard() {
    if (!selectingRef.current) return
    selectingRef.current = false
    if (selectTimer.current !== null) { window.clearTimeout(selectTimer.current); selectTimer.current = null }
    // 延后到下一宏任务：mouseup 之后浏览器紧接着派发 click，立刻重绘会把点击目标换掉。
    window.setTimeout(() => {
      if (streamBuf.current) setStreamText(streamBuf.current)
      if (pendingThinking.current) {
        const extra = pendingThinking.current
        pendingThinking.current = ''
        setRunThinking(prev => prev + extra)
      }
      if (pendingScroll.current) {
        pendingScroll.current = false
        const el = messageListRef.current
        if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
      }
    }, 0)
  }

  /** 30 次/秒把增量刷进界面；同一帧里来多个 token 只算一次渲染。 */
  function pushStreamText(next: string) {
    streamBuf.current = next
    // 选区期间只攒缓冲，不写 DOM；抬键时 endSelectGuard 一次补齐。
    if (selectingRef.current) return
    if (streamTimer.current !== null) return
    streamTimer.current = window.setTimeout(() => {
      streamTimer.current = null
      // 定时器到点时可能已经进入选区：这次不写，留给收守卫时补。
      if (selectingRef.current) return
      setStreamText(streamBuf.current)
    }, 32)
  }

  /** 结束、切换会话、撤销都走这里：定时器与缓冲一起清，避免下一轮把上一轮的半句补回来。 */
  function clearStreamText() {
    if (streamTimer.current !== null) { window.clearTimeout(streamTimer.current); streamTimer.current = null }
    streamBuf.current = ''
    setStreamText('')
  }

  const active = sessions.find(s => s.id === activeId) || null
  // 搜索在本地过滤：会话已经整份在内存里，再起一个后端索引只会多一层不一致。
  // 标题与正文都搜，预览只显示最后一条，但搜到的是整段会话。归档单独成组，默认收起来。
  const { visibleSessions, archivedSessions } = useMemo(() => {
    const query = sessionQuery.trim().toLocaleLowerCase('zh-CN')
    const matched = query
      ? sessions.filter(session =>
        session.title.toLocaleLowerCase('zh-CN').includes(query) ||
        session.turns.some(turn => turn.content.toLocaleLowerCase('zh-CN').includes(query)))
      : sessions
    const ordered = sortSessions(matched)
    return {
      visibleSessions: ordered.filter(session => !session.archived),
      archivedSessions: ordered.filter(session => session.archived),
    }
  }, [sessions, sessionQuery])
  // 三态分开：把"还没问到"渲染成"没有模型"，sidecar 慢一点用户就会看到"你去下载"，
  // 而机器上其实装着模型——这是真浏览器里抓到的（第 16 轮）。
  const modelsLoading = models === null
  const hasInstalled = Boolean(models && models.models.length > 0)
  const hasModels = hasInstalled
  // 会话绑的那一份优先；没绑过时，只驻了一份就直接用它，驻了好几份才让用户选。
  const boundModel = active?.model ?? ''
  // 空态文案的优先级：加载中 > 装着但没驻留 > 有得用 > 真没有。
  // "装着但没驻留"必须排在"有得用"前面——4.0 起会话只能用启动的那一份，
  // 此时说"描述任务即可由本机模型完成"是骗人的（真浏览器里就是这么显示的，第 16 轮抓到）。
  const nothingResident = hasInstalled && loaded.length === 0 && boundModel.length === 0
  const emptyHeadline = modelsLoading
    ? '正在确认本机有哪些模型'
    : nothingResident
      ? '先启动一份模型'
      : hasModels
        ? (agentMode ? '描述任务，由本机模型分步完成' : '描述任务，由本机模型完成')
        : '尚未配置可用模型'
  const emptyCopy = modelsLoading
    ? '正在读后端与本机模型清单，稍等；这一步不会改动任何东西。'
    : nothingResident
      ? '本机装着模型但一份都还没驻留。会话只能用"启动的那一份"：去「我的模型」启动它，再回来发消息；要换别的模型，先关掉当前这份再新建会话。'
      : hasModels
        ? (agentMode
          ? (profile === 'office'
            ? '办公形态只读写工作目录里的文件，不执行任何命令，适合整理文档、表格与批量改名。写文件与改文件每次都问你。'
            : '编程形态会读写工作目录里的文件、按白名单执行命令。读操作直接放行；写文件、改文件与执行命令每次都问你。编译与测试可以放后台跑，期间继续做别的。')
          : '对话仅通过本机 Ollama、Edge0 或内置 llama.cpp 运行，内容不会离开设备。')
        : '暂无可用模型。请先下载 GGUF 模型，或启动本机 Ollama；模型就绪后即可开始对话。'
  const effectiveModel = boundModel || chosenModel || (loaded.length === 1 ? loaded[0] : '')
  const needChoice = boundModel.length === 0 && chosenModel.length === 0 && loaded.length > 1
  // 筹码过去只有一句兜底：`boundModel || (loaded.length === 1 ? loaded[0] : '未启动模型·去启动')`。
  // 于是"还没问到清单""一份都没驻留""驻了两份该选哪份"三种情况都显示同一句"未启动模型·去启动"，
  // 而驻了多份时那句直接是错的；开跑一瞬间 loaded 还没刷回来，也会闪一下这句话（真浏览器里看到）。
  const chipLabel = boundModel || (loaded.length === 1 ? loaded[0]
    : loaded.length > 1 ? loaded[0] + ' 等 ' + loaded.length + ' 份在跑'
    : runModel || (models === null ? '正在确认已启动的模型…' : '未启动模型·去启动'))
  // 能不能发不看「装了」，看「绑了或在跑」：装了但没启动的模型发不出去，这是 4.0 的规矩。
  const canSend = (input.trim().length > 0 || images.length > 0) && !sending && (boundModel.length > 0 || loaded.length > 0)

  useEffect(() => {
    let alive = true
    async function boot() {
      try {
        const [list, chatModels] = await Promise.all([api.sessions(agent), api.chatModels()])
        if (!alive) return
        setSessions(list.sessions)
        setModels(chatModels)
        setLoaded(chatModels.loaded ?? [])
        if (chatModels.busy) toast(`内核正在${chatModels.busy}，完成后刷新就会看到运行态`)
        const openSessions = list.sessions.filter(session => !session.archived)
        const pick = list.lastSessionId && openSessions.some(s => s.id === list.lastSessionId)
          ? list.lastSessionId
          : openSessions[0]?.id
        if (pick) {
          setActiveId(pick)
          const found = openSessions.find(s => s.id === pick)
          setMessages(found ? toUi(found.turns) : [])
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : '对话内核未启动')
      } finally { if (alive) setLoading(false) }
    }
    void boot()
    return () => { alive = false }
  }, [])

  // 流式跟底：不再对每个 token 调一次 smooth scroll——那会不停重启动画，长回答时持续掉帧。
  // 直接按帧贴住 scrollTop；用户往上翻看历史时 stickToBottom 变 false，不会被拽回来。
  useEffect(() => {
    if (!stickToBottom.current) return
    // 选区期间不写 scrollTop（会与浏览器原生的「选择自动滚动」互抢），收守卫时补一帧。
    if (selectingRef.current) { pendingScroll.current = true; return }
    // 一帧最多写一次 scrollTop：文本按 30 次/秒刷新，滚动也只跟一帧一次，
    // 不再像旧实现那样每个 token 重启一段 smooth scroll。
    if (scrollFrame.current !== null) return
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null
      const el = messageListRef.current
      if (!el || !stickToBottom.current) return
      el.scrollTop = el.scrollHeight
    })
  }, [messages, streamText, timeline])

  // 记忆卡片：打开任务模式时读一次，每次执行结束再读一次，让用户看到代理到底记了什么。
  useEffect(() => { if (agentMode) void loadMemory() }, [agentMode])

  // 换 agent = 换一个执行者：会话列表整个换作用域，不能把上一个 agent 的会话留在眼前。
  // 正在跑的这一次不硬掐——发送按钮在 sending 时本就禁用，跑完这一轮再切视野。
  useEffect(() => {
    if (loading) return
    void refreshSessions('')
    setApprovedPlan('')
  }, [agent])

  async function loadMemory() {
    try { setMemory(await agentApi.memory()) } catch { /* 读不到不影响任务执行 */ }
  }

  async function forgetNote(scope: 'workspace' | 'global', text: string) {
    try { await agentApi.forgetNote(scope, text); await loadMemory() } catch (e) { toast(e instanceof Error ? e.message : '没有删掉') }
  }

  async function forgetSessionMemory(key: string) {
    try { await agentApi.forgetSession(key); await loadMemory() } catch (e) { toast(e instanceof Error ? e.message : '没有删掉') }
  }

  function startDrag(event: React.PointerEvent<HTMLDivElement>) {
    draggingRef.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function onDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) return
    // 右栏宽度按指针到窗口右边的距离算，最小 300 最大 760：再窄就看不清 diff，再宽会挤掉对话
    const next = Math.min(760, Math.max(300, window.innerWidth - event.clientX))
    setInspectorWidth(next)
  }

  function endDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) return
    draggingRef.current = false
    event.currentTarget.releasePointerCapture(event.pointerId)
    persistInspector(inspectorWidth, inspectorOpen)
  }

  function changeRightView(next: 'overview' | 'workspace') {
    setRightView(next)
    if (next === 'workspace') onGuideWorkspace?.()
    try { localStorage.setItem('perchdock.rightView', next) } catch { /* 隐私模式忽略 */ }
  }

  async function loadGoal(sessionId: string) {
    if (!sessionId) { setGoal(null); return }
    try { setGoal((await agentApi.goal(sessionId)).goal) } catch { /* 读不到就当没有目标，不打断对话 */ }
  }

  async function applyGoal(action: 'declare' | 'pause' | 'resume' | 'complete' | 'clear', extra: Record<string, unknown> = {}) {
    if (!activeId) { setGoalError('先建一个会话，再声明目标。'); return }
    setGoalError('')
    try {
      const result = await agentApi.setGoal({
        sessionId: activeId,
        action,
        profile: agent,
        ...(action === 'declare' ? {
          objective: goalDraft.trim(),
          acceptance: goalAcceptance.split('\n').map(line => line.trim()).filter(Boolean),
          turnBudget: goalTurns,
          wallClockMinutes: goalMinutes,
        } : {}),
        ...extra,
      })
      setGoal(result.goal)
      if (!result.ok) { setGoalError(result.error); return }
      if (action === 'declare') { setGoalOpen(false); setGoalDraft(''); setGoalAcceptance('') }
      if (action === 'complete' || action === 'clear') setEvidence([])
      toast(action === 'declare' ? '目标已设定，我会按它推进并记下预算'
        : action === 'pause' ? '目标已暂停：接下来不会再改动工作区'
          : action === 'resume' ? '已恢复推进（这一次授权由你点下）'
            : action === 'complete' ? '目标已标记完成' : '目标已清除')
    } catch (e) {
      setGoalError(e instanceof Error ? e.message : '目标操作失败')
    }
  }

  async function refreshSessions(prefer = activeId) {
    try {
      const list = await api.sessions(agent)
      setSessions(list.sessions)
      const openSessions = list.sessions.filter(session => !session.archived)
      const pick = prefer && openSessions.some(s => s.id === prefer) ? prefer : (openSessions[0]?.id ?? '')
      setActiveId(pick)
      void loadGoal(pick)
      const found = openSessions.find(s => s.id === pick)
      stickToBottom.current = true
      setMessages(found ? toUi(found.turns) : [])
      // 会话的第一条发出去之后才绑上模型，所以发完还要刷一次运行态；不刷状态条会停在「未启动」。
      try { setLoaded((await api.chatModels()).loaded ?? []) } catch { /* 刷不到就维持上一次读数，不拦发送 */ }
    } catch { /* list refresh is non-fatal */ }
  }

  async function createSession() {
    try {
      const session = await api.createSession('新会话', agent)
      setSessions(prev => [session, ...prev])
      setActiveId(session.id)
      setApprovedPlan('')
      void loadGoal(session.id)
      stickToBottom.current = true
      setMessages([])
      setResult(null)
      setError('')
      setTimeline([])
      setProcessAt(-1)
      setTodo([])
    } catch (e) { toast(e instanceof Error ? e.message : '新建会话失败') }
  }

  function openSession(session: StoredSession) {
    if (sending) return
    setSessionMenu(null)
    setActiveId(session.id)
    void loadGoal(session.id)
    setGoalError('')
    // 换会话就是把「这一份模型」与「刚批准的计划」都换一份：上一个会话的选择不能带过来。
    setChosenModel('')
    setApprovedPlan('')
    stickToBottom.current = true
    setMessages(toUi(session.turns))
    setResult(null)
    setError('')
    clearStreamText()
    setTimeline([])
    setProcessAt(-1)
    setTodo([])
    setStopNote('')
  }

  async function deleteSession(id: string) {
    if (sending) {
      toast('正在回复，等这一轮结束再删除会话')
      return
    }
    try {
      await api.deleteSession(id)
      const left = sessions.filter(s => s.id !== id)
      setSessions(left)
      if (editingSessionId === id) {
        setEditingSessionId('')
        setEditingTitle('')
      }
      if (activeId === id) {
        const next = sortSessions(left.filter(session => !session.archived))[0]
        if (next) openSession(next)
        else {
          // 删掉最后一条会话后立刻补一个空会话：会话列表不会停在空洞上，
          // 也不会因为 activeId 为空让输入框看起来还能发却没有落点。
          setActiveId('')
          setMessages([])
          setGoal(null)
          setResult(null)
          setError('')
          clearStreamText()
          setTimeline([])
          setProcessAt(-1)
          setTodo([])
          setStopNote('')
          await createSession()
        }
      }
      toast('会话已删除')
    } catch (e) { toast(e instanceof Error ? e.message : '删除会话失败') }
  }

  async function togglePin(session: StoredSession) {
    try {
      const updated = await api.updateSession(session.id, { pinned: !session.pinned })
      setSessions(prev => prev.map(item => item.id === updated.id ? updated : item))
      toast(updated.pinned ? '已置顶会话' : '已取消置顶')
    } catch (e) { toast(e instanceof Error ? e.message : '更新置顶失败') }
  }

  async function setSessionArchived(session: StoredSession, archived: boolean) {
    if (sending) {
      toast(archived ? '正在回复，等这一轮结束再归档' : '正在回复，等这一轮结束再取消归档')
      return
    }
    try {
      const updated = await api.updateSession(session.id, { archived })
      const next = sessions.map(item => item.id === updated.id ? updated : item)
      setSessions(next)
      if (archived && session.id === activeId) {
        const fallback = sortSessions(next.filter(item => !item.archived))[0]
        if (fallback) openSession(fallback)
        else {
          setActiveId('')
          setMessages([])
          setGoal(null)
          setResult(null)
          setError('')
          clearStreamText()
          setTimeline([])
          setProcessAt(-1)
          setTodo([])
          setStopNote('')
        }
      }
      toast(archived ? '已归档会话，可在「已归档」里找回' : '已取消归档')
    } catch (e) { toast(e instanceof Error ? e.message : (archived ? '归档会话失败' : '取消归档失败')) }
  }

  function startRename(session: StoredSession) {
    renameCancelRef.current = false
    renameBusyRef.current = false
    setEditingSessionId(session.id)
    setEditingTitle(session.title || '新会话')
  }

  function cancelRename() {
    renameCancelRef.current = true
    setEditingSessionId('')
    setEditingTitle('')
  }

  async function commitRename() {
    if (renameCancelRef.current) {
      renameCancelRef.current = false
      return
    }
    if (renameBusyRef.current) return
    const id = editingSessionId
    const title = editingTitle.trim()
    setEditingSessionId('')
    if (!id || !title) return
    renameBusyRef.current = true
    try {
      const updated = await api.renameSession(id, title)
      setSessions(prev => prev.map(session => session.id === id ? updated : session))
      toast('会话已重命名')
    } catch (e) { toast(e instanceof Error ? e.message : '重命名会话失败') }
    finally { renameBusyRef.current = false }
  }

  async function exportActiveSession() {
    if (!active) return
    try {
      const payload = await api.exportSession(active.id)
      downloadJson(`栖坞会话-${sessionFileStem(active.title)}.json`, payload)
      toast('当前会话已导出')
    } catch (e) { toast(e instanceof Error ? e.message : '导出会话失败') }
  }

  async function importSessionFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    // 同一份文件导入第二次也要触发 change；不清空 value，选同一个文件不会有反应。
    event.target.value = ''
    if (!file) return
    if (sending) { toast('正在回复，等这一轮结束再导入'); return }
    if (file.size > 8 * 1024 * 1024) { toast('会话文件超过 8 MB，已拒绝导入'); return }

    try {
      const raw = JSON.parse(await file.text()) as { session?: unknown } | unknown
      const candidate = raw && typeof raw === 'object' && 'session' in raw
        ? (raw as { session?: unknown }).session
        : raw
      if (!candidate || typeof candidate !== 'object') throw new Error('文件里没有会话')
      const session = candidate as { title?: unknown; turns?: unknown }
      if (!Array.isArray(session.turns) || session.turns.length === 0) throw new Error('文件里没有可导入的对话')
      const title = typeof session.title === 'string' ? session.title : undefined
      const imported = await api.importSession(title, session.turns as StoredTurn[], agent)
      setSessionQuery('')
      await refreshSessions(imported.id)
      toast('会话已导入')
    } catch (e) {
      toast(e instanceof Error ? e.message : '导入会话失败：文件不是栖坞会话')
    }
  }

  /** 退回这条用户消息之前：消息与文件一起回退；做不到的文件由后端逐条报回来。 */
  async function undoTurn(turnIndex: number) {
    if (!activeId || sending || undoing !== null) return
    if (!window.confirm('撤销这一轮及其之后的所有轮次？\n\n文件会恢复到这条消息之前；新建的文件会被删除。\n命令的副作用（装依赖、改数据库等）无法撤销。')) return
    setUndoing(turnIndex)
    try {
      const res = await api.undoAgent(activeId, turnIndex)
      if (!res.ok) { toast(res.message || '撤销失败'); return }
      const parts = [`回退 ${res.restored} 个文件`]
      if (res.deleted > 0) parts.push(`删除 ${res.deleted} 个新建文件`)
      if (!res.turnsRemoved) parts.push('消息未能截断')
      if (res.unrestorable.length > 0) parts.push(`${res.unrestorable.length} 个无法恢复：${res.unrestorable.slice(0, 2).join('；')}`)
      toast(parts.join('，'))
      setTimeline([])
      setProcessAt(-1)
      setTodo([])
      setResult(null)
      clearStreamText()
      setStopNote('')
      await refreshSessions(activeId)
    } catch (e) { toast(e instanceof Error ? e.message : '撤销失败') }
    finally { setUndoing(null) }
  }

  function upsertTool(item: AgentToolItem) {
    setTimeline(prev => {
      const index = prev.findIndex(t => t.id === item.id)
      if (index < 0) return [...prev, item]
      const next = prev.slice()
      const merged = { ...prev[index], ...item }
      // 结果帧只补状态与耗时，不要把参数显示冲掉。
      if (!item.detail) merged.detail = prev[index].detail
      if (!item.round) merged.round = prev[index].round
      next[index] = merged
      return next
    })
  }

  function handleAgentEvent(event: AgentEvent) {
    switch (event.type) {
      case 'notice':
        toast(event.text)
        break
      case 'subtask':
        // 卡片以任务号为键：started 先进来占位，ended 再落成状态与耗时
        setSubtasks(prev => {
          const key = event.taskId || event.callId
          const found = prev.find(item => item.taskId === key)
          const row = {
            taskId: key,
            label: event.label || '子任务',
            status: event.phase === 'started' ? 'running' : event.status,
            detail: event.detail || '',
            ms: event.ms ?? (found?.ms ?? 0),
            ok: event.phase === 'started' ? true : Boolean(event.ok),
            phase: event.phase,
          }
          return found ? prev.map(item => item.taskId === key ? row : item) : [...prev, row]
        })
        break
      case 'goal':
        // 内核每变一次推一帧；快照仍从接口取，避免界面自己拼一套口径
        void loadGoal(activeId)
        break
      case 'run':
        if (event.goal !== undefined) setGoal(event.goal ?? null)
        setGoalSuspended(event.goalSuspended === true)
        setRunModel(event.boundModel || event.model || '')
        setRunId(event.runId)
        setRunThinking('')
        pendingThinking.current = ''
        setTimeline([])
        setTodo([])
        setSubtasks([])
        setStopNote('')
        setWindowInfo(event.window ?? null)
        break
      case 'text':
        pushStreamText(streamBuf.current + event.text)
        break
      case 'thinking':
        // 思考增量同样会重绘消息区：选区期间先攒着，收守卫时一次补齐。
        if (selectingRef.current) { pendingThinking.current += event.text; break }
        if (pendingThinking.current) {
          const extra = pendingThinking.current
          pendingThinking.current = ''
          setRunThinking(prev => prev + extra + event.text)
          break
        }
        setRunThinking(prev => prev + event.text)
        break
      case 'tool':
        upsertTool({
          id: event.id,
          name: event.name,
          target: event.target,
          status: event.status,
          detail: event.detail,
          ms: event.ms,
          round: event.round,
        })
        break
      case 'todo':
        setTodo(event.items || [])
        break
      case 'confirm':
        setConfirm(event)
        break
      case 'done': {
        // 挂起只描述这一轮：执行一结束就撤，留着就成了假信息
        setGoalSuspended(false)
        if (event.goal !== undefined) setGoal(event.goal ?? null)
        if (event.goalSaveError) setGoalError('目标状态没能写回磁盘：' + event.goalSaveError)
        // 「记住：」不经过模型，直接落成备忘；每次执行结束都重新读一次记忆，让用户看到记了什么。
        void loadMemory()
        // 结束时后端已经跑起来，把它实际给的窗口补上；开跑时只知道要了多少。
        if (event.window) setWindowInfo(event.window)
        setApprovedPlan(event.stop === 'plan-approved' ? (event.planPath || '') : '')
        const finalText = event.text || ''
        if (finalText && !stoppedWithTextRef.current) {
          setMessages(prev => [...prev, {
            role: 'assistant', content: finalText,
            aborted: event.stop === 'cancelled' || stopRequestedRef.current,
          }])
        }
        clearStreamText()
        setTodo(event.todo || [])
        if (event.stop !== 'finished' && event.stop !== 'completed') {
          const note = event.error || `这次执行停在「${stopLabel(event.stop)}」`
          setStopNote(note)
          if (event.stop === 'error') setError(note)
        }
        // 终稿说「做完了」不等于清单清了：差额要当着用户的面亮出来，不能只留一个 0/N 的角标。
        if (event.incompleteTodos && event.incompleteTodos > 0) {
          setStopNote(`任务清单还有 ${event.incompleteTodos} 项没完成，终稿不等于全部做完。`)
        }
        if (event.emptyOutput) {
          setStopNote(prev => prev || '这一轮出现过「只有思考、没有正文」，内核已自动重试过。')
        }
        break
      }
      case 'error':
        setError(event.text || '执行失败')
        break
      default:
        break
    }
  }

  async function addImageFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    const room = MAX_IMAGES - images.length
    if (room <= 0) { toast(`一次最多附 ${MAX_IMAGES} 张图片`); return }
    const picked = Array.from(files).slice(0, room)
    const next: AttachedImage[] = []
    for (const file of picked) {
      if (!IMAGE_MIMES.includes(file.type)) { toast(`${file.name}：只支持 PNG / JPEG / WebP / GIF`); continue }
      if (file.size > MAX_IMAGE_BYTES) { toast(`${file.name}：单张不能超过 8 MB`); continue }
      try {
        const url = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result || ''))
          reader.onerror = () => reject(reader.error ?? new Error('读取失败'))
          reader.readAsDataURL(file)
        })
        const comma = url.indexOf(',')
        if (comma < 0) throw new Error('读取失败')
        next.push({ id: `${Date.now()}-${next.length}-${file.name}`, name: file.name, mime: file.type, base64: url.slice(comma + 1), url })
      } catch {
        toast(`${file.name}：读取失败`)
      }
    }
    if (next.length) setImages(prev => [...prev, ...next].slice(0, MAX_IMAGES))
    if (files.length > room) toast(`一次最多附 ${MAX_IMAGES} 张图片，多余的没有加入`)
  }

  async function send(forced?: { content: string; followPlan: boolean }) {
    const content = (forced?.content ?? input).trim()
    const outgoing = forced ? [] : images
    if ((!content && outgoing.length === 0) || sending) return
    const followPlan = forced?.followPlan ?? false
    let sessionId = activeId
    if (!sessionId) {
      try {
        const created = await api.createSession(content.slice(0, 24) || '图片消息', agent)
        sessionId = created.id
        setSessions(prev => [created, ...prev])
        setActiveId(created.id)
      } catch (e) {
        setError(e instanceof Error ? e.message : '新建会话失败')
        return
      }
    }
    setInput('')
    setImages([])
    runStartRef.current = Date.now()
    setSending(true)
    setError('')
    clearStreamText()
    stopRequestedRef.current = false
    stoppedWithTextRef.current = false
    setResult(null)
    setStopNote('')
    setTimeline([])
    setRunThinking('')
    pendingThinking.current = ''
    setTodo([])
    setSubtasks([])
    if (!followPlan) setApprovedPlan('')
    stickToBottom.current = true
    setMessages(prev => [...prev, { role: 'user', content, images: outgoing.map(image => image.url) }])
    onGuideChat?.()
    // 过程块挂在本轮回答的位置：回答还没来时它跟在这一条用户消息后面。
    setProcessAt(messages.length + 1)
    const controller = new AbortController()
    abortRef.current = controller
    const imagePayload: ChatImagePayload[] = outgoing.map(image => ({ mimeType: image.mime, dataBase64: image.base64 }))
    let assembled = ''
    try {
      if (agentMode) {
        await streamAgent({ sessionId, model: effectiveModel, content, profile, planOnly: followPlan ? false : planOnly, followPlan, images: imagePayload.length ? imagePayload : undefined }, event => {
          if (event.type === 'text') assembled += event.text
          handleAgentEvent(event)
        }, controller.signal)
      } else {
        await streamChat({ sessionId, model: effectiveModel, content, images: imagePayload.length ? imagePayload : undefined }, chunk => {
          if (chunk.type === 'delta' && chunk.text) {
            assembled += chunk.text
            pushStreamText(assembled)
          } else if (chunk.type === 'done' && chunk.result) {
            const final = chunk.result
            const finalText = final.text || assembled
            if (typeof final.contextBudget === 'number' && final.contextBudget > 0) setContextBudget(final.contextBudget)
            setResult(final)
            // 停止时已经把半句留在界面里，done 不能再补一条重复回答。
            if (finalText && !stoppedWithTextRef.current) {
              setMessages(prev => [...prev, {
                role: 'assistant', content: finalText, thinking: final.thinking,
                aborted: final.cancelled === true || stopRequestedRef.current,
              }])
            }
            clearStreamText()
            if (final.error) setError(final.error)
          } else if (chunk.type === 'error') {
            setError(chunk.text || '生成失败')
          } else if (chunk.type === 'warning') {
            toast(chunk.text || '图片没有参与这一轮')
          }
        }, controller.signal)
      }
      void refreshSessions(sessionId)
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError(e instanceof Error ? e.message : '生成失败')
    } finally {
      setSending(false)
      abortRef.current = null
      setConfirm(null)
    }
  }

  async function decide(allow: boolean, scope: 'once' | 'session') {
    const pending = confirm
    if (!pending) return
    setConfirm(null)
    try {
      await agentApi.decide(pending.runId, pending.callId, allow, scope)
    } catch (e) {
      setError(e instanceof Error ? e.message : '这次确认没送到内核')
    }
  }

  function stop() {
    if (stopRequestedRef.current) return
    stopRequestedRef.current = true
    // 缓冲里可能有还没刷进 state 的最后一小段，停止时以它为准，不能丢字。
    const partial = streamBuf.current || streamText
    if (partial.trim()) {
      stoppedWithTextRef.current = true
      setMessages(prev => [...prev, { role: 'assistant', content: partial, aborted: true }])
      clearStreamText()
    }
    if (!partial.trim()) setStopNote('已停止生成。')
    if (agentMode && runId) { void agentApi.cancel(runId).catch(() => undefined) }
    abortRef.current?.abort()
  }

  // 切页会把整个 ChatPage 卸载（App 里是 `page === 'chat' ? <ChatPage/> : …`）。
  // 原先卸载只把 alive 置 false，流与内核执行都还在跑：待应答的确认框随组件一起消失，
  // 内核干等 ConfirmTimeout（3 分钟）后**静默按拒绝处理**——用户看到的是"agent 自己没做"。
  // 第 19 轮真浏览器里连着三次撞上（审计三条 write_file decision=deny）。
  // 卸载时如实收摊：取消这次执行并中断流，让它变成"被停掉"而不是"没人应答"。
  const stopRef = useRef<() => void>(() => undefined)
  stopRef.current = stop
  const sendingRef = useRef(false)
  sendingRef.current = sending
  useEffect(() => () => {
    if (streamTimer.current !== null) window.clearTimeout(streamTimer.current)
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current)
    if (sendingRef.current) stopRef.current()
  }, [])

  // 抬键与失焦都要收守卫：mouseup 可能落在消息区之外，所以挂在 window 上并用捕获阶段。
  useEffect(() => {
    const end = () => endSelectGuard()
    window.addEventListener('mouseup', end, true)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('mouseup', end, true)
      window.removeEventListener('blur', end)
      if (selectTimer.current !== null) { window.clearTimeout(selectTimer.current); selectTimer.current = null }
      selectingRef.current = false
    }
  }, [])

  const metrics = useMemo(() => {
    const context = messages.reduce((sum, m) => sum + m.content.length, 0) + input.length
    const done = todo.filter(t => t.status === 'completed').length
    return {
      events: messages.length,
      context: `${Math.round(context / 4)} / ${contextBudget}`,
      speed: result?.tokensPerSecond ? `${result.tokensPerSecond.toFixed(1)} tok/s` : '—',
      tools: timeline.length,
      todo: todo.length ? `${done}/${todo.length}` : '—',
    }
  }, [messages, input, result, timeline, todo])

  // 窗口宽度是右栏能不能出现的唯一依据：以前靠一条 @media + !important 把内联栅格覆盖掉，
  // 结果折叠态的图标条（由 React 条件渲染）在窄窗根本不进 DOM，右栏既看不见也开不了。
  // 默认窗口只有 1280 宽，那条断点写的是 1380——等于开箱就砍掉了 4.0 的右栏功能。
  const [viewportW, setViewportW] = useState<number>(() => (typeof window === 'undefined' ? 1280 : window.innerWidth))
  const [chromeW, setChromeW] = useState(244)   // 左侧导航栏 + 页面左右留白：实测值，不是猜的
  useEffect(() => {
    const measure = () => {
      setViewportW(window.innerWidth)
      const rail = document.querySelector('.rail') as HTMLElement | null
      const shell = document.querySelector('.app-shell, .workspace') as HTMLElement | null
      const railW = rail ? rail.getBoundingClientRect().width : 72
      const pad = shell ? parseFloat(getComputedStyle(shell).paddingLeft || '0') + parseFloat(getComputedStyle(shell).paddingRight || '0') : 24
      // 导航栏是固定条，不随右栏变化，所以拿它算可用宽度不会有反馈回路
      setChromeW(Math.round(railW + pad))
    }
    measure()
    window.addEventListener('resize', measure)
    const timer = window.setTimeout(measure, 300)   // 首帧样式还没落定，补量一次
    return () => { window.removeEventListener('resize', measure); window.clearTimeout(timer) }
  }, [])
  // 左栏 220 + 对话至少 420 + 分隔条 10：剩下的才给右栏，最少 240 还能用
  // 可用宽度要减掉**左侧导航栏与页面留白**，不能拿窗口宽度直接算：
  // 第一版漏了这一笔（写成 viewportW - 220 - 420 - 10），于是最小宽度 980 下右栏照样占 340，
  // 对话中栏被挤到 110px 而它需要 142px——输入框和底部说明都被裁掉。
  // 这是把界面放到真实窗口尺寸（1280 / 980）下量出来的，窄页签看不出。
  const availableW = Math.max(0, viewportW - chromeW)
  const roomForInspector = availableW - 220 - 420 - 10
  const inspectorFits = roomForInspector >= 240
  // 放不下就用浮层；放得下就并回栅格里的固定右栏，两种形态共用同一份内容。
  const drawerMode = drawerOpen && !inspectorFits
  const effectiveInspectorWidth = Math.max(240, Math.min(inspectorWidth, Math.max(240, roomForInspector)))

  // 窗口变宽后抽屉自动并回右栏，避免它继续盖着对话区。
  useEffect(() => {
    if (inspectorFits) setDrawerOpen(false)
  }, [inspectorFits])

  // 抽屉是浮层：Esc 与点遮罩都能关；关的时候把「打开右栏」的偏好一起收回，
  // 否则下次窗口变宽右栏又会自己弹出来。
  useEffect(() => {
    if (!drawerMode) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setDrawerOpen(false)
      setInspectorOpen(false)
      persistInspector(inspectorWidth, false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawerMode, inspectorWidth])

  function openInspector(view?: 'overview' | 'workspace') {
    if (view) changeRightView(view)
    setInspectorOpen(true)
    persistInspector(inspectorWidth, true)
    // 窄窗里没有第 4 列可占，改开浮层；宽窗直接展开固定右栏。
    if (!inspectorFits) setDrawerOpen(true)
  }

  function closeInspector() {
    setDrawerOpen(false)
    setInspectorOpen(false)
    persistInspector(inspectorWidth, false)
  }

  // 窄窗抽屉与遮罩：入场 / 退场都走与换页同一条曲线。抽屉要先挂出来才播得了入场，关掉后留到退场播完才卸载；
  // 窗口变宽并回固定右栏时不演退场——否则右栏会跟着淡出，既看不见也没有入口。
  const docked = inspectorOpen && inspectorFits
  const [drawerShown, setDrawerShown] = useState(false)
  if (drawerMode && !drawerShown) setDrawerShown(true)
  const asDrawer = drawerShown && !docked
  const drawerLeaving = asDrawer && !drawerMode
  const scrimRef = useRef<HTMLButtonElement | null>(null)
  const drawerRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const scrim = scrimRef.current
    const drawer = drawerRef.current
    if (drawerMode && asDrawer) {
      surface(scrim, true, 'none', 0.6)
      surface(drawer, true, 'translateX(100%)', 0.6)
      return
    }
    if (docked) {
      surfaceReset(scrim)
      surfaceReset(drawer)
      setDrawerShown(false)
      return
    }
    if (asDrawer) {
      const anim = surface(drawer, false, 'translateX(100%)', 0.6) ?? surface(scrim, false, 'none', 0.6)
      if (anim) anim.finished.then(() => setDrawerShown(false), () => { /* 被新的开合接管 */ })
      else setDrawerShown(false)
    }
  }, [drawerMode, docked, asDrawer])

  const layoutStyle = {
    gridTemplateColumns: (() => {
      const left = sessionsCollapsed ? '46px' : '220px'
      return (inspectorOpen && inspectorFits)
        ? `${left} minmax(0, 1fr) 10px ${effectiveInspectorWidth}px`
        : `${left} minmax(0, 1fr) 52px`
    })(),
    // 列数与命名区必须一起换：只写 3 列却留着 splitter/right 两个区，
    // 右栏会被放到隐式第 4 列，窄窗下只剩 40px（实测抽屉被压成 28px）。
    gridTemplateAreas: (inspectorOpen && inspectorFits)
      ? '"sessions chat splitter right"'
      : '"sessions chat right"',
  } as React.CSSProperties

  function renderMessage(message: UiMessage, index: number) {
    return (
      <div key={index} className={`message ${message.role}`}>
        {message.role === 'assistant' && message.thinking && timeline.length === 0 && (
          <div className="msg-think">
            <ThinkingRow text={message.thinking} mode={workDisplay} />
          </div>
        )}
        {message.role === 'assistant' ? (
          <div className="msg-body assistant"><MarkdownBody content={message.content} /></div>
        ) : (
          <div className="bubble-user">
            {message.images && message.images.length > 0 && (
              <div className="bubble-images">
                {message.images.map((url, imageIndex) => (
                  <img key={imageIndex} src={url} alt={`附图 ${imageIndex + 1}`} />
                ))}
              </div>
            )}
            {message.content}
          </div>
        )}
        {message.aborted && (
          <div className="msg-aborted" role="note">
            <CircleStop />已停止 · 这条回答不完整，不会带入后续对话
          </div>
        )}
        <div className={`msg-meta ${message.role}`}>{message.role === 'assistant' ? '栖坞' : (
          <>
            {typeof message.turnIndex === 'number' && (
              <button
                className="msg-undo"
                disabled={sending || undoing !== null}
                title="退回这条消息之前（含文件改动）"
                onClick={() => void undoTurn(message.turnIndex as number)}
              >↶ 退回这轮</button>
            )}
            <span>{timeLabel(new Date().toISOString())}</span>
          </>
        )}</div>
      </div>
    )
  }

  /** 过程块展开/收起会改上方高度：贴底时补一帧，阅读位置不被推走。 */
  function pinBottom() {
    if (!stickToBottom.current) return
    if (selectingRef.current) { pendingScroll.current = true; return }
    const el = messageListRef.current
    if (!el) return
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight })
  }

  // agent 一轮里还没有工具时也先占一行「准备中」：模型思考的那几秒不至于空白。
  const timelineBlock = timeline.length > 0 || runThinking || (agentMode && sending)
    ? <WorkTimeline items={timeline} live={sending} startedAt={runStartRef.current} onHeightChange={pinBottom} mode={workDisplay} thinking={runThinking} />
    : null

  /** 行内操作按钮只露出一个「⋯」；菜单用 fixed 浮层，避免被会话列表的滚动容器裁掉。 */
  function openSessionMenu(event: React.MouseEvent<HTMLButtonElement>, session: StoredSession) {
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    const width = 176
    const gap = 6
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
    // 菜单大约 190px 高；靠近底部时向上展开，避免超出窗口。
    const above = rect.bottom + gap + 190 > window.innerHeight - 8
    setSessionMenu(prev => prev?.id === session.id
      ? null
      : { id: session.id, left, top: above ? rect.top - gap : rect.bottom + gap, above })
  }

  function renderSessionRow(session: StoredSession, archived: boolean) {
    return (
      <div key={session.id}
        className={`session-item ${session.id === activeId ? 'active' : ''} ${session.id === editingSessionId ? 'editing' : ''} ${archived ? 'archived' : ''}`}
        onClick={() => { if (session.id !== editingSessionId) openSession(session) }}>
        <div className="session-line">
          {session.id === editingSessionId ? (
            <input className="session-rename-input" value={editingTitle} autoFocus maxLength={80}
              aria-label="重命名会话"
              onChange={e => setEditingTitle(e.target.value)}
              onClick={e => e.stopPropagation()}
              onBlur={() => void commitRename()}
              onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); void commitRename() }
                else if (e.key === 'Escape') { e.preventDefault(); cancelRename() }
              }} />
          ) : (
            <>
              {session.pinned && <Pin className="session-pin-mark" aria-label="已置顶" />}
              <div className="session-name">{session.title || '未命名会话'}</div>
              <button type="button" className="session-more" data-session-menu-trigger
                title="会话操作" aria-label={`${session.title || '未命名会话'} 的会话操作`}
                aria-haspopup="menu" aria-expanded={sessionMenu?.id === session.id}
                onClick={e => openSessionMenu(e, session)}><MoreHorizontal /></button>
            </>
          )}
        </div>
        <div className="session-preview">{session.turns[session.turns.length - 1]?.content || '暂无消息'}</div>
      </div>
    )
  }

  return (
    <div ref={layoutRef} className={`chat-layout chat-font-${chatFontSize} ${chatWrapLong ? '' : 'chat-long-lines'}`} style={layoutStyle}>
      <aside className={`chat-col sessions-panel chat-panel ${sessionsCollapsed ? 'collapsed' : ''}`}>
        <input ref={importInputRef} type="file" accept=".json,application/json" hidden onChange={e => void importSessionFile(e)} />
        <div
          className={`sessions-expanded ${sessionsCollapsed ? 'is-hidden' : ''}`}
          inert={sessionsCollapsed ? true : undefined}
          aria-hidden={sessionsCollapsed}
        >
          <div className="sessions-head">
            <span className="sessions-title">会话</span>
            <span className="sessions-head-actions">
              <button className="btn ghost icon sm" onClick={() => void createSession()} aria-label="新建会话" title="新建会话"><MessageSquarePlus /></button>
              <button className="btn ghost icon sm" onClick={() => importInputRef.current?.click()} disabled={sending}
                aria-label="导入会话" title={sending ? '正在回复，暂时不能导入' : '导入会话 JSON'}><Upload /></button>
              <button className="btn ghost icon sm" onClick={() => toggleSessions(true)}
                aria-expanded={true} aria-label="收起会话列表" title="收起会话列表"><PanelLeftClose /></button>
            </span>
          </div>
          <div className="search session-search">
            <Search />
            <input value={sessionQuery} onChange={e => setSessionQuery(e.target.value)}
              placeholder="搜索标题或对话内容" aria-label="搜索会话" spellCheck={false} />
            {sessionQuery && (
              <button type="button" className="session-search-clear" onClick={() => setSessionQuery('')}
                aria-label="清除搜索" title="清除搜索"><X /></button>
            )}
          </div>
          <div className="session-list">
            {visibleSessions.map(session => renderSessionRow(session, false))}
            {!loading && sessions.length === 0 && <div className="note" style={{ padding: 10 }}>暂无会话，点击右上角新建会话。</div>}
            {!loading && visibleSessions.length === 0 && archivedSessions.length > 0 && (
              <div className="note" style={{ padding: 10 }}>没有进行中的会话，已归档的会话在下面。</div>
            )}
            {!loading && sessions.length > 0 && visibleSessions.length === 0 && archivedSessions.length === 0 && (
              <div className="note" style={{ padding: 10 }}>没有匹配的会话。</div>
            )}
            {archivedSessions.length > 0 && (
              <div className="session-archive">
                <button type="button" className="session-archive-toggle"
                  onClick={() => setArchivedOpen(open => !open)} aria-expanded={archivedOpen}>
                  <Archive />
                  <span className="grow">已归档</span>
                  <span className="session-archive-count">{archivedSessions.length}</span>
                  {archivedOpen ? <ChevronDown /> : <ChevronRight />}
                </button>
                {archivedOpen && archivedSessions.map(session => renderSessionRow(session, true))}
              </div>
            )}
          </div>
        </div>
        <div
          className={`sessions-collapsed ${sessionsCollapsed ? '' : 'is-hidden'}`}
          inert={!sessionsCollapsed ? true : undefined}
          aria-hidden={!sessionsCollapsed}
        >
          <button className="btn ghost icon sm" onClick={() => toggleSessions(false)}
            aria-expanded={false} aria-label="展开会话列表" title="展开会话列表"><PanelLeftOpen /></button>
          <button className="btn ghost icon sm" onClick={() => void createSession()} aria-label="新建会话" title="新建会话"><MessageSquarePlus /></button>
        </div>
      </aside>

      <section className="chat-col chat-center">
        <div className="chat-head">
          <div className="chat-head-copy">
            <div className="chat-title">{active?.title || '新会话'}</div>
            <div className="chat-sub"><i className="status-dot" />{models?.backendDetail || '正在探测本机后端…'}{models?.busy ? <span>· <Loader2 className="spin" style={{ width: 12, height: 12 }} /> {models.busy}</span> : null}</div>
          </div>
          <div className="chat-head-actions">
            {active && (
              <button className="btn ghost icon sm" onClick={() => void exportActiveSession()}
                title="导出当前会话" aria-label="导出当前会话"><Download /></button>
            )}
            {sending && <button className="btn" onClick={stop}><CircleStop />停止</button>}
          </div>
        </div>

        <div className="messages" ref={messageListRef}
          onMouseDown={beginSelectGuard}
          onDragStart={event => {
            // 从已有文字选区发起的原生拖拽会把选区内容拖走，WebView2 上同样可能卡死输入；拖图片照常。
            if ((event.target as HTMLElement | null)?.closest('img')) return
            const selection = window.getSelection()
            if (selection && selection.toString().length > 0) event.preventDefault()
          }}
          onScroll={event => {
          const el = event.currentTarget
          // 离底 64px 以内都算「跟着看」；用户主动往上翻后就不再贴底，回到底部自动恢复。
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64
        }}>
          {messages.length === 0 && !streamText && timeline.length === 0 ? (
            <div className="empty-chat">
              <div className="empty-chat-inner">
                <div className="empty-orb"><Sparkles /></div>
                <div className="empty-title">{emptyHeadline}</div>
                <p className="empty-copy">{emptyCopy}</p>
                {hasModels && !modelsLoading ? (
                  <div className="empty-starters">
                    <span className="empty-starters-label">示例任务</span>
                    <div className="empty-starter-row">
                      {starters.map(text => (
                        <button key={text} type="button" onClick={() => setInput(text)}>{text}</button>
                      ))}
                    </div>
                  </div>
                ) : !loading ? (
                  <div className="empty-chat-cta">
                    <button className="btn primary sm" onClick={event => onOpenLibrary(event.currentTarget)}><Boxes />前往模型库选择模型</button>
                    <span>已安装 Ollama？启动后返回本页，将自动识别可用模型。</span>
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <>
              {Array.from({ length: Math.max(messages.length + 1, processAt + 1) }, (_, index) => (
                <Fragment key={index}>
                  {index === processAt && timelineBlock}
                  {index < messages.length && renderMessage(messages[index], index)}
                </Fragment>
              ))}

              {streamText && (
                <div className="message assistant">
                  <div className="msg-body assistant"><MarkdownBody content={streamText} streaming /><span className="caret" /></div>
                  <div className="msg-meta">{sending ? '正在生成…' : '栖坞'}</div>
                </div>
              )}
            </>
          )}
          {subtasks.length > 0 && (
            <div className="first-run-tip" style={{ marginBottom: 8 }}>
              <span className="first-run-icon" aria-hidden><Bot size={15} /></span>
              <div className="first-run-copy">
                <b>子任务 {subtasks.filter(item => item.status === 'running').length} 个在跑 / 共 {subtasks.length} 个 · 要单独停一个去右栏「工作区 → 任务」</b>
                {subtasks.map(item => (
                  <span key={item.taskId} style={{ display: 'block', marginTop: 3 }}>
                    {item.label} · {subStatusLabel(item.status)}{item.ms ? ` · ${(item.ms / 1000).toFixed(1)} 秒` : ''}
                    {item.detail ? ` · ${item.detail.slice(0, 80)}` : ''}
                  </span>
                ))}
                <span>子体只做只读的活（扫文件、查资料），结果以结构化报告交回；它说的话不代替你的批准。</span>
              </div>
            </div>
          )}

          {stopNote && <div className="empty-state" style={{ padding: '9px 12px', color: 'var(--text-2)', background: 'var(--surface-soft)', textAlign: 'left' }}>{stopNote}</div>}
          {error && <div className="empty-state" style={{ padding: '11px 14px', color: 'var(--danger)', background: 'var(--danger-soft)', textAlign: 'left' }}>{error}</div>}
        </div>

        {approvedPlan && (
          <div className="first-run-tip" style={{ marginBottom: 10 }}>
            <span className="first-run-icon" aria-hidden><Play size={15} /></span>
            <div className="first-run-copy">
              <b>计划已批准，存在 {approvedPlan}</b>
              <span>只读计划态到「交给用户批准」就停了，刚才那份计划没改过工作区一个字节。点「按计划执行」才会动手；也可以先把那个文件改了再点。</span>
            </div>
            <button
              className="btn primary sm"
              disabled={sending}
              onClick={() => void send({ content: `按 ${approvedPlan} 里已批准的计划动手`, followPlan: true })}
            >
              <Play />按计划执行
            </button>
          </div>
        )}

        <div className="composer" data-guide="chat-composer">
          {images.length > 0 && (
            <div className="image-strip">
              {images.map(image => (
                <div className="image-chip" key={image.id}>
                  <img src={image.url} alt={image.name} title={image.name} />
                  <button
                    type="button"
                    className="image-remove"
                    aria-label={`移除 ${image.name}`}
                    onClick={() => setImages(prev => prev.filter(item => item.id !== image.id))}
                  ><X size={11} /></button>
                </div>
              ))}
              <span className="image-strip-note">图片只在这一轮有效</span>
            </div>
          )}
          <textarea
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              const wantsSend = sendKey === 'ctrl-enter'
                ? (e.ctrlKey || e.metaKey)
                : !e.ctrlKey && !e.metaKey
              if (e.key === 'Enter' && !e.shiftKey && wantsSend) {
                e.preventDefault()
                void send()
              }
            }}
            placeholder={!hasModels ? '本机没有可用模型，请先去模型库下载…' : loaded.length === 0 && boundModel.length === 0 ? '先在「我的模型」启动一份模型，再回来发消息…' : (agentMode ? (planOnly ? '描述任务，先看再给计划（这一步不会改文件）' : (profile === 'office' ? '描述任务，例如：把工作目录里的笔记整理成一份周报' : '描述任务，例如：读一下工作目录，写一份 README')) : '输入消息，或附一张图让模型看看…')}
            aria-label="消息输入"
          />
          <div className="composer-foot" role={announce ? 'status' : undefined} aria-live={announce ? 'polite' : 'off'} aria-label="本次执行的状态">
            <input
              ref={imageInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              onChange={e => { void addImageFiles(e.target.files); e.target.value = '' }}
            />
            <button
              type="button"
              className="attach-btn"
              disabled={sending || images.length >= MAX_IMAGES}
              title={`附图（最多 ${MAX_IMAGES} 张，单张 8 MB）`}
              aria-label="添加图片"
              onClick={() => imageInputRef.current?.click()}
            >
              <ImagePlus size={15} />
            </button>
            <button type="button" className={`strip-chip ${agentMode ? 'accent' : ''}`} onClick={() => { if (!sending) { setAgentMode(v => !v); setTimeline([]); setProcessAt(-1); setTodo([]) } }} title={agentMode ? '关闭任务模式：这一句只是聊天' : '打开任务模式：由当前形态的 agent 分步执行'}>
              <Wrench />{agentMode ? '任务' : '纯对话'}
            </button>
            <span className="strip-chip accent" title={profile === 'office' ? '办公 agent：只读写工作区文件，不执行任何命令' : '编程 agent：读写文件并按白名单执行命令'}>
              {profile === 'office' ? '办公' : '编程'}
            </span>
            {agentMode && (
              <button type="button" className={`strip-chip ${planOnly ? 'plan' : approvedPlan ? 'accent' : ''}`} onClick={() => { if (!sending) { const next = !planOnly; setPlanOnly(next); try { localStorage.setItem('tianshu.agentPlanOnly', next ? '1' : '0') } catch { /* 忽略存储失败 */ } } }} title={planOnly ? '只读计划态：写盘与命令在执行器就被拒，只准写那一份计划文件' : '点击切到只读计划：先看再给计划，这一步不会改文件'}>
                {planOnly ? '只读计划 · 不会改文件' : approvedPlan ? '按已批准的计划' : '写入需确认'}
              </button>
            )}
            {goal && (
              <span className={`strip-chip ${goal.state === 'active' && !goalSuspended ? 'accent' : goal.state === 'blocked' || goalSuspended ? 'warn' : ''}`} title={goalSuspended ? '这一轮是只读计划：不消耗目标轮次与 token，也不自动续跑。计划批准后照常推进。' : goal.objective}>
                <Target />目标 {goal.turns.used}{goal.turns.limit ? `/${goal.turns.limit}` : ''} 轮{goalSuspended ? ' · 本轮不推进' : ''}
              </span>
            )}
            {subtasks.some(item => item.status === 'running') && (
              <span className="strip-chip accent" title="子任务在跑。推理是一次一份，多个子体排队是正常现象">
                <Bot />{subtasks.filter(item => item.status === 'running').length} 个子任务
              </span>
            )}
            <span className="grow" />
            {boundModel.length === 0 && loaded.length > 1 ? (
              <select
                className="strip-chip"
                data-guide="chat-model"
                value={chosenModel}
                onChange={e => setChosenModel(e.target.value)}
                aria-label="从已启动的模型里选一份"
                title={`本机同时驻留了 ${loaded.length} 份模型，先指定这个会话用哪一份`}
              >
                <option value="">选择已启动的模型…</option>
                {loaded.map(name => <option key={name} value={name}>{name}</option>)}
              </select>
            ) : (
              <button type="button" className={`strip-chip ${boundModel ? 'locked' : 'warn'}`} data-guide="chat-model" onClick={event => onOpenModels(event.currentTarget)} title={boundModel ? `本会话绑定 ${boundModel}。换模型要去「我的模型」关掉当前这份再启动，旧会话不跟着换` : '模型要先启动才能发消息'}>
                <Lock />{chipLabel}
              </button>
            )}
            <span className="note">{input.length} / 8192</span>
            <button className="send-btn" disabled={!canSend} onClick={() => void send()} aria-label="发送"><ArrowUp /></button>
          </div>
        </div>
      </section>

      {inspectorOpen && inspectorFits ? (
        <div
          className="chat-splitter"
          onPointerDown={startDrag}
          onPointerMove={onDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整右栏宽度"
          title="拖动调整宽度；点右侧按钮可收起"
        />
      ) : null}

      {asDrawer && (
        <button className="inspector-scrim" aria-label="关闭右栏" ref={scrimRef} inert={drawerLeaving} onClick={closeInspector} />
      )}

      {(!inspectorOpen || !inspectorFits) ? (
        <aside className="chat-col inspector-rail">
          {/* 窄窗不再禁用入口：点开就是浮层。宽窗才是展开固定右栏。 */}
          <button className="btn ghost icon sm" title={inspectorFits ? '展开右栏' : '打开右栏浮层（窗口较窄）'} aria-label="展开右栏" aria-expanded={inspectorFits ? inspectorOpen : drawerMode} onClick={() => openInspector()}><PanelRightOpen /></button>
          <button className="btn ghost icon sm" title={inspectorFits ? '工作区' : '打开工作区浮层'} aria-label="打开工作区" onClick={() => openInspector('workspace')}><FolderTree /></button>
          <button className="btn ghost icon sm" title={inspectorFits ? '概览' : '打开概览浮层'} aria-label="打开概览" onClick={() => openInspector('overview')}><Bot /></button>
        </aside>
      ) : null}

      {(docked || asDrawer) && (
      <aside
        className={`chat-col inspector${asDrawer ? ' inspector-drawer' : ''}`}
        ref={drawerRef}
        role={asDrawer ? 'dialog' : undefined}
        inert={drawerLeaving}
        aria-label="右侧工作区"
      >
        {/* 右栏顶部两个视图：概览（会话指标、记忆、目标、工具边界）与工作区（文件 / 预览 / 变更）。
            工作区只读：任何写回仍然只能走 agent 的写工具与确认。 */}
        <div className="ws-switch" role="tablist" aria-label="右栏视图">
          <button role="tab" aria-selected={rightView === 'overview'} className={rightView === 'overview' ? 'on' : ''} onClick={() => changeRightView('overview')}><Bot />概览</button>
          <button role="tab" aria-selected={rightView === 'workspace'} className={rightView === 'workspace' ? 'on' : ''} onClick={() => changeRightView('workspace')} data-guide="chat-workspace"><FolderTree />工作区</button>
          <span className="grow" />
          <button className="btn ghost icon sm" title="收起右栏" aria-label="收起右栏" onClick={closeInspector}><PanelRightClose /></button>
        </div>

        {rightView === 'workspace' && <WorkspacePanel active toast={toast} tasks={subtasks} goal={goal} />}

        <div hidden={rightView !== 'overview'}>
        <section className="inspector-card">
          <div className="inspector-title">当前会话 <span className="chip accent">实时</span></div>
          <div className="metric-grid">
            <div className="metric"><div className="metric-label">消息</div><div className="metric-value">{metrics.events}</div></div>
            <div className="metric"><div className="metric-label">上下文</div><div className="metric-value" style={{ fontSize: 'calc(13px * var(--ui-font-scale, 1))' }}>{metrics.context}</div></div>
            <div className="metric"><div className="metric-label">工具调用</div><div className="metric-value" style={{ fontSize: 'calc(14px * var(--ui-font-scale, 1))' }}>{metrics.tools}</div></div>
            <div className="metric"><div className="metric-label">待办</div><div className="metric-value" style={{ fontSize: 'calc(14px * var(--ui-font-scale, 1))' }}>{metrics.todo}</div></div>
          </div>
          <div className="divider" />
          <div className="route-line">{models?.backend || '正在探测本机后端…'}</div>
          <div className="route-detail">{models?.backendDetail || '优先复用本机 Ollama；其次连接本机 Edge0；均不可用时回退至内置 llama.cpp。'}</div>
        </section>

        <section className="inspector-card">
          <div className="inspector-title">任务待办</div>
          {todo.length === 0
            ? <div className="route-detail">打开任务模式后，模型会先把要做的事列在这里，每完成一步更新状态。</div>
            : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {todo.map(item => (
                  <div key={item.index} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 'calc(12.5px * var(--ui-font-scale, 1))' }}>
                    <span style={{ color: item.status === 'completed' ? 'var(--accent)' : 'var(--text-3)', flex: 'none' }}>{todoMark[item.status]}</span>
                    <span style={{ color: item.status === 'completed' ? 'var(--text-3)' : 'var(--text)', textDecoration: item.status === 'completed' ? 'line-through' : 'none' }}>{item.content}</span>
                  </div>
                ))}
              </div>
            )}
        </section>

        {agentMode && (
          <section className="inspector-card">
            <div className="inspector-title">记忆</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <div className="route-detail" style={{ marginBottom: 6 }}>你让我记住的</div>
                {(memory?.notes.workspace.length || 0) + (memory?.notes.global.length || 0) === 0
                  ? <div className="route-detail">还没有。以「记住：……」开头发一句就会长期记住，对所有会话生效；写「记住：所有项目：……」则对每个工作目录生效。</div>
                  : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {memory!.notes.workspace.map((text, index) => (
                        <div key={`w-${index}`} style={memoryRowStyle}>
                          <span style={memoryScopeStyle}>本目录</span>
                          <span style={{ flex: 1, overflowWrap: 'anywhere' }}>{text}</span>
                          <button type="button" className="btn ghost icon sm" aria-label="忘掉这条" disabled={sending} onClick={() => void forgetNote('workspace', text)}><X /></button>
                        </div>
                      ))}
                      {memory!.notes.global.map((text, index) => (
                        <div key={`g-${index}`} style={memoryRowStyle}>
                          <span style={memoryScopeStyle}>所有项目</span>
                          <span style={{ flex: 1, overflowWrap: 'anywhere' }}>{text}</span>
                          <button type="button" className="btn ghost icon sm" aria-label="忘掉这条" disabled={sending} onClick={() => void forgetNote('global', text)}><X /></button>
                        </div>
                      ))}
                    </div>
                  )}
              </div>
              <div className="divider" />
              <div>
                <div className="route-detail" style={{ marginBottom: 6 }}>会话记忆</div>
                <div className="route-detail" style={{ marginBottom: 8 }}>一个会话一份、按工作目录隔开，只记程序核实过的进度：改过哪些文件、跑过哪些命令、哪些路没走通。模型自己写不了。</div>
                {!memory?.sessions.length
                  ? <div className="route-detail">还没有。做过一次任务之后，这里会出现它的记录。</div>
                  : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {memory!.sessions.slice(0, 6).map(item => (
                        <details key={item.key} style={{ borderRadius: 'calc(8px * var(--radius-scale, 1))', background: 'var(--surface-soft)', padding: '6px 8px' }}>
                          <summary style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', listStyle: 'none', fontSize: 'calc(12.5px * var(--ui-font-scale, 1))' }}>
                            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={item.task}>{item.task || '（没有记下任务）'}</span>
                            <span style={{ fontSize: 'calc(11px * var(--ui-font-scale, 1))', color: 'var(--text-3)', flex: 'none' }}>{memoryTime(item.updatedAt)}</span>
                            <button
                              type="button"
                              className="btn ghost icon sm"
                              aria-label="删掉这份会话记忆"
                              disabled={sending}
                              onClick={event => { event.preventDefault(); void forgetSessionMemory(item.key) }}
                            ><X /></button>
                          </summary>
                          <div style={{ marginTop: 6, fontSize: 'calc(12px * var(--ui-font-scale, 1))', color: 'var(--text-2)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <span>改动 {item.changed.length} 处{item.changed.length ? '：' + item.changed.map(line => line.split('@')[0]).join('、') : ''}</span>
                            <span>命令 {item.commands.length} 条{item.commands.length ? '：' + item.commands.join('；') : ''}</span>
                            {item.deadEnds.length > 0 && <span>没走通：{item.deadEnds.join('；')}</span>}
                          </div>
                        </details>
                      ))}
                    </div>
                  )}
              </div>
            </div>
          </section>
        )}

        <section className="inspector-card">
          <div className="inspector-title">
            目标
            {goal && <span className={`chip ${goal.state === 'active' ? 'accent' : goal.state === 'complete' ? 'success' : goal.state === 'blocked' ? 'warn' : ''}`}>{goal.stateLabel}</span>}
            {!goal && <span className="chip">未设定</span>}
          </div>

          {!goal && !goalOpen && (
            <div className="route-detail" style={{ lineHeight: 1.7 }}>
              给一件要好几轮才能做完的事设一个目标：内核会按轮次、token、墙钟三笔预算记账，
              用尽就停下来等你，而不是假装做完。暂停后重启栖坞不会自己接着跑。
              <div style={{ marginTop: 8 }}>
                <button className="btn ghost sm" disabled={sending} onClick={() => { setGoalOpen(true); setEvidence([]) }}><Target />设定目标</button>
              </div>
            </div>
          )}

          {!goal && goalOpen && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <textarea
                value={goalDraft}
                onChange={e => setGoalDraft(e.target.value)}
                placeholder="要达成什么，一句话，能验收。例如：把 notes/ 里的记录整理成一份周报"
                style={{ minHeight: 60 }}
                aria-label="目标"
              />
              <textarea
                value={goalAcceptance}
                onChange={e => setGoalAcceptance(e.target.value)}
                placeholder={'验收标准，一行一条（留空则完成只能由你确认）\n例如：周报文件存在\n覆盖最近七天'}
                style={{ minHeight: 56 }}
                aria-label="验收标准"
              />
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 'calc(12.5px * var(--ui-font-scale, 1))', color: 'var(--text-2)' }}>
                <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>轮次
                  <input type="number" min={1} max={50} value={goalTurns} onChange={e => setGoalTurns(Number(e.target.value) || 10)} style={{ width: 56 }} />
                </label>
                <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>分钟
                  <input type="number" min={1} max={240} value={goalMinutes} onChange={e => setGoalMinutes(Number(e.target.value) || 25)} style={{ width: 60 }} />
                </label>
                <span className="grow" />
                <button className="btn ghost sm" onClick={() => { setGoalOpen(false); setGoalDraft(''); setGoalAcceptance('') }}>取消</button>
                <button className="btn primary sm" disabled={!goalDraft.trim() || sending} onClick={() => void applyGoal('declare')}>设定</button>
              </div>
              <div className="route-detail">token 预算默认不设：多数本地后端不逐次回报用量，硬设一个数只会显示成「还剩很多」这种假话。</div>
            </div>
          )}

          {goal && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 'calc(13px * var(--ui-font-scale, 1))', lineHeight: 1.6, overflowWrap: 'anywhere' }}>{goal.objective}</div>
              {goal.acceptance.length > 0 && (
                <div className="route-detail">
                  验收 {goal.acceptance.length} 条：{goal.acceptance.join('；')}
                </div>
              )}
              {goal.acceptance.length === 0 && (
                <div className="route-detail" style={{ color: 'var(--warn)' }}>没有验收标准：内核不会替你说「目标达成」，完成只能由你确认。</div>
              )}
              <div className="metric-grid">
                <div className="metric"><div className="metric-label">轮次</div><div className="metric-value">{goal.turns.used}{goal.turns.limit ? `/${goal.turns.limit}` : ''}</div></div>
                <div className="metric"><div className="metric-label">墙钟</div><div className="metric-value" style={{ fontSize: 'calc(15px * var(--ui-font-scale, 1))' }}>{goal.minutesUsed}{goal.wallClock.limit ? `/${goal.wallClock.limit} 分` : ' 分'}</div></div>
                <div className="metric"><div className="metric-label">token</div><div className="metric-value" style={{ fontSize: 'calc(15px * var(--ui-font-scale, 1))' }}>{goal.tokens.used}{goal.tokens.limit ? `/${goal.tokens.limit}` : ''}</div></div>
                <div className="metric"><div className="metric-label">没进展</div><div className="metric-value" style={{ fontSize: 'calc(15px * var(--ui-font-scale, 1))' }}>{goal.noProgressRounds} 轮</div></div>
              </div>
              {goal.state === 'blocked' && (
                <div className="route-detail" style={{ color: 'var(--warn)', lineHeight: 1.6 }}>
                  被挡住：{goal.blockedReason}
                  <div style={{ marginTop: 4 }}>先放宽预算或改写目标再继续——直接点继续只会以同样的原因再停一次。</div>
                </div>
              )}
              {goalError && <div className="route-detail" style={{ color: 'var(--danger)' }}>{goalError}</div>}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {goal.state === 'active' && <button className="btn ghost sm" disabled={sending} onClick={() => void applyGoal('pause')}>暂停</button>}
                {(goal.state === 'paused' || goal.state === 'blocked') && (
                  <button className="btn sm" disabled={sending} onClick={() => void applyGoal('resume', { relaxBudget: goalTurns !== goal.turns.used || goal.state === 'paused' })}>继续</button>
                )}
                {goal.state !== 'complete' && (
                  <button className="btn ghost sm" disabled={sending || evidence.length !== goal.acceptance.length} onClick={() => void applyGoal('complete', { evidence })}>标记完成</button>
                )}
                <button className="btn ghost sm" disabled={sending} onClick={() => void applyGoal('clear')}>清除</button>
                <span className="grow" />
                <span className="route-detail">v{goal.version}</span>
              </div>
              {goal.acceptance.length > 0 && goal.state !== 'complete' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div className="route-detail">「标记完成」要逐条给证据——模型自己说做完了不算。</div>
                  {goal.acceptance.map((item, index) => (
                    <input
                      key={`${item}-${index}`}
                      value={evidence[index] ?? ''}
                      onChange={e => setEvidence(prev => { const next = [...prev]; next[index] = e.target.value; return next })}
                      placeholder={`证据：${item}`}
                      aria-label={`验收证据 ${index + 1}`}
                      style={{ fontSize: 'calc(12.5px * var(--ui-font-scale, 1))' }}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        <section className="inspector-card">
          <div className="inspector-title">当前模型</div>
          <div className="route-line" style={{ overflowWrap: 'anywhere' }}>{effectiveModel || (hasModels ? '未启动（去「我的模型」启动）' : '未检测到可用模型')}</div>
          <div className="route-detail">
            {windowInfo
              ? `窗口 ${windowInfo.actual ?? windowInfo.planned}${windowInfo.actual !== null && windowInfo.actual !== windowInfo.planned ? `（要的是 ${windowInfo.planned}）` : ''} · 对话预算 ${windowInfo.budget} · 单次回复上限 ${windowInfo.maxReply} · `
              : '上下文在开跑时按模型确定 · '}
            仅在本机运行 · 不调用云端 API
          </div>
          {windowInfo?.note && (
            <div className="route-detail" style={{ marginTop: 6, color: 'var(--warn)', lineHeight: 1.6 }}>{windowInfo.note}</div>
          )}
        </section>

        <section className="inspector-card">
          <div className="inspector-title">工具边界</div>
          <div className="route-detail" style={{ lineHeight: 1.7 }}>
            读写只限工作目录；读操作直接放行，写文件、改文件与执行命令逐次确认；命令只走随包白名单，不支持管道与拼接。编译与测试可以放后台跑，任务结束时还在跑的一律回收。
          </div>
        </section>
        </div>
      </aside>
      )}

      {sessionMenu && (() => {
        const target = sessions.find(session => session.id === sessionMenu.id)
        if (!target) return null
        return createPortal(
          <div
            ref={sessionMenuRef}
            className={`session-menu${sessionMenu.above ? ' above' : ''}`}
            style={{ left: sessionMenu.left, top: sessionMenu.top }}
            role="menu"
            aria-label="会话操作"
          >
            <button type="button" role="menuitem" onClick={() => { setSessionMenu(null); void togglePin(target) }}>
              <Pin />{target.pinned ? '取消置顶' : '置顶'}
            </button>
            <button type="button" role="menuitem" onClick={() => { setSessionMenu(null); void setSessionArchived(target, !target.archived) }}>
              {target.archived ? <ArchiveRestore /> : <Archive />}{target.archived ? '取消归档' : '归档'}
            </button>
            <button type="button" role="menuitem" onClick={() => { setSessionMenu(null); startRename(target) }}>
              <Pencil />重命名
            </button>
            <div className="session-menu-sep" />
            <button type="button" role="menuitem" className="danger"
              onClick={() => { setSessionMenu(null); void deleteSession(target.id) }}>
              <Trash2 />删除会话
            </button>
          </div>,
          document.body,
        )
      })()}

      <ConfirmDialog request={confirm} onDecide={decide} />
    </div>
  )
})

/** Agent 的确认卡：遮罩与卡片各走一条与换页同步的曲线；退场播完才卸载，期间不可点、沿用最后一次的内容。 */
function ConfirmDialog({ request, onDecide }: {
  request: AgentConfirm | null
  onDecide: (allow: boolean, scope: 'once' | 'session') => unknown
}) {
  const [setRef, present, leaving] = useSurfaces(request !== null, { from: 'none' }, { from: 'translateY(10px) scale(.98)' })
  const last = useRef<AgentConfirm | null>(null)
  if (request) last.current = request
  if (!present || !last.current) return null
  const current = last.current
  return createPortal(
    <div
      ref={setRef(0)}
      inert={leaving}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,.32)', display: 'flex',
        alignItems: 'center', justifyContent: 'center', zIndex: 40,
      }}>
      <div
        ref={setRef(1)}
        style={{
          width: 'min(560px, 92vw)', background: 'var(--surface-raised)', borderRadius: 'calc(14px * var(--radius-scale, 1))',
          padding: '18px 20px', boxShadow: '0 18px 48px rgba(0,0,0,.22)',
        }}>
        <div style={{ fontWeight: 600, fontSize: 'calc(15px * var(--ui-font-scale, 1))', marginBottom: 8 }}>{current.title}</div>
        <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 'calc(12.5px * var(--ui-font-scale, 1))', margin: '0 0 14px', color: 'var(--text-2)', maxHeight: '38vh', overflow: 'auto' }}>{current.detail}</pre>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button className="btn ghost sm" onClick={() => { void onDecide(false, 'once') }}>拒绝</button>
          {current.kind !== 'execute' && (
            <button className="btn ghost sm" onClick={() => { void onDecide(true, 'session') }}>本会话都允许</button>
          )}
          <button className="btn primary sm" onClick={() => { void onDecide(true, 'once') }}>允许一次</button>
        </div>
      </div>
    </div>,
    // 模态框必须挂在 body 上：祖先带 transform（换页在途时整条车厢都在平移）时，
    // CSS 会把 position:fixed 的包含块从视口改成那个祖先，框的位置就会跟着动画走。
    document.body,
  )
}
