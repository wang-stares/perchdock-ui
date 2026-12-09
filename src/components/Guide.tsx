import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  ArrowRight,
  Boxes,
  Check,
  ChevronDown,
  DownloadCloud,
  FolderTree,
  LoaderCircle,
  MessageSquareText,
  Sparkles,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { PageKey } from '../types'
import { loadGuidePrefs, saveGuidePrefs } from '../onboarding'

export interface GuideSignals {
  /** 本机可选模型数（GGUF 文件或 Ollama 清单）。 */
  models: number
  /** 已启动、可直接对话的模型数。 */
  loaded: number
  /** 当前后端自述（用来判断下载这一步是否适用）。 */
  backend: string
  /** 已完成的下载任务数。 */
  completedDownloads: number
  /** 正在下载 / 排队的任务数。 */
  downloading: number
  chatStarted: boolean
  workspaceSeen: boolean
}

interface GuideStep {
  id: 'model' | 'download' | 'chat' | 'workspace'
  title: string
  hint: string
  icon: LucideIcon
  done: boolean
  page: PageKey
  /** 依次尝试的锚点；前一个不存在（页内空状态 / 窄窗）就退到下一个。 */
  targets: string[]
}

const BEACON_CLASS = 'guide-beacon'
const BEACON_MS = 2400
/** 换页动画约 300ms；等它落定再描边，否则聚光会跟着旧页一起滑走。 */
const NAVIGATE_SETTLE_MS = 380

export function Guide({ signals, onNavigate, onClose, expandToken = 0 }: {
  signals: GuideSignals
  onNavigate: (page: PageKey) => void
  onClose: () => void
  /** 侧栏 / 设置入口每点一次递增；用来把已经收起的圆钮重新展开。 */
  expandToken?: number
}) {
  const [prefs, setPrefs] = useState(loadGuidePrefs)
  const patch = useCallback((next: Partial<typeof prefs>) => setPrefs(saveGuidePrefs(next)), [])

  // 入口写进了「展开」，这里重读一次，避免卡片还停留在上一次的圆钮态。
  useEffect(() => {
    if (expandToken > 0) setPrefs(loadGuidePrefs())
  }, [expandToken])

  const external = signals.backend.includes('Ollama') || signals.backend.includes('Edge0')
  const modelCount = Math.max(signals.models, signals.loaded, signals.completedDownloads)
  const steps = useMemo<GuideStep[]>(() => {
    const list: GuideStep[] = [
      {
        id: 'model',
        title: '选一个能跑的模型',
        hint: modelCount > 0
          ? `本机已有 ${modelCount} 个模型可选`
          : external ? '先启动本机模型服务，模型会自动出现' : '按内存与显存挑一份能跑的',
        icon: Boxes,
        done: modelCount > 0,
        page: 'library',
        targets: ['[data-guide="library-first"]', '[data-guide="library-recommend-tab"]'],
      },
    ]
    // 后端是 Ollama / Edge0 时，模型不经过本应用下载，下载这一项不适用，整条不显示。
    if (!external) {
      // 本机已经有模型文件（手动放入或历史下载）就不再要求重新下载；否则只能卡在 1/4。
      const modelInPlace = signals.completedDownloads > 0 || modelCount > 0
      list.push({
        id: 'download',
        title: '下载并校验',
        hint: modelInPlace
          ? signals.completedDownloads > 0 ? `已有 ${signals.completedDownloads} 个模型下载完成` : '本机模型已就位，不需要再下载'
          : signals.downloading > 0 ? `${signals.downloading} 个任务正在下载` : '完成后才会写入模型目录，可以直接对话',
        icon: DownloadCloud,
        done: modelInPlace,
        page: 'downloads',
        targets: ['[data-guide="downloads-first"]', '[data-guide="downloads-empty-cta"]'],
      })
    }
    list.push(
      {
        id: 'chat',
        title: '发出第一条消息',
        hint: signals.chatStarted ? '已经发过消息，可以继续聊了' : '输入框写一句，按 Enter 就发送',
        icon: MessageSquareText,
        done: signals.chatStarted,
        page: 'chat',
        targets: ['[data-guide="chat-composer"]'],
      },
      {
        id: 'workspace',
        title: '看一眼工作区',
        hint: signals.workspaceSeen ? '已经打开过工作区' : '对话页右栏列出文件、改动与预览',
        icon: FolderTree,
        done: signals.workspaceSeen,
        page: 'chat',
        targets: ['[data-guide="chat-workspace"]', '.inspector-rail [aria-label="打开工作区"]'],
      },
    )
    return list
  }, [external, signals])

  const total = steps.length
  const finished = steps.filter(step => step.done).length
  const allDone = finished === total
  const ratio = total === 0 ? 0 : finished / total

  const beaconRef = useRef<HTMLElement | null>(null)
  const timerRef = useRef<number | null>(null)
  const dropBeacon = useCallback(() => {
    if (timerRef.current) { window.clearTimeout(timerRef.current); timerRef.current = null }
    beaconRef.current?.classList.remove(BEACON_CLASS)
    beaconRef.current = null
  }, [])
  useEffect(() => dropBeacon, [dropBeacon])

  /** 指一下要点的控件：只在它外面描一圈强调色，不加遮罩、不挡点击，2.4 秒后自己撤掉。 */
  const point = useCallback((targets: string[]) => {
    dropBeacon()
    let tries = 0
    const tick = () => {
      const element = targets.reduce<HTMLElement | null>(
        (hit, selector) => hit ?? document.querySelector<HTMLElement>(selector), null)
      if (!element) {
        if (tries++ < 25) timerRef.current = window.setTimeout(tick, 200)
        return
      }
      beaconRef.current = element
      element.classList.add(BEACON_CLASS)
      timerRef.current = window.setTimeout(() => {
        element.classList.remove(BEACON_CLASS)
        if (beaconRef.current === element) beaconRef.current = null
        timerRef.current = null
      }, BEACON_MS)
    }
    timerRef.current = window.setTimeout(tick, NAVIGATE_SETTLE_MS)
  }, [dropBeacon])

  function visit(step: GuideStep) {
    onNavigate(step.page)
    point(step.targets)
    // 让开：点了「去完成」就收起成圆钮，别让卡片压住刚指到的控件（尤其对话页右栏）。
    patch({ collapsed: true })
  }

  function hide() {
    patch({ hidden: true, collapsed: false })
    onClose()
  }

  if (prefs.collapsed) {
    return (
      <button
        type="button"
        className="guide-pill"
        onClick={() => patch({ collapsed: false })}
        style={{ '--guide-ring': `${Math.round(ratio * 360)}deg` } as CSSProperties}
        title={allDone ? '上手清单已完成' : `上手清单 ${finished}/${total}`}
        aria-label={allDone ? '展开上手清单（已完成）' : `展开上手清单，已完成 ${finished}/${total}`}
      >
        <span className="guide-pill-inner">
          {allDone ? <Check size={17} /> : <Sparkles size={17} />}
        </span>
        {!allDone && <b className="guide-pill-count">{finished}</b>}
      </button>
    )
  }

  return (
    <aside className="guide" aria-label="上手清单">
      <div className="guide-head">
        <span className="guide-mark" aria-hidden>
          {allDone ? <Check size={16} /> : <Sparkles size={16} />}
        </span>
        <div className="guide-head-copy">
          <span className="guide-eyebrow">{allDone ? '已完成' : finished === 0 ? '首次使用' : '进行中'}</span>
          <strong className="guide-title">上手清单</strong>
        </div>
        <span className="guide-count">{finished} / {total}</span>
        <button type="button" className="guide-icon-btn" onClick={() => patch({ collapsed: true })} aria-label="收起上手清单" title="收起">
          <ChevronDown size={15} />
        </button>
        <button type="button" className="guide-icon-btn" onClick={onClose} aria-label="关闭上手清单" title="关闭">
          <X size={15} />
        </button>
      </div>

      <div className="guide-bar" aria-hidden><i style={{ width: `${Math.round(ratio * 100)}%` }} /></div>

      <ul className="guide-steps">
        {steps.map((step, index) => {
          const StepIcon = step.icon
          return (
            <li key={step.id}>
              <button
                type="button"
                className={`guide-step ${step.done ? 'done' : ''}`}
                onClick={() => visit(step)}
                aria-label={`${step.title}：${step.hint}`}
              >
                <span className="guide-step-index" aria-hidden>
                  {step.done ? <Check size={13} /> : <span>{index + 1}</span>}
                </span>
                <span className="guide-step-copy">
                  <b>{step.title}</b>
                  <em>{step.hint}</em>
                </span>
                <span className="guide-step-side" aria-hidden>
                  {step.done ? <StepIcon size={14} /> : <ArrowRight size={14} />}
                </span>
              </button>
            </li>
          )
        })}
      </ul>

      <div className="guide-foot">
        {allDone ? (
          <button type="button" className="btn primary sm" onClick={() => { onNavigate('chat'); onClose() }}>
            开始对话<ArrowRight />
          </button>
        ) : (
          <button type="button" className="guide-hide" onClick={hide}>不再显示</button>
        )}
        <span className="guide-foot-note">
          {signals.downloading > 0 ? <><LoaderCircle size={12} className="spin" />下载在后台继续</> : '完成状态自动记录'}
        </span>
      </div>
    </aside>
  )
}
