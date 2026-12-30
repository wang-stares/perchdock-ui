import { startTransition, useEffect, useMemo, useRef, useState } from 'react'
import { Cpu, Download, FolderOpen, Loader2, Power, PowerOff, RefreshCw, Search, ShieldCheck, Trash2, X } from 'lucide-react'
import { api } from '../api'
import { whenMorphSettled } from '../motion/sweep'
import { isPageParked, usePageActivation } from '../motion/page'
import type { ChatModels, GpuRuntimeState, ModelScanHit, ModelScanState, RuntimeState, SessionBinding } from '../types'

function gib(value: number | null) {
  if (!value || value <= 0) return '—'
  const gb = value / 1024 / 1024 / 1024
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(value / 1024 / 1024)} MB`
}

function expiresLabel(expiresAt: string | null) {
  if (!expiresAt) return '常驻'
  const at = new Date(expiresAt).getTime()
  if (Number.isNaN(at)) return '未知'
  const left = Math.round((at - Date.now()) / 60000)
  if (left <= 0) return '正在卸载'
  return `${left} 分钟后自动卸载`
}

/** 名称对上只认「相等」与「一边是另一边加冒号的开头」；与后端 ModelBinding 同口径。 */
function sameModel(a: string, b: string) {
  return a === b || a.startsWith(`${b}:`) || b.startsWith(`${a}:`)
}

/**
 * 「我的模型」页：本机模型的启动与关闭。
 *
 * 与「模型库」的分工：模型库管「装什么」，这一页管「跑什么」。会话绑的是这一页启动的那一份，
 * 所以换模型必须回到这里先关再开——不在对话页给下拉，因为中途换模型会让历史整段重算，
 * 那个代价不该藏在下拉里。
 *
 * 4.2 起这一页改成「一份模型一张卡，原地改状态」：旧版把运行中与可启动分成两套网格，
 * 启动 / 关闭时卡片会在两段之间跳，页面高度也跟着抖；单列稳定排序后，启停只改卡片里的
 * 状态和按钮，不再搬动卡片。
 */
export function ModelsPage({ toast, onOpenChat, onOpenLibrary }: {
  toast: (message: string) => void
  onOpenChat: (origin?: HTMLElement) => void
  onOpenLibrary: (origin?: HTMLElement) => void
}) {
  const [runtime, setRuntime] = useState<RuntimeState | null>(null)
  const [models, setModels] = useState<ChatModels | null>(null)
  const [sessions, setSessions] = useState<SessionBinding[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [busyName, setBusyName] = useState('')
  // 二次确认：只对「已经有别的驻留、还要再启动一份」这一步；启动没在跑的那份不需要确认。
  const [confirmLoad, setConfirmLoad] = useState<string | null>(null)
  const [allowMultiple, setAllowMultiple] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [gpuOffer, setGpuOffer] = useState<{ name: string; multiple: boolean } | null>(null)
  const [gpuState, setGpuState] = useState<GpuRuntimeState | null>(null)
  const [gpuInstallBusy, setGpuInstallBusy] = useState(false)
  const [gpuNote, setGpuNote] = useState('')
  // 全局扫描（5.7.0-beta.3）：面板打开时读一次状态，扫描中轮询进度；结果只在用户点「原地加入 / 移入模型目录」后才进入「我的模型」。
  const [scanOpen, setScanOpen] = useState(false)
  const [scan, setScan] = useState<ModelScanState | null>(null)
  const [scanFolders, setScanFolders] = useState<string[]>([])
  const [scanFolderInput, setScanFolderInput] = useState('')
  const [scanAction, setScanAction] = useState('')

  const dataSig = useRef('')
  const scanSig = useRef('')
  // 并发 refresh 会乱序返回：只认最后一次发起的请求，旧响应不再覆盖新状态。
  const refreshSeq = useRef(0)
  // 运行态轮询与 refresh 也会互相覆盖：单独发一个号，谁后发谁算。
  const runtimeSeq = useRef(0)
  const lastRevision = useRef(-1)

  async function refresh(silent = false, quiet = false) {
    const seq = ++refreshSeq.current
    const runtimeToken = ++runtimeSeq.current
    if (!silent) setLoading(true)
    if (!quiet) setRefreshing(true)
    const apply = (update: () => void) => {
      // 首访过场期间把整页模型列表/运行态的更新留到缩放结束，避免在动画里再排一次几百张卡片。
      whenMorphSettled(() => {
        if (seq !== refreshSeq.current) return
        startTransition(() => {
          update()
          if (!quiet) setRefreshing(false)
          setLoading(false)
        })
      })
    }
    try {
      const [state, chatModels, bindings] = await Promise.all([
        api.runtime(),
        api.chatModels(),
        api.sessionBindings(),
      ])
      if (seq !== refreshSeq.current || runtimeToken !== runtimeSeq.current) return
      lastRevision.current = Math.max(state.modelsRevision ?? 0, chatModels.revision ?? 0)
      const sig = JSON.stringify([state, chatModels, bindings.sessions])
      apply(() => {
        if (quiet) {
          if (sig === dataSig.current) return
          dataSig.current = sig
        } else dataSig.current = sig
        setRuntime(state)
        setModels(chatModels)
        setSessions(bindings.sessions)
        setError('')
      })
    } catch (e) {
      if (seq !== refreshSeq.current) return
      if (quiet) return
      apply(() => setError(e instanceof Error ? e.message : '读不到模型运行态'))
    }
  }

  function applyScan(next: Awaited<ReturnType<typeof api.modelScan>>) {
    const sig = JSON.stringify(next)
    whenMorphSettled(() => {
      if (sig === scanSig.current || isPageParked('models')) return
      startTransition(() => { scanSig.current = sig; setScan(next) })
    })
  }

  /** 目录版本没变就只更新运行态；变了才重拉清单，避免每 4 秒都扫一次目录。 */
  async function poll() {
    const token = ++runtimeSeq.current
    try {
      const state = await api.runtime()
      if (token !== runtimeSeq.current) return
      if (state.modelsRevision !== lastRevision.current) {
        await refresh(true)
        return
      }
      // 4 秒一次的空轮询不要每次都换引用：内容没变就保留旧对象，卡片与列表不重渲染。
      setRuntime(prev => JSON.stringify(prev) === JSON.stringify(state) ? prev : state)
    } catch {
      // 轮询失败不弹错，下一次再试；手动刷新仍可立刻反馈。
    }
  }

  useEffect(() => {
    void refresh()
    void api.modelScan().then(applyScan).catch(() => { /* 没扫过时也会回空闲态；读不到不拦页面 */ })
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !isPageParked('models')) void poll()
    }, 4000)
    return () => window.clearInterval(timer)
    // 只在挂载时启动；refresh / poll 只读 ref 与 setter，不依赖本次渲染的 state。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 从别的页切回来时静默刷新一次运行态与模型清单（保活不重挂，数据不能停在离开时）；内容没变不提交。
  usePageActivation('models', () => {
    void refresh(true, true)
    void api.modelScan().then(applyScan).catch(() => { /* 读不到就保留旧状态 */ })
  })

  // 启动 / 关闭期间每秒读一次运行态，把 llama-server 的加载进度带到卡片上。
  useEffect(() => {
    if (!busyName) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !isPageParked('models')) void poll()
    }, 1000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busyName])

  // 安装 GPU 包期间单独轮询状态，让用户能看到下载/校验进度。
  useEffect(() => {
    if (!gpuInstallBusy) return
    const timer = window.setInterval(() => {
      void api.gpuRuntime().then(next => setGpuState(next)).catch(() => { /* 保留上一次状态 */ })
    }, 800)
    return () => window.clearInterval(timer)
  }, [gpuInstallBusy])

  const running = runtime?.running ?? []
  const installed = models?.models ?? []
  const names = useMemo(() => {
    const list = [...installed]
    for (const item of running) {
      if (!list.some(name => sameModel(name, item.name))) list.push(item.name)
    }
    return list
  }, [installed, running])

  const externalByName = useMemo(() => {
    const map: Record<string, string> = {}
    for (const item of models?.externalModels ?? []) map[item.name] = item.path
    return map
  }, [models])

  // 扫描进行中每 500ms 拉一次进度；关闭面板不取消扫描，重新打开继续看。
  useEffect(() => {
    if (!scanOpen || !scan?.running) return
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || isPageParked('models')) return
      void api.modelScan().then(next => setScan(next)).catch(() => { /* 保留上一次进度 */ })
    }, 500)
    return () => window.clearInterval(timer)
  }, [scanOpen, scan?.running])

  async function openScan() {
    setScanOpen(true)
    try {
      setScan(await api.modelScan())
    } catch (e) {
      toast(e instanceof Error ? e.message : '读不到扫描状态')
    }
  }

  function addScanFolder() {
    const value = scanFolderInput.trim().replace(/^"|"$/g, '')
    if (!value) return
    if (!scanFolders.some(folder => folder.toLowerCase() === value.toLowerCase())) {
      setScanFolders(prev => [...prev, value])
    }
    setScanFolderInput('')
  }

  async function startScan() {
    setScanAction('scan')
    try {
      const next = await api.startModelScan(scanFolders)
      setScan(next)
      if (next.error) toast(next.error)
    } catch (e) {
      toast(e instanceof Error ? e.message : '启动全局扫描失败')
    } finally {
      setScanAction('')
    }
  }

  async function cancelScan() {
    setScanAction('scan-cancel')
    try {
      setScan(await api.cancelModelScan())
    } catch (e) {
      toast(e instanceof Error ? e.message : '取消扫描失败')
    } finally {
      setScanAction('')
    }
  }

  /** 扫描结果逐份处理：原地加入只登记路径，移入模型目录会搬走文件。 */
  async function handleScanHit(hit: ModelScanHit, mode: 'add' | 'move') {
    const key = `${mode}:${hit.path}`
    setScanAction(key)
    try {
      const result = mode === 'add' ? await api.addExternalModel(hit.path) : await api.importModelFile(hit.path)
      toast(result.message)
      if (!result.ok) {
        setError(result.message)
        // 多半是目录或清单已经变了（同名、已存在、被移走）：重拉一次扫描状态把过时项去掉。
        void api.modelScan().then(setScan).catch(() => { /* 保留原结果 */ })
        return
      }
      if (typeof result.revision === 'number') lastRevision.current = result.revision
      setScan(current => {
        if (!current) return current
        const results = current.results.filter(item => item.path !== hit.path)
        return { ...current, results, found: results.length }
      })
      setError('')
      await refresh(true)
    } catch (e) {
      const text = e instanceof Error ? e.message : '处理模型失败'
      setError(text)
      toast(text)
    } finally {
      setScanAction('')
    }
  }

  const availableCount = names.filter(name => !running.some(item => sameModel(item.name, name))).length

  async function startModel(name: string, multiple: boolean) {
    setBusyName(name)
    try {
      const result = await api.loadModel(name, multiple)
      toast(result.message)
      if (!result.ok) setError(result.message)
      setConfirmLoad(null)
      setAllowMultiple(false)
      await refresh(true)
    } catch (e) {
      const text = e instanceof Error ? e.message : '启动失败'
      setError(text)
      toast(text)
    } finally {
      setBusyName('')
    }
  }

  async function load(name: string, multiple: boolean) {
    setConfirmLoad(null)
    // 安装 GPU 包时不能有模型在跑；已经有驻留就不再打断用户，直接用当前后端启动。
    if (running.length === 0) {
      try {
        const gpu = await api.gpuRuntime()
        if (gpu.prompt) {
          setGpuState(gpu)
          setGpuNote('')
          setGpuOffer({ name, multiple })
          return
        }
      } catch {
        // 读不到 GPU 状态不该阻止模型启动，直接按现有后端走。
      }
    }

    await startModel(name, multiple)
  }

  async function installGpuAndStart() {
    if (!gpuOffer) return
    setGpuInstallBusy(true)
    setGpuNote('')
    try {
      const result = await api.installGpuRuntime()
      setGpuState(result.status)
      if (!result.ok) {
        setGpuNote(result.message)
        return
      }
      toast(result.message)
      const offer = gpuOffer
      setGpuOffer(null)
      await startModel(offer.name, offer.multiple)
    } catch (e) {
      const text = e instanceof Error ? e.message : '安装显卡加速组件失败'
      setGpuNote(text)
    } finally {
      setGpuInstallBusy(false)
    }
  }

  async function skipGpuInstall() {
    const offer = gpuOffer
    if (!offer) return
    setGpuOffer(null)
    setGpuNote('')
    await startModel(offer.name, offer.multiple)
  }

  async function dismissGpuPrompt() {
    try {
      const result = await api.dismissGpuPrompt()
      setGpuState(result.status)
    } catch {
      // 记不住选择也不该阻止这次启动。
    }
    await skipGpuInstall()
  }

  async function unload(name: string) {
    setBusyName(name)
    try {
      const result = await api.unloadModel(name)
      toast(result.message)
      if (!result.ok) setError(result.message)
      await refresh(true)
    } catch (e) {
      const text = e instanceof Error ? e.message : '关闭失败'
      setError(text)
      toast(text)
    } finally {
      setBusyName('')
    }
  }

  async function remove(name: string) {
    const externalPath = externalByName[name]
    if (externalPath) {
      // 外部模型只能「移出列表」：不删原文件，也不做乐观移除，等后端确认。
      setBusyName(name)
      setConfirmDelete(null)
      try {
        const result = await api.removeExternalModel(externalPath)
        toast(result.message)
        if (!result.ok) {
          setError(result.message)
          setConfirmDelete(name)
        } else {
          if (typeof result.revision === 'number') lastRevision.current = result.revision
          await refresh(true)
        }
      } catch (e) {
        const text = e instanceof Error ? e.message : '移出列表失败'
        setError(text)
        toast(text)
      } finally {
        setBusyName('')
      }
      return
    }

    const before = models
    setBusyName(name)
    setConfirmDelete(null)
    // 先乐观移除：文件删除后卡片立刻消失，不再等一次全量刷新才更新。
    setModels(current => current
      ? { ...current, models: current.models.filter(item => item !== name), revision: (current.revision ?? 0) + 1 }
      : current)
    try {
      const result = await api.deleteModel(name)
      toast(result.message)
      if (!result.ok) {
        setModels(before)
        setError(result.message)
        setConfirmDelete(name)
      } else {
        if (typeof result.revision === 'number') lastRevision.current = result.revision
        await refresh(true)
      }
    } catch (e) {
      setModels(before)
      const text = e instanceof Error ? e.message : '删除失败'
      setError(text)
      toast(text)
    } finally {
      setBusyName('')
    }
  }

  const boundSessions = (name: string) => sessions.filter(session => session.model && sameModel(session.model, name)).length

  return (
    <div className="page models-page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow" lang="en">Runtime</div>
          <h1 className="page-title">我的模型</h1>
          <p className="page-sub">
            启动哪一份，对话与代理就用哪一份。本地模型换一份要重载权重、历史也要整段重算，所以会话一旦绑上就跟着它走到底；
            要换别的模型，先在这里关掉当前这份，再新建会话。
          </p>
        </div>
        <div className="head-actions">
          <button className="btn ghost" onClick={() => void openScan()}>
            <Search />全局扫描
          </button>
          <button className="btn ghost" onClick={() => void refresh()} disabled={refreshing}>
            <RefreshCw className={refreshing ? 'spin' : ''} />刷新
          </button>
        </div>
      </div>

      <section className="library-summary" aria-label="运行态">
        <div className="summary-main">
          <span className="summary-kicker">当前后端</span>
          <div className="summary-count">
            <strong>{loading && !runtime ? '—' : running.length}</strong>
            <small>份模型驻留</small>
          </div>
          {/* 后端详情里可能是一整串 exe 候选路径，主卡只留一句状态；
              完整内容放 title，排查时悬停可见，不再把卡片撑成一堵路径墙。 */}
          <p data-tip={runtime?.detail}>{runtime
            ? (runtime.connected ? `${runtime.backend} · 已连接` : '未连接')
            : loading ? '正在读取运行态…' : '读不到运行态'}
          </p>
        </div>
        <div className="summary-tile">
          <span>推理预算</span>
          <b>{gib(running.reduce((total, item) => total + (item.sizeVramBytes ?? 0), 0))}</b>
          <small>{running.length ? '驻留模型占用（后端上报）' : '当前没有占用'}</small>
        </div>
        <div className="summary-tile">
          <span>可启动</span>
          <b>{loading && !models ? '—' : availableCount}</b>
          <small>{loading && !models ? '正在读取本机模型…' : installed.length ? `本机可用 ${installed.length} 份` : '本机没有可用模型'}</small>
        </div>
      </section>

      {error && <div className="empty-state" style={{ padding: '12px 16px', textAlign: 'left', marginBottom: 12, color: 'var(--danger)' }}>{error}</div>}

      {gpuOffer && (
        <div className="gpu-offer">
          <div className="gpu-offer-copy">
            <span className="gpu-offer-icon" aria-hidden><Download size={16} /></span>
            <div>
              <b>检测到可用的 Vulkan，安装显卡加速组件？</b>
              <span>
                约 33 MB。安装后启动模型会优先用显卡，失败会自动回退 CPU；现在先用 CPU 启动也不影响。
              </span>
              {gpuState?.busy && (
                <div className="model-progress inline" style={{ marginTop: 8 }}>
                  <Loader2 className="spin" />
                  <span>{gpuState.phase === 'downloading' ? '正在下载' : gpuState.phase === 'installing' ? '正在安装' : '正在校验'} · {Math.round(gpuState.progress * 100)}%</span>
                </div>
              )}
              {gpuNote && <div className="gpu-offer-error">{gpuNote}</div>}
            </div>
          </div>
          <div className="gpu-offer-actions">
            {!gpuState?.busy && (
              <>
                <button className="btn primary sm" disabled={gpuInstallBusy} onClick={() => void installGpuAndStart()}><Download />安装并启动</button>
                <button className="btn ghost sm" disabled={gpuInstallBusy} onClick={() => void skipGpuInstall()}>以后再说</button>
                <button className="btn ghost sm" disabled={gpuInstallBusy} onClick={() => void dismissGpuPrompt()}>不再提示</button>
              </>
            )}
            {gpuState?.busy && (
              <button className="btn ghost sm" onClick={() => void api.cancelGpuRuntime().then(setGpuState).catch(() => {})}>取消安装</button>
            )}
          </div>
        </div>
      )}

      {runtime && !runtime.connected && (
        <div className="first-run-tip" style={{ marginBottom: 14 }}>
          <span className="first-run-icon" aria-hidden><Cpu size={15} /></span>
          <div className="first-run-copy">
            <b>没有连上任何推理后端</b>
            <span>装好本机 Ollama，或把 llama-server 放进内置运行时目录；也可以在「设置」里改后端选择。连上之后这里才会列出可启动的模型。</span>
          </div>
        </div>
      )}

      {scanOpen && (
        <section className="scan-panel" aria-label="全局扫描">
          <div className="scan-head">
            <span className="scan-icon" aria-hidden><Search size={16} /></span>
            <div className="scan-head-copy">
              <b>全局扫描</b>
              <span>在本机固定磁盘和你添加的文件夹里找可以加载的 GGUF。只读文件名与体积，不会改动文件；选好后再决定原地加入还是移入模型目录。</span>
            </div>
            <button className="btn ghost sm" onClick={() => setScanOpen(false)}><X />收起</button>
          </div>

          <div className="scan-controls">
            <div className="scan-folder-form">
              <input
                className="settings-input"
                value={scanFolderInput}
                onChange={event => setScanFolderInput(event.target.value)}
                onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addScanFolder() } }}
                placeholder="加一个要扫的文件夹，例如 E:\Models（固定磁盘每次都会扫）"
                aria-label="要扫描的文件夹"
                spellCheck={false}
                disabled={!!scan?.running}
              />
              <button className="btn ghost sm" disabled={!!scan?.running || !scanFolderInput.trim()} onClick={addScanFolder}>添加文件夹</button>
            </div>
            <div className="scan-actions">
              {scan?.running ? (
                <button className="btn ghost sm" disabled={scanAction === 'scan-cancel'} onClick={() => void cancelScan()}>
                  {scanAction === 'scan-cancel' ? <Loader2 className="spin" /> : <X />}取消扫描
                </button>
              ) : (
                <button className="btn primary sm" disabled={scanAction === 'scan'} onClick={() => void startScan()}>
                  {scanAction === 'scan' ? <Loader2 className="spin" /> : <Search />}{scan?.done ? '重新扫描' : '开始扫描'}
                </button>
              )}
            </div>
          </div>

          {scanFolders.length > 0 && (
            <div className="scan-folders">
              <span className="scan-folders-label">额外扫描：</span>
              {scanFolders.map(folder => (
                <span className="scan-folder-chip" key={folder} title={folder}>
                  <FolderOpen size={12} />
                  <span>{folder}</span>
                  <button
                    type="button"
                    aria-label={`移除 ${folder}`}
                    disabled={!!scan?.running}
                    onClick={() => setScanFolders(prev => prev.filter(item => item !== folder))}
                  ><X size={11} /></button>
                </span>
              ))}
            </div>
          )}

          {scan?.running && (
            <div className="scan-progress" role="status">
              <Loader2 className="spin" />
              <span>
                正在扫描：已查看 {scan.directoriesScanned.toLocaleString()} 个文件夹，发现 {scan.found} 份模型
                {scan.roots.length ? ` · 范围 ${scan.roots.join('、')}` : ''}
              </span>
            </div>
          )}

          {scan?.error && !scan.running && <div className="scan-error">{scan.error}</div>}

          {scan?.done && !scan.running && !scan.error && (
            <div className="scan-results">
              {scan.cancelled && <div className="scan-note">扫描已取消，下面是取消前找到的 {scan.results.length} 份模型。</div>}
              {scan.results.length === 0 ? (
                <div className="scan-empty">
                  <b>没有发现新的模型</b>
                  <span>模型目录里已有的，以及分片、视觉投影器、附属权重和小于 50 MB 的文件不会列出。</span>
                </div>
              ) : (
                <>
                  <div className="scan-note">
                    找到 {scan.results.length} 份不在当前模型目录里的模型。原地加入不改动原文件；移入模型目录会把文件搬进当前下载目录（跨盘会先复制），之后与普通模型一样可以删除。
                  </div>
                  <ul className="scan-result-list">
                    {scan.results.map(hit => {
                      const addKey = `add:${hit.path}`
                      const moveKey = `move:${hit.path}`
                      return (
                        <li className="scan-result" key={hit.path}>
                          <div className="scan-result-copy">
                            <b className="scan-result-name" title={hit.fileName}>{hit.display || hit.fileName}</b>
                            <span className="scan-result-meta">
                              {hit.sizeLabel} · <span className="scan-result-dir" title={hit.path}>{hit.directory}</span>
                            </span>
                          </div>
                          <div className="scan-result-actions">
                            <button className="btn primary sm" disabled={!!scanAction} onClick={() => void handleScanHit(hit, 'add')}>
                              {scanAction === addKey ? <Loader2 className="spin" /> : <FolderOpen />}原地加入
                            </button>
                            <button className="btn ghost sm" disabled={!!scanAction} title="把文件搬进当前模型下载目录" onClick={() => void handleScanHit(hit, 'move')}>
                              {scanAction === moveKey ? <Loader2 className="spin" /> : <Download />}移入模型目录
                            </button>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </>
              )}
            </div>
          )}

          {!scan && (
            <div className="scan-note">还没有扫描过。点「开始扫描」会检查本机固定磁盘；要扫移动盘或某个特定目录，先在上面把它加进来。</div>
          )}
        </section>
      )}

      <div className="section-head">
        <div>
          <h2>本机模型</h2>
          <p>{runtime?.canControl
            ? '启动后一直驻留，避免下一次请求临时重新加载；关掉才会释放内存。'
            : '这个后端的模型驻留由服务自己管理，栖坞不接管启停。'}</p>
        </div>
        <div className="section-actions">
          <span className={running.length ? 'chip success' : 'chip'}>{running.length ? `${running.length} 份驻留` : '没有驻留'}</span>
          <button className="btn ghost sm" onClick={event => onOpenLibrary(event.currentTarget)}><Cpu />去模型库下载</button>
        </div>
      </div>

      {loading && !models
        ? (
          <div className="model-grid" aria-busy="true">
            {[0, 1].map(index => (
              <article className="model-card skeleton" key={index} aria-hidden>
                <div className="model-top">
                  <div className="skeleton-avatar shimmer" />
                  <div className="model-title">
                    <div className="skeleton-line shimmer" style={{ width: '62%' }} />
                    <div className="skeleton-line shimmer" style={{ width: '38%', marginTop: 8 }} />
                  </div>
                  <div className="skeleton-pill shimmer" />
                </div>
                <div className="model-foot">
                  <div className="skeleton-line shimmer" style={{ width: '48%' }} />
                </div>
              </article>
            ))}
          </div>
        )
        : names.length === 0
        ? (
          <div className="empty-state">
            <div className="empty-state-icon"><ShieldCheck /></div>
            <h3>本机没有可用模型</h3>
            <p>到「模型库」按本机内存与显存挑一个可运行的量化档位，下载完成后回到这里启动；电脑里别处如果已经有 GGUF，也可以直接全局扫描找出来。</p>
            <div className="empty-actions">
              <button className="btn primary" onClick={event => onOpenLibrary(event.currentTarget)}>前往模型库</button>
              <button className="btn ghost" onClick={() => void openScan()}><Search />全局扫描本机模型</button>
            </div>
          </div>
        )
        : (
          <div className="model-grid">
            {names.map(name => {
              const run = running.find(item => sameModel(item.name, name))
              const isBusy = busyName === name
              const externalPath = externalByName[name]
              return (
                <article className="model-card" key={name}>
                  <div className="model-top">
                    <div className="model-avatar">{run ? <Power size={18} /> : name.slice(0, 1).toUpperCase()}</div>
                    <div className="model-title">
                      <div className="model-name">{run?.name ?? name}</div>
                      {isBusy ? (
                        <div className="model-progress inline">
                          <Loader2 className="spin" />
                          <span>{runtime?.progress || (run ? '正在关闭模型…' : '正在启动模型…')}</span>
                        </div>
                      ) : (
                        <div className="model-pub" title={externalPath || undefined}>
                          {run
                            ? (run.contextLength ? `窗口 ${run.contextLength.toLocaleString()} tokens` : '窗口未知（后端没报）')
                            : externalPath ? '未驻留 · 外部位置（原文件不移动）' : '未驻留 · 启动后才能对话'}
                        </div>
                      )}
                    </div>
                    <span className={`chip ${run ? (run.resident ? 'success' : 'warn') : externalPath ? 'accent' : ''}`}>
                      {run ? expiresLabel(run.expiresAt) : externalPath ? '外部位置' : '可用'}
                    </span>
                  </div>

                  {run && (
                    <div className="model-meta">
                      <div className="meta-field"><span className="meta-label">占用显存</span><b className="meta-value">{gib(run.sizeVramBytes)}</b></div>
                      <div className="meta-field"><span className="meta-label">绑定会话</span><b className="meta-value">{boundSessions(name)}</b></div>
                      <div className="meta-field"><span className="meta-label">后端</span><b className="meta-value">{runtime?.backend ?? '—'}</b></div>
                    </div>
                  )}

                  <div className="model-foot">
                    {run ? (
                      <>
                        <span className="source">
                          关掉后，绑着它的旧会话不能继续发消息，需要新建会话；{externalPath ? '外部模型关闭后可以移出列表，不会删原文件。' : '模型文件可在关闭后删除。'}
                        </span>
                        <span className="grow" />
                        {runtime?.canControl && (
                          <button className="btn ghost sm" disabled={isBusy} onClick={() => void unload(name)}>
                            {isBusy ? <Loader2 className="spin" /> : <PowerOff />}关闭
                          </button>
                        )}
                      </>
                    ) : confirmDelete === name ? (
                      <div className="delete-confirm">
                        <span className="note">
                          {externalPath
                            ? <>移出只会把这份模型从「我的模型」列表里去掉，磁盘上的原文件不会删除：<code className="scan-path-code">{externalPath}</code></>
                            : <>删除会把磁盘上的 GGUF 和下载记录一起移除，不能恢复。{boundSessions(name) > 0 ? ` 有 ${boundSessions(name)} 个会话绑着这份；删除后这些会话不能继续。` : ''}</>}
                        </span>
                        <div className="delete-confirm-actions">
                          <button className="btn ghost sm" onClick={() => setConfirmDelete(null)}>取消</button>
                          <button className={`btn sm ${externalPath ? 'ghost' : 'danger'}`} disabled={isBusy} onClick={() => void remove(name)}>
                            {isBusy ? <Loader2 className="spin" /> : externalPath ? <X /> : <Trash2 />}{externalPath ? '确认移出' : '确认删除'}
                          </button>
                        </div>
                      </div>
                    ) : confirmLoad === name ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
                        <span className="note">
                          {running.length
                            ? `已经有 ${running.map(item => item.name).join('、')} 在跑。建议先关掉它再启动；确实要同时驻留，就勾下面这一项。`
                            : '启动会把这份权重读进内存，大模型可能要等几十秒到几分钟。'}
                        </span>
                        {running.length > 0 && (
                          <label className="note" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <input type="checkbox" checked={allowMultiple} onChange={e => setAllowMultiple(e.target.checked)} />
                            同时驻留两份（我知道可能顶爆内存）
                          </label>
                        )}
                        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                          <button className="btn ghost sm" onClick={() => { setConfirmLoad(null); setAllowMultiple(false) }}>取消</button>
                          <button className="btn primary sm" disabled={isBusy} onClick={() => void load(name, allowMultiple)}>
                            {isBusy ? <Loader2 className="spin" /> : <Power />}确认启动
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <span className="source" title={externalPath || undefined}>
                          {running.length ? '会先要你确认是否同时驻留' : externalPath ? `外部位置：${externalPath}` : '启动后新会话默认绑它'}
                        </span>
                        <span className="grow" />
                        {externalPath ? (
                          <button className="btn ghost sm" disabled={isBusy} onClick={() => { setConfirmLoad(null); setConfirmDelete(name) }}>
                            <X />移出列表
                          </button>
                        ) : (
                          <button className="btn danger sm" disabled={isBusy} onClick={() => { setConfirmLoad(null); setConfirmDelete(name) }}>
                            <Trash2 />删除
                          </button>
                        )}
                        {runtime?.canControl !== false && (
                          <button className="btn primary sm" disabled={isBusy} onClick={() => setConfirmLoad(name)}>
                            <Power />启动
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        )}

      {running.length > 0 && (
        <div className="settings-index-note">
          <button className="btn ghost sm" onClick={event => onOpenChat(event.currentTarget)}>回对话页继续</button>
        </div>
      )}
    </div>
  )
}
