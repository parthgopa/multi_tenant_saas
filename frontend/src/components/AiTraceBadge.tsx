import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Search,
  Wrench,
} from 'lucide-react';
import type { AiTelemetry } from '../types/api';

interface Props {
  telemetry?: AiTelemetry | null;
  compact?: boolean;
}

export function AiTraceBadge({ telemetry, compact = false }: Props) {
  const [expanded, setExpanded] = useState(false);

  if (!telemetry) return null;

  const toolCount = telemetry.tools_invoked?.length ?? 0;

  return (
    <div className="mt-2 border-t border-slate-200/80 pt-1.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex cursor-pointer flex-wrap items-center gap-1.5 text-[10px] font-medium text-slate-500 transition hover:text-indigo-700"
      >
        <Clock className="h-3 w-3 text-indigo-500" />
        <span className="font-mono font-semibold text-slate-700">
          {telemetry.latency_ms}ms
        </span>
        {toolCount > 0 && (
          <>
            <span>•</span>
            <span className="font-semibold text-indigo-600">
              {toolCount} {toolCount === 1 ? 'function' : 'functions'} executed
            </span>
          </>
        )}
        {!compact && telemetry.langfuse_traced && (
          <>
            <span>•</span>
            <span className="text-emerald-700">Langfuse Traced</span>
          </>
        )}
        {expanded ? (
          <ChevronUp className="h-3 w-3" />
        ) : (
          <ChevronDown className="h-3 w-3" />
        )}
      </button>

      {expanded && (
        <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-white p-2.5 text-[11px] text-slate-700">
          {toolCount > 0 ? (
            <div>
              <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Functions Executed
              </p>
              <div className="flex flex-wrap gap-1.5">
                {telemetry.tools_invoked.map((t) => (
                  <span
                    key={t.name}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      t.type === 'retriever'
                        ? 'border-violet-200 bg-violet-50 text-violet-700'
                        : t.type === 'write_tool'
                          ? 'border-rose-200 bg-rose-50 text-rose-700'
                          : 'border-sky-200 bg-sky-50 text-sky-700'
                    }`}
                  >
                    {t.type === 'retriever' ? (
                      <Search className="h-2.5 w-2.5" />
                    ) : (
                      <Wrench className="h-2.5 w-2.5" />
                    )}
                    <span>{t.name}</span>
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-slate-500">
              Answered directly from conversation context.
            </p>
          )}

          {telemetry.langfuse_traced && (
            <div className="flex items-center justify-between border-t border-slate-100 pt-1.5 text-[10px] text-slate-500">
              <span>Live trace exported to Langfuse</span>
              <a
                href="https://langfuse.merishiksha.com"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 font-semibold text-indigo-600 hover:underline"
              >
                <span>Inspect Trace</span>
                <ExternalLink className="h-2.5 w-2.5" />
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
