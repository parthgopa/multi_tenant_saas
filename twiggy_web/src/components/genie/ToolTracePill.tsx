import { useState } from 'react'
import {
  HiMiniCheckCircle,
  HiMiniChevronDown,
  HiMiniChevronUp,
  HiMiniExclamationTriangle,
  HiMiniShieldCheck,
} from 'react-icons/hi2'
import { TbLoader2, TbTerminal2 } from 'react-icons/tb'
import type { GenieToolTrace } from '../../types/api'
import { Badge } from '../ui/Badge'

interface ToolTracePillProps {
  traces: GenieToolTrace[]
}

function summarizeArgs(args?: Record<string, unknown>): string {
  if (!args) return ''
  const entries = Object.entries(args).filter(
    ([, val]) => val !== undefined && val !== null && val !== '',
  )
  if (entries.length === 0) return ''
  return entries
    .slice(0, 4)
    .map(([key, val]) => {
      const serialized =
        typeof val === 'string'
          ? val.length > 24
            ? `${val.slice(0, 24)}…`
            : val
          : JSON.stringify(val)
      return `${key}=${serialized}`
    })
    .join(', ')
}

export function ToolTracePill({ traces }: ToolTracePillProps) {
  const [expanded, setExpanded] = useState(false)

  if (!traces || traces.length === 0) return null

  const uniqueNames = Array.from(new Set(traces.map((t) => t.tool))).slice(0, 2)
  const extraCount = Math.max(0, Array.from(new Set(traces.map((t) => t.tool))).length - 2)
  const hasRunning = traces.some((t) => t.status === 'running')
  const blockedCount = traces.filter((t) => t.blocked_by_gate || t.ok === false || t.status === 'error').length
  const totalLatency = traces.reduce((acc, t) => acc + (typeof t.latency_ms === 'number' ? t.latency_ms : 0), 0)

  const summaryNames =
    uniqueNames.join(' · ') + (extraCount > 0 ? ` · +${extraCount}` : '')

  return (
    <div className="mb-2.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors ${
          hasRunning
            ? 'border-primary/30 bg-surface-tint text-primary'
            : blockedCount > 0
              ? 'border-warning/35 bg-warning-container text-on-warning-container'
              : 'border-border-subtle bg-surface text-on-surface-muted hover:border-border-strong hover:text-on-surface'
        }`}
      >
        {hasRunning ? (
          <TbLoader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
        ) : blockedCount > 0 ? (
          <HiMiniExclamationTriangle className="h-3.5 w-3.5 shrink-0 text-warning" />
        ) : (
          <HiMiniShieldCheck className="h-3.5 w-3.5 shrink-0 text-success" />
        )}
        <span className="truncate">
          {traces.length} {traces.length === 1 ? 'check' : 'checks'} · {summaryNames}
        </span>
        {totalLatency > 0 && !hasRunning && (
          <span className="hidden sm:inline text-on-surface-muted/80 tabular-nums">
            · {Math.round(totalLatency)}ms
          </span>
        )}
        {expanded ? (
          <HiMiniChevronUp className="h-3.5 w-3.5 shrink-0 opacity-75" />
        ) : (
          <HiMiniChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" />
        )}
      </button>

      {expanded && (
        <div className="mt-2 overflow-hidden rounded-xl border border-border-subtle bg-surface">
          <div className="flex items-center gap-1.5 border-b border-border-subtle bg-surface-oat/60 px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-on-surface-muted">
            <TbTerminal2 className="h-3.5 w-3.5 text-primary" />
            <span>MCP Guardrail Trace</span>
          </div>
          <ul className="divide-y divide-border-subtle/70">
            {traces.map((trace, idx) => {
              const isRunning = trace.status === 'running'
              const isBlocked = Boolean(trace.blocked_by_gate) || trace.ok === false || trace.status === 'error'
              const argsSummary = summarizeArgs(trace.args)
              return (
                <li
                  key={trace.call_id ?? `${trace.tool}-${idx}`}
                  className="flex flex-col gap-1 px-3 py-2 text-[11px] sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-semibold text-on-surface">{trace.tool}</span>
                      {trace.error_code && (
                        <span className="rounded bg-error-container px-1.5 py-0.5 font-mono text-[10px] text-on-error-container">
                          {trace.error_code}
                        </span>
                      )}
                    </div>
                    {argsSummary && (
                      <p className="mt-0.5 truncate font-mono text-[10.5px] text-on-surface-muted" title={argsSummary}>
                        {argsSummary}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {typeof trace.latency_ms === 'number' && !isRunning && (
                      <span className="font-mono text-[10.5px] tabular-nums text-on-surface-muted">
                        {Math.round(trace.latency_ms)} ms
                      </span>
                    )}
                    {isRunning ? (
                      <Badge variant="primary" mono>
                        <TbLoader2 className="h-3 w-3 animate-spin" />
                        running
                      </Badge>
                    ) : isBlocked ? (
                      <Badge variant={trace.blocked_by_gate ? 'warning' : 'error'} mono>
                        <HiMiniExclamationTriangle className="h-3 w-3" />
                        blocked
                      </Badge>
                    ) : (
                      <Badge variant="success" mono>
                        <HiMiniCheckCircle className="h-3 w-3" />
                        ok
                      </Badge>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
