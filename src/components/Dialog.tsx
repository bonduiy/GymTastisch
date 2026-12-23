import { useEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'
import { Icon, type IconName } from './Icon'

/**
 * In-app replacements for the browser's confirm() and alert(). The native ones
 * look out of place in an installed app and show the page address as title.
 */
interface ConfirmRequest {
  kind: 'confirm'
  message: string
  confirmLabel?: string
  danger?: boolean
  resolve: (ok: boolean) => void
}

interface Toast {
  kind: 'toast'
  id: number
  message: string
  icon: IconName
  tone: 'ok' | 'error'
}

let current: ConfirmRequest | undefined
let toast: Toast | undefined
let toastTimer: ReturnType<typeof setTimeout> | undefined
let nextId = 1
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Ask a yes/no question in an in-app dialog. Resolves to true when confirmed. */
export function ask(message: string, opts: { confirmLabel?: string; danger?: boolean } = {}) {
  current?.resolve(false)
  return new Promise<boolean>((resolve) => {
    current = { kind: 'confirm', message, ...opts, resolve }
    emit()
  })
}

/** Show a short message at the top of the screen. */
export function notify(message: string, tone: Toast['tone'] = 'ok') {
  if (toastTimer) clearTimeout(toastTimer)
  toast = { kind: 'toast', id: nextId++, message, tone, icon: tone === 'ok' ? 'check' : 'x' }
  emit()
  toastTimer = setTimeout(() => {
    toast = undefined
    emit()
  }, 2800)
}

function close(ok: boolean) {
  const req = current
  current = undefined
  emit()
  req?.resolve(ok)
}

export function DialogHost() {
  const { t } = useI18n()
  const req = useSyncExternalStore(subscribe, () => current)
  const note = useSyncExternalStore(subscribe, () => toast)
  const okRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!req) return
    okRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [req])

  return createPortal(
    <>
      {req && (
        <div className="dialog-backdrop" onClick={() => close(false)}>
          <div
            className="dialog"
            role="alertdialog"
            aria-modal="true"
            aria-describedby="dialog-msg"
            onClick={(e) => e.stopPropagation()}
          >
            <p id="dialog-msg">{req.message}</p>
            <div className="dialog-actions">
              <button className="btn secondary" onClick={() => close(false)}>
                {t('cancel')}
              </button>
              <button
                ref={okRef}
                className={`btn ${req.danger ? 'danger' : 'primary'}`}
                onClick={() => close(true)}
              >
                {req.confirmLabel ?? t('ok')}
              </button>
            </div>
          </div>
        </div>
      )}
      {note && (
        <div key={note.id} className={`toast ${note.tone}`} role="status">
          <Icon name={note.icon} size={18} />
          <span>{note.message}</span>
        </div>
      )}
    </>,
    document.body,
  )
}
