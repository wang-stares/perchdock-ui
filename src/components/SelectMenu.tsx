import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

export interface SelectMenuOption {
  value: string
  label: string
}

const MENU_GAP = 4
const MENU_PAD = 8
const MENU_MAX_HEIGHT = 288
const MENU_MIN_HEIGHT = 120

interface MenuPosition {
  left: number
  top: number
  width: number
  maxHeight: number
}

/**
 * 设置页 / 字体库统一用的自绘下拉菜单：不用系统原生 <select>，弹出的列表与项目里其它浮层同一套样式。
 * 触发器是一颗按钮（combobox），菜单通过 portal 挂到 body 并用 fixed 定位，靠近窗口底部时自动向上展开；
 * 键盘：←→ 不处理，↑↓ 移动，Home / End 跳首尾，Enter / 空格选中，Esc 关闭并把焦点还给按钮，Tab 关闭。
 */
export function SelectMenu({ value, options, onChange, ariaLabel, disabled = false, size = 'md', className = '', id }: {
  value: string
  options: readonly SelectMenuOption[]
  onChange: (value: string) => void
  ariaLabel: string
  disabled?: boolean
  size?: 'md' | 'sm'
  className?: string
  id?: string
}) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [position, setPosition] = useState<MenuPosition | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const autoId = useId()
  const baseId = id ?? autoId.replace(/:/g, '')
  const listboxId = `${baseId}-listbox`
  const selectedIndex = Math.max(0, options.findIndex(option => option.value === value))
  const selected = options[selectedIndex]

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false)
    setActiveIndex(-1)
    setPosition(null)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }, [])

  const choose = useCallback((index: number) => {
    const option = options[index]
    if (!option) return
    if (option.value !== value) onChange(option.value)
    close(true)
  }, [options, value, onChange, close])

  // 选项改变（例如上层把该行禁用）时收起，避免菜单留在屏幕上。
  useEffect(() => {
    if (disabled && open) close(false)
  }, [disabled, open, close])

  // 打开时量一次触发器与菜单：下方空间不够就翻到上方，并夹在视口内。
  useLayoutEffect(() => {
    if (!open) return
    function place() {
      const trigger = triggerRef.current
      if (!trigger) return
      const rect = trigger.getBoundingClientRect()
      const menu = menuRef.current
      const natural = menu ? Math.min(menu.scrollHeight + MENU_PAD, MENU_MAX_HEIGHT) : Math.min(options.length * 34 + MENU_PAD, MENU_MAX_HEIGHT)
      const below = window.innerHeight - rect.bottom - MENU_GAP - MENU_PAD
      const above = rect.top - MENU_GAP - MENU_PAD
      const openUp = below < natural && above > below
      const room = Math.max(MENU_MIN_HEIGHT, Math.min(MENU_MAX_HEIGHT, openUp ? above : below))
      const height = Math.min(natural, room)
      const width = Math.max(rect.width, 0)
      const left = Math.max(MENU_PAD, Math.min(rect.left, window.innerWidth - width - MENU_PAD))
      const top = openUp ? Math.max(MENU_PAD, rect.top - MENU_GAP - height) : rect.bottom + MENU_GAP
      setPosition({ left, top, width, maxHeight: room })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, options.length])

  // 点菜单外任意处收起（不抢焦点）。
  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      close(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open, close])

  // 键盘移动高亮项时把它滚进菜单视口。
  useEffect(() => {
    if (!open || activeIndex < 0) return
    document.getElementById(`${listboxId}-opt-${activeIndex}`)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex, listboxId])

  function openMenu(initialIndex: number) {
    setActiveIndex(initialIndex)
    setOpen(true)
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return
    const key = event.key
    if (!open) {
      if (key === 'ArrowDown') { event.preventDefault(); openMenu(selectedIndex) }
      else if (key === 'ArrowUp') { event.preventDefault(); openMenu(Math.max(0, (selectedIndex < 0 ? options.length : selectedIndex) - 1)) }
      else if (key === 'Enter' || key === ' ') { event.preventDefault(); openMenu(selectedIndex) }
      return
    }
    switch (key) {
      case 'ArrowDown':
        event.preventDefault()
        setActiveIndex(index => Math.min(options.length - 1, (index < 0 ? selectedIndex : index) + 1))
        break
      case 'ArrowUp':
        event.preventDefault()
        setActiveIndex(index => Math.max(0, (index < 0 ? selectedIndex : index) - 1))
        break
      case 'Home':
        event.preventDefault()
        setActiveIndex(0)
        break
      case 'End':
        event.preventDefault()
        setActiveIndex(options.length - 1)
        break
      case 'Enter':
      case ' ':
        event.preventDefault()
        choose(activeIndex >= 0 ? activeIndex : selectedIndex)
        break
      case 'Escape':
        event.preventDefault()
        event.stopPropagation()
        close(true)
        break
      case 'Tab':
        close(false)
        break
      default:
        if (key.length === 1 && key.trim()) {
          const needle = key.toLowerCase()
          const start = activeIndex < 0 ? selectedIndex : activeIndex
          for (let step = 1; step <= options.length; step += 1) {
            const index = (start + step) % options.length
            if (options[index].label.toLowerCase().startsWith(needle)) {
              setActiveIndex(index)
              break
            }
          }
        }
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        aria-activedescendant={open && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined}
        disabled={disabled}
        className={`ps-select-trigger is-${size}${open ? ' is-open' : ''}${className ? ` ${className}` : ''}`}
        onClick={() => (open ? close(true) : openMenu(selectedIndex))}
        onKeyDown={onKeyDown}
      >
        <span className="ps-select-value">{selected?.label ?? value}</span>
        <ChevronDown size={size === 'sm' ? 12 : 14} className="ps-select-chevron" aria-hidden />
      </button>
      {open && position && createPortal(
        <div
          ref={menuRef}
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className={`ps-select-menu is-${size}`}
          style={{ left: position.left, top: position.top, width: position.width, maxHeight: position.maxHeight }}
          onMouseDown={event => event.preventDefault()}
        >
          {options.map((option, index) => {
            const isSelected = index === selectedIndex
            const isActive = index === activeIndex
            return (
              <div
                key={option.value}
                id={`${listboxId}-opt-${index}`}
                role="option"
                aria-selected={isSelected}
                className={`ps-select-option${isActive ? ' is-active' : ''}${isSelected ? ' is-selected' : ''}`}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(index)}
              >
                <span className="ps-select-option-label">{option.label}</span>
                {isSelected && <Check size={13} aria-hidden />}
              </div>
            )
          })}
        </div>,
        document.body,
      )}
    </>
  )
}