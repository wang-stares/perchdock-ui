import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { scheduleAfterPaint } from '../motion/postPaint'
import { Bot, MessageCircle } from 'lucide-react'

/** 位移超过这个像素才算拖动，否则仍按点击切换。 */
const DRAG_THRESHOLD = 5

const MODES = [
  {
    task: true,
    label: '任务',
    Icon: Bot,
    tip: '任务模式（默认）：让 agent 分步执行，会读写工作区文件并调用工具。点右侧「纯对话」可切走，也可输入 /对话。',
  },
  {
    task: false,
    label: '纯对话',
    Icon: MessageCircle,
    tip: '纯对话：只聊天，不读写文件、不调用工具。点左侧「任务」切回，也可输入 /任务。',
  },
] as const

interface SegCell { x: number; y: number; w: number; h: number; cx: number }
interface SegDragState {
  pointerId: number
  startX: number
  fromIndex: number
  moved: boolean
  cells: SegCell[]
  target: number
}
interface SegDragView { x: number; y: number; w: number; h: number; target: number }

/**
 * 量各段的相对几何（布局像素，相对容器左上角）。
 * 页切过场（motion/sweep.ts）会先把 .shot-page 从 scale(0.8) 放大到 1；组件若在过场首帧挂载，
 * getBoundingClientRect 读到的是缩小后的矩形，而动画只改 transform、ResizeObserver 不会再触发，
 * 几何会永久停在 0.8 倍（滑块比按钮窄一圈、文字被截断）。用容器「渲染宽 / 布局宽」还原 scale 再换算。
 */
function readCells(container: HTMLElement): SegCell[] {
  const base = container.getBoundingClientRect()
  const scale = container.offsetWidth > 0 ? base.width / container.offsetWidth : 1
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button[data-mode-index]')).map(button => {
    const rect = button.getBoundingClientRect()
    const x = (rect.left - base.left) / scale
    const y = (rect.top - base.top) / scale
    const w = rect.width / scale
    const h = rect.height / scale
    return { x, y, w, h, cx: x + w / 2 }
  })
}

/**
 * 会话头部的任务 / 纯对话双段开关：既能点也能拖。
 * 按住任一段左右拖过 5px 后胶囊滑块跟手移动，松手落到最近一段才切换；
 * 没超过阈值仍是普通点击。位置用 left / top / width / height 驱动，不用 transform，
 * 避免透明窗口 + WebView2 合成层里留残影。
 */
export function ModeSwitch({ agentMode, disabled, onChange }: {
  agentMode: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<SegDragState | null>(null)
  const suppressClick = useRef(false)
  const activeIndex = agentMode ? 0 : 1
  const [geometry, setGeometry] = useState<SegCell>({ x: 0, y: 0, w: 0, h: 0, cx: 0 })
  const [ready, setReady] = useState(false)
  const [drag, setDrag] = useState<SegDragView | null>(null)
  const readyRef = useRef(false)
  const readyMeasured = useRef(false)

  const readGeometry = useCallback((): SegCell | null => {
    const wrap = wrapRef.current
    if (!wrap) return null
    return readCells(wrap)[activeIndex] ?? null
  }, [activeIndex])

  const applyGeometry = useCallback((next: SegCell) => {
    setGeometry(prev => (
      Math.abs(prev.x - next.x) < 0.01 && Math.abs(prev.y - next.y) < 0.01 &&
      Math.abs(prev.w - next.w) < 0.01 && Math.abs(prev.h - next.h) < 0.01
        ? prev
        : next
    ))
  }, [])

  const measure = useCallback(() => {
    const next = readGeometry()
    if (next) applyGeometry(next)
  }, [readGeometry, applyGeometry])

  useLayoutEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    if (readyMeasured.current) measure()
    let firstReport = true
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      // 注册后的首次回调只是重复通报当前尺寸，别为此再读一次 rect/offset 把整页布局重跑一遍。
      if (firstReport) {
        firstReport = false
        return
      }
      measure()
    }) : null
    if (observer) {
      observer.observe(wrap)
      for (const el of Array.from(wrap.querySelectorAll<HTMLElement>('button'))) observer.observe(el)
    }
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [measure])

  useEffect(() => {
    if (ready) return
    // 与胶囊控件同理：等首帧完成布局/绘制之后再量，下一帧再亮出滑块，
    // 避免对话页首次挂载时在提交阶段读 rect 把整页布局强制跑一遍。
    let rafReady = 0
    const cancel = scheduleAfterPaint(readGeometry, next => {
      readyMeasured.current = true
      if (next) applyGeometry(next)
      rafReady = window.requestAnimationFrame(() => {
        readyRef.current = true
        setReady(true)
      })
    })
    return () => {
      cancel()
      window.cancelAnimationFrame(rafReady)
    }
  }, [ready, readGeometry, applyGeometry])

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || disabled) return
    const wrap = wrapRef.current
    if (!wrap) return
    const button = (event.target as Element).closest<HTMLButtonElement>('button[data-mode-index]')
    if (!button || !wrap.contains(button) || button.disabled) return
    const fromIndex = Number(button.dataset.modeIndex)
    const cells = readCells(wrap)
    if (!cells[fromIndex]) return
    suppressClick.current = false
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      fromIndex,
      moved: false,
      cells,
      target: fromIndex,
    }
  }

  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    const dx = event.clientX - current.startX
    if (!current.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD) return
      current.moved = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    const from = current.cells[current.fromIndex]
    if (!from) return
    const minX = Math.min(...current.cells.map(cell => cell.x))
    const maxX = Math.max(...current.cells.map(cell => cell.x))
    const offset = Math.min(Math.max(dx, minX - from.x), maxX - from.x)
    const center = from.cx + offset
    let target = current.fromIndex
    let best = Number.POSITIVE_INFINITY
    current.cells.forEach((cell, index) => {
      const distance = Math.abs(cell.cx - center)
      if (distance < best) { best = distance; target = index }
    })
    current.target = target
    setDrag({ x: from.x + offset, y: from.y, w: from.w, h: from.h, target })
  }

  function finishDrag(event: ReactPointerEvent<HTMLDivElement>, commit: boolean) {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    // 没超过阈值：按普通点击走，交给按钮的 onClick。
    if (!current.moved) return
    // 捕获后 pointerup 落在容器上，按钮通常收不到 click；这里再拦一道，避免补发 click 重复切换。
    suppressClick.current = true
    window.setTimeout(() => { suppressClick.current = false }, 0)
    setDrag(null)
    if (!commit) return
    if (current.target !== activeIndex) onChange(current.target === 0)
  }

  function consumeClick(action: () => void) {
    if (suppressClick.current) { suppressClick.current = false; return }
    action()
  }

  const shown = drag ?? geometry
  const style = {
    '--pill-x': `${shown.x}px`,
    '--pill-y': `${shown.y}px`,
    '--pill-w': `${shown.w}px`,
    '--pill-h': `${shown.h}px`,
  } as CSSProperties

  return (
    <div
      ref={wrapRef}
      className={`seg chat-mode-switch${ready ? ' is-ready' : ''}${drag ? ' is-dragging' : ''}`}
      role="group"
      aria-label="模式切换"
      style={style}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={event => finishDrag(event, true)}
      onPointerCancel={event => finishDrag(event, false)}
    >
      <span className="chat-mode-thumb" aria-hidden />
      {MODES.map((item, index) => {
        const Icon = item.Icon
        const on = agentMode === item.task
        const drop = drag?.target === index
        return (
          <button
            key={item.label}
            type="button"
            data-mode-index={index}
            className={`${on ? 'on' : ''}${drop ? ' is-drop' : ''}`.trim()}
            disabled={disabled}
            aria-pressed={on}
            onClick={() => consumeClick(() => onChange(item.task))}
            data-tip={item.tip}
          >
            <Icon aria-hidden />{item.label}
          </button>
        )
      })}
    </div>
  )
}