/**
 * 换页动画：新页从被点的那个入口「弹」出来，旧页朝同一个点收一档并淡出；返回时沿原路缩回去。
 *
 * 页面直接画在画布上（没有卡片外框，也不需要不透明底色去盖住旧页），
 * 所以两页是「交接」而不是「盖上去」：进来的那一页从点击处放大到位，
 * 退场的那一页朝点击处缩小并淡出。全程只动 transform / opacity，两页各自占一层合成层，
 * 不动画 border-radius / box-shadow / clip-path。
 *
 * 缩放原点就是被点按钮的中心：点哪个入口，新页就从那个入口长出来。
 * 缩放走 --ease-in-out 而不是 --ease-out——后者在 35% 时长内就走完 93%，
 * 页面还没显形缩放就结束了，看着仍然像「从中间换出来」。
 * 透明度单独一条更快的轨，让新页早点显形，把生长过程露出来。
 *
 * 文件名保留为 sweep.ts，调用点不用满仓库改 import。
 */
import { isMotionEnabled, subscribeMotion } from './toggle'

export interface MorphRect {
  left: number
  top: number
  width: number
  height: number
  /** 相对所在舞台的 x / y；点击时就算好，舞台随后移动也不会把起点算偏。 */
  offsetX?: number
  offsetY?: number
  /** 点击时顺手抄下的舞台尺寸；动画起点可直接换算，不必在挂载后重读布局。 */
  stageWidth?: number
  stageHeight?: number
}

export interface RectOptions {
  /** 以哪个舞台为坐标系；给了它就会把 offsetX / offsetY 一起算进去。 */
  relativeTo?: HTMLElement | null
}

/** 把元素当前在视口里的位置抄成一个纯数据矩形：元素随后被卸载也不影响动画。 */
export function rectOf(el: Element | null, options: RectOptions = {}): MorphRect | null {
  if (!el) return null
  const rect = el.getBoundingClientRect()
  const out: MorphRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
  if (options.relativeTo) {
    const base = options.relativeTo.getBoundingClientRect()
    out.offsetX = rect.left - base.left
    out.offsetY = rect.top - base.top
    out.stageWidth = base.width
    out.stageHeight = base.height
  }
  return out
}

interface Trip {
  animations: Animation[]
  pages: HTMLElement[]
  stage: HTMLElement
}

const live = new Set<Trip>()
const idleWaiters = new Set<() => void>()
let idleFlushQueued = false

function queueIdleFlush(): void {
  if (idleFlushQueued || idleWaiters.size === 0) return
  idleFlushQueued = true
  queueMicrotask(() => {
    idleFlushQueued = false
    if (live.size > 0) return
    const waiters = [...idleWaiters]
    idleWaiters.clear()
    for (const waiter of waiters) waiter()
  })
}

/**
 * 等当前这趟换页转场播完再执行（没有在途转场就立即执行）。
 * 返回取消函数；页面卸载时可调用，避免转场结束后的回调继续更新已离开的页面。
 */
export function whenMorphSettled(callback: () => void): () => void {
  if (live.size === 0) {
    callback()
    return () => {}
  }
  idleWaiters.add(callback)
  return () => { idleWaiters.delete(callback) }
}
/**
 * 前进：新页 300ms 长出来，旧页在前 160ms 内退场。返回：200ms 沿原路缩回去。
 * 曲线见文件头：缩放用 in-out，透明度用更快的 out。
 */
const IN_MS = 300
const OUT_MS = 160
const BACK_MS = 200
/** 新页的透明度单独走一条快轨：早显形，才看得见它从点击处长大。 */
const FADE_MS = 120
const EASE_OUT = 'cubic-bezier(.16, 1, .3, 1)'
const EASE_IN_OUT = 'cubic-bezier(.4, 0, .2, 1)'
const EASE_IN = 'cubic-bezier(.5, 0, .75, .2)'
/** 新页的起点缩放；旧页退场时收到 TO。 */
const FROM = 0.8
const TO = 0.9

function clearPage(page: HTMLElement): void {
  page.style.transform = ''
  page.style.transformOrigin = ''
  page.style.zIndex = ''
  page.style.opacity = ''
  page.style.visibility = ''
  page.style.willChange = ''
  page.style.backfaceVisibility = ''
}

function clearTrip(trip: Trip): void {
  for (const page of trip.pages) clearPage(page)
  trip.stage.classList.remove('morphing')
}

/**
 * 缩放原点：被点元素的中心，换算成页面自身坐标系里的像素；没有原点时退回页面左中。
 * origin 的 offsetX / offsetY 是点击时相对舞台算好的，舞台随后移动也不会把原点算偏。
 */
function anchorOf(origin: MorphRect | null, page: HTMLElement): { x: number; y: number } {
  // 点击时已经抄下舞台尺寸与点击点相对舞台的偏移：直接用这份快照换算原点，
  // 避免在 layout effect 里对新挂载页面 getBoundingClientRect() 强制整页布局（切页掉帧的主因之一）。
  if (origin && origin.offsetX != null && origin.offsetY != null && origin.stageWidth != null && origin.stageHeight != null) {
    return {
      x: Math.max(0, Math.min(origin.stageWidth, origin.offsetX + origin.width / 2)),
      y: Math.max(0, Math.min(origin.stageHeight, origin.offsetY + origin.height / 2)),
    }
  }
  const rect = page.getBoundingClientRect()
  if (!origin) return { x: 0, y: rect.height / 2 }
  const left = origin.offsetX ?? origin.left - rect.left
  const top = origin.offsetY ?? origin.top - rect.top
  return {
    x: Math.max(0, Math.min(rect.width, left + origin.width / 2)),
    y: Math.max(0, Math.min(rect.height, top + origin.height / 2)),
  }
}

/**
 * 让 `fresh`（新页）从 origin 所在的点长到取景框；`dir === -1` 时反过来，
 * 把 `others` 的最后一层沿原路缩回去。动效关掉或只有一层时直接落终态并返回 false。
 */
export function morph(
  fresh: HTMLElement,
  others: HTMLElement[],
  dir: 1 | -1,
  origin: MorphRect | null,
  onDone?: () => void,
): boolean {
  if (!isMotionEnabled()) {
    onDone?.()
    return false
  }

  const freshPage = fresh.parentElement as HTMLElement | null
  const stage = freshPage?.parentElement?.parentElement as HTMLElement | null
  if (!freshPage || !stage) {
    onDone?.()
    return false
  }

  // 新的一程接手前，把上一程停在原地：不叠两层动画，也不让旧 transform 留成定位包含块。
  settleMorph()

  const forward = dir === 1
  // 前进：新页在上层长出来，最底下那一层退场。返回：当前页在上层缩回去，新页在下面接住。
  const outgoingBody = others[others.length - 1]
  const outgoing = outgoingBody?.parentElement as HTMLElement | null
  if (!outgoing) {
    onDone?.()
    return false
  }

  const anchor = anchorOf(origin, freshPage)
  const originCss = `${anchor.x}px ${anchor.y}px`
  freshPage.style.zIndex = '2'
  outgoing.style.zIndex = '1'
  for (const page of [freshPage, outgoing]) {
    page.style.transformOrigin = originCss
    page.style.willChange = 'transform, opacity'
    page.style.backfaceVisibility = 'hidden'
  }
  stage.classList.add('morphing')

  const animations = forward
    ? [
      freshPage.animate(
        [{ transform: `scale(${FROM})` }, { transform: 'scale(1)' }],
        { duration: IN_MS, easing: EASE_IN_OUT, fill: 'both' },
      ),
      freshPage.animate(
        [{ opacity: 0 }, { opacity: 1 }],
        { duration: FADE_MS, easing: EASE_OUT, fill: 'both' },
      ),
      outgoing.animate(
        [{ transform: 'scale(1)', opacity: 1 }, { transform: `scale(${TO})`, opacity: 0 }],
        { duration: OUT_MS, easing: EASE_IN_OUT, fill: 'both' },
      ),
    ]
    : [
      outgoing.animate(
        [{ transform: 'scale(1)', opacity: 1 }, { transform: `scale(${FROM})`, opacity: 0 }],
        { duration: BACK_MS, easing: EASE_IN, fill: 'both' },
      ),
      freshPage.animate(
        [{ transform: `scale(${TO})`, opacity: .55 }, { transform: 'scale(1)', opacity: 1 }],
        { duration: BACK_MS, easing: EASE_OUT, fill: 'both' },
      ),
    ]

  const trip: Trip = { animations, pages: [freshPage, outgoing], stage }
  live.add(trip)

  let closed = false
  const finish = (notify: boolean) => {
    if (closed) return
    closed = true
    for (const animation of animations) animation.cancel()
    clearTrip(trip)
    // 动画一取消，退场页的内联样式就被清空，回到整页不透明；此时 React 还没拿到 onDone 的
    // 更新结果，下一帧会先把它画出来。页面是透明底，旧页就会从新页后面透出来闪一帧。
    // 无论前进还是返回，只要这趟是自然播完、退场页马上要卸载，就先把它钉在透明且隐藏。
    if (notify) {
      outgoing.style.opacity = '0'
      outgoing.style.visibility = 'hidden'
    }
    live.delete(trip)
    if (notify) onDone?.()
    queueIdleFlush()
  }
  animations[0].onfinish = () => finish(true)
  animations[0].oncancel = () => finish(false)
  return true
}

/** 打断、关掉动效或直接落位时：把所有在途 morph 立刻取消并清掉内联样式。 */
export function settleMorph(): void {
  for (const trip of [...live]) {
    for (const animation of trip.animations) animation.cancel()
    clearTrip(trip)
    live.delete(trip)
  }
  queueIdleFlush()
}

subscribeMotion(() => {
  if (!isMotionEnabled()) settleMorph()
})
