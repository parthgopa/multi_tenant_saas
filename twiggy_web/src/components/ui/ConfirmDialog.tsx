import { HiMiniExclamationTriangle, HiMiniXMark } from 'react-icons/hi2'
import { Button } from './Button'

interface ConfirmDialogProps {
  open: boolean
  title: string
  description: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'danger' | 'primary'
  loading?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-on-surface/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div className="w-full max-w-md animate-fade-up overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated shadow-[var(--shadow-float)]">
        <div className="flex items-start justify-between gap-3 border-b border-border-subtle bg-surface px-5 py-4">
          <div className="flex items-start gap-2.5">
            <span
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                tone === 'danger'
                  ? 'bg-error-container text-error'
                  : 'bg-surface-tint text-primary'
              }`}
            >
              <HiMiniExclamationTriangle className="h-4.5 w-4.5" />
            </span>
            <div>
              <h3
                id="confirm-dialog-title"
                className="font-headline text-[18px] font-semibold text-on-surface"
              >
                {title}
              </h3>
              <p className="mt-1 text-[13px] leading-relaxed text-on-surface-muted">
                {description}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close confirmation dialog"
            onClick={onCancel}
            disabled={loading}
            className="rounded-lg p-1 text-on-surface-muted hover:bg-surface-oat hover:text-on-surface"
          >
            <HiMiniXMark className="h-5 w-5" />
          </button>
        </div>

        <div className="flex items-center justify-end gap-2.5 bg-surface-elevated px-5 py-3.5">
          <Button variant="secondary" size="sm" onClick={onCancel} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            size="sm"
            loading={loading}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}
