import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

import { createPortal } from 'react-dom'

export function SettingRow({ id, name, description, children, className = '', labelledBy, describedBy }: {
  id?: string
  name: ReactNode
  description?: ReactNode
  children?: ReactNode
  className?: string
  labelledBy?: string
  describedBy?: string
}) {
  return (
    <div className={`setting-row ${className}`.trim()} id={id}>
      <div className="setting-copy">
        <div className="setting-name" id={labelledBy}>{name}</div>
        {description && <div className="setting-desc" id={describedBy}>{description}</div>}
      </div>
      {children && <div className="setting-control">{children}</div>}
    </div>
  )
}

export function NumberField({ id, label, value, min, max, unit, disabled = false, onCommit, describedBy, onValidityChange }: {
  id?: string
  label: string
  value: number
  min: number
  max: number
  unit?: string
  disabled?: boolean
  onCommit: (value: number) => void
  describedBy?: string
  onValidityChange?: (valid: boolean) => void
}) {
  const [draft, setDraft] = useState(String(value))
  const [error, setError] = useState('')
  const errorId = useId()
  const validityRef = useRef<boolean | null>(null)

  useEffect(() => {
    setDraft(String(value))
    setError('')
  }, [value])

  useEffect(() => {
    const valid = !error
    if (validityRef.current !== valid) {
      validityRef.current = valid
      onValidityChange?.(valid)
    }
  }, [error, onValidityChange])

  function commit() {
    const next = Number(draft)
    if (!Number.isFinite(next) || !Number.isInteger(next) || next < min || next > max) {
      setError(`请输入 ${min}–${max} 之间的整数`)
      onValidityChange?.(false)
      return
    }
    onValidityChange?.(true)
    setError('')
    setDraft(String(next))
    if (next !== value) onCommit(next)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.currentTarget.blur()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setDraft(String(value))
      setError('')
    }
  }

  return (
    <div className="settings-number-field">
      <input
        id={id}
        className="settings-input settings-number"
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={draft}
        disabled={disabled}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={[describedBy, error ? errorId : ''].filter(Boolean).join(' ') || undefined}
        onChange={event => { setDraft(event.target.value); if (error) setError('') }}
        onBlur={commit}
        onKeyDown={onKeyDown}
      />
      {unit && <span className="settings-unit">{unit}</span>}
      {error && <span className="settings-field-error" id={errorId} role="alert">{error}</span>}
    </div>
  )
}

export function ConfirmDialog({ open, title, detail, confirmLabel, cancelLabel = '取消', busy = false, danger = true, onConfirm, onCancel }: {
  open: boolean
  title: string
  detail: ReactNode
  confirmLabel: string
  cancelLabel?: string
  busy?: boolean
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const onCancelRef = useRef(onCancel)
  const busyRef = useRef(busy)
  const titleId = useId()
  const detailId = useId()
  onCancelRef.current = onCancel
  busyRef.current = busy

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancelRef.current?.focus()
    return () => { previous?.focus({ preventScroll: true }) }
  }, [open])

  if (!open) return null

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      if (!busyRef.current) onCancelRef.current()
      return
    }
    if (event.key !== 'Tab' || !dialogRef.current) return
    const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter(node => node.offsetParent !== null)
    if (focusable.length === 0) {
      event.preventDefault()
      dialogRef.current.focus()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return createPortal(
    <div className="confirm-scrim">
      <div
        ref={dialogRef}
        className="confirm-dialog settings-confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={detailId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="confirm-title" id={titleId}>{title}</div>
        <div className="confirm-detail" id={detailId}>{detail}</div>
        <div className="confirm-actions">
          <button ref={cancelRef} type="button" className="btn ghost sm" disabled={busy} onClick={onCancel}>{cancelLabel}</button>
          <button type="button" className={`btn sm ${danger ? 'danger' : 'primary'}`} disabled={busy} onClick={onConfirm}>
            {busy ? '处理中…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
