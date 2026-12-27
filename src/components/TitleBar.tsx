import type { PageKey } from '../types'
import { WindowControls } from './WindowControls'

const labels: Record<PageKey, string> = {
  library: '模型库',
  models: '我的模型',
  chat: '对话',
  stats: '统计',
  downloads: '下载中心',
  settings: '设置',
}

/**
 * 标题栏只是一条拖拽带：中间是页名，右边是窗口按钮；品牌标在胶囊导航里。
 * 5.1.0 起办公与编程合并成统一 Agent，左上角不再有形态切换开关。
 */
export function TitleBar({ page }: { page: PageKey }) {
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-spacer" aria-hidden />
      <div className="titlebar-page" data-tauri-drag-region>
        <span className="page-label" key={page}>{labels[page]}</span>
      </div>
      <WindowControls />
    </header>
  )
}