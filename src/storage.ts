/**
 * 本机偏好键：改名后统一用 `perchdock.` 前缀。
 *
 * 旧版本写的是 `stardock.`。identifier（WebView2 用户数据目录）没变之前两个前缀在同一份 profile 里，
 * 所以启动时把旧键一次性抄到新键：新键已存在就不动，抄完不删旧键（回退到旧版本还能读到）。
 */

/** 改名前用过的全部键（去掉前缀的部分）。 */
const LEGACY_KEYS = [
  'ui',
  'lastPage',
  'railCollapsed',
  'agent',
  'onboarding.v1',
  'web.last',
  'update.skipped',
  'update.snooze',
  'update.toasted',
  'update.failed',
  'sessionsCollapsed',
  'rightView',
  'inspectorWidth',
  'inspectorOpen',
]

export function migrateLegacyPrefs(): void {
  try {
    for (const key of LEGACY_KEYS) {
      const next = `perchdock.${key}`
      if (localStorage.getItem(next) !== null) continue
      const legacy = localStorage.getItem(`stardock.${key}`)
      if (legacy !== null) localStorage.setItem(next, legacy)
    }
  } catch { /* 隐私模式下读写都会抛：没有旧值可搬就算了 */ }
}
