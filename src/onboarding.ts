/**
 * 上手清单的本机记录。
 *
 * 原来是「播过 / 没播过」一个布尔：六步全屏遮罩播完就再也不出现。现在清单是常驻的，
 * 需要记住三件事：是否自动出现过（避免每次启动都弹）、是否收成了右下角的圆钮、用户是否点过「不再显示」。
 * 每一项的完成状态不落盘，由真实使用情况推导（有模型、有下载完成、发过消息、打开过工作区）。
 */
const KEY = 'perchdock.guide.v1'

export interface GuidePrefs {
  /** 自动出现过一次；此后启动不再自动弹出。 */
  seen: boolean
  /** 收成右下角的圆钮，只留一圈进度。 */
  collapsed: boolean
  /** 用户点过「不再显示」。侧栏入口仍可手动打开。 */
  hidden: boolean
}

const DEFAULTS: GuidePrefs = { seen: false, collapsed: false, hidden: false }

export function loadGuidePrefs(): GuidePrefs {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return DEFAULTS
    const saved = JSON.parse(raw) as Partial<GuidePrefs> | null
    return {
      seen: saved?.seen === true,
      collapsed: saved?.collapsed === true,
      hidden: saved?.hidden === true,
    }
  } catch {
    return DEFAULTS
  }
}

export function saveGuidePrefs(patch: Partial<GuidePrefs>): GuidePrefs {
  const next = { ...loadGuidePrefs(), ...patch }
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* 隐私模式：本次仍按内存里的状态走 */ }
  return next
}
