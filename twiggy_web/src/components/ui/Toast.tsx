import React, { useEffect } from 'react'
import { HiMiniCheckCircle, HiMiniExclamationTriangle, HiMiniInformationCircle, HiMiniXMark } from 'react-icons/hi2'

export interface ToastMessage {
  id: string
  tone: 'success' | 'error' | 'info'
  text: string
}

export function Toast({ toast, onDismiss }: { toast: ToastMessage | null; onDismiss: () => void }) {
  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(onDismiss, 4200)
    return () => window.clearTimeout(t)
  }, [toast, onDismiss])

  if (!toast) return null

  const iconMap: Record<ToastMessage['tone'], React.ReactNode> = {
    success: <HiMiniCheckCircle className="h-4 w-4 text-success shrink-0" />,
    error: <HiMiniExclamationTriangle className="h-4 w-4 text-error shrink-0" />,
    info: <HiMiniInformationCircle className="h-4 w-4 text-primary shrink-0" />,
  }

  return (
    <div className="fixed top-[4.5rem] right-4 sm:top-20 sm:right-5 z-[95] max-w-sm animate-fade-up pointer-events-auto">
      <div
        role="status"
        className="flex items-center gap-2.5 rounded-xl border border-border-strong bg-surface-elevated px-4 py-3 text-[13px] font-medium text-on-surface shadow-[var(--shadow-float)]"
      >
        {iconMap[toast.tone]}
        <span className="flex-1">{toast.text}</span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="text-on-surface-muted hover:text-on-surface"
        >
          <HiMiniXMark className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
