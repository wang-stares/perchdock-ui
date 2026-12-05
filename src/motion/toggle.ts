/** 全局动效开关：只认这一个，不跟随系统的「减少动态效果」。
 *  很多 Windows（尤其云桌面）会报 prefers-reduced-motion，跟随它等于把所有动画压成直接切换。 */

let motionEnabled = true
const listeners = new Set<() => void>()

export function isMotionEnabled(): boolean { return motionEnabled }

export function setMotionEnabled(next: boolean): void {
  if (next === motionEnabled) return
  motionEnabled = next
  listeners.forEach(listener => listener())
}

/** 订阅开关变化；回调在「变成关」时负责把在途的动画立刻落到终态。 */
export function subscribeMotion(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 旧版设置里存的是 `oneshot` / `ios` 两档：都算开；只有明确的关才是关。 */
export function motionOn(value: unknown): boolean { return value !== false && value !== 'off' }

/** 换页效果只有两档：只认 `fade`，其余（含旧版没写过的值）都回默认的一镜到底。 */
export function transitionMode(value: unknown): 'oneshot' | 'fade' { return value === 'fade' ? 'fade' : 'oneshot' }
