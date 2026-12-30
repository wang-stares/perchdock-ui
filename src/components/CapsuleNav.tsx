import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { BarChart3, Boxes, Cpu, DownloadCloud, MessageSquareText, PanelLeftClose, PanelLeftOpen, Settings2 } from 'lucide-react'
import type { PageKey } from '../types'
import { APP_VERSION } from '../version'
import { getRuntimeVersion } from '../api'
import { useMotionEnabled } from '../motion/surface'
import { BrandMark } from './BrandMark'
import { scheduleOriginCacheRefresh } from '../motion/originCache'

const items: { key: PageKey; label: string; icon: typeof Boxes }[] = [
  { key: 'library', label: '模型库', icon: Boxes },
  { key: 'models', label: '我的模型', icon: Cpu },
  { key: 'chat', label: '对话', icon: MessageSquareText },
  { key: 'stats', label: '统计', icon: BarChart3 },
  { key: 'downloads', label: '下载中心', icon: DownloadCloud },
]

const settingsItem = { key: 'settings' as const, label: '设置', icon: Settings2 }

type NavEntry = { key: PageKey; label: string; icon: typeof Boxes }

/** 收起途中标签多挂这么久：与胶囊宽度过渡（`--dur-3`）同长，改时长时两边一起改。 */
const COLLAPSE_MS = 190
/** 位移超过这个像素才算拖动，否则仍按点击换页。 */
const DRAG_THRESHOLD = 5

interface DragItem {
  key: PageKey
  el: HTMLButtonElement
  /** 气泡外框相对侧栏 `(left, top, width, height)`，已经按玻璃皮肤 +6px 放大。 */
  left: number
  top: number
  width: number
  height: number
  center: number
}

interface NavDragState {
  pointerId: number
  startX: number
  startY: number
  fromKey: PageKey
  moved: boolean
  items: DragItem[]
  baseTop: number
  minTop: number
  maxTop: number
  target: PageKey
}

interface NavDragView {
  left: number
  top: number
  width: number
  height: number
  target: PageKey
}

/**
 * 导航项：收起时只有图标，标签由 `.tip` 浮出（真实元素，不是伪元素——着色器玻璃层
 * 要往里面塞画布，伪元素塞不进去）；展开时图标旁直接排文字，浮出标签关掉。
 * 收起途中标签仍然挂着（labels 为真），由 CSS 原地淡出，播完才摘。
 */
function NavItem({ item, active, labels, badge, drop, locked, onClick }: {
  item: NavEntry
  active: boolean
  /** 标签挂不挂：展开时挂，收起途中也挂（淡出），收起完再摘。 */
  labels: boolean
  badge?: ReactNode
  /** 拖动经过这一项时高亮，松手才会真正换页。 */
  drop?: boolean
  /** 对话中 AI 正在工作时锁定导航：仍可点击以便提示原因，但不显示可切换态。 */
  locked?: boolean
  onClick: (origin: HTMLElement) => void
}) {
  const Icon = item.icon
  return (
    <button
      type="button"
      className={`nav-item${active ? ' active' : ''}${drop ? ' is-drop' : ''}`}
      data-nav={item.key}
      onClick={event => onClick(event.currentTarget)}
      aria-current={active ? 'page' : undefined}
      aria-disabled={locked && !active ? true : undefined}
      aria-label={labels ? undefined : item.label}
      data-guide={`nav-${item.key}`}
    >
      <Icon className="nav-icon" />
      {labels && <span className="nav-label">{item.label}</span>}
      {badge}
      <span className="tip" aria-hidden="true">{item.label}</span>
    </button>
  )
}

/** 一组入口 + 一块选中滑块：滑块位置由 --nav-index 驱动，在相邻入口之间弹性滑过去。 */
function NavGroup({ label, index, children }: { label: string; index: number; children: ReactNode }) {
  return (
    <nav className="capsule-nav" aria-label={label} style={{ '--nav-index': index } as CSSProperties}>
      <span className={`capsule-pill${index < 0 ? ' is-off' : ''}`} aria-hidden />
      {children}
    </nav>
  )
}

/**
 * 导航只有两档：收起的 60px 图标胶囊、展开的图标 + 文字侧栏。
 * 没有拖拽调宽——宽度只有这两档，不做连续调节。
 * 展开态由 App 记住，下次开窗保持用户上次的选择。
 *
 * 选中气泡既能点也能拖：按住任一入口上下拖，气泡离开原位跟手移动（临时浮起一层 `.is-drag-ghost`，
 * 可跨过「设置」分隔线），松手落到最近一项并换页；没超过阈值仍是普通点击。
 */
export function CapsuleNav({ page, onNavigate, runningDownloads, backend, expanded, locked = false, onToggle }: {
  page: PageKey
  onNavigate: (page: PageKey, origin?: HTMLElement) => void
  runningDownloads: number
  backend: string
  expanded: boolean
  /** 对话中 AI 正在工作：不起拖、不可切换，页面切换由 App 统一拦截并提示。 */
  locked?: boolean
  onToggle: () => void
}) {
  const motion = useMotionEnabled()
  const asideRef = useRef<HTMLElement>(null)
  const dragRef = useRef<NavDragState | null>(null)
  const suppressClick = useRef(false)
  const [drag, setDrag] = useState<NavDragView | null>(null)
  // 收起途中：面板在变窄，标签原地淡出，播完才摘；展开时立刻清掉。
  const [leaving, setLeaving] = useState(false)
  const leaveTimer = useRef<number | null>(null)
  useEffect(() => {
    scheduleOriginCacheRefresh()
    return () => { if (leaveTimer.current) window.clearTimeout(leaveTimer.current) }
  }, [])
  useEffect(() => {
    scheduleOriginCacheRefresh()
    const timer = window.setTimeout(scheduleOriginCacheRefresh, COLLAPSE_MS + 40)
    return () => window.clearTimeout(timer)
  }, [expanded, leaving])

  const shownVersion = getRuntimeVersion() || APP_VERSION
  const versionMismatch = !!getRuntimeVersion() && getRuntimeVersion() !== APP_VERSION
  const badge = runningDownloads > 0 ? <b className="nav-badge">{runningDownloads}</b> : undefined
  const mainIndex = items.findIndex(item => item.key === page)
  const backendText = backend === 'ollama' ? 'Ollama 在线' : '本地推理'
  const statusText = `${backendText} · 模型与推理仅在本机运行 · v${shownVersion}${versionMismatch ? '（界面与内核版本不一致）' : ''}`
  const labels = expanded || leaving

  const toggle = () => {
    if (leaveTimer.current) { window.clearTimeout(leaveTimer.current); leaveTimer.current = null }
    // 动效关掉时直接换档，不留这一拍。
    const hold = expanded && motion
    setLeaving(hold)
    if (hold) leaveTimer.current = window.setTimeout(() => setLeaving(false), COLLAPSE_MS)
    onToggle()
  }

  function measureDragItems(aside: HTMLElement): DragItem[] {
    const asideRect = aside.getBoundingClientRect()
    const items: DragItem[] = []
    for (const el of Array.from(aside.querySelectorAll<HTMLButtonElement>('.nav-item[data-nav]'))) {
      const key = el.dataset.nav as PageKey | undefined
      if (!key) continue
      const rect = el.getBoundingClientRect()
      items.push({
        key,
        el,
        left: rect.left - asideRect.left,
        top: rect.top - asideRect.top,
        width: rect.width,
        height: rect.height,
        center: rect.top - asideRect.top + rect.height / 2,
      })
    }
    return items
  }

  function startDrag(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || locked) return
    const button = (event.target as Element).closest<HTMLButtonElement>('.nav-item[data-nav]')
    if (!button || !event.currentTarget.contains(button)) return
    const key = button.dataset.nav as PageKey | undefined
    if (!key) return
    // 普通点击占绝大多数：指针按下时先不量任何矩形，等拖动真的超过阈值才补量，
    // 避免每次换页点击都在 pointerdown 里做一串 getBoundingClientRect 强制整页布局。
    suppressClick.current = false
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      fromKey: key,
      moved: false,
      items: [],
      baseTop: 0,
      minTop: 0,
      maxTop: 0,
      target: key,
    }
  }

  function moveDrag(event: ReactPointerEvent<HTMLElement>) {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    const dx = event.clientX - current.startX
    const dy = event.clientY - current.startY
    if (!current.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      const aside = asideRef.current
      if (!aside) return
      const items = measureDragItems(aside)
      const from = items.find(item => item.key === current.fromKey)
      if (!from) return
      current.items = items
      current.baseTop = from.top
      current.minTop = Math.min(...items.map(item => item.top))
      current.maxTop = Math.max(...items.map(item => item.top))
      current.target = from.key
      current.moved = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    const from = current.items.find(item => item.key === current.fromKey)
    if (!from) return
    const top = Math.min(Math.max(current.baseTop + dy, current.minTop), current.maxTop)
    const center = top + from.height / 2
    let target = current.target
    let best = Number.POSITIVE_INFINITY
    for (const item of current.items) {
      const distance = Math.abs(item.center - center)
      if (distance < best) { best = distance; target = item.key }
    }
    current.target = target
    setDrag({ left: from.left, top, width: from.width, height: from.height, target })
  }

  function finishDrag(event: ReactPointerEvent<HTMLElement>, commit: boolean) {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    // 没超过阈值：按普通点击走，交给 NavItem 的 onClick。
    if (!current.moved) return
    // 捕获后 pointerup 落在侧栏上，按钮通常收不到 click；这里再拦一道，避免个别浏览器补发 click。
    suppressClick.current = true
    window.setTimeout(() => { suppressClick.current = false }, 0)
    setDrag(null)
    if (!commit) return
    const target = current.items.find(item => item.key === current.target)
    if (target && target.key !== page) onNavigate(target.key, target.el)
  }

  function pageClick(key: PageKey, origin: HTMLElement) {
    if (suppressClick.current) { suppressClick.current = false; return }
    onNavigate(key, origin)
  }

  return (
    <aside
      ref={asideRef}
      className={`capsule${expanded ? ' is-open' : ''}${leaving ? ' is-leaving' : ''}${drag ? ' is-nav-dragging' : ''}`}
      aria-label="主导航"
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={event => finishDrag(event, true)}
      onPointerCancel={event => finishDrag(event, false)}
    >
      {drag && (
        <span
          className="capsule-pill is-drag-ghost"
          aria-hidden
          style={{ left: drag.left, top: drag.top, width: drag.width, height: drag.height }}
        />
      )}
      <div className="capsule-mark">
        <BrandMark size={30} />
      </div>
      <NavGroup label="工作台" index={mainIndex}>
        {items.map(item => (
          <NavItem
            key={item.key}
            item={item}
            active={page === item.key}
            labels={labels}
            badge={item.key === 'downloads' ? badge : undefined}
            drop={drag?.target === item.key}
            locked={locked}
            onClick={origin => pageClick(item.key, origin)}
          />
        ))}
      </NavGroup>
      <span className="capsule-divider" aria-hidden />
      <NavGroup label="固定入口" index={page === 'settings' ? 0 : -1}>
        <NavItem
          item={settingsItem}
          active={page === settingsItem.key}
          labels={labels}
          drop={drag?.target === settingsItem.key}
          locked={locked}
          onClick={origin => pageClick(settingsItem.key, origin)}
        />
      </NavGroup>
      {/* 展开 / 收起开关放在「设置」下面这一格：它原本是「上手清单」的位置，清单已经挪进设置。 */}
      <button
        type="button"
        className="nav-item"
        onClick={toggle}
        aria-expanded={expanded}
        aria-label={labels ? undefined : '展开导航'}
      >
        {expanded ? <PanelLeftClose className="nav-icon" /> : <PanelLeftOpen className="nav-icon" />}
        {labels && <span className="nav-label">收起导航</span>}
        <span className="tip" aria-hidden="true">{expanded ? '收起导航' : '展开导航'}</span>
      </button>
      <span className="capsule-status has-tip" role="img" aria-label={statusText} tabIndex={0}>
        <i className="status-dot" />
        {labels && (
          <span className="capsule-status-text">
            <b>{backendText}</b>
            <small>v{shownVersion}{versionMismatch ? ' · 版本不一致' : ''}</small>
          </span>
        )}
        <span className="tip" aria-hidden="true">{statusText}</span>
      </span>
    </aside>
  )
}