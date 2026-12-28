import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'

const PILL_ITEM_SELECTOR = 'button[data-pill-key]'
/** 位移超过这个像素才算拖动，否则仍按点击切换。 */
const PILL_DRAG_THRESHOLD = 5

interface PillRect { x: number; y: number; w: number; h: number }
interface PillItem { key: string; el: HTMLButtonElement; rect: PillRect; cx: number; cy: number }
interface PillDragState {
  pointerId: number
  startX: number
  startY: number
  fromKey: string
  moved: boolean
  items: PillItem[]
  minX: number
  maxX: number
  minY: number
  maxY: number
  target: string
}
interface PillDragView { geometry: PillRect; target: string }

function readPillItems(container: HTMLElement): PillItem[] {
  const base = container.getBoundingClientRect()
  // 与 ModeSwitch 的 readCells 同理：页切过场首帧 .shot-page 带 scale(0.8)，直接读 rect 会把气泡几何
  // 永久量成 0.8 倍（动画只改 transform，ResizeObserver 不触发），这里按容器渲染宽 / 布局宽还原 scale。
  const scale = container.offsetWidth > 0 ? base.width / container.offsetWidth : 1
  const items: PillItem[] = []
  for (const el of Array.from(container.querySelectorAll<HTMLButtonElement>(PILL_ITEM_SELECTOR))) {
    const key = el.dataset.pillKey
    if (!key) continue
    const rect = el.getBoundingClientRect()
    const x = (rect.left - base.left) / scale + container.scrollLeft
    const y = (rect.top - base.top) / scale + container.scrollTop
    const w = rect.width / scale
    const h = rect.height / scale
    items.push({ key, el, rect: { x, y, w, h }, cx: x + w / 2, cy: y + h / 2 })
  }
  return items
}

/**
 * 胶囊分段控件的选中气泡：既能点也能拖。
 * 按住任一项拖过 5px 后气泡跟手移动（横向、纵向或窄屏换行后的二维网格都按中心距离找最近项），
 * 松手落到最近一项才真正切换；没超过阈值仍是普通点击。气泡位置始终用 left / top 而非 transform，
 * 避免透明窗口 + WebView2 合成层里留下残影。
 *
 * 拖动期间在 window 上监听指针事件：不依赖鼠标一直停在容器里，也避免 WebView2 在按钮之间
 * 尚未建立 pointer capture 时丢掉 pointermove。
 */
export function useSlidingPill<K extends string>(activeKey: K, onActivate: (key: K) => void, itemKeys: readonly K[], visible = true) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<PillDragState | null>(null)
  const suppressClick = useRef(false)
  const stopListeners = useRef<(() => void) | null>(null)
  const [geometry, setGeometry] = useState<PillRect>({ x: 0, y: 0, w: 0, h: 0 })
  const [ready, setReady] = useState(false)
  const [drag, setDrag] = useState<PillDragView | null>(null)
  const keysKey = itemKeys.join('|')

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container || !visible) return
    const measure = () => {
      const active = readPillItems(container).find(item => item.key === activeKey)
      if (active) setGeometry(active.rect)
    }
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (observer) {
      observer.observe(container)
      for (const el of Array.from(container.querySelectorAll<HTMLElement>(PILL_ITEM_SELECTOR))) observer.observe(el)
    }
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [activeKey, keysKey, visible])

  useEffect(() => {
    if (ready) return
    const id = window.requestAnimationFrame(() => setReady(true))
    return () => window.cancelAnimationFrame(id)
  }, [ready])

  useEffect(() => () => { stopListeners.current?.() }, [])

  function removeDragListeners() {
    stopListeners.current?.()
    stopListeners.current = null
  }

  function moveDrag(event: PointerEvent) {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    const dx = event.clientX - current.startX
    const dy = event.clientY - current.startY
    if (!current.moved) {
      if (Math.hypot(dx, dy) < PILL_DRAG_THRESHOLD) return
      current.moved = true
      const container = containerRef.current
      if (container) {
        try { container.setPointerCapture(event.pointerId) } catch { /* 指针已消失时忽略 */ }
      }
    }
    const from = current.items.find(item => item.key === current.fromKey)
    if (!from) return
    const x = Math.min(Math.max(from.rect.x + dx, current.minX), current.maxX)
    const y = Math.min(Math.max(from.rect.y + dy, current.minY), current.maxY)
    const centerX = x + from.rect.w / 2
    const centerY = y + from.rect.h / 2
    let target = current.target
    let best = Number.POSITIVE_INFINITY
    for (const item of current.items) {
      const distance = (item.cx - centerX) ** 2 + (item.cy - centerY) ** 2
      if (distance < best) { best = distance; target = item.key }
    }
    current.target = target
    setDrag({ geometry: { x, y, w: from.rect.w, h: from.rect.h }, target })
  }

  function finishDrag(event: PointerEvent, commit: boolean) {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    dragRef.current = null
    removeDragListeners()
    const container = containerRef.current
    if (container?.hasPointerCapture(event.pointerId)) container.releasePointerCapture(event.pointerId)
    // 没超过阈值：按普通点击走，交给按钮的 onClick。
    if (!current.moved) return
    // 捕获后 pointerup 落在容器上，按钮通常收不到 click；这里再拦一道，避免个别浏览器补发 click。
    suppressClick.current = true
    window.setTimeout(() => { suppressClick.current = false }, 0)
    setDrag(null)
    if (!commit) return
    if (current.target !== activeKey) onActivate(current.target as K)
  }

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || dragRef.current) return
    const container = containerRef.current
    if (!container) return
    const button = (event.target as Element).closest<HTMLButtonElement>(PILL_ITEM_SELECTOR)
    if (!button || !container.contains(button)) return
    const items = readPillItems(container)
    const from = items.find(item => item.el === button)
    if (!from) return
    suppressClick.current = false
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      fromKey: from.key,
      moved: false,
      items,
      minX: Math.min(...items.map(item => item.rect.x)),
      maxX: Math.max(...items.map(item => item.rect.x)),
      minY: Math.min(...items.map(item => item.rect.y)),
      maxY: Math.max(...items.map(item => item.rect.y)),
      target: from.key,
    }
    removeDragListeners()
    const onMove = (native: PointerEvent) => moveDrag(native)
    const onUp = (native: PointerEvent) => finishDrag(native, true)
    const onCancel = (native: PointerEvent) => finishDrag(native, false)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    stopListeners.current = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
  }

  function consumeClick(action: () => void) {
    if (suppressClick.current) { suppressClick.current = false; return }
    action()
  }

  const shown = drag ? drag.geometry : geometry
  const pillStyle = {
    '--pill-x': `${shown.x}px`,
    '--pill-y': `${shown.y}px`,
    '--pill-w': `${shown.w}px`,
    '--pill-h': `${shown.h}px`,
  } as CSSProperties

  return {
    containerRef,
    ready,
    dragging: drag !== null,
    dropKey: drag?.target ?? null,
    pillStyle,
    consumeClick,
    handlers: {
      onPointerDown: startDrag,
    },
  }
}