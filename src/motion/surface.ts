/**
 * 浮层：淡入 + 几像素位移，退场比入场更快，播完才卸载。
 * 与换页各走各的时长，不再共享一条「镜头曲线」：浮层只需要轻，不需要运镜。
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { isMotionEnabled, subscribeMotion } from './toggle'

export interface SurfaceSpec {
  /** 关着时相对打开位置的位移（transform 值）。 */
  from: string
  /** 时长倍率；抽屉这类大面板用 0.6。 */
  ratio?: number
}

export const LIFT = 'translateY(var(--lift))'

const OPEN_MS = 130
const CLOSE_MS = 95
const EASE = 'cubic-bezier(.16, 1, .3, 1)'
const EASE_CLOSE = 'cubic-bezier(.5, 0, .75, .2)'

const anims = new WeakMap<HTMLElement, Animation>()
const live = new Map<Animation, { el: HTMLElement; open: boolean; from: string }>()
/** 上一次要求的开合：防止重复开合闪动。 */
const wanted = new WeakMap<HTMLElement, boolean>()

/**
 * 让一个浮层开或关。返回这一程的动画；没有动画可播（已经开着/关着，或动效已关）时返回 null。
 * 半路改主意：从当前这一帧接着走，不从头播。
 */
export function surface(el: HTMLElement | null, open: boolean, from: string, ratio = 1): Animation | null {
  if (!el) return null
  const old = anims.get(el)
  if (!open && wanted.get(el) !== true && !old) return null    // 已经关着：不要为了关而先闪一下
  if (open && wanted.get(el) === true && !old) return null     // 已经开着：不重播入场

  let startOpacity = ''
  let startTransform = ''
  if (old) {
    const style = getComputedStyle(el)
    startOpacity = style.opacity
    startTransform = style.transform === 'none' ? 'none' : style.transform
    old.cancel()
    anims.delete(el)
    live.delete(old)
  }

  wanted.set(el, open)
  const frames = open
    ? [{ opacity: startOpacity || '0', transform: startTransform || from }, { opacity: '1', transform: 'none' }]
    : [{ opacity: startOpacity || '1', transform: startTransform || 'none' }, { opacity: '0', transform: from }]

  if (!isMotionEnabled()) {
    el.style.opacity = open ? '1' : '0'
    el.style.transform = open ? 'none' : from
    return null
  }

  const anim = el.animate(frames, {
    duration: (open ? OPEN_MS : CLOSE_MS) * ratio,
    easing: open ? EASE : EASE_CLOSE,
    fill: 'both',
  })
  anims.set(el, anim)
  live.set(anim, { el, open, from })
  anim.onfinish = () => {
    if (wanted.get(el) !== open) return
    el.style.opacity = open ? '1' : '0'
    el.style.transform = open ? 'none' : from
    anim.cancel()
    if (anims.get(el) === anim) anims.delete(el)
    live.delete(anim)
  }
  return anim
}

/** 立刻收掉一个浮层的在途动画与内联样式：形态切换、不该演退场的时候用（比如抽屉并回固定右栏）。 */
export function surfaceReset(el: HTMLElement | null): void {
  if (!el) return
  const old = anims.get(el)
  if (old) {
    old.cancel()
    anims.delete(el)
    live.delete(old)
  }
  wanted.delete(el)
  el.style.opacity = ''
  el.style.transform = ''
}

/** 关掉动效时，在途的浮层立刻落到它要去的终态。 */
subscribeMotion(() => {
  if (isMotionEnabled()) return
  live.forEach(({ el, open, from }, anim) => {
    anim.cancel()
    el.style.opacity = open ? '1' : '0'
    el.style.transform = open ? 'none' : from
  })
  live.clear()
})

export function useMotionEnabled(): boolean {
  return useSyncExternalStore(subscribeMotion, isMotionEnabled)
}

/**
 * 管理一组浮层的开合：返回 `[setRef, present, leaving]`。
 * - `present`：元素该不该在 DOM 里。open 变 false 后仍是 true，退场播完才变 false；
 * - `leaving`：退场进行中，调用方据此给元素加 `inert`，并继续用最后一次的内容渲染；
 * - 动效关掉时不播退场，present 立刻跟随 open。
 */
export function useSurfaces(open: boolean, ...specs: SurfaceSpec[]): readonly [
  (index: number) => (el: HTMLElement | null) => void,
  boolean,
  boolean,
] {
  const [mounted, setMounted] = useState(open)
  const els = useRef<(HTMLElement | null)[]>([])
  const enabled = useMotionEnabled()
  const setRef = useMemo(
    () => specs.map((_, i) => (el: HTMLElement | null) => { els.current[i] = el }),
    [specs.length],
  )
  const present = open || mounted
  const leaving = present && !open

  useLayoutEffect(() => {
    if (open) {
      specs.forEach((spec, i) => {
        const el = els.current[i]
        if (el) surface(el, true, spec.from, spec.ratio)
      })
      if (!mounted) setMounted(true)
      return
    }
    // 用 for 而不是 forEach：类型系统看不到回调里的赋值，会把 lead 窄成 never
    let lead: Animation | null = null
    for (let i = 0; i < specs.length; i++) {
      const el = els.current[i]
      if (!el) continue
      const anim = surface(el, false, specs[i].from, specs[i].ratio)
      if (anim && !lead) lead = anim
    }
    if (lead) lead.finished.then(() => setMounted(false), () => { /* 被新的开合接管 */ })
    else setMounted(false)
  }, [open, enabled, specs.length])

  const refAt = useCallback((index: number) => setRef[index], [setRef])
  return [refAt, present, leaving]
}
