import type { ReactNode } from 'react'
import { Boxes, Compass, Cpu, DownloadCloud, MessageSquareText, PanelLeftClose, PanelLeftOpen, Settings2 } from 'lucide-react'
import type { PageKey } from '../types'
import { APP_VERSION } from '../version'
import { getRuntimeVersion } from '../api'

const items: { key: PageKey; label: string; icon: typeof Boxes }[] = [
  { key: 'library', label: '模型库', icon: Boxes },
  { key: 'models', label: '我的模型', icon: Cpu },
  { key: 'chat', label: '对话', icon: MessageSquareText },
  { key: 'downloads', label: '下载中心', icon: DownloadCloud },
]

const settingsItem = { key: 'settings' as const, label: '设置', icon: Settings2 }

type NavEntry = { key: PageKey; label: string; icon: typeof Boxes }

/** 导航项：底下一层常规文字，选中时强调色那一层在同一个位置淡入（不做滑块，不让高亮在空档里穿行）。 */
function NavItem({ item, active, collapsed, badge, onClick }: {
  item: NavEntry
  active: boolean
  collapsed: boolean
  badge?: ReactNode
  onClick: (origin: HTMLElement) => void
}) {
  const Icon = item.icon
  return (
    <button
      type="button"
      className={`nav-item ${active ? 'active' : ''}`}
      data-nav={item.key}
      onClick={event => onClick(event.currentTarget)}
      aria-current={active ? 'page' : undefined}
      title={collapsed ? item.label : undefined}
      aria-label={collapsed ? item.label : undefined}
      data-guide={`nav-${item.key}`}
    >
      <Icon className="nav-icon" />
      {!collapsed && <span>{item.label}</span>}
      {badge}
      <span className="nav-hi" aria-hidden>
        <Icon className="nav-icon" />
        {!collapsed && <span>{item.label}</span>}
      </span>
    </button>
  )
}

export function Rail({ page, onNavigate, runningDownloads, backend, onGuide, collapsed, onToggle }: {
  page: PageKey
  onNavigate: (page: PageKey, origin?: HTMLElement) => void
  runningDownloads: number
  backend: string
  onGuide: () => void
  /** 折叠成图标条。**没有拖拽调宽的边框**：宽度只有展开/折叠两档，不做连续调节。 */
  collapsed: boolean
  onToggle: () => void
}) {
  const shownVersion = getRuntimeVersion() || APP_VERSION
  const versionMismatch = !!getRuntimeVersion() && getRuntimeVersion() !== APP_VERSION

  const badge = runningDownloads > 0 ? <b className="nav-badge">{runningDownloads}</b> : undefined

  return (
    <aside className={`rail ${collapsed ? 'collapsed' : ''}`}>
      <div className="rail-head">
        {!collapsed && <div className="rail-label">工作台</div>}
        <button
          type="button"
          className="btn ghost icon sm rail-toggle"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={collapsed ? '展开工作台' : '收起工作台'}
          title={collapsed ? '展开工作台' : '收起工作台'}
        >
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </button>
      </div>
      <nav className="nav" aria-label="主导航">
        {items.map(item => (
          <NavItem
            key={item.key}
            item={item}
            active={page === item.key}
            collapsed={collapsed}
            badge={item.key === 'downloads' ? badge : undefined}
            onClick={origin => onNavigate(item.key, origin)}
          />
        ))}
      </nav>
      <div className="rail-spacer" />
      <nav className="nav nav-settings" aria-label="固定入口">
        <NavItem
          item={settingsItem}
          active={page === settingsItem.key}
          collapsed={collapsed}
          onClick={origin => onNavigate(settingsItem.key, origin)}
        />
      </nav>
      {!collapsed && (
        <div className="rail-card">
          <div className="rail-card-head"><i className="status-dot" />{backend === 'ollama' ? 'Ollama 在线' : '本地推理'}</div>
          <div className="rail-card-sub">模型与推理仅在本机运行</div>
        </div>
      )}
      <div className="rail-foot">
        {!collapsed && (
          <span title={versionMismatch ? `界面组件 v${APP_VERSION} 与后台内核 v${getRuntimeVersion()} 不一致` : undefined}>
            v{shownVersion}{versionMismatch ? ' !' : ''}
          </span>
        )}
        <button type="button" className="rail-tour" onClick={onGuide} title="上手清单" aria-label="打开上手清单">
          <Compass />
          {!collapsed && <span>上手</span>}
        </button>
        {!collapsed && <span>本地</span>}
      </div>
    </aside>
  )
}
