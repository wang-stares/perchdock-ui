/**
 * 换页：只换内容，不搬舞台。
 *
 * `fade` 档：旧页当场卸载，新页的内容做一次很短的上浮 + 淡入（见 global.css 的 `.page-enter`）。
 * `oneshot` 档：新页从被点的胶囊入口那个方向长出来（位移 + 轻微缩放 + 淡入），旧页同时后退一档并淡出；
 * 返回时当前页沿原路缩回去，下层那一页接住。取景框、导航与标题栏一律不动。
 */
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import { useMotionEnabled } from './surface'
import { morph, rectOf, settleMorph, type MorphRect } from './sweep'

const pageActivationListeners = new Map<string, Set<() => void>>()

function notifyPageActivated(page: string) {
  const set = pageActivationListeners.get(page)
  if (!set) return
  for (const listener of Array.from(set)) listener()
}

/**
 * 订阅「保活的页面重新回到台上」。只在从未访问页切回缓存页时触发（首次挂载不触发）。
 * 用事件而不是 context：切页瞬间不把整棵页面树重新渲染一遍，刷新由页面自己异步完成后提交。
 */
export function usePageActivation(page: string, onActivate: () => void) {
  const handler = useRef(onActivate)
  handler.current = onActivate
  useEffect(() => {
    const listener = () => handler.current()
    let set = pageActivationListeners.get(page)
    if (!set) { set = new Set(); pageActivationListeners.set(page, set) }
    set.add(listener)
    return () => {
      set?.delete(listener)
      if (set && set.size === 0) pageActivationListeners.delete(page)
    }
  }, [page])
}

export interface PageSwap<K extends string> {
  page: K
  /** 每次真正换页加一；页面内容以它作 key 重放入场动画。 */
  seq: number
  /** 1 目标页从点击处长出来；-1 当前页缩回它进来的原点（设置内页返回用）。 */
  dir: 1 | -1
  /** 这次换页的点击原点（视口矩形）；没有时由引擎退回取景框中心。 */
  origin: MorphRect | null
  /** 最近一次换页是不是「不播动画的直接落位」（启动落点、引导的内部跳转）。 */
  instant: boolean
  go: (next: K, origin?: MorphRect | null, direction?: 1 | -1) => void
  /** 不播动画的直接落位（启动落点、引导的内部跳转）。 */
  jump: (next: K) => void
  target: () => K
}

export function usePageSwap<K extends string>(initial: K): PageSwap<K> {
  const [page, setPage] = useState<K>(initial)
  const [seq, setSeq] = useState(0)
  const [dir, setDir] = useState<1 | -1>(1)
  const [origin, setOrigin] = useState<MorphRect | null>(null)
  const [instant, setInstant] = useState(false)
  const current = useRef<K>(initial)

  // 主舞台的导航没有「浏览器后退」：点哪个入口，就默认让目标页从那个入口长出来。
  // 真要缩回去（设置内页的返回）时，调用方显式传 -1。
  const go = useCallback((next: K, at?: MorphRect | null, direction: 1 | -1 = 1) => {
    if (next === current.current) return
    setDir(direction)
    setOrigin(at ?? null)
    setInstant(false)
    current.current = next
    setPage(next)
    setSeq(value => value + 1)
  }, [])

  const jump = useCallback((next: K) => {
    if (next === current.current) return
    setOrigin(null)
    setInstant(true)
    current.current = next
    setPage(next)
  }, [])

  const target = useCallback(() => current.current, [])

  return { page, seq, dir, origin, instant, go, jump, target }
}

interface Layer {
  /** 页面标识（不含 #seq）：保活后同页只保留一层 DOM。 */
  id: string
  /** 最近一次换页的层键（含 #seq），只用于驱动动画。 */
  key: string
  /** 这一层最后一次渲染的 element 引用：同一 props 对象 → React bailout，DOM、滚动位置与本地状态都保住。 */
  node: ReactNode
  /** 这一层当初从哪个元素长出来；返回时缩回这里。 */
  origin: MorphRect | null
}

/**
 * 一个取景框里的内容层。
 *
 * `oneshot` 档把访问过的页面留在 DOM 里保活：换页时只把新页亮出来、旧页在动画结束后藏起来（不卸载），
 * 再次切回同一页时直接复用原 DOM、组件状态和数据，不再重新挂载、重新解析或重新整页布局。
 * 隐藏页用 `is-parked`（visibility: hidden）保留布局树，并带 `inert` + `aria-hidden`。
 *
 * `fade` 档（或动效关掉）逐字退回旧行为：只有一层，播 CSS 入场动画。
 */
export function LayeredStage({ layerKey, dir, mode, instant = false, origin = null, enterClass, children }: {
  layerKey: string
  dir: 1 | -1
  mode: 'oneshot' | 'fade'
  /** 这次换层不播动画（启动落点、引导的内部跳转）。 */
  instant?: boolean
  /** 点击原点（视口矩形）；没有时引擎退回取景框中心。 */
  origin?: MorphRect | null
  enterClass: string
  children: ReactNode
}) {
  const motion = useMotionEnabled()
  const shot = mode === 'oneshot' && motion
  const carriageRef = useRef<HTMLDivElement | null>(null)
  const pageId = layerKey.split('#')[0]
  // 当前页与正在退场的上一页都只在 ref 里记，不在渲染阶段 setState。
  // 换层时必须让「旧层继续渲染旧 node、新层渲染当前 children」同时进入同一帧；
  // 否则 React 会先把新内容塞进旧层，再在下一帧拆成两层，看起来就是抽一下 + 闪一下。
  const layers = useRef<Layer[]>([])
  const active = useRef('')
  const leaving = useRef<string | null>(null)
  const animated = useRef(layerKey)
  const pendingActivation = useRef<string | null>(null)
  const [, bump] = useReducer((value: number) => value + 1, 0)

  let current = layers.current.find(layer => layer.id === pageId)
  const cachedBefore = !!current
  if (!current) {
    current = { id: pageId, key: layerKey, node: children, origin }
    layers.current.push(current)
  } else {
    // 同一层内只更新最新 children；origin 一旦由点击/首屏兜底拿到，就不要被后面的 null 抹掉。
    current.key = layerKey
    current.node = children
    current.origin = origin ?? current.origin
  }
  if (active.current !== pageId) {
    const previousId = active.current
    const previous = previousId ? layers.current.find(layer => layer.id === previousId) : null
    if (cachedBefore && previousId && previousId !== pageId) pendingActivation.current = pageId
    leaving.current = shot && !instant ? (previous?.id ?? null) : null
    active.current = pageId
  } else if (!shot || instant) {
    leaving.current = null
  }

  // 首屏那一层没有点击事件：补一次导航按钮矩形，这样从启动页返回时也能缩回它的入口。
  useLayoutEffect(() => {
    if (active.current !== pageId || current.origin) return
    const rect = rectOf(document.querySelector<HTMLElement>(`[data-nav="${pageId}"]`), { relativeTo: document.querySelector<HTMLElement>('.main') })
    if (!rect || rect.width < 1 || rect.height < 1) return
    current.origin = rect
    // 只在挂载时补一次；后续每一层换页都由调用方显式带 origin。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useLayoutEffect(() => {
    if (!shot) {
      animated.current = layerKey
      return
    }
    if (animated.current === layerKey) return
    animated.current = layerKey
    if (instant) return

    const carriage = carriageRef.current
    if (!carriage) return
    const freshPage = carriage.querySelector<HTMLElement>('.shot-page[data-active="true"]')
    const fresh = freshPage?.firstElementChild
    if (!(fresh instanceof HTMLElement)) return
    const previousId = leaving.current
    const previousPage = previousId ? carriage.querySelector<HTMLElement>(`.shot-page[data-page="${previousId}"]`) : null
    const previousBody = previousPage?.firstElementChild
    const others = previousBody instanceof HTMLElement ? [previousBody] : []
    const previous = previousId ? layers.current.find(layer => layer.id === previousId) : null
    // 前进用新层自己的原点；返回用「正在离开的那一层」当初进来的原点。
    const at = dir === 1 ? (current.origin ?? origin) : (previous?.origin ?? origin)
    const previousKey = previousId
    // 播完只丢「这一程」之前留下的图层：期间若已被新一程接管，就不能把新图层也一起丢掉。
    const done = () => {
      if (!previousKey || leaving.current !== previousKey || active.current === previousKey) return
      leaving.current = null
      bump()
    }
    if (!morph(fresh, others, dir, at, done)) done()
  }, [layerKey, shot, instant, dir, origin])

  // 回到缓存页：通知页面异步核对最新数据（各页在转场结束后才提交变化，不碰动画帧）。
  useLayoutEffect(() => {
    const id = pendingActivation.current
    if (!id) return
    pendingActivation.current = null
    notifyPageActivated(id)
  }, [layerKey])

  // 直接落位（启动落点、引导跳转）：在途 morph 立刻收掉，旧图层当场隐藏。
  useLayoutEffect(() => {
    if (!instant) return
    settleMorph()
    if (!leaving.current) return
    leaving.current = null
    bump()
  }, [instant])

  // 动效关掉或退回 fade 档：在途的 morph 立刻落终态，退场层立刻丢掉，只保留当前页。
  useLayoutEffect(() => {
    if (shot) return
    settleMorph()
    const trimmed = layers.current.length > 1
    if (trimmed) layers.current = layers.current.filter(layer => layer.id === pageId)
    if (!leaving.current && !trimmed) return
    leaving.current = null
    bump()
  }, [shot, pageId])

  // 两档共用同一棵结构；oneshot 档缓存访问过的页面，其余层藏起来但保留 DOM 与状态。
  const visibleLayers = shot ? layers.current : current ? [current] : []
  return (
    <div className="shot-carriage" ref={carriageRef}>
      {visibleLayers.map(layer => {
        const isActive = layer.id === active.current
        const isLeaving = layer.id === leaving.current
        const parked = !isActive && !isLeaving
        return (
          <div
            className={`shot-page${parked ? ' is-parked' : ''}`}
            data-page={layer.id}
            data-active={isActive ? 'true' : undefined}
            key={layer.id}
            inert={isActive ? undefined : true}
            aria-hidden={isActive ? undefined : true}
          >
            <div className={`shot-body ${shot ? '' : enterClass} ${layer.id === 'settings' ? 'is-settings' : ''}`.trim()} key={layer.id}>
              {isActive ? children : layer.node}
            </div>
          </div>
        )
      })}
    </div>
  )
}


/** 这一页当前是否只是保活缓存（不在台上、被藏起来）。隐藏页的轮询/原生浮层据此暂停。 */
export function isPageParked(page: string): boolean {
  return !!document.querySelector(`.shot-page[data-page="${page}"].is-parked`)
}

/** 主舞台的固定取景框：滚动容器随页换掉（滚动位置归零），动画只挂在内容层。 */
export function PageStage({ page, seq, dir, instant, origin, mode, children }: {
  page: string
  seq: number
  dir: 1 | -1
  instant: boolean
  origin?: MorphRect | null
  mode: 'oneshot' | 'fade'
  children: ReactNode
}) {
  return (
    <LayeredStage layerKey={`${page}#${seq}`} dir={dir} instant={instant} origin={origin} mode={mode} enterClass="page-enter">
      {children}
    </LayeredStage>
  )
}
