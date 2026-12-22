import { HiMiniChatBubbleLeftRight, HiMiniPlus, HiMiniTrash, HiMiniXMark } from 'react-icons/hi2'
import { TbClock } from 'react-icons/tb'
import { formatRelativeTime } from '../../lib/format'
import type { GenieSessionSummary } from '../../types/api'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'

interface RecentChatsDrawerProps {
  open: boolean
  sessions: GenieSessionSummary[]
  activeSessionId: string | null
  onSelect: (id: string) => void
  onNewChat: () => void
  onDelete?: (session: GenieSessionSummary) => void
  onClose: () => void
}

export function RecentChatsDrawer({
  open,
  sessions,
  activeSessionId,
  onSelect,
  onNewChat,
  onDelete,
  onClose,
}: RecentChatsDrawerProps) {
  if (!open) return null

  return (
    <div className="fixed inset-0 z-[70] flex justify-start">
      <button
        type="button"
        aria-label="Close recent chats backdrop"
        onClick={onClose}
        className="absolute inset-0 bg-on-surface/30 backdrop-blur-[1px]"
      />
      <aside className="relative z-10 flex h-full w-full max-w-sm flex-col border-r border-border-subtle bg-surface-elevated shadow-[var(--shadow-float)] animate-fade-up">
        <div className="flex items-center justify-between border-b border-border-subtle bg-surface px-5 py-4">
          <div className="flex items-center gap-2">
            <HiMiniChatBubbleLeftRight className="h-5 w-5 text-primary" />
            <div>
              <h2 className="font-headline text-[18px] font-semibold text-on-surface">
                Recent Chats
              </h2>
              <p className="text-[11.5px] text-on-surface-muted">
                {sessions.length} persisted {sessions.length === 1 ? 'session' : 'sessions'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close recent chats"
            className="rounded-lg p-1.5 text-on-surface-muted hover:bg-surface-oat hover:text-on-surface"
          >
            <HiMiniXMark className="h-5 w-5" />
          </button>
        </div>

        <div className="border-b border-border-subtle bg-surface/60 px-4 py-3">
          <Button
            variant="primary"
            size="sm"
            className="w-full"
            onClick={() => {
              onNewChat()
              onClose()
            }}
          >
            <HiMiniPlus className="h-4 w-4" />
            New Genie Chat
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-3 scrollbar-thin">
          {sessions.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-6 py-12 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-oat text-on-surface-muted">
                <HiMiniChatBubbleLeftRight className="h-6 w-6" />
              </div>
              <p className="mt-3 text-[13.5px] font-semibold text-on-surface">No conversations yet</p>
              <p className="mt-1 text-[12px] text-on-surface-muted">
                Start chatting with Twiggy Genie to save meal sessions and live order tracking.
              </p>
            </div>
          ) : (
            <ul className="space-y-1.5">
              {sessions.map((s) => {
                const isActive = s.id === activeSessionId
                return (
                  <li key={s.id}>
                    <div
                      className={`group flex items-start gap-1.5 rounded-xl border px-3 py-2.5 transition-colors ${
                        isActive
                          ? 'border-primary/40 bg-surface-tint text-on-surface'
                          : 'border-transparent bg-transparent hover:border-border-subtle hover:bg-surface-oat/70'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelect(s.id)
                          onClose()
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="line-clamp-1 text-[13px] font-semibold text-on-surface">
                            {s.title || 'Untitled chat'}
                          </p>
                          {s.pending_confirmation_id && (
                            <Badge variant={s.pending_high_value ? 'warning' : 'primary'} className="shrink-0">
                              Pending
                            </Badge>
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-on-surface-muted">
                          <TbClock className="h-3 w-3 shrink-0" />
                          <span className="font-mono tabular-nums">
                            {formatRelativeTime(s.updated_at || s.created_at)}
                          </span>
                        </div>
                      </button>
                      {onDelete && (
                        <button
                          type="button"
                          aria-label={`Delete chat ${s.title || 'Untitled chat'}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            onDelete(s)
                          }}
                          className="shrink-0 rounded-lg p-1.5 text-on-surface-muted hover:bg-error-container hover:text-error"
                        >
                          <HiMiniTrash className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  )
}
