/**
 * 换页：只换内容，不搬舞台。
 *
 * `fade` 档：旧页当场卸载，新页的内容做一次很短的上浮 + 淡入（见 global.css 的 `.page-enter`）。
 * `oneshot` 档：新页从被点的胶囊入口那个方向长出来（位移 + 轻微缩放 + 淡入），旧页同时后退一档并淡出；
 * 返回时当前页沿原路缩回去，下层那一页接住。取景框、导航与标题栏一律不动。
 */
import { useCallback, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import { useMotionEnabled } from './surface'
import { morph, rectOf, settleMorph, type MorphRect } from './sweep'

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
  key: string
  /** 这一层最后一次渲染的 element 引用：同一 props 对象 → React bailout，DOM、滚动位置与本地状态都保住。 */
  node: ReactNode
  /** 这一层当初从哪个元素长出来；返回时缩回这里。 */
  origin: MorphRect | null
}

/**
 * 一个取景框里的内容层。
 *
 * `oneshot` 档把在场图层留成一条带子：换页时旧图层原地不动、新图层追加到末尾（DOM 顺序不变，
 * React 不会移动已挂载的节点，在途动画也就不会被打断），退场层带 `inert` + `aria-hidden`，
 * 镜头推到站后才把旧图层一起丢掉。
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
  // 当前层与正在退场的上一层都只在 ref 里记，不在渲染阶段 setState。
  // 换层时必须让「旧层继续渲染旧 node、新层渲染当前 children」同时进入同一帧；
  // 否则 React 会先把新内容塞进旧层，再在下一帧拆成两层，看起来就是抽一下 + 闪一下。
  const shown = useRef<Layer>({ key: layerKey, node: children, origin })
  const leaving = useRef<Layer | null>(null)
  const animated = useRef(layerKey)
  const [, bump] = useReducer((value: number) => value + 1, 0)

  if (shown.current.key !== layerKey) {
    leaving.current = shot && !instant ? shown.current : null
    shown.current = { key: layerKey, node: children, origin }
  } else {
    // 同一层内只更新最新 children；origin 一旦由点击/首屏兜底拿到，就不要被后面的 null 抹掉。
    shown.current = {
      ...shown.current,
      node: children,
      origin: origin ?? shown.current.origin,
    }
  }

  // 首屏那一层没有点击事件：补一次导航按钮矩形，这样从启动页返回时也能缩回它的入口。
  useLayoutEffect(() => {
    if (shown.current.key !== layerKey || shown.current.origin) return
    const pageKey = layerKey.split('#')[0]
    const rect = rectOf(document.querySelector<HTMLElement>(`[data-nav="${pageKey}"]`))
    if (!rect || rect.width < 1 || rect.height < 1) return
    shown.current = { ...shown.current, origin: rect }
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
    const bodies = [...carriage.children].map(page => page.firstElementChild)
    const fresh = bodies[bodies.length - 1]
    if (!(fresh instanceof HTMLElement)) return
    const previous = leaving.current
    const others = previous ? bodies.slice(0, -1).filter((el): el is HTMLElement => el instanceof HTMLElement) : []
    // 前进用新层自己的原点；返回用「正在离开的那一层」当初进来的原点。
    const at = dir === 1 ? (shown.current.origin ?? origin) : (previous?.origin ?? origin)
    const previousKey = previous?.key
    // 播完只丢「这一程」之前留下的图层：期间若已被新一程接管，就不能把新图层也一起丢掉。
    const done = () => {
      if (!previousKey || leaving.current?.key !== previousKey) return
      leaving.current = null
      bump()
    }
    if (!morph(fresh, others, dir, at, done)) done()
  }, [layerKey, shot, instant, dir, origin])

  // 直接落位（启动落点、引导跳转）：在途 morph 立刻收掉，旧图层当场卸载。
  useLayoutEffect(() => {
    if (!instant) return
    settleMorph()
    if (!leaving.current) return
    leaving.current = null
    bump()
  }, [instant])

  // 动效关掉或退回 fade 档：在途的 morph 立刻落终态，退场层立刻丢掉。
  useLayoutEffect(() => {
    if (shot) return
    settleMorph()
    if (!leaving.current) return
    leaving.current = null
    bump()
  }, [shot])

  // 两档共用同一棵结构（只差入场类名与在场图层数），切换档位时不会把当前页重挂一遍。
  const previous = leaving.current && leaving.current.key !== shown.current.key ? leaving.current : null
  const visible = shot && previous ? [previous, shown.current] : [shown.current]
  return (
    <div className="shot-carriage" ref={carriageRef}>
      {visible.map((layer, index) => {
        const current = index === visible.length - 1
        return (
          <div className="shot-page" data-page={layer.key.split('#')[0]} key={layer.key} inert={current ? undefined : true} aria-hidden={current ? undefined : true}>
            <div className={`shot-body ${shot ? '' : enterClass} ${layer.key.split('#')[0] === 'settings' ? 'is-settings' : ''}`.trim()} key={layer.key}>
              {current ? children : layer.node}
            </div>
          </div>
        )
      })}
    </div>
  )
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
