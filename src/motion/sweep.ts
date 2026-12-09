/**
 * 换页动画：主导航从按钮所在的行升起；设置行从被点那一行的宽度开始，整页向上展开。
 *
 * 主导航只按 y 平移，页面保持最终宽度和高度；设置行额外把宽度从行宽收到整页宽，
 * 纵向用 clip-path 从行高展开到整页高，不做纵向 scale，也不用正文淡入，
 * 所以标题和正文全程按最终字号显示。全程只动 transform / clip-path / opacity：
 * 页面圆角固定，由取景框裁剪，不逐帧重绘整页。
 *
 * 文件名保留为 sweep.ts，旧调用点不用满仓库改 import。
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
  /** 设置页这类舞台内元素：新页按点击行宽度收拢、整页向上展开，而不是只按 y 升起。 */
  fit?: boolean
  /** 点击元素的静态替身：页面底色从这一行展开的头几十毫秒里，先让这一行本身留在原地。 */
  ghost?: HTMLElement
}

export interface RectOptions {
  /** 以哪个舞台为坐标系；给了它就会把 offsetX / offsetY 一起算进去。 */
  relativeTo?: HTMLElement | null
  /** 是否按点击行宽度收拢展开（设置行用；侧栏导航只用 y）。 */
  fit?: boolean
  /** 是否抄一份点击元素的静态替身。 */
  ghost?: boolean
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
  }
  if (options.fit) out.fit = true
  if (options.ghost && el instanceof HTMLElement) out.ghost = ghostOf(el, out)
  return out
}

function ghostOf(el: HTMLElement, rect: MorphRect): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'morph-ghost'
  wrap.style.left = `${rect.left}px`
  wrap.style.top = `${rect.top}px`
  wrap.style.width = `${rect.width}px`
  wrap.style.height = `${rect.height}px`
  wrap.style.borderRadius = getComputedStyle(el).borderRadius
  const bg = getComputedStyle(el).backgroundColor
  const alpha = bg.startsWith('rgba(') ? Number(bg.slice(bg.lastIndexOf(',') + 1, -1)) : 1
  // 导航按钮本身是半透明底；替身必须补一层实底，否则第一帧会透出新页页头。
  wrap.style.background = el.closest('.rail')
    ? 'var(--rail-solid)'
    : (alpha >= 0.98 ? bg : 'var(--surface-solid)')
  const clone = el.cloneNode(true) as HTMLElement
  clone.removeAttribute('data-nav')
  clone.removeAttribute('data-guide')
  clone.removeAttribute('data-settings-group')
  clone.removeAttribute('id')
  clone.setAttribute('aria-hidden', 'true')
  clone.tabIndex = -1
  clone.style.width = '100%'
  clone.style.height = '100%'
  clone.style.margin = '0'
  clone.style.pointerEvents = 'none'
  wrap.appendChild(clone)
  return wrap
}

interface Trip {
  animations: Animation[]
  pages: HTMLElement[]
  stage: HTMLElement
  ghost?: HTMLElement
}

const live = new Set<Trip>()
const DURATION = 300
const DURATION_BACK = 240
// 展开时窗口下沿比页头更早落到底：先把整页露出来，最后一段只让页面向上收，
// 避免中途长时间停在一个裁掉半张预览卡的窗口上。
const CLIP_OPEN_DURATION = 220

function clearPage(page: HTMLElement): void {
  page.style.transform = ''
  page.style.transformOrigin = ''
  page.style.borderRadius = ''
  page.style.clipPath = ''
  page.style.boxShadow = ''
  page.style.background = ''
  page.style.zIndex = ''
  page.style.opacity = ''
  page.style.visibility = ''
  page.style.willChange = ''
  page.style.backfaceVisibility = ''
  const content = page.firstElementChild
  if (content instanceof HTMLElement) {
    content.style.opacity = ''
    content.style.willChange = ''
  }
}

function clearTrip(trip: Trip): void {
  for (const page of trip.pages) clearPage(page)
  trip.ghost?.remove()
  trip.stage.classList.remove('morphing')
}

/**
 * 让 `fresh`（新页）从 origin 所在的那一行升到取景框；`dir === -1` 时反过来，
 * 把 `others` 的最后一层沿原路滑出。动效关掉或只有一层时直接落终态并返回 false。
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
  const body = forward ? fresh : others[others.length - 1]
  const page = body?.parentElement as HTMLElement | null
  if (!body || !page) {
    onDone?.()
    return false
  }

  const stageRect = stage.getBoundingClientRect()
  const width = stageRect.width || 1
  const height = stageRect.height || 1

  // 返回时新页在下面，旧页在上层滑走；前进时新页在上层盖上来。
  const targetPage = freshPage
  if (forward) {
    page.style.zIndex = '2'
    for (const other of others) {
      const otherPage = other.parentElement as HTMLElement | null
      if (otherPage) otherPage.style.zIndex = '1'
    }
  } else {
    targetPage.style.zIndex = '1'
    page.style.zIndex = '2'
  }

  page.style.transformOrigin = '0 0'
  // 页面底色跟自己的表面走：模型库是画布灰，对话/设置是纯白，滑动时不会闪成另一种底色。
  const surfaceRoot = body.firstElementChild instanceof HTMLElement ? body.firstElementChild : body
  const surface = getComputedStyle(surfaceRoot).getPropertyValue('--morph-surface').trim()
  page.style.background = surface || 'var(--surface-solid)'
  // 只提升 transform / clip-path：border-radius / box-shadow 一旦进关键帧，浏览器会退回主线程逐帧重绘整页。
  page.style.willChange = origin?.fit ? 'transform, clip-path' : 'transform'
  page.style.backfaceVisibility = 'hidden'
  stage.classList.add('morphing')

  // 点击时就把相对舞台的坐标算好，不在这里用「当前舞台位置」重新减一遍。
  // 嵌套的 settings-stage 一旦已经滚动或正被外层动画带着走，临时再算就会把起点推歪。
  const originX = origin ? (origin.offsetX ?? origin.left - stageRect.left) : 0
  const originY = origin ? (origin.offsetY ?? origin.top - stageRect.top) : height / 2
  const top0 = origin ? Math.max(0, originY) : height / 2
  // 设置页的二级菜单只做宽度收拢 + 整页上滑，纵向靠 clip-path 从行高展开到整页高。
  // 纵向 scale 会把标题和正文压成一条；clip 只裁出窗口，文字始终按最终字号，
  // 窗口又会从行矩形同时向上、向下长开，旧页不会在起手时被整块盖掉。
  const left0 = origin?.fit ? originX : 0
  const scaleX = origin?.fit ? Math.min(1, Math.max(.01, origin.width / width)) : 1
  const scaleY = 1
  const clipHeight0 = origin?.fit ? Math.min(height, Math.max(1, origin.height)) : height
  const clipRadius = getComputedStyle(page).borderRadius || '0px'
  const clipStart = `inset(0px 0px ${height - clipHeight0}px 0px round ${clipRadius})`
  const clipEnd = `inset(0px 0px 0px 0px round ${clipRadius})`
  // 先写死第一帧的裁剪；即使动画要到下一帧才真正开始，也不会先露出整页。
  if (origin?.fit) page.style.clipPath = forward ? clipStart : clipEnd

  const startTransform = `translate3d(${left0}px, ${top0}px, 0) scale(${scaleX}, ${scaleY})`
  const settledTransform = 'translate3d(0px, 0px, 0) scale(1, 1)'
  // 设置内页返回时缩回当初的行矩形；主导航仍保持原来的整页滑出，避免侧栏入口在画外时突然消失。
  const exitTransform = origin?.fit
    ? `translate3d(${left0}px, ${top0}px, 0) scale(${scaleX}, ${scaleY})`
    : `translate3d(0px, ${height}px, 0) scale(1, 1)`
  const pageFrames: Keyframe[] = forward
    ? [{ transform: startTransform }, { transform: settledTransform }]
    : [{ transform: settledTransform }, { transform: exitTransform }]

  const options = {
    duration: forward ? DURATION : DURATION_BACK,
    // 设置行从 64px 高展开时，原来的 expo-out 在前 1/3 就跑完九成，
    // 页面会先猛一下铺满、再花两百毫秒只挪最后几个像素，看起来反而顿。
    // 设置页单独用起步更缓、后段仍持续收拢的曲线；主导航保持原来的升起感。
    easing: forward
      ? (origin?.fit ? 'cubic-bezier(.25, .46, .45, .94)' : 'cubic-bezier(.16, 1, .3, 1)')
      : 'cubic-bezier(.5, 0, .75, .2)',
    fill: 'both' as const,
  }
  const animations = [page.animate(pageFrames, options)]

  // 设置行的纵向展开交给 clip：从行高一直裁到整页高。页面本身不做 scaleY，
  // 文字全程保持最终字号；窗口上沿跟着页面上移，下沿向下长开，起手不会整块盖住旧页。
  if (origin?.fit) {
    animations.push(page.animate(
      forward
        ? [{ clipPath: clipStart }, { clipPath: clipEnd }]
        : [{ clipPath: clipEnd }, { clipPath: clipStart }],
      {
        duration: forward ? CLIP_OPEN_DURATION : options.duration,
        easing: options.easing,
        fill: 'both',
      },
    ))
  }

  // 整页上滑时正文始终按最终字号显示：不再做“先淡入、再淡出”的正文动画。
  // 旧实现把正文 opacity 停在 0，再用一个末尾没有 offset 1 的关键帧补齐，
  // 会让正文在落地前又淡回空白，形成明显闪动。
  const content = page.firstElementChild
  if (content instanceof HTMLElement) {
    content.style.opacity = '1'
    content.style.willChange = ''
  }

  // 返回时页面缩回行矩形，整页在最后 20% 淡出，让下面的首页接管，
  // 避免缩到行高后整块白底突然消失、首页内容一下子跳出来。
  if (!forward && origin?.fit) {
    animations.push(page.animate(
      [{ opacity: 1, offset: 0 }, { opacity: 1, offset: .8 }, { opacity: 0, offset: 1 }],
      { duration: DURATION_BACK, easing: 'ease-in', fill: 'both' },
    ))
  }

  if (!forward) {
    targetPage.style.opacity = ''
    targetPage.style.visibility = ''
  }

  // 被点的那一行跟着新页页头一起上移，再很快淡出：
  // 它不再固定在原坐标，否则页面一动就会和新页标题上下错开，看起来像两层字。
  let ghost: HTMLElement | undefined
  if (forward && origin?.fit && origin.ghost) {
    ghost = origin.ghost
    ghost.remove()
    document.body.appendChild(ghost)
    ghost.style.transformOrigin = '0 0'
    ghost.style.opacity = '1'
    animations.push(ghost.animate(
      [{ transform: 'translate3d(0px, 0px, 0)' }, { transform: `translate3d(0px, ${-top0}px, 0)` }],
      { duration: options.duration, easing: options.easing, fill: 'both' },
    ))
    animations.push(ghost.animate(
      [{ opacity: 1, offset: 0 }, { opacity: 1, offset: .15 }, { opacity: 0, offset: 1 }],
      { duration: 80, easing: 'ease-out', fill: 'both' },
    ))
  } else if (!forward) {
    origin?.ghost?.remove()
  }

  const pages = forward
    ? [page, ...others.map(other => other.parentElement as HTMLElement | null).filter((el): el is HTMLElement => !!el)]
    : [page, targetPage]
  const trip: Trip = { animations, pages, stage, ghost }
  live.add(trip)

  let closed = false
  const finish = (notify: boolean) => {
    if (closed) return
    closed = true
    for (const animation of animations) animation.cancel()
    clearTrip(trip)
    // 返回时旧页已经缩到行矩形并淡出，clearPage 会把 transform / opacity 清回初始值。
    // React 卸载旧层前还会多画一帧，如果不遮住，这一帧会突然变回整页并盖住首页。
    if (!forward) {
      page.style.opacity = '0'
      page.style.visibility = 'hidden'
    }
    live.delete(trip)
    if (notify) onDone?.()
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
}

subscribeMotion(() => {
  if (!isMotionEnabled()) settleMorph()
})
