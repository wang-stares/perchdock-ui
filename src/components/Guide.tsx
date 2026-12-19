import { useCallback, useRef } from 'react'
import { ArrowRight, Boxes, Check, DownloadCloud, FolderTree, LoaderCircle, MessageSquareText } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { PageKey } from '../types'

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

/** 四步清单本身：完成状态全部由真实使用推导，不落盘。分区徽标与卡片共用这一份。 */
export function guideSteps(signals: GuideSignals): GuideStep[] {
  const external = signals.backend.includes('Ollama') || signals.backend.includes('Edge0')
  const modelCount = Math.max(signals.models, signals.loaded, signals.completedDownloads)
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
}

/** 进度：分区标题右侧的徽标与卡片顶部共用。 */
export function guideProgress(signals: GuideSignals): { finished: number; total: number } {
  const steps = guideSteps(signals)
  return { finished: steps.filter(step => step.done).length, total: steps.length }
}

/**
 * 上手清单：设置「更新与关于」里的一张卡片，四步按真实使用自动打勾。
 * 点一步就跳到对应页，并在目标控件外描一圈强调色指路；不弹浮层、不遮挡，也没有「不再显示」。
 */
export function GuideChecklist({ signals, onNavigate }: {
  signals: GuideSignals
  onNavigate: (page: PageKey) => void
}) {
  const steps = guideSteps(signals)
  const total = steps.length
  const finished = steps.filter(step => step.done).length
  const allDone = total > 0 && finished === total
  const ratio = total === 0 ? 0 : finished / total

  const beaconRef = useRef<HTMLElement | null>(null)
  const timerRef = useRef<number | null>(null)

  /**
   * 指一下要点的控件：只在它外面描一圈强调色，不加遮罩、不挡点击，2.4 秒后自己撤掉。
   * 计时器不随本组件卸载而清掉——点完一步就换页了，描边要落在新页面上；
   * 描边自己到点会撤，所以卸载时不必再清一遍。
   */
  const point = useCallback((targets: string[]) => {
    if (timerRef.current) { window.clearTimeout(timerRef.current); timerRef.current = null }
    beaconRef.current?.classList.remove(BEACON_CLASS)
    beaconRef.current = null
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
  }, [])

  return (
    <section className="settings-card guide-card" aria-label="上手清单">
      <div className="guide-progress">
        <span className="guide-eyebrow">{allDone ? '已完成' : finished === 0 ? '首次使用' : '进行中'}</span>
        <span className="guide-count">{finished} / {total}</span>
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
                onClick={() => { onNavigate(step.page); point(step.targets) }}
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
      <p className="guide-note">
        {signals.downloading > 0
          ? <><LoaderCircle size={12} className="spin" />下载在后台继续</>
          : '完成状态按真实使用自动记录'}
      </p>
    </section>
  )
}
