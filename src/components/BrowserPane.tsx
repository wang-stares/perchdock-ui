import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type CompositionEvent, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { ArrowLeft, ArrowRight, Globe, KeyRound, Loader2, Power, RotateCw, X } from 'lucide-react'
import { api, streamBrowser } from '../api'
import { hideBrowserHost, syncBrowserHost } from '../browserHost'
import type { BrowserInputPayload, BrowserState } from '../types'

// 右栏独立的「浏览器」视图（5.3.0 起）：同一个浏览器会话，三种呈现共用。
//
// - builtin：优先用壳层内嵌的 WebView2 原生子视图（host = "webview2"）——主窗口里直接显示网页，
//   上面只画一条栖坞自己的简洁工具栏，不再启动完整 Edge、不再截图串流。没有内嵌宿主时（Linux / 旧壳层 / 浏览器预览）
//   退回离屏 Edge/Chrome + CDP 截图串流，保留原来的点击 / 键盘回放。
// - system：正常显示的系统 Edge / Chrome 窗口，面板只给一句提示和「收回到右侧面板」。
// - headless：设置里开了「无头浏览器模式」——浏览器只在后台跑，这里不显示画面。
//
// 这里不主动关闭浏览器：切到别的右栏视图、收起右栏都不影响 agent 继续用；只有点工具栏的关闭按钮才关。

type BrowserRuntimeState = BrowserState & { host?: string }

const VIEW_MIN_WIDTH = 240
const VIEW_MIN_HEIGHT = 200

/** 内嵌原生页面永远盖在 DOM 上：这些浮层出现时先让原生页面让位，关掉再回来。 */
const OVERLAY_SELECTOR = '.confirm-scrim, .composer-menu, .popover, .cmd-menu, .session-menu, .update-banner'

/** 与内核 KeyTable 对齐：特殊键的 CDP 字段。 */
const SPECIAL_KEYS: Record<string, { key: string; code: string; virtualKey: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', virtualKey: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', virtualKey: 9 },
  Escape: { key: 'Escape', code: 'Escape', virtualKey: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', virtualKey: 8 },
  Delete: { key: 'Delete', code: 'Delete', virtualKey: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', virtualKey: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', virtualKey: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', virtualKey: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', virtualKey: 39 },
  PageUp: { key: 'PageUp', code: 'PageUp', virtualKey: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', virtualKey: 34 },
  Home: { key: 'Home', code: 'Home', virtualKey: 36 },
  End: { key: 'End', code: 'End', virtualKey: 35 },
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, Math.round(value)))
}

function errorText(e: unknown, fallback: string) {
  return e instanceof Error && e.message ? e.message : fallback
}

/** 画面区：单独订阅 SSE 的 frame 帧，帧率再高也不会带着整块面板一起重渲染。 */
function BrowserScreen({ subscribe, latest }: {
  subscribe: (listener: (data: string) => void) => () => void
  latest: () => string
}) {
  const [frame, setFrame] = useState(() => latest())
  useEffect(() => {
    setFrame(latest())
    return subscribe(data => setFrame(data))
  }, [subscribe, latest])
  if (!frame) return <div className="ws-browser-wait"><Loader2 className="spin" size={16} />正在载入画面…</div>
  return <img className="ws-browser-frame" src={`data:image/jpeg;base64,${frame}`} alt="内置浏览器画面" draggable={false} />
}

export function BrowserPane({ toast, active = true }: { toast: (message: string) => void; active?: boolean }) {
  const [state, setState] = useState<BrowserRuntimeState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  const frameListeners = useRef(new Set<(data: string) => void>())
  const latestFrameRef = useRef('')
  const subscribeFrame = useCallback((listener: (data: string) => void) => {
    frameListeners.current.add(listener)
    return () => { frameListeners.current.delete(listener) }
  }, [])
  const readLatestFrame = useCallback(() => latestFrameRef.current, [])

  const viewRef = useRef<HTMLDivElement | null>(null)
  const embedRef = useRef<HTMLDivElement | null>(null)
  const imgHostRef = useRef<HTMLDivElement | null>(null)
  const keysRef = useRef<HTMLTextAreaElement | null>(null)
  const composingRef = useRef(false)
  const wheelRef = useRef<{ x: number; y: number; dx: number; dy: number; timer: number | null }>({ x: 0, y: 0, dx: 0, dy: 0, timer: null })
  const viewportRef = useRef({ width: 0, height: 0 })
  // 用户点了关闭就停在「未启动」，不要被「无头关闭且没在跑就自动打开」的 effect 立刻拉起来。
  const manualClosedRef = useRef(false)

  const ensureRunning = useCallback(async (mode: 'builtin' | 'system' = 'builtin') => {
    setBusy(true)
    setError('')
    try {
      manualClosedRef.current = false
      setState(await api.browserEnsure(mode))
    } catch (e) {
      setError(errorText(e, '浏览器没有启动成功'))
    } finally {
      setBusy(false)
    }
  }, [])

  // SSE 通道：状态与画面都从这一条来。断开后 1.2 秒重连，组件卸载即停。
  useEffect(() => {
    const controller = new AbortController()
    let stopped = false
    let retry = 0
    const loop = async () => {
      while (!stopped) {
        try {
          await streamBrowser(event => {
            if (event.type === 'state') {
              if (!event.state.running || event.state.mode !== 'builtin' || event.state.headless) latestFrameRef.current = ''
              setState(event.state)
            } else if (event.type === 'frame') {
              latestFrameRef.current = event.data
              frameListeners.current.forEach(listener => listener(event.data))
            }
          }, controller.signal)
        } catch { /* 断线重连 */ }
        if (stopped || controller.signal.aborted) break
        await new Promise<void>(resolve => { retry = window.setTimeout(resolve, 1200) })
      }
    }
    void loop()
    api.browserState().then(next => setState(next)).catch(e => setError(errorText(e, '读取浏览器状态失败')))
    return () => {
      stopped = true
      controller.abort()
      window.clearTimeout(retry)
    }
  }, [])

  // 关掉无头模式且浏览器没在跑：自动在内置浏览器里打开（恢复右侧面板里正常看见页面）。
  useEffect(() => {
    if (!active || !state || busy || manualClosedRef.current) return
    if (!state.headless && !state.running) void ensureRunning('builtin')
  }, [active, state, busy, ensureRunning])

  const sendInput = useCallback((input: BrowserInputPayload) => {
    api.browserInput(input).catch(e => setError(errorText(e, '输入没有送出去')))
  }, [])

  const navigate = useCallback(async (raw: string) => {
    const url = raw.trim()
    if (!url) return
    setError('')
    try {
      setState(await api.browserNavigate(url))
    } catch (e) {
      setError(errorText(e, '打开网址失败'))
    }
  }, [])

  const toolbarAction = useCallback(async (action: 'back' | 'forward' | 'reload') => {
    setError('')
    try {
      const fn = action === 'back' ? api.browserBack : action === 'forward' ? api.browserForward : api.browserReload
      setState(await fn())
    } catch (e) {
      setError(errorText(e, '操作失败'))
    }
  }, [])

  const closeBrowser = useCallback(async () => {
    setError('')
    manualClosedRef.current = true
    try {
      const next = await api.browserClose()
      setState(next)
      toast('浏览器已关闭')
    } catch (e) {
      manualClosedRef.current = false
      setError(errorText(e, '关闭失败'))
    }
  }, [toast])

  const builtinRunning = !!state && state.running && state.mode === 'builtin' && !state.headless
  const embedded = builtinRunning && state?.host === 'webview2'

  // 内嵌 WebView2：原生子页面直接盖在 .ws-browser-embed 这块占位区上，主界面只负责同步坐标和显隐。
  // 浮层、滚出可视区、切换右栏或盖面时先用 CSS 让位，关掉后下一帧再显示。
  useEffect(() => {
    if (!embedded) return
    let raf = 0
    let lastCheck = 0
    const apply = () => {
      const el = embedRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const covered = !!document.querySelector(OVERLAY_SELECTOR)
      const inView = rect.width >= 2 && rect.height >= 2
        && rect.bottom > 0 && rect.right > 0
        && rect.top < window.innerHeight && rect.left < window.innerWidth
      if (!inView || covered) {
        void hideBrowserHost()
        return
      }
      void syncBrowserHost({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
    }
    const loop = (time: number) => {
      raf = window.requestAnimationFrame(loop)
      // 32ms 节流：拖动窗口 / 调右栏宽度时跟手，又不至于每帧都做布局读取。
      if (time - lastCheck < 32) return
      lastCheck = time
      apply()
    }
    raf = window.requestAnimationFrame(loop)
    const observer = new ResizeObserver(apply)
    if (embedRef.current) observer.observe(embedRef.current)
    window.addEventListener('resize', apply)
    document.addEventListener('scroll', apply, true)
    return () => {
      window.cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('resize', apply)
      document.removeEventListener('scroll', apply, true)
      void hideBrowserHost(true)
    }
  }, [embedded])

  // 视口跟面板同尺寸：页面按面板宽度排版，画面 1:1 显示，点击坐标不用换算两次。
  useEffect(() => {
    const el = viewRef.current
    if (!el || !builtinRunning || embedded) return
    let timer = 0
    const apply = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1) return
      const width = clamp(rect.width, VIEW_MIN_WIDTH, 2000)
      const height = clamp(rect.height, VIEW_MIN_HEIGHT, 3000)
      const last = viewportRef.current
      if (Math.abs(last.width - width) < 6 && Math.abs(last.height - height) < 6) return
      viewportRef.current = { width, height }
      api.browserViewport(width, height).then(next => setState(next)).catch(() => { /* 下一次 resize 再试 */ })
    }
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(apply, 160)
    })
    observer.observe(el)
    timer = window.setTimeout(apply, 30)
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [builtinRunning])

  // 滚轮：React 的 onWheel 是 passive，拦不住页面滚动，这里挂原生监听；40ms 内的滚动合并成一次。
  useEffect(() => {
    const el = viewRef.current
    if (!el || !builtinRunning || embedded || !state) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const host = imgHostRef.current ?? el
      const rect = host.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1) return
      const vw = state.viewportWidth || 480
      const vh = state.viewportHeight || 800
      const acc = wheelRef.current
      acc.x = ((event.clientX - rect.left) * vw) / rect.width
      acc.y = ((event.clientY - rect.top) * vh) / rect.height
      acc.dx += event.deltaX
      acc.dy += event.deltaY
      if (acc.timer !== null) return
      acc.timer = window.setTimeout(() => {
        acc.timer = null
        const { x, y, dx, dy } = acc
        acc.dx = 0
        acc.dy = 0
        if (dx !== 0 || dy !== 0) sendInput({ kind: 'wheel', x, y, deltaX: dx, deltaY: dy })
      }, 40)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
      if (wheelRef.current.timer !== null) {
        window.clearTimeout(wheelRef.current.timer)
        wheelRef.current.timer = null
      }
    }
  }, [builtinRunning, embedded, state, sendInput])

  const pointFromEvent = (clientX: number, clientY: number) => {
    const host = imgHostRef.current
    if (!host || !state) return null
    const rect = host.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return null
    const vw = state.viewportWidth || 480
    const vh = state.viewportHeight || 800
    return {
      x: ((clientX - rect.left) * vw) / rect.width,
      y: ((clientY - rect.top) * vh) / rect.height,
    }
  }

  const focusKeys = () => {
    try { keysRef.current?.focus({ preventScroll: true }) } catch { /* 老内核不支持参数 */ keysRef.current?.focus() }
  }

  const onViewMouseDown = (e: MouseEvent) => {
    if (!builtinRunning || embedded) return
    if (e.button !== 0) return
    e.preventDefault()
    focusKeys()
  }

  const onViewClick = (e: MouseEvent) => {
    if (!builtinRunning || embedded) return
    const point = pointFromEvent(e.clientX, e.clientY)
    if (!point) return
    sendInput({ kind: 'click', x: point.x, y: point.y, clickCount: 1 })
  }

  const onViewDoubleClick = (e: MouseEvent) => {
    if (!builtinRunning || embedded) return
    const point = pointFromEvent(e.clientX, e.clientY)
    if (!point) return
    sendInput({ kind: 'click', x: point.x, y: point.y, clickCount: 2 })
  }

  const sendKey = (spec: { key: string; code: string; virtualKey: number; text?: string }, modifiers: number) => {
    sendInput({ kind: 'key', type: 'keyDown', key: spec.key, code: spec.code, virtualKey: spec.virtualKey, modifiers, text: spec.text })
    sendInput({ kind: 'key', type: 'keyUp', key: spec.key, code: spec.code, virtualKey: spec.virtualKey, modifiers })
  }

  const onKeysKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || composingRef.current) return
    const modifiers = (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0)
    const special = SPECIAL_KEYS[e.key]
    if (special) {
      e.preventDefault()
      sendKey({ ...special, text: modifiers & 6 ? undefined : special.text }, modifiers)
      return
    }
    if (e.ctrlKey || e.metaKey || e.altKey) {
      if (e.key.length !== 1) return
      e.preventDefault()
      const letter = e.key.toUpperCase()
      sendKey({ key: e.key, code: /[A-Z]/.test(letter) ? `Key${letter}` : e.code || '', virtualKey: letter.charCodeAt(0) }, modifiers)
      return
    }
    if (e.key.length === 1) {
      e.preventDefault()
      sendInput({ kind: 'insertText', text: e.key })
    }
  }

  const onKeysInput = (e: FormEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget
    if (composingRef.current) return
    const text = el.value
    if (!text) return
    el.value = ''
    sendInput({ kind: 'insertText', text })
  }

  const onKeysCompositionEnd = (e: CompositionEvent<HTMLTextAreaElement>) => {
    composingRef.current = false
    const text = e.data
    e.currentTarget.value = ''
    if (text) sendInput({ kind: 'insertText', text })
  }

  const onKeysPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    const text = e.clipboardData.getData('text')
    if (text) sendInput({ kind: 'insertText', text })
  }

  const shownUrl = state?.url && !state.url.startsWith('about:') ? state.url : ''

  if (!state) {
    return (
      <div className="ws-browser">
        {error
          ? <div className="ws-error">{error}</div>
          : <div className="ws-browser-wait"><Loader2 className="spin" size={16} />正在连接浏览器…</div>}
      </div>
    )
  }

  // 无头浏览器模式：浏览器在后台跑，面板不显示任何画面。
  if (state.headless) {
    return (
      <div className="ws-browser">
        <div className="ws-browser-notice">
          <Globe size={16} />
          <div>
            <div className="ws-browser-notice-title">无头浏览器模式已开启</div>
            <div className="ws-browser-notice-text">
              浏览器只在后台运行（没有窗口，也没有画面），由模型用 browser 工具自己操控并把结果带回对话。
              关闭这个模式：设置 → 对话与 Agent → Agent 与记忆 → 无头浏览器模式。
            </div>
            {state.running && (
              <div className="ws-browser-notice-text ws-browser-status">
                后台任务进行中：{state.title || state.url || '空白页'}
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }

  // 设置关着、但浏览器是以无头方式在跑（比如刚把开关关掉）：给一个收回面板的入口。
  if (state.running && state.mode === 'headless') {
    return (
      <div className="ws-browser">
        <div className="ws-browser-notice">
          <Globe size={16} />
          <div>
            <div className="ws-browser-notice-title">浏览器正在后台运行</div>
            <div className="ws-browser-notice-text">当前会话没有画面。收回到右侧面板后可以继续在同一个页面上操作。</div>
            <div className="ws-browser-notice-actions">
              <button className="btn primary sm" disabled={busy} onClick={() => void ensureRunning('builtin')}>收回到右侧面板</button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  // 系统浏览器窗口：页面在系统 Edge / Chrome 窗口里显示，面板只负责说明与收回。
  if (state.running && state.mode === 'system') {
    return (
      <div className="ws-browser">
        <div className="ws-browser-notice">
          <Globe size={16} />
          <div>
            <div className="ws-browser-notice-title">当前页面在系统浏览器窗口中</div>
            <div className="ws-browser-notice-text">
              {state.title || shownUrl || '空白页'}
              <br />
              模型现在操作的是屏幕上的系统浏览器窗口；要在这里看见画面，可以收回到内置浏览器（同一个地址会带过来）。
            </div>
            <div className="ws-browser-notice-actions">
              <button className="btn primary sm" disabled={busy} onClick={() => void ensureRunning('builtin')}>收回到右侧面板</button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (!state.running) {
    return (
      <div className="ws-browser">
        {error && <div className="ws-error">{error}</div>}
        <div className="ws-browser-wait">
          {busy ? <Loader2 className="spin" size={16} /> : <Globe size={16} />}
          {busy ? '正在启动内置浏览器…' : '浏览器未启动'}
        </div>
        <div className="ws-browser-notice-actions">
          <button className="btn primary sm" disabled={busy} onClick={() => void ensureRunning('builtin')}>打开内置浏览器</button>
        </div>
      </div>
    )
  }

  return (
    <div className="ws-browser">
      <div className="ws-browser-bar">
        <div className="ws-browser-nav" role="group" aria-label="浏览器导航">
          <button className="ws-browser-icon" type="button" aria-label="后退" title="后退" disabled={!state.canGoBack} onClick={() => void toolbarAction('back')}><ArrowLeft size={16} /></button>
          <button className="ws-browser-icon" type="button" aria-label="前进" title="前进" disabled={!state.canGoForward} onClick={() => void toolbarAction('forward')}><ArrowRight size={16} /></button>
          <button className="ws-browser-icon" type="button" aria-label="刷新" title="刷新" onClick={() => void toolbarAction('reload')}><RotateCw size={15} /></button>
        </div>
        <form
          className={`ws-browser-address${editing ? ' is-editing' : ''}`}
          onSubmit={e => {
            e.preventDefault()
            const url = draft
            e.currentTarget.querySelector('input')?.blur()
            void navigate(url)
          }}
        >
          {state.loading
            ? <Loader2 className="spin ws-browser-address-icon" size={14} />
            : <Globe className="ws-browser-address-icon" size={14} />}
          <input
            value={editing ? draft : shownUrl}
            placeholder="输入网址或搜索，回车打开"
            aria-label="网址"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onFocus={e => { setEditing(true); setDraft(shownUrl); e.currentTarget.select() }}
            onChange={e => setDraft(e.target.value)}
            onBlur={() => setEditing(false)}
            onKeyDown={e => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.currentTarget.blur()
              }
            }}
          />
          {editing && draft
            ? <button type="button" className="ws-browser-clear" aria-label="清空地址" title="清空" onMouseDown={e => e.preventDefault()} onClick={() => setDraft('')}><X size={12} /></button>
            : null}
        </form>
        <button className="ws-browser-close" type="button" aria-label="关闭浏览器" title="关闭浏览器" onClick={() => void closeBrowser()}><Power size={15} /></button>
      </div>
      {state.loading && <div className="ws-browser-progress" aria-hidden />}
      {error && <div className="ws-error">{error}</div>}
      {state.error && <div className="ws-error">{state.error}</div>}
      <div
        className={`ws-browser-view${embedded ? ' is-embedded' : ''}`}
        ref={viewRef}
        onMouseDown={onViewMouseDown}
        onClick={onViewClick}
        onDoubleClick={onViewDoubleClick}
        onContextMenu={e => e.preventDefault()}
      >
        {embedded ? (
          <div className="ws-browser-embed" ref={embedRef} aria-hidden="true">
            <div className="ws-browser-embed-wait">
              <span className="ws-browser-embed-mark"><Globe size={18} /></span>
              <span>栖坞浏览器</span>
            </div>
          </div>
        ) : (
          <>
            <div className="ws-browser-host" ref={imgHostRef}>
              <BrowserScreen subscribe={subscribeFrame} latest={readLatestFrame} />
            </div>
            <textarea
              ref={keysRef}
              className="ws-browser-keys"
              aria-label="浏览器键盘输入"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              onKeyDown={onKeysKeyDown}
              onInput={onKeysInput}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={onKeysCompositionEnd}
              onPaste={onKeysPaste}
              onBlur={() => { composingRef.current = false }}
            />
          </>
        )}
      </div>
      <div className="ws-browser-note">
        <KeyRound size={12} />
        <span>
          {embedded
            ? '栖坞浏览器：页面直接内嵌在右侧，点击即可输入与滚动；地址栏可输入网址或搜索词（默认 Google）；登录状态保存在专用资料目录里，不碰你平时用的浏览器。'
            : '内置浏览器（兼容画面）：点画面后可直接输入与滚动；登录状态保存在专用资料目录里，不碰你平时用的浏览器。'}
        </span>
      </div>
    </div>
  )
}