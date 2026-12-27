import { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Bot, Check, ChevronDown, ChevronRight, CircleStop, ClipboardCheck, Code, Copy, FileText, FolderTree, Globe, History, ListChecks, Loader2, Pencil, Search, Sparkles, Terminal, Wrench } from 'lucide-react'
import { api } from '../api'
import type { AgentToolItem, AgentToolStatus, WorkspaceDiff, WorkDisplayMode } from '../types'

/** 工具名只说「做了什么」，真正的对象交给右侧的 target。 */
const toolLabels: Record<string, string> = {
  list_directory: '已浏览目录',
  read_file: '已读取',
  search_files: '已搜索',
  find_files: '已查找文件',
  lsp: '已查询语言服务',
  write_file: '已写入文件',
  replace_in_file: '已编辑文件',
  run_command: '已执行命令',
  job_output: '已读取输出',
  job_stop: '已停止任务',
  recall: '已取回上下文',
  load_skill: '已加载技能',
  todo_write: '已更新待办',
  web_fetch: '已抓取网页',
  spawn_agent: '已派发子任务',
  finish_subtask: '已交回子任务',
  write_plan: '已写计划',
  exit_plan: '已提交计划',
  finish: '已收尾',
}

const statusWords: Partial<Record<AgentToolStatus, string>> = {
  fail: '失败',
  denied: '已拒绝',
}

/** 只有这两类工具改文件，展开时才去取行级 diff。 */
const EDIT_TOOLS = new Set(['write_file', 'replace_in_file'])

function duration(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000))
  if (total < 60) return `${total} 秒`
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`
}

function ToolIcon({ name, status }: { name: string; status: AgentToolStatus }) {
  if (status === 'run') return <Loader2 size={13} className="work-spin" />
  const size = 13
  switch (name) {
    case 'thinking': return <Sparkles size={size} />
    case 'write_file':
    case 'replace_in_file': return <Pencil size={size} />
    case 'read_file': return <BookOpen size={size} />
    case 'list_directory': return <FolderTree size={size} />
    case 'search_files': return <Search size={size} />
    case 'find_files': return <Search size={size} />
    case 'run_command': return <Terminal size={size} />
    case 'job_output': return <FileText size={size} />
    case 'job_stop': return <CircleStop size={size} />
    case 'recall': return <History size={size} />
    case 'load_skill': return <Sparkles size={size} />
    case 'todo_write': return <ListChecks size={size} />
    case 'web_fetch': return <Globe size={size} />
    case 'spawn_agent': return <Bot size={size} />
    case 'finish_subtask':
    case 'exit_plan': return <ClipboardCheck size={size} />
    case 'write_plan': return <FileText size={size} />
    case 'finish': return <Check size={size} />
    case 'lsp': return <Code size={size} />
    default: return <Wrench size={size} />
  }
}

interface TraceRow {
  id: string
  name: string
  label: string
  target: string
  status: AgentToolStatus
  detail: string
  round?: number
  /** 能取行级 diff 的文件路径；只有改文件的步骤有。 */
  path?: string
  /** 这一行是否显示 +N −N。同一文件改多次时，与最近检查点的差异只对最后一次成立。 */
  counts: boolean
}

function TraceStep({ row, open, onToggle, diff, copied, onCopy }: {
  row: TraceRow
  open: boolean
  onToggle: () => void
  diff?: WorkspaceDiff | 'loading'
  copied: boolean
  onCopy: (text: string) => void
}) {
  const expandable = row.detail !== '' || row.path !== undefined || typeof row.round === 'number'
  const ready = diff !== undefined && diff !== 'loading' && !diff.error && diff.hasBase
  const counts = row.counts && ready ? (diff as WorkspaceDiff) : undefined
  const label = row.status === 'run' ? '继续处理任务中' : row.status === 'confirm' ? '等你确认' : row.label
  return (
    <div className={`work-step ${open && expandable ? 'open' : ''}`}>
      <span className={`work-ico ${row.status}`} aria-hidden><ToolIcon name={row.name} status={row.status} /></span>
      <div className="work-step-main">
        <button
          type="button"
          className="work-step-body"
          disabled={!expandable}
          aria-expanded={expandable ? open : undefined}
          onClick={onToggle}
        >
          <span className="work-name">{label}</span>
          {row.target && <span className="work-target" data-tip={row.target}>{row.target}</span>}
          {counts && (counts.added ?? 0) > 0 && <span className="work-add">+{counts.added}</span>}
          {counts && (counts.removed ?? 0) > 0 && <span className="work-del">−{counts.removed}</span>}
          {statusWords[row.status] && <span className={`work-state ${row.status}`}>{statusWords[row.status]}</span>}
          {expandable && (open ? <ChevronDown size={12} className="work-step-caret" aria-hidden /> : <ChevronRight size={12} className="work-step-caret" aria-hidden />)}
        </button>
        {expandable && (
          <div className="work-more">
            <div>
              {row.path && (
                <div className="work-card-head">
                  <span className="work-card-path" data-tip={row.path}>{row.path}</span>
                  <button type="button" className="work-card-btn" data-tip="复制路径" aria-label="复制路径" onClick={() => onCopy(row.path as string)}>
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                </div>
              )}
              {row.path && diff === 'loading' && <div className="work-note">正在对比…</div>}
              {row.path && diff !== undefined && diff !== 'loading' && diff.error && <div className="work-note">{diff.error}</div>}
              {row.path && diff !== undefined && diff !== 'loading' && !diff.error && !diff.hasBase && (
                <div className="work-note">{diff.note ?? '没有改动前的备份，比不出行级差异。'}</div>
              )}
              {ready && (
                <div className="work-diff">
                  {(diff as WorkspaceDiff).hunks?.map(hunk => (
                    <div className="ws-hunk" key={hunk.header}>
                      <div className="ws-hunk-head">{hunk.header}</div>
                      {hunk.lines.map((line, index) => (
                        <div className={`ws-dl ${line.kind === '+' ? 'add' : line.kind === '-' ? 'del' : ''}`} key={`${hunk.header}-${index}`}>
                          <span className="ws-dl-no">{line.kind === '+' ? '' : line.old}</span>
                          <span className="ws-dl-no">{line.kind === '-' ? '' : line.new}</span>
                          <span className="ws-dl-mark">{line.kind}</span>
                          <span className="ws-dl-text">{line.text || ' '}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              {!ready && row.detail && <pre className={`work-detail ${row.name === 'thinking' ? 'is-thinking' : ''} ${row.status === 'fail' ? 'fail' : ''}`}>{row.detail}</pre>}
              {typeof row.round === 'number' && <div className="work-round">第 {row.round} 轮</div>}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * 工作显示：一次执行的思考与工具步骤摊成一行一条。
 * 默认开合由设置里的档位决定：详细每条都展开、普通只展开最新一条、缩略默认全不展开；
 * 手动点过的条目在本次执行内不再被自动改回去。
 */
export function WorkTimeline({ items, live, startedAt, onHeightChange, mode = 'normal', thinking }: {
  items: AgentToolItem[]
  live: boolean
  startedAt?: number
  onHeightChange?: () => void
  /** 显示档位；不传按普通处理。 */
  mode?: WorkDisplayMode
  /** 本轮思考文本；有就作为第一条步骤显示。 */
  thinking?: string
}) {
  const [manual, setManual] = useState<Record<string, boolean>>({})
  const [diffs, setDiffs] = useState<Record<string, WorkspaceDiff | 'loading'>>({})
  const [copied, setCopied] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const start = useRef(startedAt || Date.now())
  const inflight = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (!live) {
      setNow(Date.now())
      return
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live])

  const rows = useMemo<TraceRow[]>(() => {
    const list: TraceRow[] = []
    if (thinking) {
      list.push({ id: 'thinking', name: 'thinking', label: '思考过程', target: '', status: 'ok', detail: thinking, counts: false })
    }
    const lastEditByPath = new Map<string, string>()
    items.forEach(item => {
      if (EDIT_TOOLS.has(item.name) && item.target) lastEditByPath.set(item.target, item.id)
    })
    items.forEach(item => {
      const path = EDIT_TOOLS.has(item.name) && item.target ? item.target : undefined
      list.push({
        id: item.id,
        name: item.name,
        label: toolLabels[item.name] ?? `已调用 ${item.name.replace(/_/g, ' ')}`,
        target: item.target,
        status: item.status,
        detail: item.detail || '',
        round: item.round,
        path,
        counts: path !== undefined && lastEditByPath.get(path) === item.id,
      })
    })
    return list
  }, [items, thinking])

  // 每个改过的文件只取一次行级 diff；执行中的步骤等它落定再取。
  useEffect(() => {
    const paths = Array.from(new Set(rows
      .filter(row => row.path !== undefined && row.status !== 'run' && row.status !== 'confirm')
      .map(row => row.path as string)))
    paths.forEach(path => {
      if (diffs[path] || inflight.current.has(path)) return
      inflight.current.add(path)
      setDiffs(prev => (prev[path] ? prev : { ...prev, [path]: 'loading' }))
      void api.workspaceDiff(path)
        .then(result => setDiffs(prev => ({ ...prev, [path]: result })))
        .catch((e: unknown) => setDiffs(prev => ({ ...prev, [path]: { error: e instanceof Error ? e.message : '对比失败', hasBase: false } })))
        .finally(() => { inflight.current.delete(path) })
    })
  }, [rows, diffs])

  const latestId = rows.length ? rows[rows.length - 1].id : ''
  const autoOpen = (id: string) => {
    // 思考进行中一律展开：以往缩略档位下边想边看是看不到的，用户只看到「半天没动静」。
    // 这一轮跑完（live=false）再按档位收回去，不再强行占着屏幕。
    if (id === 'thinking' && live) return true
    return mode === 'detailed' ? true : mode === 'normal' ? id === latestId : false
  }

  // 展开/收起、行数或思考文本变化会改上方高度：通知外层在贴底时补一帧（思考流式增长也要跟着贴底）。
  useEffect(() => { onHeightChange?.() }, [manual, latestId, mode, live, thinking])

  function copy(text: string) {
    const writing = navigator.clipboard?.writeText(text)
    if (!writing) return
    void writing
      .then(() => {
        setCopied(text)
        window.setTimeout(() => setCopied(''), 1200)
      })
      .catch(() => { /* 剪贴板不可用时不做提示 */ })
  }

  const elapsed = duration(Math.max(0, now - start.current))

  return (
    <div className="work">
      <div className="work-head">已处理 {elapsed}</div>
      <div className="work-list">
        {rows.map(row => (
          <TraceStep
            key={row.id}
            row={row}
            open={manual[row.id] ?? autoOpen(row.id)}
            onToggle={() => setManual(prev => ({ ...prev, [row.id]: !(prev[row.id] ?? autoOpen(row.id)) }))}
            diff={row.path ? diffs[row.path] : undefined}
            copied={copied !== '' && copied === row.path}
            onCopy={copy}
          />
        ))}
        {live && rows.length === 0 && (
          <div className="work-step">
            <span className="work-ico run" aria-hidden><Loader2 size={13} className="work-spin" /></span>
            <div className="work-step-main">
              <span className="work-step-body"><span className="work-name">继续处理任务中</span></span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** 历史消息里的思考：与工作显示同一套行样式，档位只决定它默认开还是关。 */
export function ThinkingRow({ text, mode = 'normal' }: { text: string; mode?: WorkDisplayMode }) {
  const [manual, setManual] = useState<boolean | null>(null)
  const row: TraceRow = { id: 'thinking', name: 'thinking', label: '思考过程', target: '', status: 'ok', detail: text, counts: false }
  const open = manual ?? mode === 'detailed'
  return (
    <div className="work work-inline">
      <div className="work-list">
        <TraceStep
          row={row}
          open={open}
          onToggle={() => setManual(!open)}
          copied={false}
          onCopy={() => { /* 思考没有路径可复制 */ }}
        />
      </div>
    </div>
  )
}
