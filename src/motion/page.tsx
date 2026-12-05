/**
 * 换页：只换内容，不搬舞台。
 *
 * `fade` 档：旧页当场卸载，新页的内容做一次很短的上浮 + 淡入（见 global.css 的 `.page-enter`）。
 * `oneshot` 档：旧页留在原位滑出去、新页从同一方向滑进来，两层同框、共用一条 WAAPI 时钟
 * （见 `sweep.ts`）。取景框、卡片底板、侧栏与标题栏一律不动。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useMotionEnabled } from './surface'
import { settleSweep, sweep } from './sweep'

export interface PageSwap<K extends string> {
  page: K
  /** 每次真正换页加一；页面内容以它作 key 重放入场动画。 */
  seq: number
  /** 1 往后翻、-1 往回翻；决定两层往哪边推。 */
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

interface Leaving {
  key: string
  node: ReactNode
  dir: 1 | -1
}

/**
 * 一个取景框里的内容层。
 *
 * `oneshot` 档把上一程的图层留在原索引当退场层、新图层追加在后面：索引与 key 都不变，React 复用
 * 同一个 fiber；退场层渲染的是那一层最后一次渲染的 element 引用，props 同一对象 → 直接 bailout，
 * DOM、滚动位置、本地状态与在途 effect 全部保住。播完才把退场层丢掉。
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
  const [current, setCurrent] = useState(layerKey)
  const [leaving, setLeaving] = useState<Leaving | null>(null)
  const nodes = useRef(new Map<string, ReactNode>())
  const enterRef = useRef<HTMLDivElement | null>(null)
  const leaveRef = useRef<HTMLDivElement | null>(null)

  // 每一层最后一次渲染的 element 记在表里：按 key 写，重复渲染幂等（StrictMode 下也安全）。
  nodes.current.set(layerKey, children)

  if (current !== layerKey) {
    const from = current
    const node = nodes.current.get(from)
    setCurrent(layerKey)
    setLeaving(shot && !instant && node !== undefined ? { key: from, node, dir } : null)
  }

  // 只留当前层与退场层的 element，长会话里才不会越攒越多。
  useEffect(() => {
    for (const key of [...nodes.current.keys()]) {
      if (key !== layerKey && key !== leaving?.key) nodes.current.delete(key)
    }
  }, [layerKey, leaving])

  useLayoutEffect(() => {
    if (!shot || !leaving) return
    const enter = enterRef.current
    const leave = leaveRef.current
    if (!enter || !leave) {
      setLeaving(null)
      return
    }
    // 上一程还在途就先落终态：不做速度续走，300ms 的短程里看不出来。
    settleSweep()
    // 播完只丢「这一程」的退场层：期间若已被新一程接管，就不能把新退场层也一起丢掉。
    const done = () => setLeaving(now => (now === leaving ? null : now))
    if (!sweep(enter, leave, leaving.dir, done)) done()
  }, [shot, leaving])

  // 动效关掉或退回 fade 档：在途的推移立刻落终态，退场层立刻丢掉。
  useLayoutEffect(() => {
    if (shot) return
    settleSweep()
    setLeaving(null)
  }, [shot])

  // 两档共用同一棵结构（只差入场类名与有没有退场层），切换档位时不会把当前页重挂一遍。
  return (
    <div className="shot-carriage">
      {shot && leaving && (
        <div className="shot-page" key={leaving.key} inert aria-hidden>
          <div className="shot-body" ref={leaveRef}>{leaving.node}</div>
        </div>
      )}
      <div className="shot-page" key={layerKey}>
        <div className={`shot-body ${shot ? '' : enterClass}`.trim()} key={layerKey} ref={enterRef}>{children}</div>
      </div>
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
