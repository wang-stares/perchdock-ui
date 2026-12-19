import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, ChevronRight, Cpu, Loader2, RefreshCw, Search, X } from 'lucide-react'
import { api } from '../api'
import { HardwarePopover } from '../components/HardwarePopover'
import type { AppSettings, CatalogModel, DownloadJob, HardwareProfile, ModelFit, ModelSourcesState, ModelVariant, ModelWeightOption, ModelWeightPlan, Recommendation } from '../types'

function bytes(value: number | null | undefined) {
  if (!value) return '—'
  const gb = value / 1024 / 1024 / 1024
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(value / 1024 / 1024)} MB`
}
function downloads(value: number) {
  if (value >= 10000) return `${(value / 10000).toFixed(1)} 万`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
  return String(value)
}
function sourceLabel(kind: number) {
  if (kind === 0) return '魔搭'
  if (kind === 2) return '魔搭国际'
  if (kind === 3) return 'OpenCSG'
  return 'Hugging Face'
}
function sourcesLabel(model: CatalogModel) {
  return model.sources.map(sourceLabel).join(' · ')
}
function clientFit(size: number, hw: HardwareProfile | null, allowCpuOffload: boolean): ModelFit | null {
  if (!hw?.budgetGb) return null
  const required = size / 1024 / 1024 / 1024 * 1.15 + 0.8
  let budget = hw.budgetGb
  let offloadNote = ''
  if (allowCpuOffload && hw.hasGpu && required > budget) {
    const ram = hw.availableRamGb > 0 ? hw.availableRamGb : hw.ramGb
    budget = hw.gpuMemoryGb * 0.9 + Math.max(0, ram - 2) * 0.85
    offloadNote = '；部分层需卸载到 CPU'
  }
  if (hw.freeDiskBytes > 0 && hw.freeDiskBytes < size * 1.2) {
    return { level: 0, requiredGb: required, budgetGb: budget, reason: `磁盘剩余 ${hw.freeDiskGb.toFixed(1)} GB，不足以存放该模型文件`, label: '不可运行', usable: false }
  }
  if (budget <= 0.1) return { level: 0, requiredGb: required, budgetGb: budget, reason: '未能读取可用内存信息，暂时无法评估运行条件', label: '不可运行', usable: false }
  const ratio = required / budget
  const ceiling = offloadNote ? 2 : 3
  if (ratio <= 0.55) return { level: Math.min(3, ceiling), requiredGb: required, budgetGb: budget, reason: `约占 ${required.toFixed(1)} GB，本机可用 ${budget.toFixed(1)} GB，运行余量充足${offloadNote}`, label: ceiling === 2 ? '可运行' : '推荐运行', usable: true }
  if (ratio <= 0.95) return { level: 2, requiredGb: required, budgetGb: budget, reason: `约占 ${required.toFixed(1)} GB，接近本机可用 ${budget.toFixed(1)} GB，建议关闭占用较高的其他程序${offloadNote}`, label: '可运行', usable: true }
  if (ratio <= 1.2) return { level: 1, requiredGb: required, budgetGb: budget, reason: `约占 ${required.toFixed(1)} GB，已超过本机可用 ${budget.toFixed(1)} GB，预计生成速度明显下降${offloadNote}`, label: '受限运行', usable: true }
  return { level: 0, requiredGb: required, budgetGb: budget, reason: `需要约 ${required.toFixed(1)} GB，本机可用 ${budget.toFixed(1)} GB，超出本机资源预算`, label: '不可运行', usable: false }
}
function fitClass(fit: ModelFit | null) {
  if (!fit) return ''
  return [3, 2, 1, 0].includes(fit.level) ? ['comfortable', 'workable', 'tight', 'too-large'][3 - fit.level] : ''
}
function fitChip(fit: ModelFit | null) {
  if (!fit) return { cls: '', label: '待检测' }
  return { cls: fit.level === 3 ? 'success' : fit.level === 2 ? 'accent' : fit.level === 1 ? 'warn' : 'danger', label: fit.label }
}
function avatarText(model: CatalogModel) {
  const clean = model.displayName.replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, '')
  return clean.slice(0, 1).toUpperCase() || model.publisher.slice(0, 1).toUpperCase() || 'M'
}

/** 同一量化的候选：不同来源的文件体积或校验值不同，下载引擎会当成两份文件，必须分开下。 */
function WeightOptionCard({ option, alternates, busy, onDownload }: {
  option: ModelWeightOption
  alternates: ModelWeightOption[]
  busy: boolean
  onDownload: (option: ModelWeightOption) => void
}) {
  const perf = option.performance ?? option.fit.performance
  return (
    <article className={`weight-option ${option.recommended ? 'recommended' : ''} ${option.fit.usable ? '' : 'blocked'}`}>
      <div className="weight-option-top">
        <b>{option.variant.quantization}</b>
        {option.recommended && <span className="chip success">算法推荐</span>}
        {perf?.measured && <span className="chip success">实测 {perf.samples ?? 0} 次</span>}
        {!option.fit.usable && <span className="chip danger">不可运行</span>}
        {option.variant.sources.length > 1 && <span className="chip" data-tip="下载时按 魔搭 → 魔搭国际 → OpenCSG → Hugging Face 的顺序尝试">{option.variant.sources.length} 个来源</span>}
        <span className="grow" />
        <span className="weight-size">{bytes(option.variant.sizeBytes)}</span>
      </div>
      <div className="weight-stats">
        <span>{perf ? `预计 ${perf.decodeText}` : '速度未知'}</span>
        <span>质量 {option.quality.toFixed(0)}</span>
        <span data-tip={option.breakdown ? `质量 ${option.breakdown.quality.toFixed(0)} · 速度 ${option.breakdown.speed.toFixed(0)} · 适配 ${option.breakdown.fit.toFixed(0)} · 上下文 ${option.breakdown.context.toFixed(0)} · 置信度 ${option.breakdown.confidence.toFixed(0)}` : undefined}>匹配 {option.score.toFixed(0)}</span>
        {perf && <span>{perf.bottleneck}</span>}
        {option.fit.memoryPlan && <span>最大 {option.fit.memoryPlan.maxContextTokens.toLocaleString()} 上下文</span>}
      </div>
      <div className="weight-foot">
        <span className="source">{option.variant.hasChecksum ? '源端 SHA256 可校验' : '缺少 SHA256，不能下载'}</span>
        <span className="grow" />
        <button
          type="button"
          className="btn primary sm"
          disabled={!option.fit.usable || !option.variant.hasChecksum || busy}
          onClick={() => onDownload(option)}
        >
          {busy ? <Loader2 className="spin" /> : <ArrowDownToLine />}
          下载这一档
        </button>
      </div>
      {alternates.length > 0 && (
        <details className="weight-alternates">
          <summary>另有 {alternates.length} 个同名档位（不同来源的文件）</summary>
          {alternates.map((alternate, index) => (
            <div className="weight-alternate" key={`${alternate.variant.fileName}-${index}`}>
              <span>{bytes(alternate.variant.sizeBytes)}</span>
              <span className="source">{alternate.variant.hasChecksum ? '源端 SHA256 可校验' : '缺少 SHA256，不能下载'}</span>
              <span className="grow" />
              <button
                type="button"
                className="btn ghost sm"
                disabled={!alternate.fit.usable || !alternate.variant.hasChecksum || busy}
                onClick={() => onDownload(alternate)}
              >
                下载这一档
              </button>
            </div>
          ))}
        </details>
      )}
    </article>
  )
}

/** 档位面板：渲染在被点的那张卡下面，先出骨架再出内容，不让用户对着空白等。 */
function WeightPicker({ model, plan, loading, error, busy, onClose, onDownload }: {
  model: CatalogModel
  plan: ModelWeightPlan | null
  loading: boolean
  error: string
  busy: boolean
  onClose: () => void
  onDownload: (option: ModelWeightOption) => void
}) {
  const root = useRef<HTMLElement>(null)

  useEffect(() => {
    // 面板出现在被点卡片的下方；卡片贴着窗口底部时把它滚进可视区，不往页面顶部跳。
    root.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [])

  // 同一个量化的多个候选收成一行：主行直接下载，其余折叠在卡片里，来源只在下载时才区分。
  const groups = useMemo(() => {
    const map = new Map<string, ModelWeightOption[]>()
    for (const option of plan?.options ?? []) {
      const key = option.variant.quantization || option.variant.fileName
      const list = map.get(key)
      if (list) list.push(option)
      else map.set(key, [option])
    }
    return [...map.values()]
  }, [plan])

  return (
    <section className="weight-picker" ref={root} aria-label="选择量化档位">
      <div className="weight-picker-head">
        <div>
          <div className="eyebrow" lang="en">Weights</div>
          <h2>选择量化档位 · {model.displayName}</h2>
        </div>
        <button type="button" className="btn ghost icon sm" aria-label="关闭档位选择" onClick={onClose}><X /></button>
      </div>
      {loading && (
        <div className="weight-options">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="weight-option shimmer" style={{ height: 108 }} />)}
        </div>
      )}
      {!loading && error && <div className="empty-state" style={{ padding: 16 }}>{error}</div>}
      {!loading && !error && groups.length === 0 && <div className="empty-state" style={{ padding: 16 }}>这个仓库没有可单独下载的 GGUF 档位。</div>}
      {!loading && !error && groups.length > 0 && (
        <div className="weight-options">
          {groups.map(([primary, ...alternates]) => (
            <WeightOptionCard
              key={primary.variant.quantization || primary.variant.fileName}
              option={primary}
              alternates={alternates}
              busy={busy}
              onDownload={onDownload}
            />
          ))}
        </div>
      )}
    </section>
  )
}

/**
 * 换页会卸载本页：目录结果挂在模块上，重新挂载直接复用，60 秒内不重拉。
 * 每次挂载都重拉一次，响应会落在转场中间——「全部」列表几十张卡时就是一次上百毫秒的长帧。
 */
const CACHE_MS = 60_000
const catalogCache = {
  recommend: { items: [] as Recommendation[], at: 0 },
  search: { models: [] as CatalogModel[], query: '', grouping: '', at: 0 },
}

export function LibraryPage({ hardware, settings, onChange, onHardware, jobs, toast }: {
  hardware: HardwareProfile | null
  settings: AppSettings
  onChange: (patch: Partial<AppSettings>) => void
  onHardware: () => void
  jobs: DownloadJob[]
  toast: (message: string) => void
}) {
  const [mode, setMode] = useState<'recommend' | 'all'>('recommend')
  const [recommendations, setRecommendations] = useState<Recommendation[]>([])
  // 档位面板跟着被点的那张卡走：openKey 是那张卡的 key，内容渲染在它下面。
  const [openKey, setOpenKey] = useState('')
  const [weightPlan, setWeightPlan] = useState<ModelWeightPlan | null>(null)
  const [planLoading, setPlanLoading] = useState(false)
  const [planError, setPlanError] = useState('')
  // 只让最后一次点开的请求生效：期间点了别的卡，旧结果直接丢掉。
  const planSeq = useRef(0)
  // 后台校准的序号：只让最后一次 loadRecommend 发起的校准生效。
  const refineSeq = useRef(0)
  const refineTimer = useRef<number | null>(null)
  useEffect(() => () => { if (refineTimer.current) window.clearTimeout(refineTimer.current) }, [])
  const [models, setModels] = useState<CatalogModel[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [warning, setWarning] = useState('')
  const [hwOpen, setHwOpen] = useState(false)
  const [busyKey, setBusyKey] = useState('')
  const [page, setPage] = useState(1)
  const [sourceState, setSourceState] = useState<ModelSourcesState | null>(null)
  const grouping = settings.modelCatalogGrouping

  useEffect(() => {
    let alive = true
    void api.sources().then(state => {
      if (alive) setSourceState(state)
    }).catch(() => { /* 读不到就按来源设置页自己的提示处理，不影响模型列表 */ })
    return () => { alive = false }
  }, [])

  async function loadRecommend(force = false) {
    const hit = !force && catalogCache.recommend.items.length > 0 && Date.now() - catalogCache.recommend.at < CACHE_MS
    if (hit) { setRecommendations(catalogCache.recommend.items); setLoading(false); return }
    setLoading(true); setWarning('')
    try {
      const data = await api.recommend()
      catalogCache.recommend = { items: data, at: Date.now() }
      setRecommendations(data)
      // 首屏只按文件大小估；GGUF 头里的层数/KV 头数要真去读，读到后按 key 替换对应卡，慢也不挡首屏。
      // 校准期间用户又点了重新拉取/切来源时，旧校准结果直接丢掉，别把上一轮的口径盖回来。
      const seq = ++refineSeq.current
      // 校准放到换页转场播完之后再发：它回来时会整组换掉四张卡，落在转场中间就是一次长帧。
      if (refineTimer.current) window.clearTimeout(refineTimer.current)
      refineTimer.current = window.setTimeout(() => {
        void api.refine().then(refined => {
          if (seq !== refineSeq.current || !refined.length) return
          setRecommendations(prev => {
            const byKey = new Map(refined.map(item => [item.model.key, item]))
            return prev.map(item => byKey.get(item.model.key) ?? item)
          })
        }).catch(() => { /* 校准失败就保持旧口径，不弹错 */ })
      }, 700)
    } catch (e) {
      setWarning(e instanceof Error ? e.message : '模型来源暂时不可用')
    } finally { setLoading(false) }
  }

  async function loadAll(search: string, pageNo = 1, append = false, force = false) {
    const hit = !force && !append && pageNo === 1 && catalogCache.search.models.length > 0
      && catalogCache.search.query === search && catalogCache.search.grouping === grouping
      && Date.now() - catalogCache.search.at < CACHE_MS
    if (hit) { setModels(catalogCache.search.models); setPage(1); setLoading(false); return }
    setLoading(true); setWarning('')
    try {
      const data = await api.search(search, pageNo, 24, grouping)
      setModels(prev => {
        if (!append) return data.models
        // 每一页各自合并，翻页直接拼会把落在不同页、不同来源的同一个模型再画一张卡。
        const seen = new Set(prev.map(model => model.key))
        const next = [...prev]
        for (const model of data.models) {
          if (seen.has(model.key)) continue
          seen.add(model.key)
          next.push(model)
        }
        return next
      })
      if (!append && pageNo === 1) catalogCache.search = { models: data.models, query: search, grouping, at: Date.now() }
      setPage(pageNo)
      if (data.warning) setWarning(data.warning)
    } catch (e) {
      setWarning(e instanceof Error ? e.message : '模型来源暂时不可用')
    } finally { setLoading(false) }
  }

  useEffect(() => { void loadRecommend() }, [])
  useEffect(() => {
    if (mode !== 'all') return
    // 停手 260ms 就查：再长就不是「防抖」而是「等它反应」。
    const timer = window.setTimeout(() => { void loadAll(query, 1, false) }, 260)
    return () => window.clearTimeout(timer)
  }, [mode, query, grouping])

  // 合并方式一变，卡片 key 跟着变（拆分模式带来源后缀），已展开的面板必须收掉。
  useEffect(() => {
    planSeq.current += 1
    setOpenKey(''); setWeightPlan(null); setPlanError(''); setPlanLoading(false); setBusyKey('')
  }, [grouping])

  const activeJobs = jobs.filter(job => job.state === 0 || job.state === 4)
  const displayModels = useMemo(() => {
    if (mode === 'recommend') return []
    return models
  }, [mode, models])

  async function startDownload(model: CatalogModel, variant?: ModelVariant) {
    setBusyKey(model.key)
    try {
      let pick = variant ?? model.variants[0]
      if (!pick) {
        const loaded = await api.variants(model.key)
        pick = loaded.variants[0]
        if (!pick) throw new Error('这个模型没有可单独下载的 GGUF 档位')
      }
      if (!pick.hasChecksum) throw new Error('这个档位没有源端 SHA256，无法确认文件与源一致，已拒绝下载')
      const job = await api.startDownload(model.key, pick.fileName)
      if (job.state === 2) throw new Error(job.message || '下载被拒绝')
      if (job.state === 4) toast(`已排队 ${pick.quantization} · ${bytes(pick.sizeBytes)}`)
      else toast(`已开始下载 ${pick.quantization} · ${bytes(pick.sizeBytes)}`)
      return true
    } catch (e) {
      toast(e instanceof Error ? e.message : '下载启动失败')
      return false
    } finally { setBusyKey('') }
  }

  function closeWeights() {
    planSeq.current += 1
    setOpenKey(''); setWeightPlan(null); setPlanError(''); setPlanLoading(false); setBusyKey('')
  }

  /** 面板立刻出现在被点卡片下面（先骨架），结果回来再替换；再点一次收起。 */
  async function openWeights(model: CatalogModel) {
    if (openKey === model.key) { closeWeights(); return }
    const seq = ++planSeq.current
    setOpenKey(model.key); setWeightPlan(null); setPlanError(''); setPlanLoading(true); setBusyKey(model.key)
    try {
      const plan = await api.weights(model.key)
      if (seq !== planSeq.current) return
      setWeightPlan(plan)
    } catch (e) {
      if (seq !== planSeq.current) return
      setPlanError(e instanceof Error ? e.message : '读取量化档位失败')
    } finally {
      if (seq === planSeq.current) { setPlanLoading(false); setBusyKey('') }
    }
  }

  /** 下载入口：下载时选就摊开档位；自动/固定直接取服务端算出的推荐档，不在前端猜 variants[0]。 */
  async function requestDownload(model: CatalogModel, variant?: ModelVariant) {
    if (settings.modelWeightMode === 'ask') {
      await openWeights(model)
      return
    }
    if (variant) {
      await startDownload(model, variant)
      return
    }
    setBusyKey(model.key)
    try {
      const plan = await api.weights(model.key)
      const best = plan.options.find(option => option.recommended)?.variant
      if (!best) {
        toast('本机没有能运行的档位；可调低上下文或允许 CPU 卸载后再试')
        return
      }
      await startDownload(model, best)
    } catch (e) {
      toast(e instanceof Error ? e.message : '读取量化档位失败')
    } finally { setBusyKey('') }
  }

  function activeJob(fileName: string) {
    return activeJobs.find(job => job.fileName === fileName)
  }

  const activeSources = sourceState?.sources.filter(source => source.ready) ?? []
  const pendingSources = sourceState?.sources.filter(source => source.enabled && !source.ready) ?? []

  return (
    <div className="page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow" lang="en">Model library</div>
          <h1 className="page-title">模型库</h1>
          {/* 页头说明只留「没有来源」这类必须动手的情况；正常态不写产品介绍。 */}
          {sourceState !== null && activeSources.length === 0 && (
            <p className="page-sub">{pendingSources.length > 0
              ? `当前没有可用模型来源；${pendingSources.map(source => source.name).join('、')}已开启但待配置凭据。请先配置，或在「设置 → 模型来源」中开启其他来源。`
              : '尚未启用模型来源。请先在「设置 → 模型来源」中开启至少一个来源。'}</p>
          )}
        </div>
        <div className="head-actions" style={{ position: 'relative' }}>
          <button className="btn ghost" onClick={() => setHwOpen(v => !v)}><Cpu />设备信息</button>
          <button className="btn primary" onClick={() => { if (mode === 'recommend') void loadRecommend(true); else void loadAll(query, 1, false, true) }}>
            <RefreshCw />刷新目录
          </button>
          <HardwarePopover open={hwOpen} hardware={hardware} onClose={() => setHwOpen(false)} />
        </div>
      </div>

      <section className="library-summary" aria-label="本机适配评估">
        <div className="summary-main">
          <span className="summary-kicker">本机适配评估</span>
          <div className="summary-count">
            <strong>{mode === 'recommend' ? (loading ? '—' : recommendations.length) : (loading ? '—' : models.length)}</strong>
            <small>{mode === 'recommend' ? '个推荐模型' : '条目录记录'}</small>
          </div>
        </div>
        <div className="summary-tile">
          <span>推理预算</span>
          <b>{hardware ? `${hardware.budgetGb.toFixed(1)} GB` : '—'}</b>
          <small>{hardware?.hasGpu ? `${hardware.gpuName} · 显存优先` : 'CPU 推理'}</small>
        </div>
        <div className="summary-tile">
          <span>模型来源</span>
          <b>{sourceState ? `${sourceState.readyCount} 个来源` : '—'}</b>
          <small>{sourceState
            ? `${activeSources.map(source => source.name).join(' · ') || (pendingSources.length ? '暂无可用来源' : '未启用任何来源')}${pendingSources.length ? ` · ${pendingSources.map(source => source.name).join('、')}待配置` : ''}`
            : '正在读取来源设置'}</small>
        </div>
      </section>

      <div className="toolbar">
        <div className="segmented" role="tablist" aria-label="模型列表范围">
          <button role="tab" aria-selected={mode === 'recommend'} data-guide="library-recommend-tab" className={mode === 'recommend' ? 'active' : ''} onClick={() => setMode('recommend')}>推荐</button>
          <button role="tab" aria-selected={mode === 'all'} className={mode === 'all' ? 'active' : ''} onClick={() => setMode('all')}>全部</button>
        </div>
        {mode === 'all' && (
          <>
            <div className="segmented" role="group" aria-label="模型目录合并方式">
              <button type="button" aria-pressed={grouping === 'merged'} className={grouping === 'merged' ? 'active' : ''} onClick={() => onChange({ modelCatalogGrouping: 'merged' })} data-tip="同一模型的不同来源合成一张卡，来源只在下载时按顺序尝试">合并同款</button>
              <button type="button" aria-pressed={grouping === 'split'} className={grouping === 'split' ? 'active' : ''} onClick={() => onChange({ modelCatalogGrouping: 'split' })} data-tip="每个来源一张卡，档位与下载只走那个来源">按来源拆开</button>
            </div>
            <label className="search">
              <Search />
              <input value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索模型，例如 qwen、llama、deepseek" aria-label="搜索模型" />
              {query && <button className="btn ghost icon sm" onClick={() => setQuery('')} aria-label="清空搜索"><X /></button>}
            </label>
          </>
        )}
        <div className="toolbar-right">
          {hardware ? <><span className="hw-cpu">{hardware.cpuName?.replace(/(Intel|AMD)/, '$1') || '本机'}</span><span className="hw-sep">·</span><span>{hardware.ramGb.toFixed(0)} GB 内存</span>{hardware.hasGpu && <><span className="hw-sep">·</span><span className="hw-gpu">{hardware.gpuName}</span></>}</> : '正在读取设备信息…'}
        </div>
      </div>

      {warning && <div className="empty-state" style={{ padding: '12px 16px', textAlign: 'left', marginBottom: 12, color: 'var(--warn)' }}>{warning}</div>}

      <div className="section-head">
        <div>
          <h2>{mode === 'recommend' ? '本机推荐' : '全部模型'}</h2>
        </div>
        <span className="chip accent">{mode === 'recommend' ? '按推理预算排序' : '源站目录'}</span>
      </div>

      {mode === 'recommend' ? (
        <div className="model-grid">
          {loading && recommendations.length === 0 ? Array.from({ length: 4 }).map((_, i) => <div key={i} className="model-card shimmer" style={{ height: 210 }} />) : recommendations.map((rec, index) => {
            const fit = rec.fit
            const perf = rec.performance ?? fit?.performance
            const chip = fitChip(fit)
            const ratio = fit ? Math.min(1, fit.requiredGb / Math.max(fit.budgetGb, 0.01)) : 0
            return (
              <Fragment key={rec.model.key}>
                <article className="model-card" data-guide={index === 0 ? 'library-first' : undefined}>
                  <div className="model-top">
                    <div className="model-avatar" aria-hidden>{avatarText(rec.model)}</div>
                    <div className="model-title">
                      <div className="model-name">{rec.model.displayName}</div>
                      <div className="model-pub">{rec.model.publisher} · {rec.model.parameterLabel} · 匹配 {Math.round(rec.score)} · {downloads(rec.model.downloads)} 次下载</div>
                    </div>
                    <span className={`chip ${chip.cls} fit-pill`}>{chip.label}</span>
                  </div>
                  {/* 四格定宽信息：标签在上、值在下，两行就够。六列挤成一行时
                      来源一换行就把整张卡撑高，同排卡片因此留下大片空白。 */}
                  <div className="model-specs">
                    <div className="meta-field"><span className="meta-label">体积</span><span className="meta-value">{bytes(rec.variant.sizeBytes)}</span></div>
                    <div className="meta-field"><span className="meta-label">档位</span><span className="meta-value">{rec.variant.quantization}</span></div>
                    <div className="meta-field"><span className="meta-label">预计速度</span><span className="meta-value">{perf ? (perf.measured ? `实测 ${perf.decodeText}` : perf.decodeText) : '—'}</span></div>
                    <div className="meta-field"><span className="meta-label">上下文</span><span className="meta-value">{fit?.memoryPlan ? fit.memoryPlan.maxContextTokens.toLocaleString() : '—'}</span></div>
                  </div>
                  {/* 这根条以前没有标签，像一条遗留分隔线；补上「显存占用」和实际数字才读得懂。 */}
                  <div className="model-fit">
                    <span className="model-fit-label">显存占用</span>
                    <div className={`fit-track ${fitClass(fit)}`}><i style={{ width: `${fit ? Math.max(4, ratio * 100) : 0}%` }} /></div>
                    <span className="model-fit-value">{fit ? `${fit.requiredGb.toFixed(1)} / ${fit.budgetGb.toFixed(1)} GB` : '待检测'}</span>
                  </div>
                  <div className="model-foot">
                    <span className={`chip ${rec.model.commercialUse ? 'success' : 'warn'}`}>{rec.model.commercialUse ? '可商用' : '商用需确认'}</span>
                    <span className="source">{rec.model.license}</span>
                    <span className="grow" />
                    <span className="model-source" data-tip={sourcesLabel(rec.model)}>{sourcesLabel(rec.model)}</span>
                    <button className="btn primary sm" disabled={busyKey === rec.model.key || !!activeJob(rec.variant.fileName)} onClick={() => void requestDownload(rec.model, rec.variant)}>
                      {busyKey === rec.model.key ? <Loader2 className="spin" /> : activeJob(rec.variant.fileName) ? <Loader2 className="spin" /> : <ArrowDownToLine />}
                      {activeJob(rec.variant.fileName)?.state === 4 ? '排队中' : activeJob(rec.variant.fileName) ? '下载中' : settings.modelWeightMode === 'ask' ? '选档下载' : '下载'}
                    </button>
                  </div>
                </article>
                {openKey === rec.model.key && (
                  <WeightPicker
                    model={rec.model}
                    plan={weightPlan}
                    loading={planLoading}
                    error={planError}
                    busy={busyKey === rec.model.key}
                    onClose={closeWeights}
                    onDownload={option => void startDownload(rec.model, option.variant).then(ok => { if (ok) closeWeights() })}
                  />
                )}
              </Fragment>
            )
          })}
          {!loading && recommendations.length === 0 && <div className="empty-state"><h3>暂无推荐结果</h3><p>调整搜索词，或切换到「全部」浏览源站目录。</p></div>}
        </div>
      ) : (
        <>
          <div className="model-grid">
            {loading && displayModels.length === 0 ? Array.from({ length: 6 }).map((_, i) => <div key={i} className="model-card shimmer" style={{ height: 190 }} />) : displayModels.map(model => {
              const first = model.variants[0]
              const fit = first ? clientFit(first.sizeBytes, hardware, settings.modelAllowCpuOffload) : null
              const chip = fitChip(fit)
              return (
                <Fragment key={model.key}>
                  <article className="model-card">
                    <div className="model-top">
                      <div className="model-avatar" aria-hidden>{avatarText(model)}</div>
                      <div className="model-title">
                        <div className="model-name">{model.displayName}</div>
                        <div className="model-pub">{model.publisher} · {model.parameterLabel} · {downloads(model.downloads)} 次下载</div>
                      </div>
                      <span className={`chip ${chip.cls} fit-pill`}>{chip.label}</span>
                    </div>
                    <div className="model-specs">
                      <div className="meta-field"><span className="meta-label">档位</span><span className="meta-value">{first?.quantization ?? '待获取'}</span></div>
                      <div className="meta-field"><span className="meta-label">体积</span><span className="meta-value">{first ? bytes(first.sizeBytes) : '—'}</span></div>
                      <div className="meta-field"><span className="meta-label">参数</span><span className="meta-value">{model.parameterLabel}</span></div>
                    </div>
                    <div className="model-fit">
                      <span className="model-fit-label">显存占用</span>
                      <div className={`fit-track ${fitClass(fit)}`}><i style={{ width: `${fit ? Math.max(4, Math.min(1, fit.requiredGb / Math.max(fit.budgetGb, 0.01)) * 100) : 0}%` }} /></div>
                      <span className="model-fit-value">{fit ? `${fit.requiredGb.toFixed(1)} / ${fit.budgetGb.toFixed(1)} GB` : '待检测'}</span>
                    </div>
                    <div className="model-foot">
                      <span className={`chip ${model.commercialUse ? 'success' : 'warn'}`}>{model.commercialUse ? '可商用' : '商用需确认'}</span>
                      <span className="source">{model.license}</span>
                      <span className="grow" />
                      <span className="model-source" data-tip={sourcesLabel(model)}>{sourcesLabel(model)}</span>
                      <button className="btn ghost sm" disabled={busyKey === model.key} onClick={() => void openWeights(model)}>
                        {busyKey === model.key && planLoading ? <Loader2 className="spin" /> : null}档位<ChevronRight />
                      </button>
                      <button className="btn primary sm" disabled={busyKey === model.key || (first ? !!activeJob(first.fileName) : false)} onClick={() => void requestDownload(model)}>
                        {busyKey === model.key ? <Loader2 className="spin" /> : <ArrowDownToLine />}{settings.modelWeightMode === 'ask' ? '选档' : '下载'}
                      </button>
                    </div>
                  </article>
                  {openKey === model.key && (
                    <WeightPicker
                      model={model}
                      plan={weightPlan}
                      loading={planLoading}
                      error={planError}
                      busy={busyKey === model.key}
                      onClose={closeWeights}
                      onDownload={option => void startDownload(model, option.variant).then(ok => { if (ok) closeWeights() })}
                    />
                  )}
                </Fragment>
              )
            })}
          </div>
          {displayModels.length > 0 && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 16 }}>
              <button className="btn ghost" disabled={loading} onClick={() => void loadAll(query, page + 1, true)}>
                {loading ? <Loader2 className="spin" /> : null}继续加载
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
