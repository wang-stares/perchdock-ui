/*
 * 柔光玻璃层：一块离屏 WebGL2 画布 + 每块面板一个 2D 画布。
 *
 * 为什么不直接给每块面板一块 WebGL 画布：纹理不能跨上下文共享，一屏几十块面板就是几十份
 * 金字塔显存；也不把玻璃全画在一块贴底画布上——浮层盖在正文之上时，贴底画布的层序会把
 * 浮层的玻璃压到正文下面。离屏 GL 画布按面板矩形逐块绘制，再用 drawImage 拷进面板自己的
 * 2D 画布（GPU→GPU 拷贝），层序由 DOM 决定，玻璃永远只在本面板的内容之下。
 *
 * 只在「有东西变了」时才重绘：ResizeObserver / scroll / MutationObserver 置脏位，
 * rAF 里比对每块面板的矩形签名，没变就整帧跳过，静止态零绘制。
 */

import { isMotionEnabled, subscribeMotion } from '../motion/toggle'
import { FieldCache, isCapsule } from './field'
import { GLASS_FRAGMENT, GLASS_VERTEX } from './shader'
import {
  chromeVariant,
  floatVariant,
  edgeWidthFor,
  lensVariant,
  liquidBandLimitRatio,
  parseColor,
  resolveStyle,
  smooth5Vertical,
  type GlassStyle,
  type MaterialKind,
} from './style'
import { flatBackdrop, levelPair, wallpaperTexMap, type Backdrop } from './wallpaper'

/** 吃玻璃的面板：与 glass.css 里的组件清单一一对应。 */
export const GLASS_SELECTOR = [
  '.model-card', '.weight-picker', '.settings-card', '.side-card', '.inspector-card',
  '.workspace-panel', '.chat-panel', '.sessions-panel', '.inspector-rail', '.settings-page-nav',
  '.download-row', '.empty-state', '.library-summary', '.composer',
  '.search', '.settings-search-wrap', '.ps-select-trigger', '.segmented', '.weight-option', '.theme-preset', '.toolbar-right',
  '.btn:not(.primary):not(.ghost):not(.danger)',
  '.settings-tabs', '.settings-tab-pill', '.settings-page-pill',
  '.capsule', '.capsule-pill',
  '.popover', '.toast', '.confirm-dialog', '.update-banner', '.inspector-drawer', '.cmd-menu', '.session-menu', '.ps-select-menu',
  '.tip', '.tip-bubble',
].join(',')

const APPEARANCE_ATTRS = ['data-skin', 'data-material', 'data-theme', 'data-contrast', 'data-material-depth', 'data-radius']
/** 浮起的小控件：走 chromeVariant（更厚的膜面与更亮的边光），内容大卡片仍用材质档本色。 */
const CHROME_SELECTOR = [
  '.search', '.settings-search-wrap', '.ps-select-trigger', '.segmented', '.weight-option', '.theme-preset', '.toolbar-right',
  '.btn:not(.primary):not(.ghost):not(.danger)', '.capsule', '.tip', '.tip-bubble',
  '.settings-tabs', '.settings-page-nav',
].join(',')
/** 浮层走近实心 floatVariant：浮在正文上方时防止底层文字透出，与 CSS 的 --glass-sheet-float 同口径。 */
const FLOAT_SELECTOR = [
  '.popover', '.toast', '.confirm-dialog', '.update-banner', '.inspector-drawer', '.cmd-menu', '.session-menu', '.ps-select-menu',
  '.tip', '.tip-bubble',
].join(',')
/** 选中气泡走透镜变体：膜薄一点、边光与折射亮带更集中。 */
const LENS_SELECTOR = '.capsule-pill, .settings-tab-pill, .settings-page-pill'

interface Panel {
  el: HTMLElement
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  sig: string
  /** 面板在 GL 画布上的矩形（物理像素，y 向下）。 */
  rect: [number, number, number, number]
  /** 圆角半径（物理像素）。只在外观变化时重读，避免每帧 getComputedStyle。 */
  radius: number
  epoch: number
  /** 尺寸变过、圆角可能跟着换了档（如胶囊展开 999px → 20px），下一帧要重读。 */
  radiusDirty: boolean
  /** 本次绘制的按压强度 0–1。 */
  hit: number
  /** 导航选中气泡：用折射与色散更强的透镜参数。 */
  lens: boolean
  /** 浮起的小控件：用加厚膜面的 chrome 变体。 */
  chrome: boolean
  /** 浮在正文上方的弹层：用近实心 float 变体，防止底层文字透上来。 */
  float: boolean
  /** 指针表面高光：面板内归一化坐标 x/y 与强度 0–1。 */
  pointer: [number, number, number]
}

const MATERIALS: MaterialKind[] = ['blur', 'acrylic', 'mica', 'mica-alt', 'solid']
/** 指针高光只跟到中小块玻璃：大容器整块重绘太贵，保持静止光学。 */
const POINTER_MAX_AREA = 420000

export class GlassLayer {
  private readonly glCanvas: HTMLCanvasElement
  private gl: WebGL2RenderingContext | null = null
  private program: WebGLProgram | null = null
  private vao: WebGLVertexArrayObject | null = null
  private readonly locs = new Map<string, WebGLUniformLocation | null>()
  private textures: WebGLTexture[] = []
  private backdrop: Backdrop | null = null
  private flatKey = ''
  private readonly panels = new Map<HTMLElement, Panel>()
  private readonly cache = new FieldCache()
  private readonly resizeObserver: ResizeObserver
  private readonly mutationObserver: MutationObserver
  private readonly attributeObserver: MutationObserver
  private raf = 0
  private rescan = true
  private epoch = 0
  private style: GlassStyle = resolveStyle({ material: 'acrylic', dark: false, highContrast: false, depth: 50, surface: [1, 1, 1] })
  private lensStyle: GlassStyle = this.style
  private chromeStyle: GlassStyle = this.style
  private floatStyle: GlassStyle = this.style
  private texMap: [number, number, number, number] = [1, 1, 0, 0]
  private lastScreen = ''
  private pollTimer = 0
  /** 胶囊宽度 / 选中气泡位移的过渡还在播：到点前逐帧重绘，过渡结束后停下。 */
  private animUntil = 0
  /** 页面入场动画结束前，补一帧让被 opacity 暂时挡住的玻璃面板重新入画。 */
  private wakeTimer = 0
  private active = false
  private disposed = false
  /** 按下反馈：面板 → 起始时间；190ms 内只重绘被按下的片。 */
  private readonly hits = new Map<HTMLElement, number>()
  /** 指针在窗口里的位置（CSS 像素）：经过中小块玻璃时驱动膜面柔光，离开自动熄灭。 */
  private pointerX = 0
  private pointerY = 0
  private pointerOn = false
  private lastDrawAt = 0
  private sampleFrames = 0
  private slowFrames = 0
  private degraded = false
  private readonly unsubscribeMotion: () => void

  constructor() {
    this.unsubscribeMotion = subscribeMotion(() => {
      if (isMotionEnabled()) return
      this.hits.clear()
      this.pointerOn = false
      this.epoch++
      this.requestFrame()
    })
    this.glCanvas = document.createElement('canvas')
    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const panel = this.panels.get(entry.target as HTMLElement)
        if (panel) panel.radiusDirty = true
      }
      this.requestFrame()
    })
    // 面板集合：只看 body 的节点增删，不看属性——属性变化几乎都是正文在改 data-*，
    // 跟着重扫一遍 DOM 太贵。
    this.mutationObserver = new MutationObserver(() => { this.rescan = true; this.requestFrame() })
    // 外观：只盯根元素上那几个令牌。
    this.attributeObserver = new MutationObserver(() => this.syncAppearance())
  }

  /** 启动：建上下文、编译、拉壁纸。任一步失败都保持 CSS 玻璃（`data-glass="css"`）。 */
  async start(): Promise<void> {
    document.documentElement.dataset.glass = 'css'
    const gl = this.glCanvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    })
    if (!gl) return
    this.gl = gl
    if (!this.buildProgram(gl)) { this.gl = null; return }

    this.glCanvas.addEventListener('webglcontextlost', () => this.disable())

    if (this.disposed || !this.gl) return
    if (document.documentElement.dataset.skin !== 'glass') return
    // 非纯色材质的背景由 DWM 亚克力实时提供（窗口背后真正的应用画面），着色器不采样壁纸；
    // 这里先垫一张 1×1 纯白占位纹理，只有纯色材质才会把它换成画布实色。
    this.backdrop = flatBackdrop(255, 255, 255)
    this.uploadBackdrop(this.backdrop)

    this.syncAppearance()
    this.observerStart()
    this.active = true
    this.epoch++
    document.documentElement.dataset.glass = 'shader'
    this.requestFrame()
  }

  dispose(): void {
    this.disposed = true
    this.unsubscribeMotion()
    this.observerStop()
    this.disable()
    this.gl = null
    this.program = null
  }

  private disable(): void {
    this.active = false
    this.hits.clear()
    for (const panel of this.panels.values()) panel.canvas.remove()
    this.panels.clear()
    this.observerStop()
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
    document.documentElement.dataset.glass = 'css'
  }

  // ── 上下文 ────────────────────────────────────────────────────────────

  private buildProgram(gl: WebGL2RenderingContext): boolean {
    const vertex = compile(gl, gl.VERTEX_SHADER, GLASS_VERTEX)
    const fragment = compile(gl, gl.FRAGMENT_SHADER, GLASS_FRAGMENT)
    if (!vertex || !fragment) return false
    const program = gl.createProgram()
    if (!program) return false
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('[glass] link failed', gl.getProgramInfoLog(program))
      return false
    }
    this.program = program

    const vao = gl.createVertexArray()
    gl.bindVertexArray(vao)
    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(program, 'aPos')
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)
    this.vao = vao
    return true
  }

  private uploadBackdrop(backdrop: Backdrop): void {
    const gl = this.gl
    if (!gl) return
    for (const tex of this.textures) gl.deleteTexture(tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    this.textures = backdrop.levels.map((level) => {
      const tex = gl.createTexture() as WebGLTexture
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, level.width, level.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, level.pixels)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      return tex
    })
  }

  // ── 外观 ──────────────────────────────────────────────────────────────

  private syncAppearance(): void {
    const root = document.documentElement
    if (root.dataset.skin !== 'glass' || this.degraded) { this.disable(); return }
    const material = (MATERIALS.find((m) => m === root.dataset.material) ?? 'acrylic') as MaterialKind
    const dark = root.dataset.theme === 'dark'
    const highContrast = root.dataset.contrast === 'high'
    const depth = Number.parseFloat(root.dataset.materialDepth ?? '50')
    const surface = parseColor(getComputedStyle(root).getPropertyValue('--surface-solid')) ?? [1, 1, 1]
    this.style = resolveStyle({ material, dark, highContrast, depth: Number.isFinite(depth) ? depth : 50, surface })
    this.lensStyle = highContrast ? this.style : lensVariant(this.style)
    this.chromeStyle = highContrast ? this.style : chromeVariant(this.style)
    this.floatStyle = highContrast ? this.style : floatVariant(this.style)

    // 纯色材质没有壁纸可透：采样源换成画布纯色，折射与边光照常工作。
    if (material === 'solid') {
      const canvas = parseColor(getComputedStyle(root).getPropertyValue('--canvas-solid')) ?? [1, 1, 1]
      const key = `${canvas[0]}|${canvas[1]}|${canvas[2]}`
      if (key !== this.flatKey) {
        this.flatKey = key
        this.backdrop = flatBackdrop(Math.round(canvas[0] * 255), Math.round(canvas[1] * 255), Math.round(canvas[2] * 255))
        this.uploadBackdrop(this.backdrop)
      }
    } else if (this.flatKey !== 'overlay') {
      // 从纯色切回透明材质：换成占位纹理（采样分支已关，只为 uniform 有效）。
      this.flatKey = 'overlay'
      this.backdrop = flatBackdrop(255, 255, 255)
      this.uploadBackdrop(this.backdrop)
    }

    const dpr = window.devicePixelRatio || 1
    const base = this.backdrop?.levels[0]
    this.texMap = base
      ? wallpaperTexMap(base.width, base.height, window.screen.width * dpr, window.screen.height * dpr)
      : [1, 1, 0, 0]

    this.epoch++
    this.requestFrame()
  }

  // ── 观察 ──────────────────────────────────────────────────────────────

  private observerStart(): void {
    this.mutationObserver.observe(document.body, { subtree: true, childList: true })
    this.attributeObserver.observe(document.documentElement, { attributes: true, attributeFilter: APPEARANCE_ATTRS })
    window.addEventListener('resize', this.onScroll, { passive: true })
    window.addEventListener('scroll', this.onScroll, { capture: true, passive: true })
    document.addEventListener('pointerdown', this.onPointerDown, true)
    document.addEventListener('pointermove', this.onPointerMove, { capture: true, passive: true })
    document.addEventListener('pointerout', this.onPointerOut, true)
    window.addEventListener('blur', this.onWindowBlur)
    document.addEventListener('transitionrun', this.onTransitionRun, true)
    document.addEventListener('transitionend', this.onTransitionEnd, true)
    document.addEventListener('transitioncancel', this.onTransitionEnd, true)
    document.addEventListener('animationstart', this.onAnimationStart, true)
    document.addEventListener('animationend', this.onAnimationEnd, true)
    document.addEventListener('animationcancel', this.onAnimationEnd, true)
    // 拖窗口不触发 resize / scroll，但采样原点跟着窗口位置走：低频轮询补上这一段。
    this.pollTimer = window.setInterval(this.onPoll, 300)
  }

  private observerStop(): void {
    this.mutationObserver.disconnect()
    this.attributeObserver.disconnect()
    window.removeEventListener('resize', this.onScroll)
    window.removeEventListener('scroll', this.onScroll, { capture: true })
    document.removeEventListener('pointerdown', this.onPointerDown, true)
    document.removeEventListener('pointermove', this.onPointerMove, { capture: true })
    document.removeEventListener('pointerout', this.onPointerOut, true)
    window.removeEventListener('blur', this.onWindowBlur)
    document.removeEventListener('transitionrun', this.onTransitionRun, true)
    document.removeEventListener('transitionend', this.onTransitionEnd, true)
    document.removeEventListener('transitioncancel', this.onTransitionEnd, true)
    document.removeEventListener('animationstart', this.onAnimationStart, true)
    document.removeEventListener('animationend', this.onAnimationEnd, true)
    document.removeEventListener('animationcancel', this.onAnimationEnd, true)
    window.clearInterval(this.pollTimer)
    window.clearTimeout(this.wakeTimer)
    this.wakeTimer = 0
  }

  private readonly onScroll = (): void => this.requestFrame()

  // 页面入场时玻璃面板还在 opacity:0 阶段，会被可见性检查跳过；入场动画结束后必须再画一帧，
  // 否则画布停在 300×150 的默认尺寸，既没有玻璃底又把内层滚动容器撑出横向滚动条。
  private readonly onAnimationStart = (event: AnimationEvent): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (!target.matches('.page-enter, .settings-enter, .shot-page')) return
    this.requestFrame()
    window.clearTimeout(this.wakeTimer)
    this.wakeTimer = window.setTimeout(() => { this.wakeTimer = 0; this.requestFrame() }, 360)
  }

  private readonly onAnimationEnd = (): void => {
    this.requestFrame()
  }

  // 胶囊展开 / 收起会逐帧改宽度，选中气泡在导航项之间滑动会逐帧改位置：
  // 这两种过渡期间必须持续重绘，否则玻璃取样原点停在起点的位置。
  private readonly onTransitionRun = (event: TransitionEvent): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (!target.matches('.capsule, .capsule-pill, .settings-tabs, .settings-page-nav, .settings-tab-pill, .settings-page-pill')) return
    this.animUntil = performance.now() + 700
    this.requestFrame()
  }

  private readonly onTransitionEnd = (event: TransitionEvent): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.matches('.capsule, .capsule-pill, .settings-tabs, .settings-page-nav, .settings-tab-pill, .settings-page-pill')) {
      this.animUntil = Math.max(this.animUntil, performance.now() + 60)
    } else if (target.matches('.tip, .tip-bubble, .popover, .inspector-drawer, .session-menu, .cmd-menu, .ps-select-menu')) {
      // 提示气泡 / 浮层靠 opacity 过渡显隐，过渡结束后补画一帧，避免玻璃画布停留在隐藏态。
      this.requestFrame()
    }
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!isMotionEnabled()) return
    const target = event.target
    if (!(target instanceof Element)) return
    const el = target.closest<HTMLElement>(GLASS_SELECTOR)
    if (!el || !this.panels.has(el)) return
    this.hits.set(el, performance.now())
    this.requestFrame()
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!isMotionEnabled() || event.pointerType === 'touch') return
    const x = event.clientX
    const y = event.clientY
    if (this.pointerOn && Math.abs(x - this.pointerX) < 0.5 && Math.abs(y - this.pointerY) < 0.5) return
    this.pointerX = x
    this.pointerY = y
    this.pointerOn = true
    this.requestFrame()
  }

  private readonly onPointerOut = (event: PointerEvent): void => {
    if (event.relatedTarget) return
    this.clearPointer()
  }

  private readonly onWindowBlur = (): void => this.clearPointer()

  private clearPointer(): void {
    if (!this.pointerOn) return
    this.pointerOn = false
    this.requestFrame()
  }

  private readonly onPoll = (): void => {
    const key = `${window.screenX}|${window.screenY}|${window.devicePixelRatio}`
    if (key === this.lastScreen) return
    this.lastScreen = key
    this.requestFrame()
  }

  private requestFrame(): void {
    if (this.raf || this.disposed) return
    this.raf = requestAnimationFrame(this.tick)
  }

  // ── 绘制 ──────────────────────────────────────────────────────────────

  private readonly tick = (now: number): void => {
    this.raf = 0
    if (!this.active || !this.gl || !this.program || !this.backdrop) return
    const motion = isMotionEnabled()
    if (!motion) {
      this.hits.clear()
      this.pointerOn = false
    }

    if (this.rescan) { this.rescan = false; this.collect() }

    const dpr = window.devicePixelRatio || 1
    const cw = Math.max(1, Math.round(window.innerWidth * dpr))
    const ch = Math.max(1, Math.round(window.innerHeight * dpr))
    const sx = window.screenX * dpr
    const sy = window.screenY * dpr

    // 先清理已隐藏/已卸载面板的过期按压，避免 hits 非空导致持续请求空帧。
    for (const [el, start] of this.hits) {
      if (now - start >= 190 || !this.panels.has(el)) this.hits.delete(el)
    }

    const dirty: Panel[] = []
    for (const panel of this.panels.values()) {
      const box = panel.el.getBoundingClientRect()
      const w = Math.round(box.width * dpr)
      const h = Math.round(box.height * dpr)
      if (w <= 0 || h <= 0) { if (panel.sig !== '') { panel.sig = ''; panel.canvas.style.display = 'none' } continue }
      // 透明 / 隐藏的面板（如未激活那组导航的选中片）不画：共享 GL 画布上留下的像素
      // 会被同一帧里其它面板拷贝矩形时带走，叠出一块幽灵玻璃。
      if (!panel.el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
        if (panel.sig !== 'off') { panel.sig = 'off'; panel.canvas.style.display = 'none' }
        continue
      }
      const left = Math.round(box.left * dpr)
      const top = Math.round(box.top * dpr)
      if (left >= cw || top >= ch || left + w <= 0 || top + h <= 0) {
        if (panel.sig !== '') { panel.sig = ''; panel.canvas.style.display = 'none' }
        continue
      }
      if (panel.epoch !== this.epoch || panel.radiusDirty) { panel.epoch = this.epoch; panel.radiusDirty = false; panel.radius = readRadius(panel.el, dpr) }
      const hitStart = this.hits.get(panel.el)
      let hit = 0
      if (hitStart !== undefined) {
        const progress = (now - hitStart) / 190
        if (progress >= 1) this.hits.delete(panel.el)
        else hit = Math.sin(Math.PI * Math.min(Math.max(progress, 0), 1))
      }
      // 指针表面高光：只在中小块玻璃内且离边 2–14px 渐入，避免进入 / 离开边缘时突然跳亮。
      let ptrX = 0
      let ptrY = 0
      let ptrZ = 0
      if (motion && this.pointerOn && this.style.nativeBackdrop && this.style.specStrength > 0 && box.width * box.height <= POINTER_MAX_AREA) {
        const edge = Math.min(this.pointerX - box.left, box.right - this.pointerX, this.pointerY - box.top, box.bottom - this.pointerY)
        if (edge > 2) {
          ptrX = Math.min(Math.max((this.pointerX - box.left) / box.width, 0), 1)
          ptrY = Math.min(Math.max((this.pointerY - box.top) / box.height, 0), 1)
          ptrZ = Math.min((edge - 2) / 12, 1)
        }
      }
      const ptrSig = ptrZ > 0 ? `${ptrX.toFixed(3)}|${ptrY.toFixed(3)}|${ptrZ.toFixed(3)}` : 'p0'
      const sig = `${left}|${top}|${w}|${h}|${panel.radius}|${sx}|${sy}|${this.epoch}|${hit.toFixed(3)}|${ptrSig}`
      if (sig === panel.sig) continue
      panel.sig = sig
      panel.hit = hit
      panel.pointer = [ptrX, ptrY, ptrZ]
      panel.rect = [left, top, w, h]
      panel.canvas.style.display = 'block'
      if (panel.canvas.width !== w || panel.canvas.height !== h) {
        panel.canvas.width = w
        panel.canvas.height = h
        panel.canvas.style.width = `${w / dpr}px`
        panel.canvas.style.height = `${h / dpr}px`
      }
      dirty.push(panel)
    }
    if (dirty.length === 0) {
      if (now < this.animUntil) this.requestFrame()
      return
    }

    const drawStarted = performance.now()
    this.draw(dirty, cw, ch, sx, sy)
    this.trackFrame(now, performance.now() - drawStarted)
    // 按压是短时连续动画，胶囊 / 气泡的过渡是另一段；其余场景只在签名变化时绘制。
    if (this.hits.size > 0 || now < this.animUntil) this.requestFrame()
  }

  /** 每 24 个绘制帧中 12 帧超过 25ms 才降级，避免单次调度抖动误关 shader。 */
  private trackFrame(frameAt: number, drawMs: number): void {
    const interval = this.lastDrawAt ? frameAt - this.lastDrawAt : 16.7
    this.lastDrawAt = frameAt
    if (interval > 100) {
      this.sampleFrames = 0
      this.slowFrames = 0
      return
    }
    this.sampleFrames++
    if (interval > 25 || drawMs > 25) this.slowFrames++
    if (this.sampleFrames < 24) return
    if (this.slowFrames >= 12) {
      this.degraded = true
      this.disable()
      return
    }
    this.sampleFrames = 0
    this.slowFrames = 0
  }

  private collect(): void {
    const found = new Set<HTMLElement>()
    for (const el of document.querySelectorAll<HTMLElement>(GLASS_SELECTOR)) {
      if (!el.isConnected) continue
      found.add(el)
      if (this.panels.has(el)) continue
      const canvas = document.createElement('canvas')
      canvas.className = 'glass-canvas'
      canvas.setAttribute('aria-hidden', 'true')
      // 先藏起来：默认 300×150 的画布在绝对定位下会撑出内层容器的横向滚动条，
      // 真正画完第一帧后再由 tick 设成 display:block。
      canvas.style.display = 'none'
      const ctx = canvas.getContext('2d')
      if (!ctx) continue
      ctx.imageSmoothingEnabled = false
      if (getComputedStyle(el).position === 'static') el.style.position = 'relative'
      el.insertBefore(canvas, el.firstChild)
      this.panels.set(el, { el, canvas, ctx, sig: '', rect: [0, 0, 0, 0], radius: 0, epoch: -1, radiusDirty: true, hit: 0, lens: el.matches(LENS_SELECTOR), chrome: el.matches(CHROME_SELECTOR), float: el.matches(FLOAT_SELECTOR), pointer: [0, 0, 0] })
      this.resizeObserver.observe(el)
    }
    for (const [el, panel] of this.panels) {
      if (found.has(el)) continue
      this.resizeObserver.unobserve(el)
      panel.canvas.remove()
      this.panels.delete(el)
    }
  }

  private draw(panels: Panel[], cw: number, ch: number, sx: number, sy: number): void {
    const gl = this.gl
    const program = this.program
    const backdrop = this.backdrop
    if (!gl || !program || !backdrop) return

    if (this.glCanvas.width !== cw || this.glCanvas.height !== ch) {
      this.glCanvas.width = cw
      this.glCanvas.height = ch
    }
    gl.viewport(0, 0, cw, ch)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.useProgram(program)
    gl.bindVertexArray(this.vao)

    const style = this.style
    const levels = levelPair(backdrop, style.smallBlurRadius * this.texMap[0])
    const levelA = backdrop.levels[levels.a]
    const levelB = backdrop.levels[levels.b]
    const coarse = backdrop.levels[backdrop.levels.length - 1]
    const baseWidth = backdrop.levels[0].width

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.textures[levels.a])
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.textures[levels.b])
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, this.textures[backdrop.levels.length - 1])
    gl.uniform1i(this.u('uWallpaperA'), 0)
    gl.uniform1i(this.u('uWallpaperB'), 1)
    gl.uniform1i(this.u('uWallpaperCoarse'), 2)

    gl.uniform2f(this.u('uCanvas'), cw, ch)
    gl.uniform4f(this.u('uTexMap'), this.texMap[0], this.texMap[1], this.texMap[2], this.texMap[3])
    gl.uniform2f(this.u('uTexSizeA'), levelA.width, levelA.height)
    gl.uniform2f(this.u('uTexSizeB'), levelB.width, levelB.height)
    gl.uniform2f(this.u('uTexSizeCoarse'), coarse.width, coarse.height)
    gl.uniform1f(this.u('uLevelScaleA'), levelA.width / baseWidth)
    gl.uniform1f(this.u('uLevelScaleB'), levelB.width / baseWidth)
    gl.uniform1f(this.u('uLevelScaleCoarse'), coarse.width / baseWidth)
    gl.uniform1f(this.u('uBlendT'), levels.t)
    gl.uniform1f(this.u('uBackdropGain'), style.backdropGain)
    gl.uniform1f(this.u('uDebug'), 0)
    gl.uniform1f(this.u('uLiquid'), 1)
    // 镜面亮边的线宽：约 1.6 CSS 像素换算成物理像素（不随面板大小缩放）。
    gl.uniform1f(this.u('uRimPx'), 1.6 * (window.devicePixelRatio || 1))

    gl.enable(gl.SCISSOR_TEST)
    for (const panel of panels) {
      const [left, top, w, h] = panel.rect
      const x0 = Math.max(left, 0)
      const y0 = Math.max(top, 0)
      const x1 = Math.min(left + w, cw)
      const y1 = Math.min(top + h, ch)
      if (x1 <= x0 || y1 <= y0) continue

      // 选中气泡用透镜变体（更强折射 / 色散 / 边光），浮层用近实心 float 变体，小控件用加厚 chrome 变体，其余面板用材质档参数。
      const look = panel.lens ? this.lensStyle : panel.float ? this.floatStyle : panel.chrome ? this.chromeStyle : style
      this.applyStyle(gl, look)
      gl.uniform1f(this.u('uLens'), panel.lens ? 1 : 0)

      const edgePx = edgeWidthFor(w, h)
      const corner = this.cache.corner(panel.radius, w, h)
      const cap = this.cache.capsule(w, h)

      gl.uniform4f(this.u('uRect'), left, top, w, h)
      gl.uniform1f(this.u('uHit'), panel.hit)
      gl.uniform3f(this.u('uPointer'), panel.pointer[0], panel.pointer[1], panel.pointer[2])
      gl.uniform2f(this.u('uSize'), w, h)
      gl.uniform2f(this.u('uOrigin'), sx + left, sy + top)
      gl.uniform1f(this.u('uEdgePx'), edgePx)
      gl.uniform1f(this.u('uLiquidAmountPx'), edgePx * look.liquidAmount)
      gl.uniform1f(this.u('uLiquidDepth'), look.liquidDepth)
      gl.uniform1f(this.u('uLiquidDispersion'), look.liquidDispersion)
      gl.uniform1f(this.u('uNmlZAAThreshold'), smooth5Vertical(3 / Math.max(edgePx, 1)))
      gl.uniform1f(this.u('uCapsule'), isCapsule(panel.radius, w, h) ? 1 : 0)
      gl.uniform2f(this.u('uExt'), corner.extentH, corner.extentV)
      gl.uniform4f(this.u('uBezA'), corner.a1.x, corner.a1.y, corner.a2.x, corner.a2.y)
      gl.uniform4f(this.u('uBezB'), corner.b1.x, corner.b1.y, corner.b2.x, corner.b2.y)
      gl.uniform4f(this.u('uEnds'), corner.aEnd.x, corner.aEnd.y, corner.bStart.x, corner.bStart.y)
      gl.uniform4f(this.u('uArc'), corner.arcCenter.x, corner.arcCenter.y, corner.arcRadius, 0)
      gl.uniform1f(this.u('uCapEdge'), cap.edgeX)
      gl.uniform1f(this.u('uCapR'), cap.radius)
      gl.uniform1f(this.u('uCapAxis'), cap.vertical ? 1 : 0)
      gl.uniform4f(this.u('uCapBez'), cap.c1.x, cap.c1.y, cap.c2.x, cap.c2.y)
      gl.uniform2f(this.u('uCapA'), cap.arcStart.x, cap.arcStart.y)

      // 逐块画、逐块拷：共享 GL 画布上如果同时留着彼此重叠的面板（例如胶囊里套着选中气泡），
      // 先画的面板拷回 2D 画布时会把后画的气泡一起焙进去，气泡滑走后原地就留下一圈鬼影。
      // 每块面板只在自己的 scissor 区域清屏、绘制、拷贝，避免被其他面板污染。
      gl.scissor(x0, ch - y1, x1 - x0, y1 - y0)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      panel.ctx.clearRect(0, 0, w, h)
      panel.ctx.drawImage(this.glCanvas, x0, y0, x1 - x0, y1 - y0, x0 - left, y0 - top, x1 - x0, y1 - y0)
    }
    gl.disable(gl.SCISSOR_TEST)
  }

  /** 一块面板的外观参数（除几何 / 液态位移外的全部着色 uniform）。 */
  private applyStyle(gl: WebGL2RenderingContext, style: GlassStyle): void {
    gl.uniform1f(this.u('uEdgePow'), style.edgePow)
    gl.uniform1f(this.u('uInvEdgePow'), 1 / Math.max(style.edgePow, 0.05))
    gl.uniform1f(this.u('uThicknessPx'), style.thickness)
    gl.uniform1f(this.u('uReflectOffsetPx'), style.reflectOffset)
    gl.uniform1f(this.u('uIOR'), style.refractIOR)
    gl.uniform1f(this.u('uReflStrength'), style.reflectionStrength)
    gl.uniform1f(this.u('uReflLighten'), style.reflectionLighten)
    gl.uniform1f(this.u('uColorPow'), style.colorPow)
    gl.uniform4f(this.u('uGlassColor'), style.glassColor[0], style.glassColor[1], style.glassColor[2], style.glassColor[3])
    gl.uniform1f(this.u('uAlpha'), style.alpha)
    gl.uniform1f(this.u('uInnerBottom'), style.innerBottom)
    gl.uniform1f(this.u('uEdgeHighlight'), style.edgeHighlight ? 1 : 0)
    gl.uniform1f(this.u('uLightFalloff'), Math.min(Math.max(style.edgeLightFalloff, 0), 1))
    gl.uniform3f(this.u('uLightDir'), style.lightDirection[0], style.lightDirection[1], style.lightDirection[2])
    const cosA = Math.cos(style.lightAngleRange * Math.PI * 0.5)
    gl.uniform1f(this.u('uAngleK'), 0.5 / Math.sqrt(Math.max(1 - cosA, 1e-6)))
    gl.uniform1f(this.u('uLightIntensity'), style.lightIntensity)
    gl.uniform1f(this.u('uLightOpposite'), style.lightOppositeIntensity)
    gl.uniform1f(this.u('uUnshade'), style.unshade)
    gl.uniform1f(this.u('uUsePowGate'), style.usePowGate ? 1 : 0)
    gl.uniform1f(this.u('uDarker'), style.darker)
    gl.uniform3f(this.u('uDarkerColor'), style.darkerColor[0], style.darkerColor[1], style.darkerColor[2])
    gl.uniform2f(this.u('uDarkerRange'), style.darkerRange[0], style.darkerRange[1])
    gl.uniform4f(this.u('uLuminance'), style.luminanceValues[0], style.luminanceValues[1], style.luminanceValues[2], style.luminanceValues[3])
    gl.uniform1f(this.u('uLuminanceAmount'), style.luminanceAmount)
    gl.uniform1f(this.u('uSaturation'), style.saturation)
    gl.uniform1f(this.u('uBrightness'), style.brightness)
    gl.uniform1f(this.u('uBgSat'), style.bgColorSaturation)
    gl.uniform1f(this.u('uBgBri'), style.bgColorBrightness)
    gl.uniform1f(this.u('uInnerWhite'), style.innerColorWhite)
    gl.uniform1f(this.u('uInnerMix'), style.innerColorMix)
    gl.uniform1f(this.u('uBodyDensity'), Math.min(Math.max(style.bodyDensity, 0), 1))
    gl.uniform1f(this.u('uBurn'), style.burn)
    gl.uniform1f(this.u('uSpecStrength'), style.specStrength)
    gl.uniform1f(this.u('uVeilCut'), style.veilCut)
    gl.uniform1f(this.u('uIris'), style.iris)
    gl.uniform1f(this.u('uOverlay'), style.nativeBackdrop ? 1 : 0)
    gl.uniform1f(this.u('uFilmAlpha'), style.filmAlpha)
    gl.uniform1f(this.u('uEdgeGlow'), style.edgeGlow)
    gl.uniform1f(this.u('uPrism'), style.prism)
    gl.uniform1f(this.u('uLiquidInnerX'), liquidBandLimitRatio(style.edgePow))
  }

  private u(name: string): WebGLUniformLocation | null {
    let loc = this.locs.get(name)
    if (loc === undefined) {
      loc = this.gl?.getUniformLocation(this.program as WebGLProgram, name) ?? null
      this.locs.set(name, loc)
    }
    return loc
  }
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('[glass] shader compile failed', gl.getShaderInfoLog(shader))
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function readRadius(el: HTMLElement, dpr: number): number {
  const value = Number.parseFloat(getComputedStyle(el).borderTopLeftRadius)
  return Number.isFinite(value) ? value * dpr : 0
}
