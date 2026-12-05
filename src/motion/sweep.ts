/**
 * 换页推移：把取景框里的整条图层带子往一个方向推一格，让最新的那层归位。
 *
 * 图层在带子上首尾相接（上一层的下沿就是下一层的上沿），所有图层用同一条 WAAPI 时钟、同一段
 * 位移一起动，所以取景框每一帧都被填满，不会露白；只动 transform，不叠 opacity。
 * 舞台（取景框、卡片底板、侧栏、标题栏）一律不动，动的只有各层的 `.shot-body`。
 *
 * 4.7.0-beta.20 重写（前几版都被用户否掉，理由是「不像一镜到底、像推幻灯片、很奇怪」）：
 * ① 300ms 强缓出 → 450ms 缓入缓出：镜头要有起步和到站，不能一上来就冲、到位就停；
 * ② 打断不再落终态硬切：整条带子从**当前的实际位移**接着走完剩下的路，新图层落在带子
 *    「行进方向的那一端」，所以中途连点既不跳切也不露白，时长按剩余路程缩放（上限 700ms）；
 * ③ 上一程还在途时用缓出接手（它本来就有速度），从静止起步才用缓入缓出。
 */
import { isMotionEnabled, subscribeMotion } from './toggle'

const DURATION = 450
const MAX_DURATION = 700
const EASE_TRAVEL = 'cubic-bezier(.45, 0, .15, 1)'
const EASE_SETTLE = 'cubic-bezier(.33, .66, .3, 1)'

interface Trip { animations: Animation[] }

const live = new Set<Trip>()

/** 读元素当前的 translateY（px）。动画在途时 computed transform 就是动画值。 */
function currentY(el: HTMLElement): number {
  const value = getComputedStyle(el).transform
  if (!value || value === 'none') return 0
  const match = value.match(/^matrix(3d)?\((.+)\)$/)
  if (!match) return 0
  const parts = match[2].split(',').map(Number)
  // matrix(a,b,c,d,tx,ty) 的 ty 是第 6 个；matrix3d 的 ty 是第 14 个。
  return match[1] ? parts[13] : parts[5]
}

/**
 * 让 `fresh`（本程新挂载的那层）从行进方向那一端滑进来归位，`others`（其余在场图层）整体
 * 让出同样多的路。动效关掉或没有别的图层时直接落终态并返回 false，调用方据此立刻丢掉旧图层。
 */
export function sweep(fresh: HTMLElement, others: HTMLElement[], dir: 1 | -1, onDone?: () => void): boolean {
  if (others.length === 0 || !isMotionEnabled()) {
    onDone?.()
    return false
  }

  const height = fresh.offsetHeight || others[0].offsetHeight || 1
  // 先读当前位移再取消在途动画：读到的是这一帧真实的镜头位置，续走才不会跳。
  const offsets = others.map(currentY)
  const inFlight = live.size > 0
  // 取景框必须始终被盖住，所以把 0 也算进极值：新图层永远从「最外沿再往外一格」进来。
  const top = Math.min(0, ...offsets)
  const bottom = Math.max(0, ...offsets)
  const from = dir === 1 ? bottom + height : top - height
  const delta = -from

  for (const trip of [...live]) {
    for (const animation of trip.animations) animation.cancel()
  }
  live.clear()

  const duration = Math.round(Math.min(MAX_DURATION, DURATION * (Math.abs(from) / height)))
  const easing = inFlight ? EASE_SETTLE : EASE_TRAVEL
  const options = { duration, easing, fill: 'both' as const }
  const animations = [
    fresh.animate([{ transform: `translateY(${from}px)` }, { transform: 'translateY(0px)' }], options),
    ...others.map((el, index) => el.animate(
      [{ transform: `translateY(${offsets[index]}px)` }, { transform: `translateY(${offsets[index] + delta}px)` }],
      options,
    )),
  ]
  // 同一座钟：所有图层必须同一帧起步、同一帧到站，否则会看到接缝错开。
  const now = document.timeline.currentTime
  if (now !== null) {
    for (const animation of animations) animation.startTime = now
  }

  const trip: Trip = { animations }
  live.add(trip)
  let closed = false
  const close = (notify: boolean) => {
    if (closed) return
    closed = true
    live.delete(trip)
    // 取消后不再有 fill：元素不残留 transform，也就不会变成后代的定位包含块。
    for (const animation of animations) animation.cancel()
    if (notify) onDone?.()
  }
  animations[0].onfinish = () => close(true)
  animations[0].oncancel = () => close(false)
  return true
}

/** 打断、关掉动效或直接落位时：所有在途的推移立刻落终态。 */
export function settleSweep(): void {
  for (const trip of [...live]) {
    for (const animation of trip.animations) animation.cancel()
  }
  live.clear()
}

subscribeMotion(() => {
  if (!isMotionEnabled()) settleSweep()
})
