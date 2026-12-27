/**
 * 栖坞内置浏览器的原生宿主桥：主窗口里有一个由壳层管理的隐藏 WebView2 子视图。
 * 前端只负责把右栏占位区域的坐标同步过去，页面本身由子 WebView 直接渲染，不走截图串流。
 * 在普通浏览器预览或 Linux 开发环境里没有任何 __TAURI_INTERNALS__，这里全部静默跳过。
 */

export interface BrowserHostRect {
  x: number
  y: number
  width: number
  height: number
}

type Core = typeof import('@tauri-apps/api/core')

let corePromise: Promise<Core | null> | null = null
let lastKey = ''
let shown = false
// 同步/隐藏按调用顺序串行执行：先让页面显示、紧接着切走隐藏时，最终一定是隐藏。
let queue: Promise<void> = Promise.resolve()

function enqueue(task: () => Promise<void>): Promise<void> {
  queue = queue.then(task, task)
  return queue
}

function loadCore(): Promise<Core | null> {
  if (typeof window === 'undefined' || !(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
    return Promise.resolve(null)
  }
  if (!corePromise) {
    corePromise = import('@tauri-apps/api/core').catch(() => null)
  }
  return corePromise
}

async function invokeHost(command: string, args?: Record<string, unknown>): Promise<boolean> {
  const core = await loadCore()
  if (!core) return false
  try {
    await core.invoke(command, args)
    return true
  } catch {
    return false
  }
}

/** 应用就绪时先建好隐藏宿主，模型在没打开浏览器视图时也能直接连上 CDP。 */
export function initBrowserHost(): Promise<void> {
  return enqueue(async () => {
    // 壳层创建后默认隐藏；这里不再补一次 hide，避免和紧接着的 sync 抢顺序。
    await invokeHost('browser_host_init')
  })
}

function round(value: number): number {
  return Math.round(value * 2) / 2
}

async function applyHide(force: boolean): Promise<void> {
  if (!force && !shown && !lastKey) return
  lastKey = ''
  shown = false
  await invokeHost('browser_host_hide')
}

/** 同步占位区域；传 null 隐藏。坐标是主窗口客户区逻辑像素（CSS px）。 */
export function syncBrowserHost(rect: BrowserHostRect | null): Promise<void> {
  return enqueue(async () => {
    if (!rect || !Number.isFinite(rect.x) || !Number.isFinite(rect.y) || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 2 || rect.height < 2) {
      await applyHide(false)
      return
    }
    const next = { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) }
    const key = `${next.x}|${next.y}|${next.width}|${next.height}`
    if (key === lastKey && shown) return
    if (await invokeHost('browser_host_sync', { ...next, visible: true })) {
      lastKey = key
      shown = true
    }
  })
}

/** 代理等启动参数变化后重建隐藏宿主；调用前确保代理设置已经写入磁盘。 */
export function reconfigureBrowserHost(): Promise<void> {
  return enqueue(async () => {
    lastKey = ''
    shown = false
    await invokeHost('browser_host_reconfigure')
  })
}

/** 隐藏原生页面；占位区域被遮挡、切页、关闭或切模式时调用。 */
export function hideBrowserHost(force = false): Promise<void> {
  return enqueue(() => applyHide(force))
}