import { startTransition, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, BarChart3, Bot, Clock3, Coins, FolderKanban, Layers, MessageSquareText, RefreshCw, Wrench } from 'lucide-react'
import { api } from '../api'
import type { KindUsage, ProjectUsage, RecentUsage, StatsDashboard, StatsRange, UsageTotals } from '../types'
import { useSlidingPill } from '../motion/slidingPill'
import { whenMorphSettled } from '../motion/sweep'
import { usePageActivation, isPageParked } from '../motion/page'

const RANGE_OPTIONS: { value: StatsRange; label: string }[] = [
  { value: 'today', label: '今日' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部' },
]

const EMPTY_TOTALS: UsageTotals = {
  turns: 0,
  sessions: 0,
  chatTurns: 0,
  agentTurns: 0,
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  inputChars: 0,
  outputChars: 0,
  toolCalls: 0,
  durationMs: 0,
  okTurns: 0,
  cancelledTurns: 0,
  errorTurns: 0,
  limitedTurns: 0,
  tokensUnreportedTurns: 0,
}

function formatCount(value: number) {
  const number = Number.isFinite(value) ? Math.max(0, value) : 0
  return Math.round(number).toLocaleString('zh-CN')
}

function trimZero(text: string) {
  return text.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')
}

function formatTokens(value: number) {
  const number = Number.isFinite(value) ? Math.max(0, value) : 0
  if (number >= 100_000_000) return `${trimZero((number / 100_000_000).toFixed(2))} 亿`
  if (number >= 10_000) return `${trimZero((number / 10_000).toFixed(number >= 1_000_000 ? 0 : 1))} 万`
  return formatCount(number)
}

function formatDuration(ms: number) {
  const value = Number.isFinite(ms) ? Math.max(0, ms) : 0
  if (value === 0) return '0 秒'
  if (value < 1000) return `${Math.round(value)} ms`
  if (value < 60_000) return `${trimZero((value / 1000).toFixed(1))} 秒`
  const totalSeconds = Math.round(value / 1000)
  if (totalSeconds < 3600) return `${Math.floor(totalSeconds / 60)} 分 ${totalSeconds % 60} 秒`
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  return `${hours} 小时 ${minutes} 分`
}

function formatWhen(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatClock(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function sumProjectTotals(projects: ProjectUsage[]): UsageTotals {
  return projects.reduce<UsageTotals>((total, project) => {
    const next = project.totals
    return {
      turns: total.turns + next.turns,
      sessions: total.sessions + next.sessions,
      chatTurns: total.chatTurns + next.chatTurns,
      agentTurns: total.agentTurns + next.agentTurns,
      promptTokens: total.promptTokens + next.promptTokens,
      completionTokens: total.completionTokens + next.completionTokens,
      totalTokens: total.totalTokens + next.totalTokens,
      inputChars: total.inputChars + next.inputChars,
      outputChars: total.outputChars + next.outputChars,
      toolCalls: total.toolCalls + next.toolCalls,
      durationMs: total.durationMs + next.durationMs,
      okTurns: total.okTurns + next.okTurns,
      cancelledTurns: total.cancelledTurns + next.cancelledTurns,
      errorTurns: total.errorTurns + next.errorTurns,
      limitedTurns: total.limitedTurns + next.limitedTurns,
      tokensUnreportedTurns: total.tokensUnreportedTurns + next.tokensUnreportedTurns,
    }
  }, EMPTY_TOTALS)
}

function outcomeMeta(outcome: string) {
  switch (outcome) {
    case 'cancelled': return { label: '已停止', className: 'warn' }
    case 'error': return { label: '出错', className: 'danger' }
    case 'limited': return { label: '达上限', className: 'warn' }
    default: return { label: '完成', className: 'success' }
  }
}

function KindMark({ kind, size = 15 }: { kind: string; size?: number }) {
  return kind === 'agent' ? <Bot size={size} /> : <MessageSquareText size={size} />
}

function MetricCard({ icon, label, value, sub }: {
  icon: ReactNode
  label: string
  value: string
  sub: string
}) {
  return (
    <article className="stats-card stats-metric">
      <div className="stats-metric-top">
        <span className="stats-metric-icon">{icon}</span>
        <span className="stats-metric-label">{label}</span>
      </div>
      <strong className="stats-metric-value">{value}</strong>
      <p className="stats-metric-sub">{sub}</p>
    </article>
  )
}

function RecentRow({ item }: { item: RecentUsage }) {
  const meta = outcomeMeta(item.outcome)
  const kindLabel = item.kind === 'agent' ? 'Agent' : '对话'
  return (
    <div className="stats-recent-row">
      <span className={`stats-recent-mark is-${item.kind === 'agent' ? 'agent' : 'chat'}`}>
        <KindMark kind={item.kind} size={14} />
      </span>
      <div className="stats-recent-copy">
        <div className="stats-recent-title">
          <strong>{item.title || (item.kind === 'agent' ? 'Agent 任务' : '对话')}</strong>
          <span className={`chip ${item.kind === 'agent' ? 'accent' : ''}`}>{kindLabel}</span>
        </div>
        <div className="stats-recent-meta">
          <span data-tip={item.workspace || undefined}>{item.projectName}</span>
          <span data-tip={item.model || undefined}>{item.model || '未知模型'}</span>
          <span>{formatWhen(item.at)}</span>
        </div>
      </div>
      <div className="stats-recent-numbers">
        <span className="stats-recent-tokens">{formatTokens(item.totalTokens)} <small>tokens</small></span>
        <span>输入 {formatCount(item.inputChars)} 字 · 输出 {formatCount(item.outputChars)} 字</span>
        <span>{item.toolCalls > 0 ? `${item.toolCalls} 次工具` : '无工具'}</span>
        <span>{formatDuration(item.durationMs)}</span>
      </div>
      <span className={`chip ${meta.className}`}>{meta.label}</span>
    </div>
  )
}

/** 统计页：把对话 / Agent 执行写入的用量账本汇总成全局与项目两个视角。 */
export function StatsPage() {
  const [range, setRange] = useState<StatsRange>('all')
  const rangeKeys = useMemo(() => RANGE_OPTIONS.map(option => option.value), [])
  const rangePill = useSlidingPill(range, setRange, rangeKeys)
  const [project, setProject] = useState('all')
  const [data, setData] = useState<StatsDashboard | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const requestSeq = useRef(0)
  const dataSig = useRef('')

  async function load(silent = false) {
    const seq = ++requestSeq.current
    if (!silent) setLoading(true)
    setRefreshing(true)
    const apply = (update: () => void) => {
      // 首访过场期间等缩放播完再提交整页统计内容；即使数据比动画先回来，也不在动画里重排 1600 个节点。
      whenMorphSettled(() => {
        if (seq !== requestSeq.current) return
        startTransition(() => {
          update()
          setLoading(false)
          setRefreshing(false)
        })
      })
    }
    try {
      const next = await api.stats(range, project)
      if (seq !== requestSeq.current) return
      const sig = JSON.stringify(next)
      apply(() => { dataSig.current = sig; setData(next); setError('') })
    } catch (e) {
      if (seq !== requestSeq.current) return
      apply(() => setError(e instanceof Error ? e.message : '读取用量统计失败'))
    }
  }

  /** 回到缓存页时的静默核对：不显示转圈、不改 loading；数据没变就完全不提交。 */
  async function revalidate() {
    const seq = ++requestSeq.current
    try {
      const next = await api.stats(range, project)
      if (seq !== requestSeq.current) return
      const sig = JSON.stringify(next)
      whenMorphSettled(() => {
        if (seq !== requestSeq.current || isPageParked('stats') || sig === dataSig.current) return
        startTransition(() => {
          dataSig.current = sig
          setData(next)
          setError('')
        })
      })
    } catch { /* 静默核对失败保留现有数据，下次回来再试 */ }
  }

  useEffect(() => {
    void load()
    // 只在时间范围或项目切换时重新取数；load 只读本次渲染的 range / project 与 setter。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, project])

  useEffect(() => () => { requestSeq.current += 1 }, [])

  // 保活页面重新回到台上时静默补一次最新数据（与以前重新挂载一样的时效，但不丢滚动位置和时间范围）。
  usePageActivation('stats', () => { void revalidate() })

  const projectRows = useMemo(() => {
    const rows = data?.projects ?? []
    if (data && project !== 'all' && !rows.some(row => row.workspace === project)) {
      return [
        { workspace: project, name: data.projectName || '当前项目', totals: EMPTY_TOTALS, lastActivityAt: '' },
        ...rows,
      ]
    }
    return rows
  }, [data, project])

  const globalTotals = useMemo(() => (data ? sumProjectTotals(data.projects) : EMPTY_TOTALS), [data])
  const emptyScope = !!data && data.totals.turns === 0
  const noDataAtAll = !data || data.projects.length === 0
  const chartMax = data ? Math.max(1, ...data.daily.map(day => day.totalTokens)) : 1
  const activeDays = data ? data.daily.filter(day => day.turns > 0).length : 0
  const chartTokens = data ? data.daily.reduce((sum, day) => sum + day.totalTokens, 0) : 0
  const chartDaysLabel = !data
    ? ''
    : data.daily.length <= 1
      ? '今日'
      : data.range === 'all'
        ? '最近 14 天'
        : `最近 ${data.daily.length} 天`
  const kindTurns = data ? Math.max(1, data.kinds.reduce((sum, kind) => sum + kind.turns, 0)) : 1
  const hasUnreported = (data?.totals.tokensUnreportedTurns ?? 0) > 0

  const kindRows = (kinds: KindUsage[]) => kinds.map(kind => (
    <div className="stats-kind-row" key={kind.kind}>
      <div className="stats-kind-head">
        <span className="stats-kind-name">
          <span className={`stats-kind-mark is-${kind.kind === 'agent' ? 'agent' : 'chat'}`}><KindMark kind={kind.kind} /></span>
          {kind.label}
        </span>
        <span className="stats-kind-count">{formatCount(kind.turns)} 次</span>
      </div>
      <div className="stats-kind-track" aria-hidden>
        <i className={`is-${kind.kind === 'agent' ? 'agent' : 'chat'}`}
          style={{ transform: `scaleX(${kind.turns / kindTurns})` }} />
      </div>
      <div className="stats-kind-meta">
        <span>{formatTokens(kind.totalTokens)} tokens</span>
        <span>输入 {formatCount(kind.inputChars)} 字 · 输出 {formatCount(kind.outputChars)} 字</span>
        <span>{kind.toolCalls > 0 ? `${formatCount(kind.toolCalls)} 次工具` : '无工具调用'}</span>
        <span>{formatDuration(kind.durationMs)}</span>
      </div>
    </div>
  ))

  return (
    <div className="page stats-page">
      <div className="page-head">
        <div className="page-head-copy">
          <div className="eyebrow" lang="en">Usage</div>
          <h1 className="page-title">用量统计</h1>
          <p className="page-sub">把每一次对话与 Agent 执行里的 Token、字符、工具调用和耗时汇总到一处，支持按项目与全局查看。</p>
        </div>
        <div className="head-actions">
          {data && !error && (
            <span className="stats-updated">{refreshing ? '更新中…' : `更新于 ${formatClock(new Date(data.generatedAt))}`}</span>
          )}
          <button type="button" className="btn ghost" onClick={() => void load(true)} disabled={loading || refreshing}>
            <RefreshCw size={15} className={refreshing ? 'stats-spin' : undefined} />
            刷新
          </button>
        </div>
      </div>

      <div className="stats-toolbar">
        <div
          className={`segmented stats-range${rangePill.ready ? ' is-ready' : ''}${rangePill.dragging ? ' is-dragging' : ''}`}
          role="group" aria-label="统计时间范围"
          ref={rangePill.containerRef} {...rangePill.handlers}
        >
          <span className="stats-range-pill" style={rangePill.pillStyle} aria-hidden />
          {RANGE_OPTIONS.map(option => (
            <button key={option.value} type="button" data-pill-key={option.value} aria-pressed={range === option.value}
              className={`${range === option.value ? 'active' : ''}${rangePill.dropKey === option.value ? ' is-drop' : ''}`.trim()}
              onClick={() => rangePill.consumeClick(() => setRange(option.value))}>
              {option.label}
            </button>
          ))}
        </div>
        {data && (
          <div className="stats-scope-line">
            <span className="stats-scope-chip">
              {project === 'all' ? <Layers size={13} /> : <FolderKanban size={13} />}
              {project === 'all' ? '全局视角' : `项目 · ${data.projectName}`}
            </span>
            <span className="stats-scope-note">
              {RANGE_OPTIONS.find(option => option.value === range)?.label} · 按用量账本实时汇总
            </span>
          </div>
        )}
      </div>

      {loading && !data && (
        <div className="stats-card stats-state">
          <RefreshCw size={24} className="stats-spin" />
          <h2>正在整理用量记录…</h2>
          <p>从本机用量账本汇总对话次数、Token、字符、工具调用与累计用时。</p>
        </div>
      )}

      {!loading && error && !data && (
        <div className="stats-card stats-state is-error">
          <h2>读取用量统计失败</h2>
          <p>{error}</p>
          <button type="button" className="btn primary" onClick={() => void load()}>重新加载</button>
        </div>
      )}

      {data && noDataAtAll && (
        <div className="stats-card stats-state stats-empty">
          <span className="stats-empty-mark"><BarChart3 size={26} /></span>
          <h2>还没有用量记录</h2>
          <p>完成一次对话或 Agent 任务后，这里会自动汇总 Token、字符、工具调用、耗时与对话次数；用量按会话所在的工作区归入对应项目。</p>
          <div className="stats-empty-tags">
            <span><Coins size={13} />输入 / 输出 Token</span>
            <span><ArrowDownToLine size={13} />输入 / 输出字符</span>
            <span><Wrench size={13} />工具调用次数</span>
            <span><Clock3 size={13} />累计用时</span>
            <span><FolderKanban size={13} />项目级与全局</span>
          </div>
          <small>历史用量从本功能启用后开始累计；Token 以推理后端上报的输入、输出为准。</small>
        </div>
      )}

      {data && !noDataAtAll && (
        <div className="stats-layout">
          <aside className="stats-card stats-projects" aria-label="项目列表">
            <div className="stats-card-head">
              <div>
                <h2>项目</h2>
                <p>按会话工作区归类</p>
              </div>
              <span className="chip">{data.projects.length}</span>
            </div>
            <div className="stats-project-list">
              <button type="button" className={`stats-project-row${project === 'all' ? ' active' : ''}`}
                aria-pressed={project === 'all'} onClick={() => setProject('all')}
                data-tip="所有项目与内置工作区的合计">
                <span className="stats-project-mark"><Layers size={14} /></span>
                <span className="stats-project-copy">
                  <strong>全部项目</strong>
                  <small>{formatCount(globalTotals.turns)} 次对话 · {formatCount(globalTotals.sessions)} 个会话</small>
                </span>
                <span className="stats-project-tokens">{formatTokens(globalTotals.totalTokens)}</span>
              </button>
              {projectRows.map(item => (
                <button key={item.workspace || 'unassigned'} type="button"
                  className={`stats-project-row${project === item.workspace ? ' active' : ''}`}
                  aria-pressed={project === item.workspace}
                  onClick={() => setProject(item.workspace)}
                  data-tip={item.workspace ? `${item.workspace}\n最近使用 ${formatWhen(item.lastActivityAt)}` : '会话未关联工作区'}>
                  <span className="stats-project-mark"><FolderKanban size={14} /></span>
                  <span className="stats-project-copy">
                    <strong>{item.name}</strong>
                    <small>{formatCount(item.totals.turns)} 次对话 · {formatCount(item.totals.agentTurns)} 次 Agent</small>
                  </span>
                  <span className="stats-project-tokens">{formatTokens(item.totals.totalTokens)}</span>
                </button>
              ))}
            </div>
            <p className="stats-projects-foot">项目按会话的工作区自动归类；应用自带目录显示为「默认工作区」。</p>
          </aside>

          <div className="stats-main">
            <section className="stats-summary" aria-label="用量总览">
              <MetricCard icon={<Coins size={16} />} label="AI Token 用量"
                value={formatTokens(data.totals.totalTokens)}
                sub={`输入 ${formatTokens(data.totals.promptTokens)} · 输出 ${formatTokens(data.totals.completionTokens)}`} />
              <MetricCard icon={<ArrowDownToLine size={16} />} label="输入字符"
                value={formatCount(data.totals.inputChars)}
                sub="用户发送文本 · 不计系统提示与历史" />
              <MetricCard icon={<ArrowUpFromLine size={16} />} label="输出字符"
                value={formatCount(data.totals.outputChars)}
                sub="模型回复正文 · 不含思考与工具" />
              <MetricCard icon={<MessageSquareText size={16} />} label="对话次数"
                value={formatCount(data.totals.turns)}
                sub={`${formatCount(data.totals.sessions)} 会话 · ${formatCount(data.totals.chatTurns)} 对话\n${formatCount(data.totals.agentTurns)} 次 Agent 任务`} />
              <MetricCard icon={<Wrench size={16} />} label="工具调用"
                value={formatCount(data.totals.toolCalls)}
                sub={data.totals.agentTurns > 0
                  ? `${formatCount(data.totals.agentTurns)} 次任务 · 每次均 ${(data.totals.toolCalls / data.totals.agentTurns).toFixed(1)} 次`
                  : '暂无 Agent 工具调用'} />
              <MetricCard icon={<Clock3 size={16} />} label="累计用时"
                value={formatDuration(data.totals.durationMs)}
                sub={`平均每次 ${formatDuration(data.totals.turns > 0 ? data.totals.durationMs / data.totals.turns : 0)}`} />
            </section>

            {data.totals.turns > 0 && (
              <div className="stats-statusline" aria-label="执行结果分布">
                <span className="chip success">完成 {formatCount(data.totals.okTurns)}</span>
                {data.totals.cancelledTurns > 0 && <span className="chip warn">已停止 {formatCount(data.totals.cancelledTurns)}</span>}
                {data.totals.limitedTurns > 0 && <span className="chip warn">达上限 {formatCount(data.totals.limitedTurns)}</span>}
                {data.totals.errorTurns > 0 && <span className="chip danger">出错 {formatCount(data.totals.errorTurns)}</span>}
                {hasUnreported && <span className="chip">Token 未上报 {formatCount(data.totals.tokensUnreportedTurns)} 次</span>}
              </div>
            )}

            {emptyScope ? (
              <div className="stats-card stats-state stats-empty is-inline">
                <span className="stats-empty-mark"><BarChart3 size={24} /></span>
                <h2>这个范围内还没有记录</h2>
                <p>{project === 'all' ? '换一个时间范围看看，或去完成一次新的对话。' : '这个项目在当前时间范围内没有用量记录，可以切换时间范围或选择其他项目。'}</p>
              </div>
            ) : (
              <>
                <div className="stats-chart-layout">
                  <section className="stats-card stats-chart-card" aria-label="每日趋势">
                    <div className="stats-card-head">
                      <div>
                        <h2>每日 Token 趋势</h2>
                        <p>{chartDaysLabel} · 柱高按当天总 Token 计算</p>
                      </div>
                      <span className="chip accent">{formatTokens(chartTokens)} tokens</span>
                    </div>
                    <div className="stats-chart" role="img" aria-label={`${chartDaysLabel}每日 Token 柱状图`}>
                      {data.daily.map((day, index) => {
                        const heightRatio = day.totalTokens > 0 ? Math.max(0.03, day.totalTokens / chartMax) : 0
                        const showLabel = data.daily.length <= 7 || index === 0 || index === data.daily.length - 1
                          || (data.daily.length <= 14 ? index % 4 === 0 : index % 5 === 0)
                        const tip = `${day.date}\nToken ${formatCount(day.totalTokens)}（输入 ${formatCount(day.promptTokens)} / 输出 ${formatCount(day.completionTokens)}）\n字符 输入 ${formatCount(day.inputChars)} / 输出 ${formatCount(day.outputChars)}\n对话 ${formatCount(day.turns)} 次 · 工具 ${formatCount(day.toolCalls)} 次\n用时 ${formatDuration(day.durationMs)}`
                        return (
                          <div className="stats-bar-col" key={day.date} data-tip={tip}>
                            <div className="stats-bar-track">
                              <i className={day.turns === 0 ? 'is-zero' : ''} style={{ transform: `scaleY(${heightRatio})` }} />
                            </div>
                            <span className={showLabel ? '' : 'is-hidden'}>{day.date.slice(5).replace('-', '/')}</span>
                          </div>
                        )
                      })}
                    </div>
                    <div className="stats-chart-meta">
                      <span><strong>{formatTokens(activeDays > 0 ? chartTokens / activeDays : 0)}</strong>活跃日均 Token</span>
                      <span><strong>{activeDays}</strong> / {data.daily.length} 天有记录</span>
                      <span>悬停柱子查看当日明细</span>
                    </div>
                  </section>

                  <section className="stats-card stats-kinds-card" aria-label="来源分布">
                    <div className="stats-card-head">
                      <div>
                        <h2>来源分布</h2>
                        <p>对话与 Agent 任务的占比</p>
                      </div>
                    </div>
                    <div className="stats-kinds">
                      {kindRows(data.kinds)}
                    </div>
                    <div className="stats-kinds-foot">
                      <span>对话 {formatCount(data.totals.chatTurns)} 次</span>
                      <span>Agent {formatCount(data.totals.agentTurns)} 次</span>
                      <span>会话 {formatCount(data.totals.sessions)} 个</span>
                    </div>
                  </section>
                </div>

                <section className="stats-card stats-models-card" aria-label="模型用量">
                  <div className="stats-card-head">
                    <div>
                      <h2>模型用量</h2>
                      <p>按本范围内消耗的 Token 排序</p>
                    </div>
                    <span className="chip">{data.models.length} 个模型</span>
                  </div>
                  {data.models.length === 0 ? (
                    <div className="stats-inline-empty">当前范围内还没有模型调用记录。</div>
                  ) : (
                    <div className="stats-model-list">
                      {data.models.map(model => {
                        const share = data.totals.totalTokens > 0 ? model.totalTokens / data.totals.totalTokens : 0
                        return (
                          <div className="stats-model-row" key={model.model}>
                            <div className="stats-model-head">
                              <strong data-tip={model.model}>{model.model}</strong>
                              <span>{formatTokens(model.totalTokens)} tokens · {trimZero((share * 100).toFixed(1))}%</span>
                            </div>
                            <div className="stats-model-track" aria-hidden>
                              <i style={{ transform: `scaleX(${share})` }} />
                            </div>
                            <div className="stats-model-meta">
                              <span>{formatCount(model.turns)} 次对话</span>
                              <span>输入 {formatTokens(model.promptTokens)} · 输出 {formatTokens(model.completionTokens)}</span>
                              <span>输入 {formatCount(model.inputChars)} 字 · 输出 {formatCount(model.outputChars)} 字</span>
                              <span>{formatCount(model.toolCalls)} 次工具</span>
                              <span>{formatDuration(model.durationMs)}</span>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>

                <section className="stats-card stats-recent-card" aria-label="最近记录">
                  <div className="stats-card-head">
                    <div>
                      <h2>最近记录</h2>
                      <p>最近 {data.recent.length > 0 ? Math.min(20, data.recent.length) : 0} 条真实对话与 Agent 执行</p>
                    </div>
                  </div>
                  {data.recent.length === 0 ? (
                    <div className="stats-inline-empty">当前范围内还没有最近记录。</div>
                  ) : (
                    <div className="stats-recent-list">
                      {data.recent.map(item => <RecentRow key={item.id} item={item} />)}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      )}

      <p className="stats-footnote">
        统计口径：一次用户请求算一次对话；Token 为推理后端上报的输入与输出之和，未上报时不计入 Token 但保留次数、工具调用与耗时；输入字符为用户每轮发送文本的字符数，输出字符为模型最终返回正文的字符数，均不含系统提示、历史上下文、思考过程与工具调用，旧记录无字符数据按 0 计；累计用时为端到端实际耗时。用量账本保存在本机，日志清理不会删除。
      </p>
    </div>
  )
}