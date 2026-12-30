/**
 * 导航点击原点的几何快照。
 *
 * 点击换页时若在事件处理里现读 getBoundingClientRect，浏览器为了应答这次读取会把刚被 hover/焦点
 * 弄脏的整页布局（包括保活的多个页面）同步重排一遍，长的时候一次点击就卡几十毫秒。
 * 这里在布局完成后（ResizeObserver 回调 / 字体就绪）顺便抄下舞台与各导航按钮的矩形，
 * 点击时直接用这份快照换算缩放原点，事件处理里不再有任何布局读取。
 */
import type { MorphRect } from './sweep'

interface Box { left: number; top: number; width: number; height: number }

let stageBox: Box | null = null
const navBoxes = new Map<string, Box>()
let scheduled = false

export function refreshOriginCache(): void {
  scheduled = false
  const stage = document.querySelector<HTMLElement>('.main.shot-stage')
  if (!stage) return
  const sr = stage.getBoundingClientRect()
  if (sr.width < 1 || sr.height < 1) return
  stageBox = { left: sr.left, top: sr.top, width: sr.width, height: sr.height }
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('.nav-item[data-nav]'))) {
    const key = el.dataset.nav
    if (!key) continue
    const r = el.getBoundingClientRect()
    navBoxes.set(key, { left: r.left, top: r.top, width: r.width, height: r.height })
  }
}

/** 合并同一帧里的多次刷新请求（侧栏展开/收起过渡时 ResizeObserver 会连续触发）。 */
export function scheduleOriginCacheRefresh(): void {
  if (scheduled) return
  scheduled = true
  window.requestAnimationFrame(() => {
    scheduled = false
    refreshOriginCache()
  })
}

export function cachedNavOrigin(next: string): MorphRect | null {
  const nav = navBoxes.get(next)
  const stage = stageBox
  if (!nav || !stage) return null
  return {
    left: nav.left,
    top: nav.top,
    width: nav.width,
    height: nav.height,
    offsetX: nav.left - stage.left,
    offsetY: nav.top - stage.top,
    stageWidth: stage.width,
    stageHeight: stage.height,
  }
}
