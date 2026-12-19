import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { BrandMark } from './BrandMark'
import { WindowControls } from './WindowControls'
import { APP_VERSION } from '../version'

export type LaunchPhase = 'connect' | 'probe' | 'ready' | 'error'

/**
 * 启动页：码头（两根桩 + 水线）先出现，船从左侧滑进来停靠，字标下面一条进度线独立生长。
 *
 * 画面只有四样东西：缓慢流动的两团柔光、码头与船、字标、一条进度线加一行阶段文案。
 * 进度不画刻度盘：**一条线按真实启动进度从左长到右**（连接内核 22% → 读取硬件与偏好 64%
 * → 准备完成 100%），线头带一个小圆点。船只做一次入场（滑入 + 停靠），停稳后随波轻晃；
 * 就绪时「靠岸」轻轻一顿。船不跟着进度跑——这是用户选定的「船先滑入停靠」方案。
 * 颜色全部读应用主题令牌（强调色、文字、描边、底色），浅色 / 深色、色板与深浅分套
 * 强调色都会跟着变，不另起一套配色。
 *
 * **每一帧都只走合成器**：所有动效只用 `transform` 与 `opacity`，并且挂在独立的
 * HTML 层上（不挂在 SVG 子元素上）；进度线用 `scaleX`、线头用 `translateX`、船用 `translateX`、
 * 轻晃用 `translateY/rotate`，都不碰 `width`，所以不会触发重绘或重排，刷新率跟显示器走。
 *
 * 时间线（毫秒，从挂载算起），与 launch.css 里的动画延迟一一对应：
 * 0.00s 底色与柔光 → 0.08s 码头桩与水线 → 0.18s 船滑入停靠
 * → 0.40s / 0.50s「栖」「坞」自遮罩下浮起 → 0.78s 进度线与阶段文案 → 0.90s 起船随波轻晃
 *
 * 入场走完（1.25s）之前不允许收场，满 2.0s 且内核就绪后再停 0.38s 展示「准备完成」，
 * 最后 0.38s 收场。冷启动 sidecar 慢时继续按真实进度等待，不提前收场。
 *
 * 启动页不跟随系统的「减少动态效果」压成 0.6 秒：很多 Windows（尤其云桌面）
 * 为了性能关掉了客户端动画，WebView 会报 prefers-reduced-motion，启动页就会
 * 一闪而过。这里固定播完整入场，同时保留「跳过启动动画」和 Esc 给不想看的人。
 */
/* 这几个数与 launch.css 的入场时间线绑死：入场最后一个字在 1.2s 落定，INTRO_MS 跟着它收；
   EXIT_MS 不能小于 CSS 退场的 .38s，否则动画没播完就被卸载；READY_HOLD_MS 要盖住靠岸那一下的 .34s。 */
const INTRO_MS = 1250
const MIN_VISIBLE_MS = 2000
const READY_HOLD_MS = 380
const EXIT_MS = 380
const QUICK_MIN_VISIBLE_MS = 500
const QUICK_READY_HOLD_MS = 120
const QUICK_EXIT_MS = 160

const STAGES: Record<LaunchPhase, { percent: number; label: string }> = {
  connect: { percent: 22, label: '正在连接本机内核' },
  probe: { percent: 64, label: '正在读取硬件与偏好' },
  ready: { percent: 100, label: '准备完成' },
  error: { percent: 100, label: '本机内核没有响应' },
}

/** 生长线的 CSS 宽度；线头按它换算 translateX。 */
const LINE_WIDTH = 320

export function SplashScreen({ phase, error, quick = false, onRetry, onDone }: {
  phase: LaunchPhase
  error: string
  quick?: boolean
  onRetry: () => void
  onDone: () => void
}) {
  const [introDone, setIntroDone] = useState(false)
  const [minElapsed, setMinElapsed] = useState(false)
  const [skipped, setSkipped] = useState(false)
  const [closing, setClosing] = useState(false)
  const finished = useRef(false)
  const retryRef = useRef<HTMLButtonElement>(null)
  const settled = skipped || quick

  useEffect(() => {
    if (quick) {
      setIntroDone(true)
      const gate = window.setTimeout(() => setMinElapsed(true), QUICK_MIN_VISIBLE_MS)
      return () => window.clearTimeout(gate)
    }
    const intro = window.setTimeout(() => setIntroDone(true), INTRO_MS)
    const gate = window.setTimeout(() => setMinElapsed(true), MIN_VISIBLE_MS)
    return () => {
      window.clearTimeout(intro)
      window.clearTimeout(gate)
    }
  }, [quick])

  useEffect(() => {
    if (phase !== 'ready') return
    if (!introDone || !minElapsed) return
    const delay = settled ? (quick ? QUICK_READY_HOLD_MS : skipped ? 120 : READY_HOLD_MS) : READY_HOLD_MS
    const timer = window.setTimeout(() => setClosing(true), delay)
    return () => window.clearTimeout(timer)
  }, [phase, introDone, minElapsed, skipped, quick, settled])

  useEffect(() => {
    if (!closing) return
    const timer = window.setTimeout(() => {
      if (finished.current) return
      finished.current = true
      onDone()
    }, quick ? QUICK_EXIT_MS : EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [closing, onDone, quick])

  const skip = useCallback(() => {
    setSkipped(true)
    setIntroDone(true)
    setMinElapsed(true)
  }, [])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || phase === 'error') return
      event.preventDefault()
      skip()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phase, skip])

  useEffect(() => {
    if (phase !== 'error') return
    const timer = window.setTimeout(() => retryRef.current?.focus(), 120)
    return () => window.clearTimeout(timer)
  }, [phase])

  const stage = STAGES[phase]
  const isError = phase === 'error'
  const percent = stage.percent
  const detail = isError
    ? (/failed to fetch|load failed|network ?error/i.test(error) || !error.trim()
        ? '本机 sidecar 没有在预期时间内就绪。请检查端口占用、安装目录与日志，然后重新连接。'
        : error)
    : ''
  const progress = isError ? 0 : percent / 100

  return (
    <section
      className={`launch ${settled ? 'is-settled' : ''} ${quick ? 'is-quick' : ''} ${closing ? 'is-leaving' : ''}`}
      data-phase={phase}
      aria-label={isError ? '本机内核没有响应' : '栖坞正在启动'}
      aria-busy={phase !== 'ready' && !isError}
    >
      <div className="launch-aura" aria-hidden><i /><i /></div>

      <header className="launch-chrome" data-tauri-drag-region>
        <div className="launch-brand" data-tauri-drag-region>
          <BrandMark size={22} />
          <span>栖坞</span>
        </div>
        <div className="launch-chrome-spacer" data-tauri-drag-region />
        <WindowControls />
      </header>

      <main className="launch-stage">
        {/* 码头：两根桩 + 水线是静态层；船是独立 HTML 层，从左侧滑进来停靠。
            器物用项目自绘图标同一套语言：圆头描边、不填充（docs/design.md「首页九行的图标是自绘的一套」）。 */}
        <div className="launch-dock" aria-hidden>
          <svg className="launch-dock-base" viewBox="0 0 300 190" fill="none" strokeLinecap="round">
            <line x1="47" y1="166" x2="253" y2="166" stroke="var(--emblem)" strokeOpacity="0.55" strokeWidth="4" />
            <line x1="60" y1="59" x2="60" y2="163" stroke="var(--emblem)" strokeWidth="7" />
            <line x1="240" y1="59" x2="240" y2="163" stroke="var(--emblem)" strokeWidth="7" />
          </svg>
          <div className="launch-boat">
            <div className="launch-boat-body">
              <svg
                className={`launch-boat-art ${phase === 'ready' ? 'is-ready' : ''}`}
                viewBox="0 0 300 190"
                fill="none"
                stroke="var(--text)"
                strokeWidth="6"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1="152" y1="63" x2="152" y2="125" />
                <path d="M162 65 V119 H218 Z" />
                <path d="M81 127 H219 A69 27 0 0 1 81 127 Z" />
              </svg>
            </div>
          </div>
        </div>

        <div className="launch-word" aria-label="栖坞">
          <span><i>栖</i></span><span><i>坞</i></span>
        </div>

        {/* 进度线：底轨 + scaleX 的填充 + translateX 的线头，三层各自一个合成层，都不碰 width。 */}
        <div className="launch-line" aria-hidden>
          <div className="launch-line-track" />
          <div className="launch-line-fill" style={{ transform: `scaleX(${progress})` }} />
          <div className="launch-line-head" style={{ transform: `translateX(${progress * LINE_WIDTH}px)` }} />
        </div>

        <div className="launch-status" role="status" aria-live="polite">
          <span className={`launch-dot ${isError ? 'error' : phase === 'ready' ? 'ready' : ''}`} />
          <span>{stage.label}</span>
        </div>

        {isError && (
          <div className="launch-error" role="alert">
            <p data-tip={error}>{detail}</p>
            <button ref={retryRef} className="btn primary" onClick={onRetry}>
              <RefreshCw />
              重新连接
            </button>
          </div>
        )}

        {!isError && !closing && !quick && (
          <button className="launch-skip" onClick={skip}>
            跳过启动动画 <kbd>Esc</kbd>
          </button>
        )}

        {!isError && (
          <div className="sr-only" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="启动进度" />
        )}
      </main>

      <footer className="launch-foot">
        <span>v{APP_VERSION}</span>
        <span className="launch-foot-mid">本地推理 · 数据不出设备</span>
        <span>Windows 10 / 11 x64</span>
      </footer>
    </section>
  )
}
