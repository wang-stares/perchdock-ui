import { Fragment, memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Archive, ArchiveRestore, ArrowUp, Bot, Boxes, Brain, Check, ChevronDown, ChevronRight, CircleStop, Download, Folder, FolderTree, Globe, Lock, Loader2, MessageSquarePlus, MoreHorizontal, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Pencil, Pin, Play, Plug, Plus, Power, Search, Shield, ShieldCheck, Sparkles, Target, Trash2, Upload, X } from 'lucide-react'
import { surface, surfaceReset, useSurfaces } from '../motion/surface'
import { whenMorphSettled } from '../motion/sweep'
import { usePageActivation, isPageParked } from '../motion/page'
import { agentApi, api, streamAgent, streamChat } from '../api'
import { ModeSwitch } from '../components/ModeSwitch'
import { WorkspacePanel } from '../components/WorkspacePanel'
import { BrowserPane } from '../components/BrowserPane'
import { MarkdownBody } from '../components/MarkdownBody'
import { ThinkingRow, WorkTimeline } from '../components/WorkTimeline'
import type { AgentProfileId, AgentConfirm, AgentSkillInfo, GoalSnapshot, AgentEvent, AgentMemoryInfo, AgentWindowInfo, AgentTodoItem, AgentToolItem, ChatModels, ChatResult, ChatImagePayload, StoredSession, StoredTurn, WorkDisplayMode } from '../types'

type PermissionMode = 'allow' | 'confirm' | 'plan'
/** 思考强度档位：控制模型「想多久」而不是回答写多长；后端换算成思考 token 预算。 */
type ThinkingLevel = 'off' | 'low' | 'medium' | 'high' | 'auto'
type ComposerMenu = 'project' | 'permission' | 'skill' | 'plugin' | 'model' | null
type RightView = 'overview' | 'workspace' | 'browser' | 'memory'

const THINKING_LEVELS: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'auto']
const THINKING_LABELS: Record<ThinkingLevel, string> = { off: '关', low: '低', medium: '中', high: '高', auto: '自动' }
const THINKING_NOTES: Record<ThinkingLevel, string> = {
  off: '不思考，直接回答（最快）',
  low: '先想一小段再答（约 512 token）',
  medium: '适中思考（约 1024 token）',
  high: '想得更久再答（约 2048 token）',
  auto: '不设上限，沿用模型默认（推荐）',
}
const PERMISSION_META: Record<PermissionMode, { label: string; note: string }> = {
  allow: { label: '全部允许', note: '工作区内读写与常规命令自动放行；危险操作仍被安全规则拦截，用户 ask 规则与交计划仍需确认' },
  confirm: { label: '写入需确认', note: '每次写文件、改文件、执行命令都先弹确认' },
  plan: { label: '只读计划', note: '先看再给计划，这一步不会改文件' },
}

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

// 三栏自由调宽：左侧会话、对话、右侧工作区都按住分隔条连续拖动（不吸档、不跳固定档位）。
// 只保留保证内容可用的物理下限；上限由当前窗口剩下的空间实时算，窗口变宽后回到用户拖出的宽度。
const SESSIONS_MIN_WIDTH = 160
const SESSIONS_DEFAULT_WIDTH = 220
const SESSIONS_COLLAPSED_WIDTH = 46
const SESSIONS_MAX_STORED = 1200
const INSPECTOR_MIN_WIDTH = 240
const INSPECTOR_DEFAULT_WIDTH = 340
const INSPECTOR_MAX_STORED = 2400
const INSPECTOR_RAIL_WIDTH = 52
const CHAT_MIN_WIDTH = 320
const CHAT_SPLITTER_WIDTH = 10 // 分隔条自身宽度；它现在浮在 16px 栅格空隙里，不再单独占一列
const CHAT_COLUMN_GAP_FALLBACK = 16

function clampWidth(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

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


function memoryTime(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/** 记忆区正文：你让我记住的（可逐条忘掉）+ 会话记忆（程序核实过的进度）。右栏「记忆」页签独占。 */
function MemoryBody({ memory, sending, onForgetNote, onForgetSession }: {
  memory: AgentMemoryInfo | null
  sending: boolean
  onForgetNote: (scope: 'workspace' | 'global', text: string) => void
  onForgetSession: (key: string) => void
}) {
  const noteCount = (memory?.notes.workspace.length || 0) + (memory?.notes.global.length || 0)
  return (
    <div className="memory-body">
      <div>
        <div className="memory-head">
          <span>你让我记住的</span>
          {noteCount > 0 && <span className="memory-count">{noteCount}</span>}
        </div>
        {noteCount === 0
          ? <div className="route-detail">还没有；以「记住：……」开头发一句就会长期记住。</div>
          : (
            <div className="memory-list">
              {memory!.notes.workspace.map((text, index) => (
                <div key={`w-${index}`} className="memory-row">
                  <span className="memory-scope">本目录</span>
                  <span className="memory-text">{text}</span>
                  <button type="button" className="btn ghost icon sm" aria-label="忘掉这条" disabled={sending} onClick={() => onForgetNote('workspace', text)}><X /></button>
                </div>
              ))}
              {memory!.notes.global.map((text, index) => (
                <div key={`g-${index}`} className="memory-row">
                  <span className="memory-scope">所有项目</span>
                  <span className="memory-text">{text}</span>
                  <button type="button" className="btn ghost icon sm" aria-label="忘掉这条" disabled={sending} onClick={() => onForgetNote('global', text)}><X /></button>
                </div>
              ))}
            </div>
          )}
      </div>
      <div className="divider" />
      <div>
        <div className="memory-head">
          <span>会话记忆</span>
          {memory?.sessions.length ? <span className="memory-count">{memory.sessions.length}</span> : null}
        </div>
        {!memory?.sessions.length
          ? <div className="route-detail">还没有；做过一次任务之后会出现。</div>
          : (
            <div className="memory-list">
              {memory!.sessions.slice(0, 6).map(item => (
                <details key={item.key} className="memory-session">
                  <summary className="memory-session-head">
                    <span className="memory-session-task" data-tip={item.task}>{item.task || '（没有记下任务）'}</span>
                    <span className="memory-session-time">{memoryTime(item.updatedAt)}</span>
                    <button
                      type="button"
                      className="btn ghost icon sm"
                      aria-label="删掉这份会话记忆"
                      disabled={sending}
                      onClick={event => { event.preventDefault(); onForgetSession(item.key) }}
                    ><X /></button>
                  </summary>
                  <div className="memory-session-body">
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
  )
}

// 对话页是全应用最重的一页：下载轮询、toast、更新检查都会引起 App 重渲染。
// 这里用 memo 把它隔开——只要 agent 与四项偏好没变，父级重渲染不再带着整页消息一起重算。
export const ChatPage = memo(function ChatPage({ toast, agent, sendKey, chatFontSize, chatWrapLong, announce, workDisplay = 'normal', onOpenLibrary, onOpenModels, onGuideChat, onGuideWorkspace, onBusyChange }: {
  toast: (message: string) => void
  // 5.1.0 起只有一个统一 Agent，本页固定使用统一形态。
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
  /** AI 正在工作（发送中）时通知 App，用于拦截页面切换；结束或卸载时复位。 */
  onBusyChange?: (busy: boolean) => void
}) {
  const [sessions, setSessions] = useState<StoredSession[]>([])
  const [activeId, setActiveId] = useState<string>('')
  // 会话级工作区：切会话先等服务端切好当前工作区，再让右栏工作区面板读目录
  const [workspaceReady, setWorkspaceReady] = useState(false)
  const [workspaceEpoch, setWorkspaceEpoch] = useState(0)
  const workspaceSeq = useRef(0)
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
  // 会话列：可折叠成窄图标条，也可在展开时按住右侧分隔条连续调宽（宽度记在本地）。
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

  // 收起会话列、切会话时，行菜单都不该留在屏幕上。
  useEffect(() => { setSessionMenu(null) }, [agent, sessionsCollapsed, activeId])
  const [input, setInput] = useState('')
  const [images, setImages] = useState<AttachedImage[]>([])
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const cmdMenuRef = useRef<HTMLDivElement | null>(null)
  const [sending, setSending] = useState(false)
  // 把「AI 正在工作」同步给 App：工作期间左侧页面切换会被拦截并提示，避免卸载 ChatPage 取消当前执行。
  useEffect(() => {
    onBusyChange?.(sending)
  }, [sending, onBusyChange])
  useEffect(() => () => { onBusyChange?.(false) }, [onBusyChange])
  // 正在撤销的锚点下标；null = 没有撤销在进行。
  const [undoing, setUndoing] = useState<number | null>(null)
  const [streamText, setStreamText] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<ChatResult | null>(null)
  // 后端这次实际留给历史的 token 预算：以前界面写死 8192，后端窗口小的时候显示的数会比真正能用的大。
  const [contextBudget, setContextBudget] = useState(8192)
  const [loading, setLoading] = useState(true)
  // 默认就是任务模式：打开工作区、发任务都能直接让 agent 读写文件；纯聊天用 /对话 专门切换。
  const [agentMode, setAgentMode] = useState(true)
  // 统一 Agent 的固定形态 id；这里留一个同名局部量，是为了不改下面几十处引用。
  const profile = agent
  // 斜杠命令：输入框里打「/」弹命令表，模式切换与附图都从这里走，底部不再摆一排控件。
  const [cmdIndex, setCmdIndex] = useState(0)
  const [cmdOpen, setCmdOpen] = useState(false)
  // 权限三档：全部允许（默认，普通读写/命令自动放行，规则守卫与交计划仍确认）/ 写入需确认 / 只读计划。
  const [permissionMode, setPermissionModeState] = useState<PermissionMode>(() => {
    try {
      const saved = localStorage.getItem('tianshu.agentPermission')
      if (saved === 'allow' || saved === 'confirm' || saved === 'plan') return saved
      return localStorage.getItem('tianshu.agentPlanOnly') === '1' ? 'plan' : 'allow'
    } catch { return 'allow' }
  })
  const planOnly = permissionMode === 'plan'
  function setPermissionMode(next: PermissionMode) {
    setPermissionModeState(next)
    try {
      localStorage.setItem('tianshu.agentPermission', next)
      localStorage.setItem('tianshu.agentPlanOnly', next === 'plan' ? '1' : '0')
    } catch { /* 忽略存储失败 */ }
  }
  // 思考强度：关 / 低 / 中 / 高 / 自动，默认自动（= 不加限制，行为与以前一致）。
  const [thinkingLevel, setThinkingLevelState] = useState<ThinkingLevel>(() => {
    try {
      const saved = localStorage.getItem('tianshu.agentThinking')
      if (saved && (THINKING_LEVELS as string[]).includes(saved)) return saved as ThinkingLevel
    } catch { /* 忽略存储失败 */ }
    return 'auto'
  })
  function setThinkingLevel(next: ThinkingLevel) {
    setThinkingLevelState(next)
    try { localStorage.setItem('tianshu.agentThinking', next) } catch { /* 忽略存储失败 */ }
  }
  // 输入框底栏胶囊菜单：同一时间只开一个，点外面 / Esc / 切会话收起。
  const [composerMenu, setComposerMenu] = useState<ComposerMenu>(null)
  const [skills, setSkills] = useState<AgentSkillInfo[]>([])
  const [selectedSkill, setSelectedSkill] = useState('')
  const [workspaceRoot, setWorkspaceRoot] = useState('')
  const selectedSkillMeta = skills.find(skill => skill.name === selectedSkill)

  useEffect(() => {
    if (!composerMenu) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('[data-composer-menu-trigger], [data-composer-menu]')) return
      setComposerMenu(null)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setComposerMenu(null) }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [composerMenu])
  useEffect(() => { setComposerMenu(null) }, [activeId, agentMode])

  // 技能列表跟着会话工作区走（内置 + 工作区 .tianshu/skills）。
  useEffect(() => {
    if (!agentMode || !workspaceReady) return
    let stopped = false
    agentApi.skills(activeId || undefined)
      .then(res => {
        if (stopped) return
        const list = res.skills || []
        setSkills(list)
        setSelectedSkill(prev => prev && list.some(skill => skill.name === prev) ? prev : '')
      })
      .catch(() => { if (!stopped) setSkills([]) })
    return () => { stopped = true }
  }, [agentMode, activeId, workspaceReady, workspaceEpoch])

  // 底栏「项目」提示里展示当前工作区根目录；右栏工作区改动后跟着刷新。
  useEffect(() => {
    if (!workspaceReady) return
    let stopped = false
    api.workspaceInfo()
      .then(info => { if (!stopped) setWorkspaceRoot(info.root || '') })
      .catch(() => { /* 读不到根目录时保留空提示 */ })
    return () => { stopped = true }
  }, [workspaceReady, workspaceEpoch, activeId])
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
  // 右栏四个视图：概览 / 工作区 / 浏览器 / 记忆。浏览器与工作区、记忆并列，不再挤在工作区页签里。
  const [rightView, setRightView] = useState<RightView>(() => {
    try {
      const saved = localStorage.getItem('perchdock.rightView')
      return saved === 'workspace' || saved === 'browser' || saved === 'memory' ? saved : 'overview'
    } catch { return 'overview' }
  })
  const [sessionsWidth, setSessionsWidth] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem('perchdock.sessionsWidth') ?? 0)
      return raw >= SESSIONS_MIN_WIDTH && raw <= SESSIONS_MAX_STORED ? raw : SESSIONS_DEFAULT_WIDTH
    } catch { return SESSIONS_DEFAULT_WIDTH }
  })
  // 右栏可拖宽、可折成图标条：不再写死 300..760，拖动时的实际上限由窗口剩余空间实时计算。
  const [inspectorWidth, setInspectorWidth] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem('perchdock.inspectorWidth') ?? 0)
      return raw >= INSPECTOR_MIN_WIDTH && raw <= INSPECTOR_MAX_STORED ? raw : INSPECTOR_DEFAULT_WIDTH
    } catch { return INSPECTOR_DEFAULT_WIDTH }
  })
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() => {
    try { return localStorage.getItem('perchdock.inspectorOpen') !== '0' } catch { return true }
  })
  // 窄窗（最小 980）放不下右栏时改成抽屉：覆盖在对话区上方，不挤栅格，也不再把入口禁用。
  // drawerOpen 本身不持久化——窗口回到宽屏时它会自动并回右栏。
  const [drawerOpen, setDrawerOpen] = useState(false)
  const resizeRef = useRef<{ target: 'sessions' | 'inspector'; startX: number; startWidth: number } | null>(null)
  const resizeWidthRef = useRef<number | null>(null)

  function persistSessionsWidth(width: number) {
    try {
      localStorage.setItem('perchdock.sessionsWidth', String(Math.round(clampWidth(width, SESSIONS_MIN_WIDTH, SESSIONS_MAX_STORED))))
    } catch { /* 隐私模式忽略 */ }
  }

  function persistInspector(width: number, open: boolean) {
    try {
      localStorage.setItem('perchdock.inspectorWidth', String(Math.round(clampWidth(width, INSPECTOR_MIN_WIDTH, INSPECTOR_MAX_STORED))))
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
  // 目标条默认只给一行摘要；详情（验收清单、证据、预算、动作）按需展开，不占首屏。
  const [goalDetail, setGoalDetail] = useState(false)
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
  // 思考增量也先写 ref、按 32ms 合帧：一个 token 一次 setState 会让整个消息区每帧重渲染。
  const thinkingBuf = useRef('')
  const thinkingTimer = useRef<number | null>(null)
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
      if (thinkingBuf.current) setRunThinking(thinkingBuf.current)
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

  /** 思考增量同样 30 次/秒合帧（buf 里始终是最新全文）；拖动选区期间只攒缓冲，收守卫时一次补齐。 */
  function pushRunThinking(next: string) {
    thinkingBuf.current = next
    if (selectingRef.current) return
    if (thinkingTimer.current !== null) return
    thinkingTimer.current = window.setTimeout(() => {
      thinkingTimer.current = null
      if (selectingRef.current) return
      setRunThinking(thinkingBuf.current)
    }, 32)
  }

  /** 新一轮开始 / 切换会话时清空：定时器与缓冲一起清，上一轮的思考不会补到下一轮。 */
  function clearRunThinking() {
    if (thinkingTimer.current !== null) { window.clearTimeout(thinkingTimer.current); thinkingTimer.current = null }
    thinkingBuf.current = ''
    setRunThinking('')
  }

  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions
  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId
  const activationSeq = useRef(0)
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
          ? '统一 Agent 会读写工作区里的文件、整理文档与表格、按白名单执行命令。默认「全部允许」：普通读写与命令自动放行，危险操作仍被安全规则拦截；底栏可切到「写入需确认」或「只读计划」。编译与测试可以放后台跑，期间继续做别的。'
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
    let cancelWait: (() => void) | null = null
    async function boot() {
      let outcome: { list: Awaited<ReturnType<typeof api.sessions>>; chatModels: ChatModels } | null = null
      let bootError = ''
      try {
        const [list, chatModels] = await Promise.all([api.sessions(agent), api.chatModels()])
        if (!alive) return
        outcome = { list, chatModels }
      } catch (e) {
        if (!alive) return
        bootError = e instanceof Error ? e.message : '对话内核未启动'
      }
      if (!alive) return
      const apply = () => {
        if (!alive) return
        if (bootError || !outcome) {
          setError(bootError)
          setLoading(false)
          return
        }
        const { list, chatModels } = outcome
        const openSessions = list.sessions.filter(session => !session.archived)
        const pick = list.lastSessionId && openSessions.some(s => s.id === list.lastSessionId)
          ? list.lastSessionId
          : openSessions[0]?.id
        // 首访过场期间先把会话/历史留到转场结束再渲染，并用 startTransition 把几十条 Markdown
        // 的解析切到后台并发渲染（每条 4–5ms 一片），不要在 300ms 缩放动画里阻塞整帧。
        startTransition(() => {
          setSessions(list.sessions)
          setModels(chatModels)
          setLoaded(chatModels.loaded ?? [])
          if (pick) {
            setActiveId(pick)
            const found = openSessions.find(s => s.id === pick)
            setMessages(found ? toUi(found.turns) : [])
          } else {
            setWorkspaceReady(true)
            setWorkspaceEpoch(v => v + 1)
          }
          setLoading(false)
        })
        if (chatModels.busy) toast(`内核正在${chatModels.busy}，完成后刷新就会看到运行态`)
        if (pick) void activateSessionWorkspace(pick)
      }
      cancelWait = whenMorphSettled(apply)
    }
    void boot()
    return () => {
      alive = false
      cancelWait?.()
    }
  }, [])

  // 保活页面重新回到台上时静默核对一次会话与运行态（不重置输入、不闪 loading，也不在转场动画里改 DOM）。
  usePageActivation('chat', () => {
    const seq = ++activationSeq.current
    void (async () => {
      try {
        const [list, chatModels] = await Promise.all([api.sessions(agent), api.chatModels()])
        if (seq !== activationSeq.current) return
        whenMorphSettled(() => {
          if (seq !== activationSeq.current || isPageParked('chat')) return
          const prevSessions = sessionsRef.current
          const sameSessions = JSON.stringify(prevSessions) === JSON.stringify(list.sessions)
          const activeNow = activeIdRef.current
          const prevActiveSession = prevSessions.find(session => session.id === activeNow)
          const nextActiveSession = list.sessions.find(session => session.id === activeNow)
          const turnsChanged = !!nextActiveSession && JSON.stringify(prevActiveSession?.turns ?? []) !== JSON.stringify(nextActiveSession.turns ?? [])
          const sameModels = JSON.stringify(models) === JSON.stringify(chatModels)
          const nextLoaded = chatModels.loaded ?? []
          const sameLoaded = JSON.stringify(loaded) === JSON.stringify(nextLoaded)
          if (sameSessions && !turnsChanged && sameModels && sameLoaded) return
          startTransition(() => {
            if (!sameSessions) setSessions(list.sessions)
            if (turnsChanged && nextActiveSession) {
              stickToBottom.current = true
              setMessages(toUi(nextActiveSession.turns))
            }
            if (!sameModels) setModels(chatModels)
            if (!sameLoaded) setLoaded(nextLoaded)
          })
        })
      } catch { /* 刷新失败保持现有会话即可 */ }
    })()
  })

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

  /**
   * 切到某个会话时调用：服务端把全局工作区切到该会话记住的那一份（空 = 跟随默认工作区）。
   * 切完才让右栏读目录，并在切回成功时重读该会话的目标与当前工作区记忆。
   */
  async function activateSessionWorkspace(sessionId: string) {
    const seq = ++workspaceSeq.current
    setWorkspaceReady(false)
    if (sessionId) {
      try {
        const result = await api.activateSession(sessionId)
        if (seq !== workspaceSeq.current) return
        if (!result.ok) toast(result.error || '切换工作区失败')
        else if (result.warning) toast(result.warning)
      } catch (e) {
        if (seq !== workspaceSeq.current) return
        toast(e instanceof Error ? e.message : '切换工作区失败')
      }
    }
    if (seq !== workspaceSeq.current) return
    setWorkspaceReady(true)
    setWorkspaceEpoch(v => v + 1)
    if (sessionId) {
      void loadGoal(sessionId)
      void loadMemory()
    }
  }

  function handleWorkspaceChanged(session: StoredSession) {
    setSessions(prev => prev.map(item => item.id === session.id ? session : item))
    setWorkspaceEpoch(v => v + 1)
    void loadGoal(session.id)
    void loadMemory()
  }

  /** 工作区按钮在没有活动会话时先建一个，再把这个新会话交给面板去设置工作区。 */
  async function ensureSessionForWorkspace(): Promise<string> {
    try {
      const session = await api.createSession('新会话', agent)
      setSessions(prev => [session, ...prev])
      setActiveId(session.id)
      setApprovedPlan('')
      setGoal(null)
      stickToBottom.current = true
      setMessages([])
      setResult(null)
      setError('')
      setTimeline([])
      setProcessAt(-1)
      setTodo([])
      return session.id
    } catch (e) {
      toast(e instanceof Error ? e.message : '新建会话失败')
      return ''
    }
  }

  async function loadMemory() {
    try { setMemory(await agentApi.memory()) } catch { /* 读不到不影响任务执行 */ }
  }

  async function forgetNote(scope: 'workspace' | 'global', text: string) {
    try { await agentApi.forgetNote(scope, text); await loadMemory() } catch (e) { toast(e instanceof Error ? e.message : '没有删掉') }
  }

  async function forgetSessionMemory(key: string) {
    try { await agentApi.forgetSession(key); await loadMemory() } catch (e) { toast(e instanceof Error ? e.message : '没有删掉') }
  }

  function startResize(target: 'sessions' | 'inspector', startWidth: number, event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault()
    resizeRef.current = { target, startX: event.clientX, startWidth }
    resizeWidthRef.current = startWidth
    // 把当前可视宽度落成新起点：之前因窗口窄被临时压窄的宽度不会在拖出余量时突然跳一下。
    if (target === 'sessions') setSessionsWidth(startWidth)
    else setInspectorWidth(startWidth)
    layoutRef.current?.classList.add('is-resizing')
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveResize(event: React.PointerEvent<HTMLDivElement>) {
    const drag = resizeRef.current
    if (!drag) return
    if (drag.target === 'sessions') {
      if (sessionsCollapsed) return
      const free = docked
        ? Math.max(0, layoutW - layoutGap * 2)
        : Math.max(0, layoutW - layoutGap * 2 - INSPECTOR_RAIL_WIDTH)
      const other = docked ? effectiveInspectorWidth : 0
      const max = Math.max(SESSIONS_MIN_WIDTH, free - CHAT_MIN_WIDTH - other)
      const next = clampWidth(drag.startWidth + event.clientX - drag.startX, SESSIONS_MIN_WIDTH, max)
      resizeWidthRef.current = next
      setSessionsWidth(next)
      return
    }
    // 右栏只在并排停靠时出现分隔条：上限是窗口剩余空间扣掉左栏与对话最小宽，不再封顶 760。
    const free = Math.max(0, layoutW - layoutGap * 2)
    const max = Math.max(INSPECTOR_MIN_WIDTH, free - CHAT_MIN_WIDTH - effectiveSessionsWidth)
    const next = clampWidth(drag.startWidth + drag.startX - event.clientX, INSPECTOR_MIN_WIDTH, max)
    resizeWidthRef.current = next
    setInspectorWidth(next)
  }

  function endResize(event: React.PointerEvent<HTMLDivElement>) {
    const drag = resizeRef.current
    if (!drag) return
    resizeRef.current = null
    layoutRef.current?.classList.remove('is-resizing')
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    } catch { /* 指针已释放 */ }
    const width = resizeWidthRef.current ?? drag.startWidth
    resizeWidthRef.current = null
    if (drag.target === 'sessions') persistSessionsWidth(width)
    else persistInspector(width, inspectorOpen)
  }

  function resetSessionsWidth() {
    setSessionsWidth(SESSIONS_DEFAULT_WIDTH)
    persistSessionsWidth(SESSIONS_DEFAULT_WIDTH)
  }

  function resetInspectorWidth() {
    setInspectorWidth(INSPECTOR_DEFAULT_WIDTH)
    persistInspector(INSPECTOR_DEFAULT_WIDTH, inspectorOpen)
  }

  function changeRightView(next: RightView) {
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
      // 同一会话的普通刷新（例如跑完一轮）不重置工作区面板；换会话才重新激活对应工作区。
      if (pick !== activeId || !workspaceReady) void activateSessionWorkspace(pick)
      else void loadGoal(pick)
      const found = openSessions.find(s => s.id === pick)
      stickToBottom.current = true
      setMessages(found ? toUi(found.turns) : [])
      // 会话的第一条发出去之后才绑上模型，所以发完还要刷一次运行态；不刷状态条会停在「未启动」。
      try { setLoaded((await api.chatModels()).loaded ?? []) } catch { /* 刷不到就维持上一次读数，不拦发送 */ }
    } catch { /* list refresh is non-fatal */ }
  }

  async function createSession() {
    if (sending) { toast('AI 正在工作中，完成或先停止后再新建会话'); return }
    try {
      const session = await api.createSession('新会话', agent)
      setSessions(prev => [session, ...prev])
      setActiveId(session.id)
      setApprovedPlan('')
      setGoal(null)
      void activateSessionWorkspace(session.id)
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
    if (sending) { toast('AI 正在工作中，完成或先停止后再切换会话'); return }
    setSessionMenu(null)
    setActiveId(session.id)
    setGoal(null)
    setGoalError('')
    // 换会话先把当前工作区切到那个会话记住的那一份，再读它的目标与文件。
    void activateSessionWorkspace(session.id)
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
          void activateSessionWorkspace('')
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
        clearRunThinking()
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
        // 模型边想边推（32ms 合帧）：以前整段等到 done 才有，界面看着像卡住。
        pushRunThinking(thinkingBuf.current + event.text)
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
        // 兜底：增量帧一个都没到（例如接上了只带终稿的旧后端）时，用 done 里带的整段思考补上，
        // 不让「思考过程」一片空白。已经流式展示过的以流式文本为准，不重设。
        if (event.thinking && thinkingBuf.current.length === 0) {
          thinkingBuf.current = event.thinking
          setRunThinking(event.thinking)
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
    let createdHere = false
    if (!sessionId) {
      try {
        const created = await api.createSession(content.slice(0, 24) || '图片消息', agent)
        sessionId = created.id
        createdHere = true
        setSessions(prev => [created, ...prev])
        setActiveId(created.id)
      } catch (e) {
        setError(e instanceof Error ? e.message : '新建会话失败')
        return
      }
    }
    // 新会话沿用最近一次的工作区；发消息前先让服务端的当前工作区与它对齐，agent 才会在正确的目录里干活。
    if (createdHere) await activateSessionWorkspace(sessionId)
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
    clearRunThinking()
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
        // 技能只作为本轮请求字段传给后端注入，不改写 content，避免引导句写进用户消息历史。
        await streamAgent({ sessionId, model: effectiveModel, content, profile, planOnly: followPlan ? false : planOnly, followPlan, allowAll: permissionMode === 'allow', thinking: thinkingLevel, images: imagePayload.length ? imagePayload : undefined, skills: selectedSkill ? [selectedSkill] : undefined }, event => {
          if (event.type === 'text') assembled += event.text
          handleAgentEvent(event)
        }, controller.signal)
      } else {
        await streamChat({ sessionId, model: effectiveModel, content, images: imagePayload.length ? imagePayload : undefined, thinking: thinkingLevel }, chunk => {
          if (chunk.type === 'delta' && chunk.text) {
            assembled += chunk.text
            pushStreamText(assembled)
          } else if (chunk.type === 'thinking' && chunk.text) {
            // 纯对话也边想边显示：思考过程挂在过程块里，正文照旧走流式气泡。
            pushRunThinking(thinkingBuf.current + chunk.text)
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
            // 终稿已带着整段思考进了消息（上面的 ThinkingRow 会显示），过程块里的那份要撤掉，免得同屏两处。
            clearRunThinking()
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
    if (thinkingTimer.current !== null) window.clearTimeout(thinkingTimer.current)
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
    return {
      events: messages.length,
      context: `${Math.round(context / 4)} / ${contextBudget}`,
      tools: timeline.length,
    }
  }, [messages, input, timeline])

  // ── 斜杠命令 ──────────────────────────────────────────────────────
  // 只在输入框以「/」开头时出现；选中后执行动作并清空输入框，不会把「/任务」当消息发出去。
  const switchMode = useCallback((next: boolean) => {
    if (next === agentMode) return
    setAgentMode(next)
    setTimeline([])
    setProcessAt(-1)
    setTodo([])
  }, [agentMode])

  type SlashCommand = { id: string; name: string; hint: string; keywords: string; active: boolean; disabled?: boolean; run: () => void }
  const skillCommands = useMemo<SlashCommand[]>(() => skills.map(skill => {
    const slash = (skill.slash || skill.name).trim()
    const title = skill.title || skill.name
    return {
      id: `skill-${skill.name}`,
      name: `/${slash}`,
      hint: `${title}${skill.category ? ` · ${skill.category}` : ''}：${skill.description}`,
      keywords: [skill.name, slash, skill.title, skill.category, skill.source === 'builtin' ? '内置技能' : '工作区技能', '技能', 'skill', ...(skill.triggers || [])].filter(Boolean).join(' '),
      active: selectedSkill === skill.name,
      run: () => {
        if (!agentMode) switchMode(true)
        setSelectedSkill(prev => prev === skill.name ? '' : skill.name)
      },
    }
  }), [skills, selectedSkill, agentMode, switchMode])

  const commands = useMemo<SlashCommand[]>(() => [
    {
      id: 'task',
      name: '/任务',
      hint: '默认模式：由 agent 分步执行，会读写文件',
      keywords: '任务 agent 执行 task',
      active: agentMode,
      run: () => switchMode(true),
    },
    {
      id: 'chat',
      name: '/对话',
      hint: '专门聊天，不碰文件；需要改文件再打 /任务 切回',
      keywords: '对话 聊天 chat',
      active: !agentMode,
      run: () => switchMode(false),
    },
    {
      id: 'image',
      name: '/图片',
      hint: images.length >= MAX_IMAGES ? `已到上限 ${MAX_IMAGES} 张` : `附图让模型看看（最多 ${MAX_IMAGES} 张）`,
      keywords: '图片 附图 上传 image',
      active: false,
      disabled: images.length >= MAX_IMAGES,
      run: () => imageInputRef.current?.click(),
    },
    {
      id: 'goal',
      name: '/目标',
      hint: goal ? '展开目标详情：验收清单、证据与预算' : '给一件要好几轮才能做完的事设个目标',
      keywords: '目标 验收 预算 goal',
      active: !!goal,
      run: () => { if (goal) setGoalDetail(true); else { setGoalOpen(true); setEvidence([]) } },
    },
    ...skillCommands,
  ], [agentMode, switchMode, images.length, goal, skillCommands])

  // 只认输入框开头的「/」：正文中途出现的斜杠（路径、日期）不该弹命令表。
  const cmdQuery = input.startsWith('/') ? input.slice(1).trim().toLowerCase() : null
  const cmdMatches = useMemo(() => {
    if (cmdQuery === null) return []
    if (!cmdQuery) return commands
    // 命令名精确/前缀命中排在关键词命中前：输入 `/写作` 时先选中「写作与润色」，
    // 不要因为分类关键词同为「写作」而被排在前面的会议纪要抢走回车。
    return commands
      .map((item, order) => {
        const name = item.name.replace(/^\//, '').toLowerCase()
        const haystack = `${item.name} ${item.keywords}`.toLowerCase()
        if (!haystack.includes(cmdQuery)) return null
        const score = name === cmdQuery ? 0 : name.startsWith(cmdQuery) ? 1 : name.includes(cmdQuery) ? 2 : 3
        return { item, score, order }
      })
      .filter((entry): entry is { item: SlashCommand; score: number; order: number } => entry !== null)
      .sort((a, b) => a.score - b.score || a.order - b.order)
      .map(entry => entry.item)
  }, [cmdQuery, commands])

  useEffect(() => { setCmdOpen(cmdQuery !== null) }, [cmdQuery])
  useEffect(() => { setCmdIndex(0) }, [cmdQuery])
  useEffect(() => {
    if (!cmdOpen) return
    const active = cmdMenuRef.current?.querySelector<HTMLElement>(`[data-cmd-index="${cmdIndex}"]`)
    active?.scrollIntoView({ block: 'nearest' })
  }, [cmdOpen, cmdIndex, cmdQuery])

  const runCommand = useCallback((index: number) => {
    const item = cmdMatches[index]
    if (!item || item.disabled) return
    // 先执行再清空：文件选择器必须在用户手势的那一帧里发起，延后会被浏览器静默拒绝。
    item.run()
    setInput('')
    setCmdOpen(false)
  }, [cmdMatches])

  // 可用宽度直接量对话页栅格本身：窗口变宽变窄、左侧导航展开/收起都会走 ResizeObserver 立即反映，
  // 不再靠「窗口宽 - 估算的导航/留白」去猜，也不会和栅格实际列宽对不上。
  const [layoutW, setLayoutW] = useState<number>(() => {
    if (typeof window === 'undefined') return 1000
    return Math.max(0, Math.round(window.innerWidth - 244))
  })
  const [layoutGap, setLayoutGap] = useState<number>(CHAT_COLUMN_GAP_FALLBACK)
  useEffect(() => {
    const layout = layoutRef.current
    if (!layout) return
    const measure = () => {
      const nextW = Math.round(layout.clientWidth)
      const gapRaw = parseFloat(getComputedStyle(layout).columnGap)
      const nextGap = Number.isFinite(gapRaw) && gapRaw > 0 ? gapRaw : CHAT_COLUMN_GAP_FALLBACK
      setLayoutW(prev => (prev === nextW ? prev : nextW))
      setLayoutGap(prev => (prev === nextGap ? prev : nextGap))
    }
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(layout)
    window.addEventListener('resize', measure)
    const timer = window.setTimeout(measure, 300)   // 首帧样式还没落定，补量一次
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); window.clearTimeout(timer) }
  }, [])

  // 右栏只有给三栏都留出最低可用宽度时才并排停靠；放不下就改抽屉浮层。
  // 左栏 / 右栏都可连续拖宽：可视宽度会被当前窗口余量实时夹住，但不改写用户存的偏好（窗口变宽就恢复）。
  const inspectorFits = layoutW >= SESSIONS_MIN_WIDTH + CHAT_MIN_WIDTH + INSPECTOR_MIN_WIDTH + layoutGap * 2
  const docked = inspectorOpen && inspectorFits
  const drawerMode = drawerOpen && !inspectorFits
  const sessionsPref = sessionsCollapsed
    ? SESSIONS_COLLAPSED_WIDTH
    : clampWidth(sessionsWidth, SESSIONS_MIN_WIDTH, SESSIONS_MAX_STORED)
  const inspectorPref = clampWidth(inspectorWidth, INSPECTOR_MIN_WIDTH, INSPECTOR_MAX_STORED)
  const dockedFree = Math.max(0, layoutW - layoutGap * 2)
  const railFree = Math.max(0, layoutW - layoutGap * 2 - INSPECTOR_RAIL_WIDTH)
  const dockedMaxLeft = Math.max(SESSIONS_MIN_WIDTH, dockedFree - CHAT_MIN_WIDTH - INSPECTOR_MIN_WIDTH)
  const effectiveSessionsWidth = sessionsCollapsed
    ? SESSIONS_COLLAPSED_WIDTH
    : clampWidth(sessionsPref, SESSIONS_MIN_WIDTH, docked ? dockedMaxLeft : Math.max(SESSIONS_MIN_WIDTH, railFree - CHAT_MIN_WIDTH))
  const effectiveInspectorWidth = docked
    ? Math.min(inspectorPref, Math.max(INSPECTOR_MIN_WIDTH, dockedFree - CHAT_MIN_WIDTH - effectiveSessionsWidth))
    : INSPECTOR_RAIL_WIDTH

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

  /** 从输入框底栏「项目」菜单去选 / 新建工作区：先保证有活动会话，再让工作区面板走同一个选择入口。 */
  async function chooseWorkspaceFromComposer(kind: 'pick' | 'new') {
    setComposerMenu(null)
    try {
      if (!activeId) await ensureSessionForWorkspace()
    } catch {
      toast('先建一个会话，再选择工作区')
      return
    }
    openInspector('workspace')
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('perchdock:workspace-choose', { detail: kind }))
    }, 120)
  }

  function openInspector(view?: RightView) {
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
    // 分隔条不再单独占一列：它浮在对话栏与右栏之间的 16px 空隙里，
    // 否则 16 + 10 + 16 会把两栏之间撑出 42px 的宽缝。列数与命名区始终是 3 列。
    gridTemplateColumns: `${effectiveSessionsWidth}px minmax(0, 1fr) ${docked ? effectiveInspectorWidth : INSPECTOR_RAIL_WIDTH}px`,
    gridTemplateAreas: '"sessions chat right"',
  } as React.CSSProperties

  function renderMessage(message: UiMessage, index: number) {
    return (
      <div key={index} className={`message ${message.role}`}>
        {/* 本轮的过程块（processAt 处）已经展示了 runThinking：刷新会话后消息里再带一份同样的思考时不重复显示。 */}
        {message.role === 'assistant' && message.thinking && timeline.length === 0 && !(runThinking && index === processAt) && (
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
                data-tip="退回这条消息之前（含文件改动）"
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
    // 四行 32px + 分隔线 + 间距 + 上下 4px 内边距，实测约 153px；留 3px 余量判断是否需要向上展开。
    const above = rect.bottom + gap + 156 > window.innerHeight - 8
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
                data-tip="会话操作" aria-label={`${session.title || '未命名会话'} 的会话操作`}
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
              <button className="btn ghost icon sm" onClick={() => void createSession()} aria-label="新建会话" data-tip="新建会话"><MessageSquarePlus /></button>
              <button className="btn ghost icon sm" onClick={() => importInputRef.current?.click()} disabled={sending}
                aria-label="导入会话" data-tip={sending ? '正在回复，暂时不能导入' : '导入会话 JSON'}><Upload /></button>
              <button className="btn ghost icon sm" onClick={() => toggleSessions(true)}
                aria-expanded={true} aria-label="收起会话列表" data-tip="收起会话列表"><PanelLeftClose /></button>
            </span>
          </div>
          <div className="search session-search">
            <Search />
            <input value={sessionQuery} onChange={e => setSessionQuery(e.target.value)}
              placeholder="搜索标题或对话内容" aria-label="搜索会话" spellCheck={false} />
            {sessionQuery && (
              <button type="button" className="session-search-clear" onClick={() => setSessionQuery('')}
                aria-label="清除搜索" data-tip="清除搜索"><X /></button>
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
            aria-expanded={false} aria-label="展开会话列表" data-tip="展开会话列表"><PanelLeftOpen /></button>
          <button className="btn ghost icon sm" onClick={() => void createSession()} aria-label="新建会话" data-tip="新建会话"><MessageSquarePlus /></button>
        </div>
      </aside>

      {!sessionsCollapsed && (
        <div
          className="sessions-splitter"
          style={{ left: effectiveSessionsWidth }}
          onPointerDown={event => startResize('sessions', effectiveSessionsWidth, event)}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onLostPointerCapture={endResize}
          onDoubleClick={resetSessionsWidth}
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整会话栏宽度"
          data-tip="拖动调整会话栏宽度；双击恢复默认"
        />
      )}

      <section className="chat-col chat-center chat-panel">
        <div className="chat-head">
          <div className="chat-head-copy">
            <div className="chat-title">{active?.title || '新会话'}</div>
            <div className="chat-sub"><i className="status-dot" />{models?.backendDetail || '正在探测本机后端…'}{models?.busy ? <span>· <Loader2 className="spin" style={{ width: 12, height: 12 }} /> {models.busy}</span> : null}</div>
          </div>
          <div className="chat-head-actions">
            <ModeSwitch agentMode={agentMode} disabled={sending} onChange={switchMode} />
            {active && (
              <button className="btn ghost icon sm" onClick={() => void exportActiveSession()}
                data-tip="导出当前会话" aria-label="导出当前会话"><Download /></button>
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

        {goalOpen && !goal && (
          <div className="goal-banner">
            <div className="goal-banner-head">
              <Target aria-hidden />
              <span className="goal-banner-objective">设定目标</span>
            </div>
            <textarea
              value={goalDraft}
              onChange={e => setGoalDraft(e.target.value)}
              placeholder="要达成什么，一句话，能验收。例如：把 notes/ 里的记录整理成一份周报"
              className="goal-draft"
              aria-label="目标"
            />
            <textarea
              value={goalAcceptance}
              onChange={e => setGoalAcceptance(e.target.value)}
              placeholder={'验收标准，一行一条（留空则完成只能由你确认）\n例如：周报文件存在\n覆盖最近七天'}
              className="goal-draft"
              aria-label="验收标准"
            />
            <div className="goal-draft-foot">
              <label className="goal-draft-num">轮次
                <input type="number" min={1} max={50} value={goalTurns} onChange={e => setGoalTurns(Number(e.target.value) || 10)} />
              </label>
              <label className="goal-draft-num">分钟
                <input type="number" min={1} max={240} value={goalMinutes} onChange={e => setGoalMinutes(Number(e.target.value) || 25)} />
              </label>
              <span className="grow" />
              <button className="btn ghost sm" onClick={() => { setGoalOpen(false); setGoalDraft(''); setGoalAcceptance('') }}>取消</button>
              <button className="btn primary sm" disabled={!goalDraft.trim() || sending} onClick={() => void applyGoal('declare')}>设定</button>
            </div>
          </div>
        )}

        {goal && goal.state !== 'complete' && (
          <div className={`goal-banner${goal.state === 'blocked' || goalSuspended ? ' is-warn' : ''}`}>
            <div className="goal-banner-head">
              <Target aria-hidden />
              <span className="goal-banner-objective" data-tip={goal.objective}>{goal.objective}</span>
              <span className="goal-banner-state">{goalSuspended ? '本轮不推进' : goal.stateLabel}</span>
              <button
                type="button"
                className="goal-banner-toggle"
                aria-expanded={goalDetail}
                onClick={() => setGoalDetail(value => !value)}
              >{goalDetail ? '收起' : '详情'}</button>
            </div>
            {goal.turns.limit ? (
              <div className="goal-track" role="img" aria-label={`轮次 ${goal.turns.used} / ${goal.turns.limit}`}>
                <i style={{ transform: `scaleX(${Math.min(1, goal.turns.used / goal.turns.limit)})` }} />
              </div>
            ) : null}
            <div className="goal-banner-meta">
              {goal.turns.limit
                ? <span>轮次 {goal.turns.used}/{goal.turns.limit} · 还剩 {Math.max(0, goal.turns.limit - goal.turns.used)} 轮</span>
                : <span>轮次 {goal.turns.used} · 未设上限</span>}
              {goal.acceptance.length > 0 && (
                <span>验收 {evidence.filter(text => text.trim()).length}/{goal.acceptance.length} 条已给证据</span>
              )}
              {goal.wallClock.limit ? (
                <span>时间 {goal.minutesUsed}/{goal.wallClock.limit} 分</span>
              ) : null}
            </div>
            {goalDetail && (
              <div className="goal-detail">
                {goal.acceptance.length > 0 ? (
                  <div className="goal-acceptance">
                    {goal.acceptance.map((item, index) => {
                      const filled = (evidence[index] ?? '').trim().length > 0
                      return (
                        <div key={`${item}-${index}`} className={`goal-check${filled ? ' is-filled' : ''}`}>
                          <div className="goal-check-row">
                            <span className="goal-check-mark" aria-hidden>{filled ? '✓' : ''}</span>
                            <span className="goal-check-text">{item}</span>
                          </div>
                          <input
                            value={evidence[index] ?? ''}
                            onChange={e => setEvidence(prev => { const next = [...prev]; next[index] = e.target.value; return next })}
                            placeholder="证据：怎么确认这条达成了"
                            aria-label={`验收证据 ${index + 1}：${item}`}
                            className="goal-evidence"
                          />
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className="route-detail" style={{ color: 'var(--warn)' }}>没有验收标准：内核不会替你说「目标达成」，完成只能由你确认。</div>
                )}
                {goal.state === 'blocked' && (
                  <div className="route-detail" style={{ color: 'var(--warn)' }}>
                    被挡住：{goal.blockedReason}。先放宽预算或改写目标再继续。
                  </div>
                )}
                {goalError && <div className="route-detail" style={{ color: 'var(--danger)' }}>{goalError}</div>}
                <div className="goal-actions">
                  {goal.state === 'active' && <button className="btn ghost sm" disabled={sending} onClick={() => void applyGoal('pause')}>暂停</button>}
                  {(goal.state === 'paused' || goal.state === 'blocked') && (
                    <button className="btn sm" disabled={sending} onClick={() => void applyGoal('resume', { relaxBudget: goalTurns !== goal.turns.used || goal.state === 'paused' })}>继续</button>
                  )}
                  <button className="btn ghost sm" disabled={sending || evidence.filter(text => text.trim()).length !== goal.acceptance.length} onClick={() => void applyGoal('complete', { evidence })}>标记完成</button>
                  <button className="btn ghost sm" disabled={sending} onClick={() => void applyGoal('clear')}>清除</button>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="composer" data-guide="chat-composer">
          {images.length > 0 && (
            <div className="image-strip">
              {images.map(image => (
                <div className="image-chip" key={image.id}>
                  <img src={image.url} alt={image.name} data-tip={image.name} />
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
          {cmdOpen && (
            <div className="cmd-menu" role="listbox" aria-label="斜杠命令" ref={cmdMenuRef}>
              {cmdMatches.length === 0 ? (
                <div className="cmd-empty">没有匹配的命令或技能；直接发消息就是普通文本。</div>
              ) : cmdMatches.map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={index === cmdIndex}
                  data-cmd-index={index}
                  className={`cmd-item${index === cmdIndex ? ' is-active' : ''}${item.disabled ? ' is-disabled' : ''}`}
                  onMouseEnter={() => setCmdIndex(index)}
                  onClick={() => runCommand(index)}
                >
                  <span className="cmd-name">{item.name}</span>
                  <span className="cmd-hint">{item.hint}</span>
                  {item.active && <span className="cmd-current">当前</span>}
                </button>
              ))}
            </div>
          )}
          <textarea
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              // 命令表开着时，上下键选命令、回车执行、Esc 关掉；都不落到输入框的默认行为上。
              if (cmdOpen && cmdMatches.length > 0) {
                if (e.key === 'ArrowDown') { e.preventDefault(); setCmdIndex(i => (i + 1) % cmdMatches.length); return }
                if (e.key === 'ArrowUp') { e.preventDefault(); setCmdIndex(i => (i - 1 + cmdMatches.length) % cmdMatches.length); return }
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runCommand(cmdIndex); return }
              }
              if (cmdOpen && e.key === 'Escape') { e.preventDefault(); setInput(''); return }
              const wantsSend = sendKey === 'ctrl-enter'
                ? (e.ctrlKey || e.metaKey)
                : !e.ctrlKey && !e.metaKey
              if (e.key === 'Enter' && !e.shiftKey && wantsSend) {
                e.preventDefault()
                void send()
              }
            }}
            placeholder={!hasModels ? '本机没有可用模型，请先去模型库下载…' : loaded.length === 0 && boundModel.length === 0 ? '先在「我的模型」启动一份模型，再回来发消息…' : (agentMode ? (planOnly ? '发消息或创建任务…（只读计划，先看再给方案）' : '发消息或创建任务…   输入 / 切换模式或技能，+ 添加图片') : '发消息或纯聊天…   输入 / 切回任务模式')}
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
              className="composer-icon-btn"
              onClick={() => imageInputRef.current?.click()}
              aria-label="添加图片"
              data-tip="添加图片（最多 4 张）"
            >
              <Plus />
            </button>
            <div className="composer-menu-anchor">
              <button
                type="button"
                className={`strip-chip composer-pill${composerMenu === 'project' ? ' open' : ''}`}
                data-composer-menu-trigger
                aria-haspopup="menu"
                aria-expanded={composerMenu === 'project'}
                onClick={() => setComposerMenu(menu => menu === 'project' ? null : 'project')}
                data-tip="工作区 = 当前会话的目录：选择一个已有文件夹或新建工作区，agent 只在这个目录里读写"
              >
                <Folder />工作区<ChevronDown aria-hidden />
              </button>
              {composerMenu === 'project' && (
                <div className="composer-menu" data-composer-menu role="menu" aria-label="项目菜单">
                  <div className="composer-menu-head">工作区</div>
                  <div className="composer-menu-path" data-tip={workspaceRoot || '尚未选择工作区'}>{workspaceRoot || '尚未选择工作区'}</div>
                  <button type="button" role="menuitem" className="composer-menu-item" onClick={() => void chooseWorkspaceFromComposer('pick')}>
                    <span><b>选择文件夹…</b><small>把已有目录设为当前会话的工作区</small></span>
                  </button>
                  <button type="button" role="menuitem" className="composer-menu-item" onClick={() => void chooseWorkspaceFromComposer('new')}>
                    <span><b>新建工作区…</b><small>选一个文件夹作为新工作区</small></span>
                  </button>
                  <button type="button" role="menuitem" className="composer-menu-item" onClick={() => { setComposerMenu(null); openInspector('workspace') }}>
                    <span><b>打开工作区面板</b><small>看文件、改文件与任务</small></span>
                  </button>
                </div>
              )}
            </div>
            <div className="composer-menu-anchor">
              <button
                type="button"
                className={`strip-chip composer-pill${permissionMode === 'allow' ? ' safe' : permissionMode === 'confirm' ? ' confirm' : permissionMode === 'plan' ? ' plan' : ''}${composerMenu === 'permission' ? ' open' : ''}`}
                data-composer-menu-trigger
                aria-haspopup="menu"
                aria-expanded={composerMenu === 'permission'}
                onClick={() => setComposerMenu(menu => menu === 'permission' ? null : 'permission')}
                data-tip={PERMISSION_META[permissionMode].note}
              >
                {permissionMode === 'plan' ? <Shield /> : permissionMode === 'allow' ? <ShieldCheck /> : <Pencil />}
                <span className="composer-pill-kicker">权限</span>{approvedPlan && permissionMode !== 'plan' ? '按已批准的计划' : PERMISSION_META[permissionMode].label}
                <ChevronDown aria-hidden />
              </button>
              {composerMenu === 'permission' && (
                <div className="composer-menu" data-composer-menu role="menu" aria-label="权限菜单">
                  <div className="composer-menu-head">执行权限</div>
                  {(['allow', 'confirm', 'plan'] as PermissionMode[]).map(mode => (
                    <button
                      key={mode}
                      type="button"
                      role="menuitemradio"
                      aria-checked={permissionMode === mode}
                      className={`composer-menu-item${permissionMode === mode ? ' on' : ''}`}
                      onClick={() => { setPermissionMode(mode); setComposerMenu(null) }}
                    >
                      <span><b>{PERMISSION_META[mode].label}</b><small>{PERMISSION_META[mode].note}</small></span>
                      {permissionMode === mode && <Check aria-hidden />}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="composer-menu-anchor">
              <button
                type="button"
                className={`strip-chip composer-pill${selectedSkill ? ' accent' : ''}${composerMenu === 'skill' ? ' open' : ''}`}
                data-composer-menu-trigger
                aria-haspopup="menu"
                aria-expanded={composerMenu === 'skill'}
                onClick={() => setComposerMenu(menu => menu === 'skill' ? null : 'skill')}
                data-tip={selectedSkill ? `正在使用技能：${selectedSkillMeta?.title || selectedSkill}（点这里取消或换一个）` : '选择一个技能：模型会先调用 load_skill 读取步骤，再按步骤执行；也可在输入框输入 / 技能名 快速启用'}
              >
                <Sparkles />{selectedSkill
                  ? <>技能 · <span className="skill-pill-name">{selectedSkillMeta?.title || selectedSkill}</span></>
                  : '技能'}<ChevronDown aria-hidden />
              </button>
              {composerMenu === 'skill' && (
                <div className="composer-menu composer-menu-wide" data-composer-menu role="menu" aria-label="技能菜单">
                  <div className="composer-menu-head">技能 · 输入 / 名称 可快速启用</div>
                  {skills.length === 0 ? (
                    <div className="composer-menu-empty">当前工作区还没有可用技能。可在工作区的 <code>.tianshu/skills/&lt;名字&gt;/SKILL.md</code> 放自己的技能。</div>
                  ) : (
                    <>
                      {(['builtin', 'workspace'] as const).map(source => {
                        const group = skills.filter(skill => skill.source === source)
                        if (group.length === 0) return null
                        return (
                          <div key={source} className="composer-menu-group">
                            <div className="composer-menu-sub">{source === 'builtin' ? '内置技能' : '工作区技能'}</div>
                            {group.map(skill => (
                              <button
                                key={`${source}-${skill.name}`}
                                type="button"
                                role="menuitemradio"
                                aria-checked={selectedSkill === skill.name}
                                className={`composer-menu-item${selectedSkill === skill.name ? ' on' : ''}`}
                                onClick={() => { setSelectedSkill(prev => prev === skill.name ? '' : skill.name); setComposerMenu(null) }}
                              >
                                <span><b>{skill.title || skill.name}</b><small>{skill.slash ? `/${skill.slash} · ` : ''}{skill.category ? `${skill.category} · ` : ''}{skill.description}</small></span>
                                {selectedSkill === skill.name && <Check aria-hidden />}
                              </button>
                            ))}
                          </div>
                        )
                      })}
                      {selectedSkill && (
                        <button type="button" role="menuitem" className="composer-menu-item" onClick={() => { setSelectedSkill(''); setComposerMenu(null) }}>
                          <span><b>不使用技能</b><small>清掉当前已选技能</small></span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="composer-menu-anchor">
              <button
                type="button"
                className={`strip-chip composer-pill plugin${composerMenu === 'plugin' ? ' open' : ''}`}
                data-composer-menu-trigger
                aria-haspopup="menu"
                aria-expanded={composerMenu === 'plugin'}
                onClick={() => setComposerMenu(menu => menu === 'plugin' ? null : 'plugin')}
                data-tip="插件入口（占位）：外部工具接入还在路上"
              >
                <Plug />插件<ChevronDown aria-hidden />
              </button>
              {composerMenu === 'plugin' && (
                <div className="composer-menu" data-composer-menu role="menu" aria-label="插件菜单">
                  <div className="composer-menu-head">插件</div>
                  <div className="composer-menu-empty">插件入口先占个位：当前版本支持内置技能与工作区技能（<code>.tianshu/skills</code>），外部工具 / MCP 接入还在路上。</div>
                </div>
              )}
            </div>
            {images.length > 0 && (
              <span className="strip-chip" data-tip={`已附 ${images.length} 张图；点左上角 ＋ 继续加`}>已附 {images.length} 张图</span>
            )}
            {subtasks.some(item => item.status === 'running') && (
              <span className="strip-chip accent" data-tip="子任务在跑。推理是一次一份，多个子体排队是正常现象">
                <Bot />{subtasks.filter(item => item.status === 'running').length} 个子任务
              </span>
            )}
            <span className="grow" />
            <div className="composer-end">
              <div className="composer-menu-anchor composer-model-anchor">
                <button
                  type="button"
                  className={`composer-model-btn${boundModel ? '' : ' warn'}`}
                  data-guide="chat-model"
                  data-composer-menu-trigger
                  aria-haspopup="menu"
                  aria-expanded={composerMenu === 'model'}
                  onClick={() => setComposerMenu(menu => menu === 'model' ? null : 'model')}
                  data-tip={boundModel ? `本会话绑定 ${boundModel}。换模型要去「我的模型」关掉当前这份再启动，旧会话不跟着换` : '模型要先启动才能发消息'}
                >
                  {boundModel ? <Lock aria-hidden /> : null}
                  <span className="composer-model-name">{boundModel || (loaded.length > 1 && !chosenModel ? '选择模型' : chipLabel)}</span>
                  <span className="composer-effort-tag" data-tip={`思考强度：${THINKING_LABELS[thinkingLevel]}`}>思考·{THINKING_LABELS[thinkingLevel]}<ChevronRight aria-hidden /></span>
                </button>
                {composerMenu === 'model' && (
                  <div className="composer-menu composer-menu-wide composer-menu-right" data-composer-menu role="menu" aria-label="模型与思考强度">
                    <div className="composer-menu-head">模型</div>
                    {boundModel.length === 0 && loaded.length > 1 ? (
                      <>
                        <div className="composer-menu-sub">选择已启动的模型（本机同时驻留 {loaded.length} 份）</div>
                        {loaded.map(name => (
                          <button
                            key={name}
                            type="button"
                            role="menuitemradio"
                            aria-checked={chosenModel === name}
                            className={`composer-menu-item${chosenModel === name ? ' on' : ''}`}
                            onClick={() => { setChosenModel(name); setComposerMenu(null) }}
                          >
                            <span><b>{name}</b></span>
                            {chosenModel === name && <Check aria-hidden />}
                          </button>
                        ))}
                      </>
                    ) : (
                      <button type="button" role="menuitem" className="composer-menu-item" onClick={() => { setComposerMenu(null); onOpenModels() }}>
                        <span><b>{chipLabel}</b><small>去「我的模型」启动 / 切换模型</small></span>
                      </button>
                    )}
                    <div className="composer-menu-head" style={{ marginTop: 6 }}>思考强度</div>
                    <div className="composer-menu-sub">控制模型想多久，不是回答写多长；自动 = 不设上限、沿用模型默认</div>
                    {THINKING_LEVELS.map(level => (
                      <button
                        key={level}
                        type="button"
                        role="menuitemradio"
                        aria-checked={thinkingLevel === level}
                        className={`composer-menu-item${thinkingLevel === level ? ' on' : ''}`}
                        onClick={() => { setThinkingLevel(level); setComposerMenu(null) }}
                      >
                        <span><b>{THINKING_LABELS[level]}</b><small>{THINKING_NOTES[level]}</small></span>
                        {thinkingLevel === level && <Check aria-hidden />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <span className="strip-num" data-tip="已输入字数 / 上下文预算">{input.length} / {contextBudget}</span>
              <button className="send-btn" disabled={!canSend} onClick={() => void send()} aria-label="发送"><ArrowUp /></button>
            </div>
          </div>
        </div>
      </section>

      {docked ? (
        <div
          className="chat-splitter"
          style={{ right: effectiveInspectorWidth + Math.max(0, (layoutGap - CHAT_SPLITTER_WIDTH) / 2) }}
          onPointerDown={event => startResize('inspector', effectiveInspectorWidth, event)}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onLostPointerCapture={endResize}
          onDoubleClick={resetInspectorWidth}
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整右栏宽度"
          data-tip="拖动调整右栏宽度；双击恢复默认；点右侧按钮可收起"
        />
      ) : null}

      {asDrawer && (
        <button className="inspector-scrim" aria-label="关闭右栏" ref={scrimRef} inert={drawerLeaving} onClick={closeInspector} />
      )}

      {(!inspectorOpen || !inspectorFits) ? (
        <aside className="chat-col inspector-rail">
          {/* 窄窗不再禁用入口：点开就是浮层。宽窗才是展开固定右栏。 */}
          <button className="btn ghost icon sm" data-tip={inspectorFits ? '展开右栏' : '打开右栏浮层（窗口较窄）'} aria-label="展开右栏" aria-expanded={inspectorFits ? inspectorOpen : drawerMode} onClick={() => openInspector()}><PanelRightOpen /></button>
          <button className="btn ghost icon sm" data-tip={inspectorFits ? '工作区' : '打开工作区浮层'} aria-label="打开工作区" onClick={() => openInspector('workspace')}><FolderTree /></button>
          <button className="btn ghost icon sm" data-tip={inspectorFits ? '浏览器' : '打开浏览器浮层'} aria-label="打开浏览器" onClick={() => openInspector('browser')}><Globe /></button>
          <button className="btn ghost icon sm" data-tip={inspectorFits ? '概览' : '打开概览浮层'} aria-label="打开概览" onClick={() => openInspector('overview')}><Bot /></button>
        </aside>
      ) : null}

      {(docked || asDrawer) && (
      <aside
        className={`chat-col inspector${asDrawer ? ' inspector-drawer' : ''}${rightView === 'browser' ? ' is-browser' : ''}`}
        ref={drawerRef}
        role={asDrawer ? 'dialog' : undefined}
        inert={drawerLeaving}
        aria-label="右侧工作区"
      >
        {/* 右栏顶部四个视图：概览（会话指标与待办）、工作区（文件 / 预览 / 变更 / 任务）、浏览器、记忆。
            工作区只读：任何写回仍然只能走 agent 的写工具与确认。 */}
        <div className="ws-switch" role="tablist" aria-label="右栏视图">
          <button role="tab" aria-selected={rightView === 'overview'} className={rightView === 'overview' ? 'on' : ''} onClick={() => changeRightView('overview')}><Bot />概览</button>
          <button role="tab" aria-selected={rightView === 'workspace'} className={rightView === 'workspace' ? 'on' : ''} onClick={() => changeRightView('workspace')} data-guide="chat-workspace"><FolderTree />工作区</button>
          <button role="tab" aria-selected={rightView === 'browser'} className={rightView === 'browser' ? 'on' : ''} onClick={() => changeRightView('browser')}><Globe />浏览器</button>
          <button role="tab" aria-selected={rightView === 'memory'} className={rightView === 'memory' ? 'on' : ''} onClick={() => changeRightView('memory')}><Brain />记忆</button>
          <span className="grow" />
          <button className="btn ghost icon sm" data-tip="收起右栏" aria-label="收起右栏" onClick={closeInspector}><PanelRightClose /></button>
        </div>

        {rightView === 'workspace' && (
          <WorkspacePanel
            active
            ready={workspaceReady}
            sessionId={activeId}
            sessionWorkspace={active?.workspace || ''}
            workspaceEpoch={workspaceEpoch}
            toast={toast}
            tasks={subtasks}
            goal={goal}
            ensureSession={ensureSessionForWorkspace}
            onWorkspaceChanged={handleWorkspaceChanged}
          />
        )}
        {/* 浏览器面板保持挂载：切去工作区 / 记忆再切回来不重连 SSE，也不重建内嵌视图。 */}
        <section className="inspector-card browser-card" hidden={rightView !== 'browser'}>
          <div className="inspector-title">浏览器</div>
          <BrowserPane toast={toast} active={rightView === 'browser'} />
        </section>
        {rightView === 'memory' && (
          <section className="inspector-card">
            <div className="inspector-title">记忆</div>
            <MemoryBody memory={memory} sending={sending} onForgetNote={forgetNote} onForgetSession={forgetSessionMemory} />
          </section>
        )}

        <div hidden={rightView !== 'overview'}>
        <section className="inspector-card">
          <div className="inspector-title">当前会话 <span className="chip accent">实时</span></div>
          <div className="route-line" style={{ overflowWrap: 'anywhere' }}>{effectiveModel || (hasModels ? '未启动（去「我的模型」启动）' : '未检测到可用模型')}</div>
          <div className="route-detail">
            {models?.backend || '正在探测本机后端…'}
            {windowInfo
              ? ` · 窗口 ${windowInfo.actual ?? windowInfo.planned}${windowInfo.actual !== null && windowInfo.actual !== windowInfo.planned ? `（要的是 ${windowInfo.planned}）` : ''} · 预算 ${windowInfo.budget}`
              : ''}
          </div>
          {windowInfo?.note && (
            <div className="route-detail" style={{ color: 'var(--warn)' }}>{windowInfo.note}</div>
          )}
          <div className="divider" />
          <div className="metric-grid metric-grid-three">
            <div className="metric"><div className="metric-label">消息</div><div className="metric-value">{metrics.events}</div></div>
            <div className="metric"><div className="metric-label">上下文</div><div className="metric-value metric-value-sm">{metrics.context}</div></div>
            <div className="metric"><div className="metric-label">工具调用</div><div className="metric-value metric-value-sm">{metrics.tools}</div></div>
          </div>
        </section>

        <section className="inspector-card">
          <div className="inspector-title">任务待办</div>
          {todo.length === 0
            ? <div className="route-detail">还没有待办；打开任务模式后模型会列在这里。</div>
            : (
              <div className="todo-list">
                {todo.map(item => (
                  <div key={item.index} className={`todo-row${item.status === 'completed' ? ' is-done' : ''}`}>
                    <span className="todo-mark">{todoMark[item.status]}</span>
                    <span className="todo-text">{item.content}</span>
                  </div>
                ))}
              </div>
            )}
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
    <div className="confirm-scrim" ref={setRef(0)} inert={leaving}>
      <div className="confirm-dialog" ref={setRef(1)} role="alertdialog" aria-modal="true" aria-label={current.title}>
        <div className="confirm-title">{current.title}</div>
        <pre className="confirm-detail">{current.detail}</pre>
        <div className="confirm-actions">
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
