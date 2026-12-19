import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import type { AgentProfileId, PageKey } from '../types'
import { WindowControls } from './WindowControls'

const labels: Record<PageKey, string> = {
  library: '模型库',
  models: '我的模型',
  chat: '对话',
  downloads: '下载中心',
  settings: '设置',
}

// 形态 = 哪个 agent 在做事：工具集、预算、工作法都由它决定（内核只有一份，差异全在 AgentProfile）。
const agents: { id: AgentProfileId; label: string; hint: string }[] = [
  { id: 'office', label: '办公', hint: '办公 agent：整理文档、表格与批量文件，只读写工作区，不执行任何命令。' },
  { id: 'code', label: '编程', hint: '编程 agent：读代码、改文件、按白名单执行命令；命令每次都要你点头。' },
]

/** 位移超过这个像素才算拖动，否则仍按点击切换。 */
const DRAG_THRESHOLD = 5

interface SegDrag {
  pointerId: number
  startX: number
  fromIndex: number
  moved: boolean
  target: number
}

/**
 * 标题栏只是一条拖拽带：左边切 agent 形态，中间是页名，右边是窗口按钮；品牌标在胶囊导航里。
 * 「办公 / 编程」既能点也能拖：按住任一项左右拖，白色滑块跟手滑到另一项，松手才真正切换。
 */
export function TitleBar({ page, agent, onAgent }: {
  page: PageKey
  agent: AgentProfileId
  onAgent: (next: AgentProfileId) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<SegDrag | null>(null)
  const suppressClick = useRef(false)
  const [drag, setDrag] = useState<{ from: number; offset: number; target: number } | null>(null)

  const index = Math.max(0, agents.findIndex(item => item.id === agent))

  function cellLayout() {
    const wrap = wrapRef.current
    if (!wrap) return []
    const base = wrap.getBoundingClientRect()
    return Array.from(wrap.querySelectorAll<HTMLButtonElement>('button')).map(button => {
      const rect = button.getBoundingClientRect()
      return { left: rect.left - base.left, center: rect.left - base.left + rect.width / 2 }
    })
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    const button = (event.target as Element).closest<HTMLButtonElement>('button')
    if (!button || !event.currentTarget.contains(button)) return
    const fromIndex = agents.findIndex(item => item.id === button.dataset.agent)
    if (fromIndex < 0) return
    suppressClick.current = false
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, fromIndex, moved: false, target: fromIndex }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    const dx = event.clientX - current.startX
    if (!current.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return
      current.moved = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    const cells = cellLayout()
    if (cells.length === 0) return
    const from = cells[current.fromIndex]
    const offset = Math.min(Math.max(dx, cells[0].left - from.left), cells[cells.length - 1].left - from.left)
    const center = from.center + offset
    let target = current.fromIndex
    let best = Number.POSITIVE_INFINITY
    cells.forEach((cell, i) => {
      const distance = Math.abs(cell.center - center)
      if (distance < best) { best = distance; target = i }
    })
    current.target = target
    setDrag({ from: current.fromIndex, offset, target })
  }

  function finishDrag(event: ReactPointerEvent<HTMLDivElement>, commit: boolean) {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    // 没超过阈值：按普通点击走，交给按钮的 onClick。
    if (!current.moved) return
    // 捕获后 pointerup 落在容器上，按钮通常收不到 click；这里再拦一道，避免个别浏览器补发 click 重复切换。
    suppressClick.current = true
    window.setTimeout(() => { suppressClick.current = false }, 0)
    setDrag(null)
    if (!commit) return
    const next = agents[current.target]
    if (next && next.id !== agent) onAgent(next.id)
  }

  return (
    <header className="titlebar" data-tauri-drag-region>
      {/* 切形态放在左上角：它换的是「谁来干活」，不是「这一句要不要动手」。 */}
      <div
        ref={wrapRef}
        className={`seg titlebar-agents${drag ? ' is-dragging' : ''}`}
        role="tablist"
        aria-label="切换 agent 形态"
        style={{ '--seg-index': drag ? drag.from : index, '--seg-drag': `${drag ? drag.offset : 0}px` } as CSSProperties}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={event => finishDrag(event, true)}
        onPointerCancel={event => finishDrag(event, false)}
      >
        <span className="seg-thumb" aria-hidden />
        {agents.map((item, i) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            data-agent={item.id}
            aria-selected={agent === item.id}
            className={`${agent === item.id ? 'on' : ''}${drag && drag.target === i ? ' is-drop' : ''}`.trim()}
            data-tip={item.hint}
            data-guide={`agent-${item.id}`}
            onClick={() => {
              if (suppressClick.current) { suppressClick.current = false; return }
              onAgent(item.id)
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="titlebar-page" data-tauri-drag-region>
        <span className="page-label" key={page}>{labels[page]}</span>
      </div>
      <WindowControls />
    </header>
  )
}