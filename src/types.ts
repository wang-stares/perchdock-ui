export type PageKey = 'library' | 'models' | 'chat' | 'stats' | 'downloads' | 'settings'
/** 主导航的固定顺序：换页时镜头按它在轨道上的先后决定往哪边走，标题栏页名条带也按它排。 */
export const pageKeys: readonly PageKey[] = ['library', 'models', 'chat', 'stats', 'downloads', 'settings']

/** 代理形态：5.1.0 起只有统一 Agent（办公与编程已合并），旧的 office / code 值只作兼容读入，不再发给后端做区分。 */
export type AgentProfileId = 'agent'

export interface HardwareProfile {
  ramBytes: number
  cores: number
  freeDiskBytes: number
  gpuName: string
  gpuMemoryBytes: number | null
  cpuName: string
  availableRamBytes: number
  installedRamBytes: number
  physicalCores: number
  cpuMaxGhz: number
  avx2: boolean
  ramGb: number
  availableRamGb: number
  installedRamGb: number
  coreText: string
  cpuText: string
  ramText: string
  freeDiskGb: number
  gpuMemoryGb: number
  hasGpu: boolean
  budgetGb: number
  summary: string
}

export interface RepoRef { source: number; repoId: string }
export interface VariantSource { source: number; repoId: string; fileName: string; sizeBytes: number; sha256: string }
export interface ModelVariant {
  fileName: string
  quantization: string
  sizeBytes: number
  sha256: string
  sources: VariantSource[]
  hasChecksum: boolean
  gguf?: unknown
}
export interface CatalogModel {
  key: string
  displayName: string
  baseName: string
  publisher: string
  license: string
  parameters: number | null
  downloads: number
  repos: RepoRef[]
  variants: ModelVariant[]
  commercialUse: boolean
  parameterLabel: string
  sources: number[]
  hasChecksum: boolean
}
export interface ModelPerformance {
  decodeTokensPerSecond: number
  prefillTokensPerSecond: number
  firstTokenSeconds: number
  gpuOffload: number
  bottleneck: string
  confidence: number
  basis: string
  decodeText: string
  prefillText: string
  firstTokenText: string
  measured?: boolean
  samples?: number
  source?: string
}
export interface ModelMemoryPlan {
  weightsGb: number
  kvCacheGb: number
  computeBufferGb: number
  runtimeReserveGb: number
  gpuWeightsGb: number
  cpuWeightsGb: number
  gpuKvGb: number
  cpuKvGb: number
  totalRequiredGb: number
  budgetGb: number
  headroomGb: number
  contextTokens: number
  maxContextTokens: number
  contextFit: 'full' | 'reduced' | 'too-short'
  offloadRatio: number
  kvCacheType: number
  kvCacheLabel: string
  isMoE: boolean
  activeParametersB: number
  kvCacheNote?: string
}
export interface ModelFit {
  level: number
  requiredGb: number
  budgetGb: number
  reason: string
  label: string
  usable: boolean
  performance?: ModelPerformance | null
  memoryPlan?: ModelMemoryPlan | null
}
export interface ScoreBreakdown {
  quality: number
  speed: number
  fit: number
  context: number
  confidence: number
}
export interface Recommendation {
  model: CatalogModel
  variant: ModelVariant
  fit: ModelFit
  score: number
  quality: number
  reasons: string[]
  performance?: ModelPerformance | null
  breakdown?: ScoreBreakdown | null
  role?: string
  roleLabel?: string
}
export interface ModelWeightOption {
  variant: ModelVariant
  fit: ModelFit
  quality: number
  score: number
  recommended: boolean
  reason: string
  performance?: ModelPerformance | null
  breakdown?: ScoreBreakdown | null
}
export interface ModelWeightPlan {
  model: CatalogModel
  mode: 'auto' | 'ask' | 'fixed'
  preference: 'balanced' | 'quality' | 'speed'
  recommendedFile: string
  options: ModelWeightOption[]
}
export interface LibraryResult { models: CatalogModel[]; warning: string; hasWarning: boolean }

export interface DownloadJob {
  id: string
  modelName: string
  fileName: string
  targetPath: string
  state: number
  percent: number
  bytes: number
  totalBytes: number | null
  queuePosition: number
  bytesPerSecond: number
  etaSeconds: number | null
  message: string
  verification: string
  usedSource: number | null
}

export interface StoredTurn { role: number; content: string; thinking: string; aborted?: boolean }
export interface StoredSession { id: string; title: string; createdAt: string; updatedAt: string; turns: StoredTurn[]; model: string; pinned?: boolean; archived?: boolean; /** 会话自己的工作区；空串 = 跟随默认工作区 */ workspace?: string }
/** 会话导出包络：version 单独写，后面加字段时旧导入器仍能认。 */
export interface SessionExport { format: string; version: number; exportedAt: string; session: StoredSession }

/** 随消息发送的一张图片。只在这一轮有效，不写进会话。 */
export interface ChatImagePayload { mimeType: string; dataBase64: string }

/** 按轮撤销的结果：做不到的文件逐条列出来，不假装原子。 */
export interface AgentUndoResult {
  ok: boolean
  message: string
  restored: number
  deleted: number
  unrestorable: string[]
  turnsRemoved: boolean
}

/** 「我的模型」页只需要的绑定摘要：不带 turns 正文。 */
export interface SessionBinding { id: string; title: string; model: string; updatedAt: string }

/** 此刻真的占着内存的一份模型；不是「装了哪些」。 */
export interface RunningModel { name: string; contextLength: number; sizeVramBytes: number | null; resident: boolean; expiresAt: string | null }

/** 模型运行态：后端、可达性、驻留清单、正在启动或关闭的那一份。 */
export interface RuntimeState {
  backend: string
  kind: 'none' | 'ollama' | 'edge0' | 'embedded'
  detail: string
  connected: boolean
  busy: string
  /** 启动内置模型时 llama-server 最近一句进度；没有在启动就是空串。 */
  progress: string
  /** 模型目录清单版本号；删除 / 下载完成 / 外部文件变化时变。 */
  modelsRevision: number
  canControl: boolean
  running: RunningModel[]
}

/** 可选 GPU 扩展包的状态；bundled 表示安装包已经内置，不需要下载。 */
export interface GpuRuntimeState {
  state: 'bundled' | 'installed' | 'stale' | 'missing' | 'unsupported'
  installed: boolean
  bundled: boolean
  hasVulkan: boolean
  prompt: boolean
  version: string
  llamaBuild: string
  sizeBytes: number
  directory: string
  busy: boolean
  phase: string
  progress: number
  error: string
}

export interface GpuRuntimeActionResult {
  ok: boolean
  message: string
  status: GpuRuntimeState
}

/** 一次启动 / 关闭的结果；message 是能直接给用户看的一句话。 */
export interface RuntimeOpResult { ok: boolean; model: string; message: string; contextLength: number }

export interface ChatModels {
  backend: string
  backendDetail: string
  models: string[]
  /** 原地加入的外部模型（不在当前模型目录里）：name 是文件名，path 是原位置。 */
  externalModels?: { name: string; path: string }[]
  embeddedReady: boolean
  loaded: string[]
  busy: string
  revision: number
}

/** 全局扫描发现的一份模型；path 是原位置，「原地加入」与「移入模型目录」都带着它。 */
export interface ModelScanHit {
  path: string
  fileName: string
  directory: string
  bytes: number
  quant: string
  sizeLabel: string
  display: string
}

/** 一次全局扫描的状态快照；界面轮询它拿进度、结果与取消状态。 */
export interface ModelScanState {
  running: boolean
  done: boolean
  cancelled: boolean
  error: string
  directoriesScanned: number
  found: number
  results: ModelScanHit[]
  roots: string[]
  startedAt: string
  finishedAt: string
}

/** 外部模型操作（原地加入 / 移出列表 / 移入模型目录）的结果。 */
export interface ModelActionResult { ok: boolean; message: string; revision?: number }

/** 模型下载目录的状态；freeBytes 是当前目录所在磁盘的剩余空间。 */
export interface ModelDirectoryState {
  current: string
  default: string
  custom: boolean
  exists: boolean
  freeBytes: number
  error: string
}

export interface ModelDirectorySaveResult {
  ok: boolean
  message: string
  directory: ModelDirectoryState
}

export interface ModelDeleteResult { ok: boolean; message: string; revision?: number }


export interface StreamChunk { type: 'delta' | 'thinking' | 'done' | 'error' | 'warning'; text?: string; result?: ChatResult }
export interface ChatResult { text: string; completed: boolean; cancelled: boolean; error: string; completionTokens: number; promptTokens?: number; elapsedSeconds: number; thinking: string; tokensPerSecond: number; contextBudget?: number; contextWindow?: number }

export type BackendChoice = 'auto' | 'embedded' | 'ollama' | 'edge0'

/** 工作显示档位：detailed 每条都展开 / normal 只展开最新一条 / compact 默认全不展开。 */
export type WorkDisplayMode = 'detailed' | 'normal' | 'compact'

export type SettingsSavePhase = 'idle' | 'saving' | 'saved' | 'error'

export interface SettingsSaveStatus {
  phase: SettingsSavePhase
  error?: string
}

export interface AppSettings {
  theme: 'system' | 'light' | 'dark' | 'scheduled'
  /** 定时主题的浅色开始时间（HH:mm）；只在 theme=scheduled 时生效。 */
  themeLightAt: string
  /** 定时主题的深色开始时间（HH:mm）；与浅色开始相同则按浅色处理。 */
  themeDarkAt: string
  /** 界面色板：只换画布、导航与卡片的中性底，不动强调色与语义色。 */
  tint: 'ink' | 'paper' | 'jade' | 'dusk' | 'ember' | 'custom'
  /** 自定义色板的种子色（#RRGGBB）；只在 tint=custom 时生效。 */
  tintSeed: string
  /** 自定义色板的浓度（0–100）；只在 tint=custom 时生效。 */
  tintStrength: number
  /** 窗口材质：云母 / 云母 Alt（标签页云母）/ 亚克力 / 经典模糊 / 纯色。 */
  material: 'solid' | 'mica' | 'mica-alt' | 'acrylic' | 'blur'
  /** 材质通透度：0 = 最通透，100 = 最厚实；只影响透明材质，纯色固定不透明。 */
  materialDepth: number
  /** 圆角：只缩放五档圆角令牌，不改组件结构。 */
  cornerRadius: 'sharp' | 'standard' | 'round'
  /** 界面密度：只调主要容器的留白，不改字号。 */
  density: 'compact' | 'standard' | 'comfortable'
  /** 界面字号：只缩放界面文字；对话阅读区仍由 chatFontSize 管。 */
  uiFontSize: 'small' | 'standard' | 'large'
  /** 界面对比度：高对比只抬文字、描边与选中底，不换强调色。 */
  contrast: 'standard' | 'high'
  /** 代码块配色：只影响代码块与语法高亮，不改界面主题。 */
  codeTheme: 'follow' | 'light' | 'dark'
  /** 强化键盘焦点：只放大 :focus-visible 焦点环，不改布局。 */
  focusBoost: boolean
  /** 放大点击区域：抬高按钮、设置行与分段控件的最小高度。 */
  largeTargets: boolean
  /** 宽松阅读行距：只影响对话正文、公告与设置说明。 */
  relaxedText: boolean
  /** 屏幕阅读器播报：页面、设置分区与操作结果通过 aria-live 播报。 */
  announceChanges: boolean
  /** 是否显示「跳到主要内容」入口；默认关，开启后常驻在窗口顶部。 */
  skipLink: boolean
  /** 浅色主题下的强调色；深浅分套关闭时深色也用它。 */
  accent: string
  /** 深色主题下的强调色；只在 accentSplit 打开时生效。 */
  accentDark: string
  /** 深浅色各用一套强调色；关闭时两套都用 accent。 */
  accentSplit: boolean
  backend: BackendChoice
  autoCheckUpdate: boolean
  autoDownloadUpdate: boolean
  autoInstallOnQuit: boolean
  updateChannel: 'stable' | 'beta'
  deltaUpdate: boolean
  agentNetwork: boolean
  /** 无头浏览器模式：开启后浏览器只在后台跑（不显示窗口也不显示画面），模型自己操控并把结果带回对话；
   *  关闭时模型按需调用内置浏览器（显示在右栏「浏览器」视图）或系统浏览器窗口。 */
  browserHeadless: boolean
  /** 地址栏搜索默认使用的搜索引擎：google（默认）/ bing / baidu / douyin / duckduckgo。 */
  browserSearchEngine: 'google' | 'bing' | 'baidu' | 'douyin' | 'duckduckgo'
  /** 浏览器代理：http:// / https:// / socks5:// host:port；留空跟随系统代理。 */
  browserProxy: string
  /** 关闭主窗口时收进托盘；关掉后点关闭就是退出。 */
  closeToTray: boolean
  /** 同时下载数，1–3；改后重启应用生效。 */
  downloadConcurrency: number
  /** 单任务限速 KB/s；0 表示不限速。 */
  downloadLimitKbps: number
  downloadMaxGb: number
  /** 下载完成后弹应用内提示并请求任务栏注意。 */
  notifyDownloadComplete: boolean
  /** 内置推理窗口；0 表示按 Agent 预算自动（至少 12800）。 */
  inferenceContext: number
  /** GPU 层数；-1 表示按显存自动。 */
  inferenceGpuLayers: number
  /** 推理线程；0 表示按物理核自动。 */
  inferenceThreads: number
  /** 页面动画开关：关掉后换页与浮层都直接切换；不跟随系统「减少动态效果」。 */
  motion: boolean
  /** 换页效果：oneshot 一镜到底（两层同框整幅推移）/ fade 上浮淡入。只在页面动画打开时生效。 */
  pageTransition: 'oneshot' | 'fade'
  /** 下载量化档位：auto 算法挑 / ask 下载前选 / fixed 按首选档位。 */
  modelWeightMode: 'auto' | 'ask' | 'fixed'
  /** 推荐偏好：均衡 / 质量优先 / 速度优先。 */
  modelPreference: 'balanced' | 'quality' | 'speed'
  /** 固定档位模式的首选量化。 */
  modelPreferredQuant: string
  /** 推荐与下载评估使用的上下文长度：4096 / 8192 / 16384 / 32768。 */
  modelFitContext: number
  /** 是否允许显存放不下时把部分层卸载到 CPU。 */
  modelAllowCpuOffload: boolean
  /** KV cache 精度；量化 V 缓存依赖 Flash Attention。 */
  modelKvCacheType: 'f16' | 'q8_0' | 'q4_0'
  /** Flash Attention；关闭时量化 KV 自动回退 f16。 */
  modelFlashAttention: boolean
  /** 是否用真实对话/测速样本校准推荐速度。 */
  modelUseMeasuredPerformance: boolean
  /** 低于该解码速度的档位标记慢速；0 表示不限制。 */
  modelMinDecodeTokensPerSecond: number
  /** 模型目录合并方式：merged 同一模型各来源合成一张卡 / split 按来源拆开。 */
  modelCatalogGrouping: 'merged' | 'split'
  /** 启动页动画：full 完整 / quick 快速。 */
  startupSplash: 'full' | 'quick'
  /** 启动后打开哪一页。 */
  startupPage: 'library' | 'chat' | 'last'
  /** 对话发送键。 */
  chatSendKey: 'enter' | 'ctrl-enter'
  /** 对话正文与输入框字号。 */
  chatFontSize: 'small' | 'standard' | 'large'
  /** 对话阅读区字体：system / misans / catalog:id / custom:文件名。 */
  chatFont: string
  /** 长行自动换行；关闭后超长代码与日志横向滚动。 */
  chatWrapLong: boolean
  /** 任务模式下步骤与思考的显示档位。 */
  chatWorkDisplay: WorkDisplayMode
  /** 默认 Agent 形态；last 表示沿用上次选择。 */
  defaultAgentMode: 'last' | 'office' | 'code'
  /** 诊断日志总开关；默认关闭，打开后应用日志与对话日志才落盘。 */
  diagnosticLogEnabled: boolean
  /** 诊断日志保留方式：按天数或按总量。 */
  diagnosticLogMode: 'days' | 'size'
  /** 按天数保留时保留的天数。 */
  diagnosticLogDays: number
  /** 按总量保留时保留的 MB 数。 */
  diagnosticLogSizeMb: number
}

export interface DiagnosticLogStatus {
  enabled: boolean
  mode: 'days' | 'size'
  retentionDays: number
  retentionSizeMb: number
  directory: string
  appDirectory: string
  chatDirectory: string
  appBytes: number
  appFiles: number
  chatBytes: number
  chatFiles: number
  totalBytes: number
  currentAppFile: string
  currentChatFile: string
  lastError: string
  lastWriteAt?: string | null
}

export interface DiagnosticTail { text: string; status: DiagnosticLogStatus }
export interface DiagnosticCleanupResult { removed: number; freedBytes: number; failed: string[] }

export interface StorageOverview {
  dataRoot: string
  modelsDirectory: string
  logsDirectory: string
  updatesDirectory: string
  logsBytes: number
  updatesBytes: number
  modelBytes: number
  freeBytes: number
  error: string
}

export interface StorageCleanupResult { removed: number; freedBytes: number; failed: string[] }

export interface AutostartState {
  supported: boolean
  enabled: boolean
  startMinimized: boolean
  appPath: string
  registeredPath: string
  error: string
}

export interface AgentMemoryClearResult { sessions: number; noteFiles: number; failed: string[] }

export interface UpdateAssetInfo { name: string; size: number; url: string }

export interface UpdateCheck {
  available: boolean
  currentVersion: string
  latestVersion: string
  releaseName: string
  releaseUrl: string
  publishedAt: string
  notes: string
  asset: UpdateAssetInfo | null
  checksumsUrl: string | null
  checkedAt: string
  error: string
  channel?: 'stable' | 'beta'
  forced?: boolean
  rolloutPending?: boolean
  rolloutPercent?: number
  /** 用户同意换回的正式版比当前测试版低：这是一次往回装，不是升级。 */
  downgrade?: boolean
}

export type UpdateDownloadState = 'idle' | 'downloading' | 'paused' | 'verifying' | 'ready' | 'failed'

export interface UpdateDownload {
  state: UpdateDownloadState
  fileName: string
  receivedBytes: number
  totalBytes: number
  path: string
  verified: boolean
  expectedSha: string
  actualSha: string
  error: string
  version: string
  signed?: boolean
  checksumError?: string
  /**
   * installer：完整安装包；delta：增量计划。
   * 两种状态都可能是 ready，但只有 installer 能走整包安装预检。
   */
  kind?: 'installer' | 'delta' | ''
  /** 增量 ready 时已经写好的 apply-plan 路径；点升级直接用它，不再重新准备。 */
  planPath?: string
  /** connect 正在连源 / transfer 正在收字节 / verify 正在校验，空表示没在下载。 */
  stage?: 'connect' | 'transfer' | 'verify' | ''
  sourceHost?: string
  sourceIndex?: number
  sourceCount?: number
}

/** 应用内升级前置结论：能不能装、装的是哪一版、还差什么条件。 */
/** 增量准备结论：补丁与还原是否就绪、计划文件与下载体积。 */
export interface DeltaPrepareResult {
  ok: boolean
  version: string
  files: number
  bytes: number
  downloadedBytes: number
  planPath: string
  error: string
}

/** 上次升级的结论：版本号、是否成功、时间与原因。 */
export interface UpdateOutcome {
  version: string
  ok: boolean
  at: string
  reason: string
}

export interface UpdateInstallPrep {
  canInstall: boolean
  kind: 'installer' | 'portable' | 'dev'
  installerPath: string
  expectedSha: string
  version: string
  requiresElevation: boolean
  blockingReasons: string[]
  error: string
}

export interface UpdateInstallResult {
  version: string
  startedAt: number
}

export interface Edge0Settings { endpoint: string; modelAlias: string; modelDirectory: string }
export interface Edge0Status { available: boolean; endpoint: string; detail: string }
export interface Edge0State { settings: Edge0Settings; status: Edge0Status }

export type ModelSourceId = 'modelscope' | 'modelscope-intl' | 'huggingface' | 'opencsg'

export interface ModelSourceState {
  id: ModelSourceId
  name: string
  enabled: boolean
  ready: boolean
  requiresToken: boolean
  tokenConfigured: boolean
  detail: string
}

export interface ModelSourcesState {
  sources: ModelSourceState[]
  enabledCount: number
  readyCount: number
}

export interface ModelSourceUpdate { enabled: boolean; token?: string; clearToken?: boolean }

/** 一份长时程目标的快照（4.0.0 阶段 3）。三维预算各自给上限 / 已用 / 是否触顶。 */
export interface GoalDimension { limit: number | null; used: number; over: boolean }
export interface GoalSnapshot {
  objective: string
  acceptance: string[]
  state: 'active' | 'paused' | 'blocked' | 'complete'
  stateLabel: string
  version: number
  armed: boolean
  blockedCode: string
  blockedReason: string
  noProgressRounds: number
  verifiable: boolean
  turns: GoalDimension
  tokens: GoalDimension
  wallClock: GoalDimension
  minutesUsed: number
  updatedAt: string
}
export interface GoalResult { ok: boolean; error: string; goal: GoalSnapshot | null }

/** 一个正在跑的子任务：界面用它画卡片并给出「单独停止」。 */
export interface RunningSubTaskRow {
  id: string
  agent: string
  label: string
  objective: string
  maxTurns: number
  maxRuntimeSeconds: number
  startedAt: string
  secondsRunning: number
}
export interface SubTasksState { running: RunningSubTaskRow[]; capacity: number; inflightLimit: number }

export interface ExtractedLink { index: number; text: string; href: string; external: boolean }
/** 浏览器页签 v1：抓回来抽成正文与链接，界面转义渲染（不渲染 HTML、不执行脚本） */
export interface WebFetchResult {
  error: string
  url: string
  title: string
  text: string
  links: ExtractedLink[]
  rawChars: number
  truncated: boolean
  note: string
}

/** 右栏「浏览器」视图里真浏览器的状态（/api/browser/state 与 SSE state 帧）。 */
export interface BrowserState {
  running: boolean
  mode: 'builtin' | 'system' | 'headless' | string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** 设置里的「无头浏览器模式」是否开着：开着时浏览器只在后台跑，面板不显示画面。 */
  headless: boolean
  viewportWidth: number
  viewportHeight: number
  error: string
}

/** 面板回传的一次输入（坐标是 CSS 像素，相对浏览器视口）。 */
export interface BrowserInputPayload {
  kind: 'click' | 'move' | 'wheel' | 'key' | 'insertText'
  x?: number
  y?: number
  clickCount?: number
  deltaX?: number
  deltaY?: number
  type?: 'keyDown' | 'keyUp'
  key?: string
  code?: string
  virtualKey?: number
  modifiers?: number
  text?: string
}

export type BrowserStreamEvent = { type: 'state'; state: BrowserState } | { type: 'frame'; data: string }

export interface DiffLineView { kind: '+' | '-' | ' '; text: string; old: number; new: number }
export interface DiffHunkView { header: string; oldStart: number; oldCount: number; newStart: number; newCount: number; lines: DiffLineView[] }
/** 行级 diff 的响应。hasBase=false 表示没有改动前的备份，比不出来。 */
export interface WorkspaceDiff {
  error: string
  hasBase: boolean
  note?: string
  added?: number
  removed?: number
  truncated?: boolean
  fallback?: string
  eolOnly?: boolean
  hunks?: DiffHunkView[]
}

/** 工作区面板：文件节点、文件预览、改动记录（4.0.0 阶段 5）。全部只读。 */
export interface WorkspaceEntry { name: string; relativePath: string; isDirectory: boolean; size: number; children: number; kindLabel: string }
export interface WorkspaceFile {
  relativePath: string
  /** 枚举在线上是数字，界面一律读 kindKey */
  kind: number
  kindKey: 'text' | 'markdown' | 'code' | 'image' | 'document' | 'needs-shell' | 'binary' | 'missing' | 'too-large'
  text: string
  encoding: string
  size: number
  totalLines: number
  truncated: boolean
  note: string
  dataUrl?: string
}
export interface WorkspaceInfo {
  root: string
  defaultRoot: string
  builtInDefaultRoot: string
  isDefault: boolean
  defaultIsBuiltIn: boolean
  exists: boolean
  bytes: number
  files: number
  folders: number
  sizeLabel: string
  defaultExists: boolean
  defaultBytes: number
  defaultFiles: number
  defaultFolders: number
  defaultSizeLabel: string
}
/** 工作区监听：revision 只增不减；changed 只是最近变过的相对路径提示。 */
export interface WorkspaceRevision { revision: number; changed: string[] }
export interface WorkspaceChangeRow { relativePath: string; action: string; actionLabel: string; reversible: boolean; checkpointId: string; bytes: number; at: string; tool: string; sessionId: string }

export type AgentToolStatus = 'confirm' | 'run' | 'ok' | 'fail' | 'denied'

export interface AgentToolItem {
  id: string
  name: string
  target: string
  status: AgentToolStatus
  detail?: string
  ms?: number
  round?: number
}

/** 一份会话记忆：只装程序按执行结果记下的进度，按「会话编号 + 工作目录」隔离。 */
export interface AgentMemorySessionInfo {
  key: string
  task: string
  updatedAt: string
  changed: string[]
  commands: string[]
  deadEnds: string[]
}

export interface AgentSkillInfo {
  name: string
  title?: string
  description: string
  category?: string
  slash?: string
  triggers?: string[]
  source: 'builtin' | 'workspace'
  path: string
}

export interface AgentMemoryInfo {
  workspace: string
  notes: { workspace: string[]; global: string[] }
  sessions: AgentMemorySessionInfo[]
}

/**
 * 这次执行的窗口安排：要了多大的窗口、后端实际给了多少（报不出来为 null）、对话与单次回复各留多少。
 * enough 为 false 时 note 里有一句给人看的原因。
 */
export interface AgentWindowInfo {
  planned: number
  actual: number | null
  modelMax: number | null
  budget: number
  maxReply: number
  enough: boolean
  note: string
}

export type AgentTodoStatus = 'pending' | 'in_progress' | 'completed'

export interface AgentTodoItem { index: number; content: string; status: AgentTodoStatus }

export interface AgentConfirm {
  runId: string
  callId: string
  tool: string
  target: string
  title: string
  detail: string
  kind: string
}

export type AgentEvent =
  | { type: 'run'; runId: string; sessionId: string; workspace: string; model: string; profile?: string; displayName?: string; planOnly?: boolean; planPath?: string; followPlan?: boolean; boundModel?: string; bindKind?: string; goal?: GoalSnapshot | null; goalSuspended?: boolean; window?: AgentWindowInfo }
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool'; runId: string; id: string; name: string; target: string; status: AgentToolStatus; detail?: string; ms?: number; round?: number }
  | { type: 'todo'; items: AgentTodoItem[]; warning?: string }
  | { type: 'confirm'; runId: string; callId: string; tool: string; target: string; title: string; detail: string; kind: string }
  | { type: 'done'; runId: string; text: string; stop: string; rounds: number; toolCalls: number; error: string; todo: AgentTodoItem[]; planPath?: string; goal?: GoalSnapshot | null; goalSaveError?: string; window?: AgentWindowInfo; emptyOutput?: boolean; incompleteTodos?: number; thinking?: string }
  | { type: 'goal'; state: string; text: string; reason: string; ok: boolean }
  | { type: 'subtask'; runId: string; callId: string; taskId: string; label: string; phase: 'started' | 'ended'; status: string; detail?: string; ok?: boolean; ms?: number }
  | { type: 'error'; text: string; code?: string }
  | { type: 'notice'; text: string }

export interface FontLibraryItem {
  id: string
  name: string
  englishName: string
  languages: string[]
  styles: string[]
  license: string
  sizeBytes: number
  sample: string
  previewUrl: string
  installed: boolean
  source: 'catalog' | 'custom'
  copyright: string
}

export interface FontLibraryState {
  catalog: FontLibraryItem[]
  custom: FontLibraryItem[]
  totalBytes: number
}

/** 内核上报的下载进度；active 为 false 表示当前没在下。 */
export interface FontDownloadProgress {
  id: string
  active: boolean
  received: number
  total: number
  source: string
  attempt: number
  sourceCount: number
}

/** 用量统计的时间范围：今日 / 近 7 天 / 近 30 天 / 全部。 */
export type StatsRange = 'today' | '7d' | '30d' | 'all'

export interface UsageTotals {
  turns: number
  sessions: number
  chatTurns: number
  agentTurns: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  inputChars: number
  outputChars: number
  toolCalls: number
  durationMs: number
  okTurns: number
  cancelledTurns: number
  errorTurns: number
  limitedTurns: number
  tokensUnreportedTurns: number
}

export interface DailyUsage {
  date: string
  turns: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  inputChars: number
  outputChars: number
  toolCalls: number
  durationMs: number
}

export interface ProjectUsage {
  workspace: string
  name: string
  totals: UsageTotals
  lastActivityAt: string
}

export interface ModelUsage {
  model: string
  turns: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  inputChars: number
  outputChars: number
  toolCalls: number
  durationMs: number
}

export interface KindUsage {
  kind: 'chat' | 'agent' | string
  label: string
  turns: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  inputChars: number
  outputChars: number
  toolCalls: number
  durationMs: number
}

export interface RecentUsage {
  id: string
  at: string
  kind: 'chat' | 'agent' | string
  workspace: string
  projectName: string
  sessionId: string
  title: string
  model: string
  promptTokens: number
  completionTokens: number
  totalTokens: number
  inputChars: number
  outputChars: number
  toolCalls: number
  rounds: number
  durationMs: number
  outcome: 'ok' | 'cancelled' | 'error' | 'limited' | string
  tokensReported: boolean
}

export interface StatsDashboard {
  range: StatsRange
  project: string
  projectName: string
  generatedAt: string
  totals: UsageTotals
  projects: ProjectUsage[]
  daily: DailyUsage[]
  models: ModelUsage[]
  kinds: KindUsage[]
  recent: RecentUsage[]
}
