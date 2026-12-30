import { isValidElement, memo, useDeferredValue, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import rehypeHighlight from 'rehype-highlight'
import { Check, Copy } from 'lucide-react'

/** 复制成功后在原位停多久；太长会挡住下一次操作，太短用户看不到反馈。 */
const COPIED_MS = 1400

const languageNames: Record<string, string> = {
  bash: 'Bash', sh: 'Shell', shell: 'Shell', zsh: 'Shell',
  c: 'C', cpp: 'C++', cs: 'C#', csharp: 'C#', css: 'CSS',
  diff: 'Diff', go: 'Go', html: 'HTML', java: 'Java', js: 'JavaScript',
  javascript: 'JavaScript', json: 'JSON', jsx: 'JSX', md: 'Markdown',
  markdown: 'Markdown', php: 'PHP', ps1: 'PowerShell', powershell: 'PowerShell',
  py: 'Python', python: 'Python', rb: 'Ruby', rs: 'Rust', rust: 'Rust',
  sql: 'SQL', ts: 'TypeScript', tsx: 'TSX', typescript: 'TypeScript',
  xml: 'XML', yaml: 'YAML', yml: 'YAML',
}

function languageLabel(className?: string) {
  const match = /(?:^|\s)language-([\w+-]+)/.exec(className || '')
  if (!match) return '代码'
  const key = match[1].toLowerCase()
  return languageNames[key] || key.toUpperCase()
}

function codeText(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children)
  if (Array.isArray(children)) return children.map(codeText).join('')
  if (isValidElement<{ children?: ReactNode }>(children)) return codeText(children.props.children)
  return ''
}

/**
 * 不开 rehype-raw 时，Markdown 里的原始 HTML 会变成 `raw` 节点，默认渲染器会把它丢掉。
 * 这里把它改成纯文本：既不让 `<script>` 执行，也不让用户看到的示例凭空消失。
 */
function rehypeHtmlAsText() {
  return (tree: unknown) => {
    const walk = (node: any) => {
      if (node?.type === 'raw' && typeof node.value === 'string') node.type = 'text'
      if (Array.isArray(node?.children)) node.children.forEach(walk)
    }
    walk(tree)
  }
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // 有些 WebView 只在安全上下文里给 Clipboard API；老办法仍能在用户点击手势里工作。
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    let ok = false
    try { ok = document.execCommand('copy') } catch { ok = false }
    area.remove()
    return ok
  }
}

/** 代码块：语言标签、复制按钮、横向滚动。高亮由 rehype-highlight 在本地完成。 */
function CodeBlock({ children }: { children?: ReactNode }) {
  const codeRef = useRef<HTMLElement | null>(null)
  const timerRef = useRef<number | null>(null)
  const [copied, setCopied] = useState(false)
  const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children : null
  const label = languageLabel(code?.props.className)

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
  }, [])

  async function onCopy() {
    const text = codeRef.current?.textContent ?? codeText(code?.props.children ?? children)
    if (!text) return
    if (await copyText(text)) {
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), COPIED_MS)
    }
  }

  return (
    <div className="md-code">
      <div className="md-code-head">
        <span className="md-code-lang" lang="en">{label}</span>
        <button type="button" className={`md-code-copy ${copied ? 'copied' : ''}`} onClick={() => void onCopy()}
          aria-label={copied ? '已复制代码' : '复制代码'} data-tip={copied ? '已复制' : '复制代码'}>
          {copied ? <Check /> : <Copy />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre>{code
        ? <code ref={codeRef} className={code.props.className}>{code.props.children}</code>
        : <code ref={codeRef}>{children}</code>}</pre>
    </div>
  )
}

const components: Components = {
  // 不把远程图片直接加载进来：消息里一个 Markdown 图片就会向第三方发请求，和本机优先相冲。
  img: ({ alt }) => <span className="md-image-blocked" data-tip="为避免联网追踪，对话里的图片不自动加载">图片{alt ? `：${alt}` : '未加载'}</span>,
  a: ({ href, children }) => {
    const safe = href && /^(https?:|mailto:)/i.test(href)
    return safe
      ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>
      : <span className="md-link-blocked">{children}</span>
  },
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  code: ({ node, className, children, ...props }) => (
    <code className={`md-inline-code ${className || ''}`.trim()} {...props}>{children}</code>
  ),
  table: ({ children }) => <div className="md-table-wrap"><table>{children}</table></div>,
}

/** 流式重排的最小间隔：60 帧里最多重排 3 次，文字仍是一段一段往上长。 */
const STREAM_FRAME_MS = 50

/**
 * 流式正文的节流：把 60 次/秒的 delta 合成约 20 次/秒的重排。
 * 每次 delta 都整篇重跑 remark + highlight，是长回答卡顿的主因；终稿永远用原文，不经过这里。
 */
function useStreamedText(content: string, streaming: boolean) {
  const [shown, setShown] = useState(content)
  const latest = useRef(content)
  const lastAt = useRef(0)
  const timer = useRef<number | null>(null)
  latest.current = content

  useEffect(() => {
    if (!streaming) {
      if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null }
      lastAt.current = 0
      setShown(content)
      return
    }
    const emit = () => {
      timer.current = null
      lastAt.current = performance.now()
      setShown(latest.current)
    }
    const wait = STREAM_FRAME_MS - (performance.now() - lastAt.current)
    if (wait <= 0) emit()
    else if (timer.current === null) timer.current = window.setTimeout(emit, wait)
  }, [content, streaming])

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
  }, [])

  return streaming ? shown : content
}

function markdownElement(content: string): ReactElement {
  // 直接调用纯函数组件：拿到的是已经走完 remark + highlight 的宿主元素树，能跨挂载复用；
  // 若只缓存 <ReactMarkdown> 元素，重新挂载时 React 仍会再执行一次 Markdown()，等于没缓存。
  return ReactMarkdown({
    children: content,
    remarkPlugins: [remarkGfm, remarkBreaks],
    rehypePlugins: [rehypeHtmlAsText, [rehypeHighlight, { detect: false, ignoreMissing: true }]],
    components,
    urlTransform: url => /^(https?:|mailto:)/i.test(url) ? url : '',
  }) as ReactElement
}

/**
 * 终稿正文按内容缓存渲染结果：切页会把 ChatPage 卸载，没有缓存时每次回来都要把整段历史
 * 重新跑一遍 remark + highlight（几十条就是几百毫秒，过场帧成片掉）。React 元素不可变，
 * 复用时宿主节点仍按各实例各自挂载，页面显示完全一致。
 */
const MD_CACHE_LIMIT = 240
const MD_CACHE_CHARS = 3_000_000
const mdCache = new Map<string, ReactElement>()
let mdCacheChars = 0

function cachedMarkdown(content: string): ReactElement {
  const hit = mdCache.get(content)
  if (hit) {
    mdCache.delete(content)
    mdCache.set(content, hit)
    return hit
  }
  const element = markdownElement(content)
  mdCache.set(content, element)
  mdCacheChars += content.length
  while (mdCache.size > MD_CACHE_LIMIT || mdCacheChars > MD_CACHE_CHARS) {
    const oldest = mdCache.keys().next().value
    if (oldest === undefined) break
    mdCache.delete(oldest)
    mdCacheChars -= oldest.length
  }
  return element
}

/**
 * 对话正文的 Markdown 渲染器。
 * 只开 GFM 与本地高亮，不开 rehype-raw；原始 HTML 按文本处理，不用 CDN、不加载远程图片。
 *
 * memo 是必须的：对话页任何一次重渲染（下载轮询、toast、输入框按键）都会重建消息列表，
 * 没有 memo 时每条历史消息都会重跑一遍 Markdown 解析，实测一次能卡 290 ms。
 */
export const MarkdownBody = memo(function MarkdownBody({ content, streaming = false }: { content: string; streaming?: boolean }) {
  // 流式时先按 50 ms 节流，再让 React 把解析降到后台；终稿不用 deferred，切换会话时不会短暂显示上一份内容。
  const paced = useStreamedText(content, streaming)
  const deferred = useDeferredValue(paced)
  const shown = streaming ? deferred : paced
  return (
    <div className="md-body">
      {streaming ? markdownElement(shown) : cachedMarkdown(shown)}
    </div>
  )
})
