import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * 全局玻璃气泡层：把原生 `title` 换成项目自己的气泡。
 *
 * 为什么不逐处插 `<span class="tip">`：63 处调用点，元素结构各不相同（按钮、span、img、p），
 * 还得给每个父元素补 `position: relative`，改面太大。这里用事件委托——元素上只挂 `data-tip`，
 * 气泡只有一个，挂在 body 上按需出现，位置在视口里算，贴边会自动翻转。
 *
 * 气泡是真实元素，着色器玻璃层能往里塞画布（`GLASS_SELECTOR` 里的 `.tip-bubble`）。
 */

const SHOW_DELAY = 280
const GAP = 10
const EDGE = 8
const MAX_WIDTH = 320

interface Tip { text: string; rect: DOMRect }

export function TipLayer() {
  const [tip, setTip] = useState<Tip | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const bubble = useRef<HTMLDivElement>(null)
  const timer = useRef<number | null>(null)
  const current = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const clear = () => {
      if (timer.current === null) return
      window.clearTimeout(timer.current)
      timer.current = null
    }
    const hide = () => {
      clear()
      current.current = null
      setTip(null)
    }
    const show = (el: HTMLElement, immediate: boolean) => {
      const text = el.dataset.tip
      if (!text) return
      clear()
      current.current = el
      const open = () => setTip({ text, rect: el.getBoundingClientRect() })
      if (immediate) open()
      else timer.current = window.setTimeout(open, SHOW_DELAY)
    }
    const pick = (node: EventTarget | null): HTMLElement | null =>
      node instanceof Element ? node.closest<HTMLElement>('[data-tip]') : null

    const onOver = (event: MouseEvent) => {
      const el = pick(event.target)
      if (el && el !== current.current) show(el, false)
    }
    const onOut = (event: MouseEvent) => {
      const el = pick(event.target)
      if (!el || pick(event.relatedTarget) === el) return
      hide()
    }
    const onFocus = (event: FocusEvent) => {
      const el = pick(event.target)
      if (el && el.matches(':focus-visible')) show(el, true)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') hide() }

    document.addEventListener('mouseover', onOver, true)
    document.addEventListener('mouseout', onOut, true)
    document.addEventListener('focusin', onFocus, true)
    document.addEventListener('focusout', hide, true)
    document.addEventListener('scroll', hide, true)
    document.addEventListener('pointerdown', hide, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      clear()
      document.removeEventListener('mouseover', onOver, true)
      document.removeEventListener('mouseout', onOut, true)
      document.removeEventListener('focusin', onFocus, true)
      document.removeEventListener('focusout', hide, true)
      document.removeEventListener('scroll', hide, true)
      document.removeEventListener('pointerdown', hide, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [])

  useLayoutEffect(() => {
    const el = bubble.current
    if (!tip || !el) { setPos(null); return }
    const box = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const center = tip.rect.left + tip.rect.width / 2 - box.width / 2
    const left = Math.min(Math.max(center, EDGE), Math.max(vw - box.width - EDGE, EDGE))
    const above = tip.rect.top - GAP - box.height
    const below = tip.rect.bottom + GAP
    const top = above >= EDGE ? above : Math.min(below, Math.max(vh - box.height - EDGE, EDGE))
    setPos({ left: Math.round(left), top: Math.round(top) })
  }, [tip])

  if (!tip) return null
  return createPortal(
    <div
      ref={bubble}
      className="tip-bubble"
      role="tooltip"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, maxWidth: MAX_WIDTH }}
    >
      {tip.text}
    </div>,
    document.body,
  )
}
