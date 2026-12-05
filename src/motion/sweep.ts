/**
 * 换页推移：旧页内容与新页内容在同一个取景框里整幅纵向推移。
 *
 * 两层各起一条 WAAPI，并对齐到同一座钟；只动 transform，不叠 opacity。
 * 舞台（取景框、卡片底板、侧栏、标题栏）一律不动，动的只有两个 `.shot-body`。
 * 两层同时在场，取景框始终被填满，不会露白。
 */
import { isMotionEnabled, subscribeMotion } from './toggle'

const DURATION = 300
const EASE = 'cubic-bezier(.2,.85,.25,1)'

interface Pair { lead: Animation; follow: Animation }

const live = new Set<Pair>()

/**
 * 让新页从 dir 指的方向滑进来、旧页往同一方向滑出去。
 * 动效关掉时两层直接落终态并返回 false，调用方据此立刻丢掉退场层。
 */
export function sweep(enter: HTMLElement, leave: HTMLElement, dir: 1 | -1, onDone?: () => void): boolean {
  if (!isMotionEnabled()) {
    onDone?.()
    return false
  }
  const from = dir === 1 ? '100%' : '-100%'
  const to = dir === 1 ? '-100%' : '100%'
  const options = { duration: DURATION, easing: EASE, fill: 'both' as const }
  const lead = enter.animate([{ transform: `translateY(${from})` }, { transform: 'translateY(0)' }], options)
  const follow = leave.animate([{ transform: 'translateY(0)' }, { transform: `translateY(${to})` }], options)
  // 同一座钟：两层必须同一帧起步、同一帧到站，否则会看到接缝错开。
  if (lead.startTime !== null) follow.startTime = lead.startTime
  const pair: Pair = { lead, follow }
  live.add(pair)
  let closed = false
  const close = (notify: boolean) => {
    if (closed) return
    closed = true
    live.delete(pair)
    // 取消后不再有 fill：元素不残留 transform，也就不会变成后代的定位包含块。
    lead.cancel()
    follow.cancel()
    if (notify) onDone?.()
  }
  lead.onfinish = () => close(true)
  lead.oncancel = () => close(false)
  return true
}

/** 打断或关掉动效时：所有在途的推移立刻落终态。 */
export function settleSweep(): void {
  for (const pair of [...live]) {
    pair.lead.cancel()
    pair.follow.cancel()
  }
  live.clear()
}

subscribeMotion(() => {
  if (!isMotionEnabled()) settleSweep()
})
