/**
 * 换页：只换内容，不搬舞台。
 *
 * `fade` 档：旧页当场卸载，新页的内容做一次很短的上浮 + 淡入（见 global.css 的 `.page-enter`）。
 * `oneshot` 档：把取景框里的图层当成一条首尾相接的带子，镜头往目标页那一格推过去——旧页滑出、
 * 新页从同一方向滑入，所有图层共用一条 WAAPI 时钟（见 `sweep.ts`）。取景框、卡片底板、侧栏与
 * 标题栏一律不动；中途连点时镜头从当前位置接着走，不跳切、不露白。
 */
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useMotionEnabled } from './surface'
import { settleSweep, sweep } from './sweep'

export interface PageSwap<K extends string> {
  page: K
  /** 每次真正换页加一；页面内容以它作 key 重放入场动画。 */
  seq: number
  /** 1 往后翻、-1 往回翻；决定图层带子往哪边推。 */
  dir: 1 | -1
  /** 最近一次换页是不是「不播动画的直接落位」（启动落点、引导的内部跳转）。 */
  instant: boolean
  go: (next: K) => void
  /** 不播动画的直接落位（启动落点、引导的内部跳转）。 */
  jump: (next: K) => void
  target: () => K
}

export function usePageSwap<K extends string>(initial: K, order: (key: K) => number): PageSwap<K> {
  const [page, setPage] = useState<K>(initial)
  const [seq, setSeq] = useState(0)
  const [dir, setDir] = useState<1 | -1>(1)
  const [instant, setInstant] = useState(false)
  const current = useRef<K>(initial)

  const go = useCallback((next: K) => {
    if (next === current.current) return
    setDir(order(next) >= order(current.current) ? 1 : -1)
    setInstant(false)
    current.current = next
    setPage(next)
    setSeq(value => value + 1)
  }, [order])

  const jump = useCallback((next: K) => {
    if (next === current.current) return
    setInstant(true)
    current.current = next
    setPage(next)
  }, [])

  const target = useCallback(() => current.current, [])

  return { page, seq, dir, instant, go, jump, target }
}

interface Layer {
  key: string
  /** 这一层最后一次渲染的 element 引用：同一 props 对象 → React bailout，DOM、滚动位置与本地状态都保住。 */
  node: ReactNode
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
export function LayeredStage({ layerKey, dir, mode, instant = false, enterClass, children }: {
  layerKey: string
  dir: 1 | -1
  mode: 'oneshot' | 'fade'
  /** 这次换层不播动画（启动落点、引导的内部跳转）。 */
  instant?: boolean
  enterClass: string
  children: ReactNode
}) {
  const motion = useMotionEnabled()
  const shot = mode === 'oneshot' && motion
  const [layers, setLayers] = useState<Layer[]>([{ key: layerKey, node: children }])
  const [trip, setTrip] = useState(0)
  const started = useRef(0)
  const carriageRef = useRef<HTMLDivElement | null>(null)

  // 当前层永远是列表的最后一项（DOM 顺序不变 = 在途图层不会被重排）。
  if (layers[layers.length - 1].key !== layerKey) {
    if (shot && !instant) {
      setLayers(prev => [...prev, { key: layerKey, node: children }])
      setTrip(value => value + 1)
    } else {
      setLayers([{ key: layerKey, node: children }])
    }
  }

  useLayoutEffect(() => {
    if (trip === 0 || trip === started.current || !shot) return
    started.current = trip
    const carriage = carriageRef.current
    const bodies = carriage ? [...carriage.children].map(page => page.firstElementChild) : []
    const fresh = bodies[bodies.length - 1]
    if (!(fresh instanceof HTMLElement)) return
    const others = bodies.slice(0, -1).filter((el): el is HTMLElement => el instanceof HTMLElement)
    // 播完只丢「这一程」之前留下的图层：期间若已被新一程接管，就不能把新图层也一起丢掉。
    const done = () => setLayers(prev => (prev.length > 1 && prev[prev.length - 1].key === layerKey ? prev.slice(-1) : prev))
    if (!sweep(fresh, others, dir, done)) done()
  }, [trip, shot, layerKey, dir])

  // 直接落位（启动落点、引导跳转）：在途推移立刻收掉，旧图层当场卸载。
  useLayoutEffect(() => {
    if (instant) settleSweep()
  }, [instant])

  // 动效关掉或退回 fade 档：在途的推移立刻落终态，退场层立刻丢掉。
  useLayoutEffect(() => {
    if (shot) return
    settleSweep()
    setLayers(prev => (prev.length > 1 ? prev.slice(-1) : prev))
  }, [shot])

  // 两档共用同一棵结构（只差入场类名与在场图层数），切换档位时不会把当前页重挂一遍。
  const visible = shot ? layers : layers.slice(-1)
  return (
    <div className="shot-carriage" ref={carriageRef}>
      {visible.map((layer, index) => {
        const current = index === visible.length - 1
        return (
          <div className="shot-page" key={layer.key} inert={current ? undefined : true} aria-hidden={current ? undefined : true}>
            <div className={`shot-body ${shot ? '' : enterClass}`.trim()} key={layer.key}>
              {current ? children : layer.node}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** 主舞台的固定取景框：滚动容器随页换掉（滚动位置归零），动画只挂在内容层。 */
export function PageStage({ page, seq, dir, instant, mode, children }: {
  page: string
  seq: number
  dir: 1 | -1
  instant: boolean
  mode: 'oneshot' | 'fade'
  children: ReactNode
}) {
  return (
    <LayeredStage layerKey={`${page}#${seq}`} dir={dir} instant={instant} mode={mode} enterClass="page-enter">
      {children}
    </LayeredStage>
  )
}
