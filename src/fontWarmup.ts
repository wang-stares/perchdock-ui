/**
 * 预加载 MiSans 的按区分子集。
 *
 * MiSans VF 用 `unicode-range` 拆成 56 个子集，浏览器只在使用到某个字时才去取对应子集。
 * 第一次切进设置 / 统计 / 模型等页时，新出现的字会触发多次字体加载完成事件，每次都让整页按新字体重排一遍，
 * 在切页过场里就是 50–100ms 的长任务和掉帧。首次打开时趁启动画面还在，按子集把字体预热进缓存，
 * 后续切页就不会再因为字体加载而重排；字形、字重与最终显示完全不变。
 */
export function warmUiFonts() {
  if (typeof document === 'undefined' || !document.fonts?.load || typeof CSSFontFaceRule === 'undefined') return

  const firstCharOfRange = (range: string): string | null => {
    const token = range.split(',')[0]?.trim() ?? ''
    const match = /^U\+([0-9a-f]+)/i.exec(token)
    if (!match) return null
    const code = Number.parseInt(match[1], 16)
    if (!Number.isFinite(code) || code > 0x10ffff) return null
    try { return String.fromCodePoint(code) } catch { return null }
  }

  const collect = (): { family: string; text: string }[] => {
    const specs: { family: string; text: string }[] = []
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList
      try { rules = sheet.cssRules } catch { continue }
      for (const rule of Array.from(rules)) {
        if (!(rule instanceof CSSFontFaceRule)) continue
        const family = rule.style.fontFamily || '"MiSans VF"'
        if (!/MiSans/i.test(family)) continue
        const range = rule.style.getPropertyValue('unicode-range')
        const ch = firstCharOfRange(range)
        if (ch) specs.push({ family, text: ch })
      }
    }
    return specs
  }

  const run = (attempt: number) => {
    const specs = collect()
    if (specs.length === 0) {
      if (attempt < 4) window.setTimeout(() => run(attempt + 1), 400)
      return
    }
    // 分批加载：一次全塞会自动并发解码几十个字体文件，和启动动画抢主线程；每批之间让出一拍。
    const step = 8
    const loadBatch = (index: number) => {
      if (index >= specs.length) return
      void Promise.all(specs.slice(index, index + step).map(item =>
        document.fonts.load(`16px ${item.family}`, item.text).catch(() => undefined),
      )).then(() => {
        if (index + step < specs.length) window.setTimeout(() => loadBatch(index + step), 0)
      })
    }
    loadBatch(0)
  }

  // 启动画面还在时就开始，别等到用户第一次点导航才现取字体。
  window.setTimeout(() => run(0), 500)
}
