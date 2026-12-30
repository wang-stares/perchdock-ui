import type { AgentMemoryClearResult, AgentMemoryInfo, AgentSkillInfo, AgentUndoResult, AppSettings, AutostartState, DiagnosticCleanupResult, DiagnosticLogStatus, DiagnosticTail, FontDownloadProgress, FontLibraryState, GoalResult, GoalSnapshot, Edge0Settings, Edge0State, Edge0Status, CatalogModel, ChatModels, DownloadJob, GpuRuntimeActionResult, GpuRuntimeState, HardwareProfile, ModelActionResult, ModelDirectorySaveResult, ModelDirectoryState, ModelDeleteResult, ModelScanState, ModelSourceUpdate, ModelSourcesState, ModelWeightPlan, Recommendation, RuntimeOpResult, RuntimeState, StatsDashboard, StatsRange, StorageCleanupResult, StorageOverview, SessionBinding, SessionExport, SubTasksState, WorkspaceDiff, WebFetchResult, BrowserState, BrowserInputPayload, BrowserStreamEvent, WorkspaceEntry, WorkspaceFile, WorkspaceInfo, WorkspaceRevision, WorkspaceChangeRow, StoredSession, StoredTurn, StreamChunk, UpdateCheck, UpdateDownload, UpdateInstallPrep, UpdateInstallResult, UpdateOutcome, DeltaPrepareResult } from './types'

export interface ApiConfig { baseUrl: string; token: string }

/** 内核返回的失败类别（network / timeout / checksum / toolarge / disk / notfound / cancelled）。 */
export interface ApiError extends Error { code?: string }

let config: ApiConfig = {
  baseUrl: (import.meta as any).env?.VITE_API_BASE ?? 'http://127.0.0.1:47821',
  token: (import.meta as any).env?.VITE_API_TOKEN ?? 'dev-token',
}

/** 后台内核上报的版本；与界面硬编码的 APP_VERSION 对不上说明安装不完整。 */
let runtimeVersion = ''

export function getRuntimeVersion(): string {
  return runtimeVersion
}

export async function initApi(): Promise<ApiConfig> {
  if (typeof window === 'undefined' || !(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
    // Browser preview / unit smoke: keep the dev config.
    return config
  }
  let core: typeof import('@tauri-apps/api/core')
  try {
    core = await import('@tauri-apps/api/core')
  } catch {
    throw new Error('无法加载 Tauri 桥接层')
  }
  const live = await core.invoke<ApiConfig>('api_config')
  if (live?.baseUrl) config = live
  for (let attempt = 0; attempt < 24; attempt++) {
    try {
      const res = await fetch(config.baseUrl + '/api/health')
      if (res.ok) {
        try {
          const body = await res.json() as { version?: string }
          if (typeof body?.version === 'string') runtimeVersion = body.version
        } catch { /* 健康检查响应异常时保持空，界面回退到 APP_VERSION */ }
        return config
      }
    } catch { /* sidecar still booting */ }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error('本机内核启动超时，请重新连接')
}

export function apiConfig() { return config }

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('X-PerchDock-Token', config.token)
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const res = await fetch(config.baseUrl + path, { ...init, headers })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let detail = text
    let code: string | undefined
    try {
      const parsed = JSON.parse(text)
      if (typeof parsed === 'string') detail = parsed
      else if (parsed && typeof parsed === 'object') {
        if (typeof parsed.error === 'string') detail = parsed.error
        else if (typeof parsed.message === 'string') detail = parsed.message
        if (typeof parsed.code === 'string') code = parsed.code
      }
    } catch { /* 非 JSON 错误体就原样展示 */ }
    const error = new Error(detail || `${res.status} ${res.statusText}`) as ApiError
    error.code = code
    throw error
  }
  return res.json() as Promise<T>
}

export const api = {
  health: () => request<{ ok: boolean; version: string }>('/api/health'),
  hardware: () => request<HardwareProfile>('/api/hardware'),
  recommend: (refresh = false) => request<Recommendation[]>(`/api/library/recommend${refresh ? '?refresh=1' : ''}`),
  recommendCached: () => request<{ items: Recommendation[]; savedAt: string | null }>('/api/library/recommend/cached'),
  refine: () => request<Recommendation[]>('/api/library/refine', { method: 'POST' }),
  search: (
    query: string,
    page = 1,
    pageSize = 24,
    grouping: 'merged' | 'split' = 'merged',
    options: { signal?: AbortSignal; local?: boolean; refresh?: boolean } = {},
  ) => {
    const params = new URLSearchParams({
      query,
      page: String(page),
      pageSize: String(pageSize),
      grouping,
    })
    if (options.local) params.set('local', '1')
    if (options.refresh) params.set('refresh', '1')
    return request<{ models: CatalogModel[]; warning: string }>(`/api/library/search?${params.toString()}`, { signal: options.signal })
  },
  variants: (key: string) => request<CatalogModel>('/api/library/variants', { method: 'POST', body: JSON.stringify({ key }) }),
  weights: (key: string) => request<ModelWeightPlan>(`/api/library/weights?key=${encodeURIComponent(key)}`),
  downloads: () => request<DownloadJob[]>('/api/downloads'),
  startDownload: (key: string, fileName: string) =>
    request<DownloadJob>('/api/downloads', { method: 'POST', body: JSON.stringify({ key, fileName }) }),
  cancelDownload: (id: string) => request<DownloadJob>(`/api/downloads/${id}/cancel`, { method: 'POST' }),
  // agent 传了就只回那个形态的会话（4.0.0 阶段 0：左上角切形态 = 切 agent，列表跟着换作用域）
  sessions: (agent?: string) =>
    request<{ sessions: StoredSession[]; lastSessionId: string | null }>('/api/chat/sessions' + (agent ? `?agent=${encodeURIComponent(agent)}` : '')),
  /** 只回会话 id / 标题 / 绑定模型，不带 turns；「我的模型」页数绑定用，避免拉全量历史。 */
  sessionBindings: () =>
    request<{ sessions: SessionBinding[]; lastSessionId: string | null; revision: number }>('/api/chat/sessions/bindings'),
  /** 用量统计：按时间范围与项目（工作区）查询 token、工具调用、耗时与对话次数。 */
  stats: (range: StatsRange, project?: string) =>
    request<StatsDashboard>(`/api/stats?range=${encodeURIComponent(range)}${project && project !== 'all' ? `&project=${encodeURIComponent(project)}` : ''}`),
  createSession: (title = '新会话', agent?: string) =>
    request<StoredSession>('/api/chat/sessions', { method: 'POST', body: JSON.stringify({ title, agent }) }),
  renameSession: (id: string, title: string) =>
    request<StoredSession>(`/api/chat/sessions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  /** 局部更新：标题 / 置顶 / 归档，没传的字段保持原样。 */
  updateSession: (id: string, patch: { title?: string; pinned?: boolean; archived?: boolean }) =>
    request<StoredSession>(`/api/chat/sessions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  exportSession: (id: string) =>
    request<SessionExport>(`/api/chat/sessions/${encodeURIComponent(id)}/export`),
  importSession: (title: string | undefined, turns: StoredTurn[], agent: string) =>
    request<StoredSession>('/api/chat/sessions/import', { method: 'POST', body: JSON.stringify({ title, turns, agent }) }),
  deleteSession: (id: string) => request<{ ok: boolean }>(`/api/chat/sessions/${id}`, { method: 'DELETE' }),
  /** 退回某一轮之前：文件按账本恢复，消息截断；做不到的逐条返回。 */
  undoAgent: (sessionId: string, anchor: number) =>
    request<AgentUndoResult>('/api/agent/undo', { method: 'POST', body: JSON.stringify({ sessionId, anchor }) }),
  chatModels: () => request<ChatModels>('/api/chat/models'),
  /** 模型运行态：后端、是否可达、此刻驻留的清单、正在启动或关闭的那一份。 */
  runtime: () => request<RuntimeState>('/api/runtime'),
  /** 可选 GPU 扩展包：安装包内置或用户目录里的那份。 */
  gpuRuntime: () => request<GpuRuntimeState>('/api/runtime/gpu'),
  installGpuRuntime: () => request<GpuRuntimeActionResult>('/api/runtime/gpu/install', { method: 'POST' }),
  removeGpuRuntime: () => request<GpuRuntimeActionResult>('/api/runtime/gpu/remove', { method: 'POST' }),
  cancelGpuRuntime: () => request<GpuRuntimeState>('/api/runtime/gpu/cancel', { method: 'POST' }),
  dismissGpuPrompt: () => request<{ ok: boolean; status: GpuRuntimeState }>('/api/runtime/gpu/prompt-dismiss', { method: 'POST' }),
  /**
   * 启动一份并常驻。allowMultiple 是「明知会同时驻两份也照做」的显式选项：
   * 不勾时后端会直接拒，不拿用户的显存去试。
   */
  loadModel: (model: string, allowMultiple = false) =>
    request<RuntimeOpResult>('/api/runtime/load', { method: 'POST', body: JSON.stringify({ model, allowMultiple }) }),
  unloadModel: (model: string) =>
    request<RuntimeOpResult>('/api/runtime/unload', { method: 'POST', body: JSON.stringify({ model }) }),
  modelDirectory: () => request<ModelDirectoryState>('/api/models/directory'),
  saveModelDirectory: (path: string) =>
    request<ModelDirectorySaveResult>('/api/models/directory', { method: 'PUT', body: JSON.stringify({ path }) }),
  deleteModel: (fileName: string) =>
    request<ModelDeleteResult>(`/api/models/${encodeURIComponent(fileName)}`, { method: 'DELETE' }),
  /** 全局扫描：读当前 / 上一次扫描的状态（固定磁盘 + 自选文件夹里找可加载的 GGUF）。 */
  modelScan: () => request<ModelScanState>('/api/models/scan'),
  startModelScan: (folders: string[] = []) =>
    request<ModelScanState>('/api/models/scan', { method: 'POST', body: JSON.stringify({ folders }) }),
  cancelModelScan: () => request<ModelScanState>('/api/models/scan/cancel', { method: 'POST' }),
  /** 原地加入：只登记路径，不移动原文件；移除时也绝不删原文件。 */
  addExternalModel: (path: string) =>
    request<ModelActionResult>('/api/models/external', { method: 'POST', body: JSON.stringify({ path }) }),
  removeExternalModel: (path: string) =>
    request<ModelActionResult>('/api/models/external/remove', { method: 'POST', body: JSON.stringify({ path }) }),
  /** 移入当前模型目录：之后与普通模型一样可以启动与删除。 */
  importModelFile: (path: string) =>
    request<ModelActionResult>('/api/models/import', { method: 'POST', body: JSON.stringify({ path }) }),
  fonts: () => request<FontLibraryState>('/api/fonts'),
  downloadFont: (id: string, signal?: AbortSignal) =>
    request<FontLibraryState>('/api/fonts/download', { method: 'POST', body: JSON.stringify({ id }), signal }),
  /** 下载进度：下载期间轮询它画进度条。 */
  fontProgress: (id: string) => request<FontDownloadProgress>(`/api/fonts/progress?id=${encodeURIComponent(id)}`),
  deleteFont: (id: string) => request<FontLibraryState>(`/api/fonts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** 字体文件带 token 取成 Blob；前端用 FontFace 注册，避免把 token 拼进 CSS。 */
  fontBlob: async (id: string): Promise<Blob> => {
    const res = await fetch(`${config.baseUrl}/api/fonts/${encodeURIComponent(id)}/file`, {
      headers: { 'X-PerchDock-Token': config.token },
    })
    if (!res.ok) throw new Error(await res.text().catch(() => '字体文件读不到'))
    return res.blob()
  },
  uploadFont: async (file: File): Promise<FontLibraryState> => {
    const form = new FormData()
    form.append('file', file)
    const res = await fetch(config.baseUrl + '/api/fonts/upload', {
      method: 'POST',
      headers: { 'X-PerchDock-Token': config.token },
      body: form,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      let detail = text
      try {
        const parsed = JSON.parse(text)
        if (parsed && typeof parsed.error === 'string') detail = parsed.error
      } catch { /* 非 JSON 错误体 */ }
      throw new Error(detail || `${res.status} ${res.statusText}`)
    }
    return res.json() as Promise<FontLibraryState>
  },
  settings: () => request<AppSettings>('/api/settings'),
  saveSettings: (settings: AppSettings) => request<AppSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  resetSettings: () => request<AppSettings>('/api/settings/reset', { method: 'POST' }),
  storage: () => request<StorageOverview>('/api/storage'),
  revealStorage: (kind: 'data' | 'logs' | 'models' | 'updates') =>
    request<{ ok: boolean }>('/api/storage/reveal', { method: 'POST', body: JSON.stringify({ kind }) }),
  cleanupLogs: () => request<StorageCleanupResult>('/api/storage/cleanup-logs', { method: 'POST' }),
  diagnostics: () => request<DiagnosticLogStatus>('/api/diagnostics'),
  diagnosticsTail: (lines = 200) => request<DiagnosticTail>(`/api/diagnostics/tail?lines=${lines}`),
  cleanupDiagnostics: () => request<DiagnosticCleanupResult>('/api/diagnostics/cleanup', { method: 'POST' }),
  autostart: () => request<AutostartState>('/api/autostart'),
  setAutostart: (enabled: boolean, startMinimized = false) => request<AutostartState>('/api/autostart', { method: 'PUT', body: JSON.stringify({ enabled, startMinimized }) }),
  edge0: () => request<Edge0State>('/api/edge0'),
  saveEdge0: (settings: Edge0Settings) => request<Edge0State>('/api/edge0', { method: 'PUT', body: JSON.stringify(settings) }),
  probeEdge0: () => request<Edge0Status>('/api/edge0/probe', { method: 'POST' }),
  sources: () => request<ModelSourcesState>('/api/sources'),
  saveSource: (id: string, update: ModelSourceUpdate) =>
    request<ModelSourcesState>(`/api/sources/${id}`, { method: 'PUT', body: JSON.stringify(update) }),
  // 工作区面板：只读文件面与改动列表，路径边界与 agent 的写工具同一套
  workspaceInfo: () => request<WorkspaceInfo>('/api/workspace/info'),
  /** 设置默认工作区（空字符串恢复应用自带目录）；返回默认工作区路径与错误说明。 */
  workspaceSetRoot: (path: string) => request<{ ok: boolean; root: string; activeRoot: string; error: string }>('/api/workspace/root', { method: 'POST', body: JSON.stringify({ path }) }),
  /** 切到某个会话时把当前工作区切到它记住的那一份（空 = 跟随默认工作区）。 */
  activateSession: (id: string) =>
    request<{ ok: boolean; root: string; error: string; warning?: string }>(`/api/chat/sessions/${encodeURIComponent(id)}/activate`, { method: 'POST', body: '{}' }),
  /** 给某个会话单独设置 / 新建工作区（空字符串恢复跟随默认工作区），返回更新后的会话。 */
  setSessionWorkspace: (id: string, path: string) =>
    request<{ ok: boolean; root: string; error: string; session: StoredSession | null }>(`/api/chat/sessions/${encodeURIComponent(id)}/workspace`, { method: 'POST', body: JSON.stringify({ path }) }),
  /** 自动刷新轮询：revision 没变就不用拉目录/预览/变更。 */
  workspaceRevision: () => request<WorkspaceRevision>('/api/workspace/revision'),
  workspaceTree: (path: string) =>
    request<{ entries: WorkspaceEntry[]; error?: string }>(`/api/workspace/tree?path=${encodeURIComponent(path)}`),
  workspaceFile: (path: string) =>
    request<{ file: WorkspaceFile | null; error?: string }>(`/api/workspace/file?path=${encodeURIComponent(path)}`),
  /** 某个文件的行级 diff（拿它最近的检查点当改动前）。没备份时 hasBase=false。 */
  /** 浏览器页签：抓一个公开网页读正文。协议、体积、超时、跳转都在服务端限死 */
  webFetch: (url: string) => request<WebFetchResult>('/api/web/fetch', { method: 'POST', body: JSON.stringify({ url }) }),
  /** 右栏「浏览器」视图里的真浏览器（5.3.0）：状态、启动、导航、视口、输入与关闭。 */
  browserState: () => request<BrowserState>('/api/browser/state'),
  browserEnsure: (mode?: 'builtin' | 'system' | 'headless') =>
    request<BrowserState>('/api/browser/ensure', { method: 'POST', body: JSON.stringify({ mode: mode ?? '' }) }),
  browserNavigate: (url: string) =>
    request<BrowserState>('/api/browser/navigate', { method: 'POST', body: JSON.stringify({ url }) }),
  browserBack: () => request<BrowserState>('/api/browser/back', { method: 'POST' }),
  browserForward: () => request<BrowserState>('/api/browser/forward', { method: 'POST' }),
  browserReload: () => request<BrowserState>('/api/browser/reload', { method: 'POST' }),
  browserViewport: (width: number, height: number) =>
    request<BrowserState>('/api/browser/viewport', { method: 'POST', body: JSON.stringify({ width, height }) }),
  browserInput: (input: BrowserInputPayload) =>
    request<{ ok: boolean }>('/api/browser/input', { method: 'POST', body: JSON.stringify(input) }),
  browserClose: () => request<BrowserState>('/api/browser/close', { method: 'POST' }),
  workspaceDiff: (path: string) => request<WorkspaceDiff>(`/api/workspace/diff?path=${encodeURIComponent(path)}`),
  workspaceChanges: () =>
    request<{ changes: WorkspaceChangeRow[]; reversible: number; irreversible: number; note: string }>('/api/workspace/changes'),
  checkUpdate: (force = false) => request<UpdateCheck>(`/api/update/check${force ? '?force=true' : ''}`),
  allowUpdateStepBack: (version: string) =>
    request<{ ok: boolean }>('/api/update/step-back', { method: 'POST', body: JSON.stringify({ version }) }),
  updateDownload: () => request<UpdateDownload>('/api/update/download'),
  updateDiagnostics: () => request<{ channel: string; logPath: string; text: string }>('/api/update/diagnostics'),
  startUpdateDownload: (forceFull = false) =>
    request<UpdateDownload>(`/api/update/download${forceFull ? '?full=true' : ''}`, { method: 'POST' }),
  updateResult: () => request<UpdateOutcome | null>('/api/update/result'),
  prepareUpdateDelta: () => request<DeltaPrepareResult>('/api/update/delta/prepare', { method: 'POST' }),
  applyUpdateDelta: (planPath: string, version: string) =>
    import('@tauri-apps/api/core').then(({ invoke }) => invoke('apply_delta_update', { planPath, version })),
  revealUpdate: () => request<{ ok: boolean }>('/api/update/reveal', { method: 'POST' }),
  cleanupUpdate: () => request<{ removed: number; freedBytes: number; failed: string[] }>('/api/update/cleanup', { method: 'POST' }),
  updateInstallPrep: () => request<UpdateInstallPrep>('/api/update/install-prep'),
  pauseUpdateDownload: () => request<UpdateDownload>('/api/update/download/pause', { method: 'POST' }),
}

function isTauriRuntime() {
  return typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
}

/** 退出并安装必须由桌面壳执行：先停本地内核，再拉起安装器，最后退出自身。 */
export async function installUpdate(path: string, expectedSha: string, version: string): Promise<void> {
  if (!isTauriRuntime()) throw new Error('当前不在栖坞客户端内，无法执行应用内升级。')
  const core = await import('@tauri-apps/api/core')
  await core.invoke('install_update', { path, expectedSha, version })
}

/** 启动时读一次安装锁：返回非空表示上次升级没装完，版本已经对不上。 */
export async function takeInstallResult(): Promise<UpdateInstallResult | null> {
  if (!isTauriRuntime()) return null
  const core = await import('@tauri-apps/api/core')
  return core.invoke<UpdateInstallResult | null>('take_install_result')
}

export async function streamChat(
  body: { sessionId: string; model: string; content: string; images?: import('./types').ChatImagePayload[]; thinking?: string },
  onChunk: (chunk: StreamChunk) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers = new Headers({ 'Content-Type': 'application/json', 'X-PerchDock-Token': config.token })
  const res = await fetch(config.baseUrl + '/api/chat/stream', { method: 'POST', headers, body: JSON.stringify(body), signal })
  if (!res.ok || !res.body) throw new Error(await res.text().catch(() => '对话服务不可用'))
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) continue
      const payload = trimmed.slice(5).trim()
      if (!payload) continue
      onChunk(JSON.parse(payload) as StreamChunk)
    }
  }
}

/** 浏览器面板的 SSE 通道：state 帧推状态，frame 帧推内置浏览器的 JPEG 画面（base64）。 */
export async function streamBrowser(onEvent: (event: BrowserStreamEvent) => void, signal?: AbortSignal): Promise<void> {
  const headers = new Headers({ 'X-PerchDock-Token': config.token })
  const res = await fetch(config.baseUrl + '/api/browser/stream', { headers, signal })
  if (!res.ok || !res.body) throw new Error(await res.text().catch(() => '浏览器通道不可用'))
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) continue
      const payload = trimmed.slice(5).trim()
      if (!payload) continue
      try { onEvent(JSON.parse(payload) as BrowserStreamEvent) } catch { /* 坏帧跳过，不断流 */ }
    }
  }
}

/** 思考强度档位：关 / 低 / 中 / 高 / 自动（缺省）。服务端按档位换算成思考 token 预算，自动 = 不传。 */
export interface AgentStreamBody { sessionId: string; model: string; content: string; profile?: string; planOnly?: boolean; followPlan?: boolean; allowAll?: boolean; thinking?: string; images?: import('./types').ChatImagePayload[]; skills?: string[] }

/** SSE 帧 id：`<runId>:<seq>`；解析失败按无 id 处理。 */
interface StreamFrameId { runId: string; seq: number }

function parseStreamFrameId(raw: string): StreamFrameId | null {
  const idx = raw.lastIndexOf(':')
  if (idx <= 0) return null
  const runId = raw.slice(0, idx)
  const seq = Number(raw.slice(idx + 1))
  if (!runId || !Number.isInteger(seq) || seq < 1) return null
  return { runId, seq }
}

/** 整次调用（含重连）复用同一个请求幂等键；crypto 不可用时退化为时间戳 + 随机串。 */
function newRequestId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch { /* 退化到下面的兜底 */ }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function abortError(): Error {
  const err = new Error('已中止')
  err.name = 'AbortError'
  return err
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort)
  })
}

/** 断线重连退避序列；最多 6 次，序列耗尽后重复末位。 */
const AGENT_RETRY_BACKOFF = [250, 500, 1000, 2000, 4000]
const AGENT_MAX_RETRIES = 6

/**
 * 任务代理的流：事件按顺序到达，界面只按 type 分派，不猜状态。
 *
 * 断线重放（协议契约 v1 §5）：
 * - 解析 `id:` 行（`<runId>:<seq>`），`seq <= lastSeq` 的帧直接丢弃；无 id 帧（`replay_gap` 提示）不推进游标；
 * - 没收到终态（`done` / `error`）就 EOF、读取中断、连接被重置或收到 5xx/429，且不是用户主动 abort：有限退避重连——
 *   已知 runId 走 `GET /api/agent/runs/{runId}/stream?after=<lastSeq>`，
 *   尚未拿到 runId 时用同一 body 与同一 `X-PerchDock-Request-Id` 重发 POST；
 * - 收到任意帧即重置退避；4xx 为确定性失败直接抛；`code === "run_expired"` 不再重试，直接向调用方报错；
 * - 用户主动 abort 不触发重连。
 */
export async function streamAgent(
  body: AgentStreamBody,
  onEvent: (event: import('./types').AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const requestId = newRequestId()
  let runId: string | null = null
  let lastSeq = 0
  let terminal = false
  let retries = 0

  const isAbort = (err: unknown): boolean => (err as Error)?.name === 'AbortError' || signal?.aborted === true

  while (true) {
    if (signal?.aborted) throw abortError()

    let reader: ReadableStreamDefaultReader<Uint8Array>
    let retryable = false
    let fatalError: Error | null = null

    try {
      const headers = new Headers({ 'Content-Type': 'application/json', 'X-PerchDock-Token': config.token })
      let res: Response
      try {
        if (runId) {
          res = await fetch(
            `${config.baseUrl}/api/agent/runs/${encodeURIComponent(runId)}/stream?after=${lastSeq}`,
            { headers, signal },
          )
        } else {
          headers.set('X-PerchDock-Request-Id', requestId)
          res = await fetch(config.baseUrl + '/api/agent/stream', { method: 'POST', headers, body: JSON.stringify(body), signal })
        }
      } catch (err) {
        if (isAbort(err)) throw abortError()
        retryable = true // 连接被重置 / 网络不可达等，计入重试预算
        throw err
      }

      if (!res.ok) {
        const text = await res.text().catch(() => '')
        retryable = res.status === 429 || res.status >= 500
        fatalError = new Error(text || `任务代理不可用（${res.status} ${res.statusText}）`)
        throw fatalError
      }
      if (!res.body) {
        fatalError = new Error('任务代理不可用')
        throw fatalError
      }
      reader = res.body.getReader()

      const decoder = new TextDecoder()
      let buffer = ''
      let currentId: StreamFrameId | null = null
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) {
            const trimmed = line.trim()
            if (trimmed === '') { currentId = null; continue }
            if (trimmed.startsWith('id:')) {
              currentId = parseStreamFrameId(trimmed.slice(3).trim())
              continue
            }
            if (!trimmed.startsWith('data:')) continue
            const payload = trimmed.slice(5).trim()
            if (!payload) continue
            let event: import('./types').AgentEvent
            try {
              event = JSON.parse(payload) as import('./types').AgentEvent
            } catch { continue }
            // 去重：已收到的 seq 不重复上送；无 id 帧（replay_gap 提示）不推进游标
            if (currentId) {
              if (currentId.seq <= lastSeq) continue
              lastSeq = currentId.seq
              if (currentId.runId) runId = currentId.runId
            }
            retries = 0
            onEvent(event)
            if (event.type === 'done' || event.type === 'error') {
              terminal = true
              if (event.type === 'error' && event.code === 'run_expired') {
                fatalError = new Error(event.text || '本次运行已过期，请重新发起')
                retryable = false
                throw fatalError
              }
            }
          }
        }
      } catch (err) {
        if (isAbort(err)) throw abortError()
        if (fatalError) throw fatalError // run_expired 等终态错误，不重试
        retryable = true // 读取中断：连接被 terminated / network error，保留 lastSeq/runId 进入退避
        throw err
      }
    } catch (err) {
      if (isAbort(err)) throw abortError()
      // 4xx 确定性失败直接抛；其余可重试错误落入下面的退避重连
      if (!retryable) throw fatalError ?? (err as Error)
    }

    if (terminal) return
    if (signal?.aborted) throw abortError()
    if (retries >= AGENT_MAX_RETRIES) throw new Error('网络中断，多次重连后仍无法恢复任务流')
    const wait = AGENT_RETRY_BACKOFF[Math.min(retries, AGENT_RETRY_BACKOFF.length - 1)]
    retries += 1
    await sleepAbortable(wait, signal)
  }
}

export interface AgentProfileInfo {
  name: string
  displayName: string
  summary: string
  maxRounds: number
  maxToolCalls: number
  maxMinutes: number
}

export interface AgentToolsInfo {
  workspace: string
  profile: string
  displayName: string
  profiles: AgentProfileInfo[]
  tools: { name: string; kind: string; description: string }[]
}

export const agentApi = {
  tools: (profile?: string) =>
    request<AgentToolsInfo>('/api/agent/tools' + (profile ? `?profile=${encodeURIComponent(profile)}` : '')),
  decide: (runId: string, callId: string, allow: boolean, scope: 'once' | 'session') =>
    request<{ ok: boolean }>('/api/agent/decision', { method: 'POST', body: JSON.stringify({ runId, callId, allow, scope }) }),
  cancel: (runId: string) => request<{ ok: boolean }>(`/api/agent/runs/${runId}/cancel`, { method: 'POST' }),
  memory: () => request<AgentMemoryInfo>('/api/agent/memory'),
  /** 当前会话工作区可用的技能（内置 + 工作区 .tianshu/skills）。 */
  skills: (sessionId?: string) => request<{ skills: AgentSkillInfo[] }>('/api/agent/skills' + (sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '')),
  /** 此刻在跑的子任务（换页、刷新后仍能恢复任务卡）。 */
  subtasks: () => request<SubTasksState>('/api/agent/subtasks'),
  /** 停掉一个子任务：只停这一个，不动整次执行。 */
  cancelSubtask: (id: string) =>
    request<{ ok: boolean; error: string; note: string }>(`/api/agent/subtasks/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  /** 当前目标（没有就是 null）。 */
  goal: (sessionId: string) => request<{ goal: GoalSnapshot | null }>(`/api/agent/goal?sessionId=${encodeURIComponent(sessionId)}`),
  /** 声明 / 暂停 / 继续 / 完成 / 清掉目标。 */
  setGoal: (body: {
    sessionId: string
    action: 'declare' | 'pause' | 'resume' | 'complete' | 'clear'
    objective?: string
    acceptance?: string[]
    turnBudget?: number
    tokenBudget?: number
    wallClockMinutes?: number
    evidence?: string[]
    relaxBudget?: boolean
    profile?: string
  }) => request<GoalResult>('/api/agent/goal', { method: 'POST', body: JSON.stringify(body) }),
  forgetSession: (key: string) => request<{ ok: boolean }>(`/api/agent/memory/sessions/${encodeURIComponent(key)}`, { method: 'DELETE' }),
  forgetNote: (scope: 'workspace' | 'global', text: string) =>
    request<{ ok: boolean }>(`/api/agent/memory/notes?scope=${scope}&text=${encodeURIComponent(text)}`, { method: 'DELETE' }),
  clearMemory: () => request<AgentMemoryClearResult>('/api/agent/memory', { method: 'DELETE' }),
}
