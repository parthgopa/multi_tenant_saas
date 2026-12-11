import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Shield,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ApiError,
  fetchAuditLogs,
  fetchMcpTools,
  fetchRagStats,
  triggerRagReindex,
  updateVendorMcpPermission,
} from '../../lib/api';
import type { AuditLog, McpToolInfo, RagStat } from '../../types/api';

type LogFilter = 'all' | 'success' | 'denied' | 'error';

function humanizeTool(name: string): string {
  return name
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function VendorGovernanceView() {
  const { vendor, mcpKey, refreshMcpKey } = useAuth();
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [tools, setTools] = useState<McpToolInfo[]>([]);
  const [ragStats, setRagStats] = useState<RagStat[]>([]);
  const [logFilter, setLogFilter] = useState<LogFilter>('all');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!vendor) return;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const [auditData, toolData, statsData] = await Promise.all([
          fetchAuditLogs(vendor.id, 60),
          fetchMcpTools(),
          fetchRagStats().catch(() => [] as RagStat[]),
        ]);
        setLogs(auditData);
        setTools(toolData.tools);
        setRagStats(statsData);
      } catch (err) {
        if (!silent) {
          setError(
            err instanceof ApiError
              ? err.message
              : 'Unable to load governance telemetry.'
          );
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [vendor]
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => void load(true), 5000);
    return () => clearInterval(timer);
  }, [autoRefresh, load]);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 4000);
  };

  const handlePermissionChange = async (next: 'read_only' | 'read_write') => {
    if (!vendor || !mcpKey || mcpKey.permission === next) return;
    setUpdating(true);
    setError(null);
    try {
      await updateVendorMcpPermission(vendor.id, next);
      await refreshMcpKey();
      flash(
        next === 'read_only'
          ? 'MCP Gateway RBAC set to READ_ONLY. All mutating write tools are now enforced blocked at protocol level.'
          : 'MCP Gateway RBAC set to READ_WRITE (LangGraph HITL approval still required before write execution).'
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update RBAC.');
    } finally {
      setUpdating(false);
    }
  };

  const handleReindex = async () => {
    setReindexing(true);
    setError(null);
    try {
      const res = await triggerRagReindex();
      await load();
      if (res) {
        flash(
          `pgvector re-index complete: ${res.total_documents} total vectors (${res.newly_embedded} newly embedded, ${res.skipped_unchanged} cached).`
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Re-index failed.');
    } finally {
      setReindexing(false);
    }
  };

  const copyApiKey = async () => {
    if (!mcpKey?.api_key) return;
    try {
      await navigator.clipboard.writeText(mcpKey.api_key);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const vendorStats = useMemo(
    () =>
      ragStats.filter(
        (s) => s.vendor_id === vendor?.id || s.vendor_id === null
      ),
    [ragStats, vendor]
  );

  const totalVendorVectors = useMemo(
    () => vendorStats.reduce((sum, s) => sum + s.doc_count, 0),
    [vendorStats]
  );

  const readTools = useMemo(
    () => tools.filter((t) => t.access_level !== 'write'),
    [tools]
  );
  const writeTools = useMemo(
    () => tools.filter((t) => t.access_level === 'write'),
    [tools]
  );

  const logCounts = useMemo(() => {
    const c = { all: logs.length, success: 0, denied: 0, error: 0 };
    logs.forEach((l) => {
      if (l.status === 'success') c.success += 1;
      else if (l.status === 'denied') c.denied += 1;
      else c.error += 1;
    });
    return c;
  }, [logs]);

  const filteredLogs = useMemo(
    () =>
      logFilter === 'all' ? logs : logs.filter((l) => l.status === logFilter),
    [logs, logFilter]
  );

  return (
    <div className="space-y-6">
      {/* Executive Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-slate-900">
              MCP Gateway &amp; AI Governance
            </h1>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 font-mono text-[11px] font-bold text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              Streamable HTTP /mcp
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Protocol-level multi-tenant RBAC, zero-wrapper OpenAPI → MCP tool
            discovery, 768-dim pgvector Hybrid RAG, and live Langfuse tracing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/ai-architecture"
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Test Hybrid RAG</span>
          </Link>
          <a
            href="https://langfuse.merishiksha.com"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-slate-800"
          >
            <span>Open Live Langfuse Traces</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {/* 4-KPI Governance Strip */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Active MCP RBAC</span>
            <Lock className="h-4 w-4 text-indigo-600" />
          </div>
          <p
            className={`mt-2 font-mono text-lg font-extrabold uppercase ${
              mcpKey?.permission === 'read_only'
                ? 'text-amber-600'
                : 'text-emerald-700'
            }`}
          >
            {mcpKey?.permission || '—'}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Tenant-scoped to vendor_id={vendor?.id}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Discovered MCP Tools</span>
            <Wrench className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-2 font-mono text-lg font-extrabold text-slate-900">
            {tools.length} Tools
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {readTools.length} Read • {writeTools.length} Write (HITL Gated)
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>pgvector Hybrid Index</span>
            <Database className="h-4 w-4 text-violet-600" />
          </div>
          <p className="mt-2 font-mono text-lg font-extrabold text-slate-900">
            {totalVendorVectors} Vectors
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            768-dim HNSW + tsvector GIN + RRF
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>MCP Audit Trail</span>
            <Activity className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 font-mono text-lg font-extrabold text-slate-900">
            {logCounts.all} Calls
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            <span className="font-semibold text-emerald-700">
              {logCounts.success} allowed
            </span>{' '}
            •{' '}
            <span className="font-semibold text-amber-700">
              {logCounts.denied} RBAC blocked
            </span>
          </p>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <AlertCircle className="h-4 w-4 text-rose-600" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}

      {/* Row 1: MCP Key + Live RBAC Toggle & pgvector Index Control */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-indigo-600" />
              <h2 className="text-sm font-bold text-slate-900">
                Live Protocol-Level RBAC Enforcement
              </h2>
            </div>
            <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
              Header: X-MCP-API-Key
            </span>
          </div>

          {mcpKey && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-900 px-3.5 py-2.5 text-white">
              <div className="flex min-w-0 items-center gap-2">
                <KeyRound className="h-4 w-4 shrink-0 text-indigo-400" />
                <code className="truncate font-mono text-xs font-semibold text-emerald-300">
                  {mcpKey.api_key}
                </code>
              </div>
              <button
                type="button"
                onClick={copyApiKey}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
              >
                {copied ? (
                  <Check className="h-3 w-3 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              disabled={updating || !mcpKey}
              onClick={() => handlePermissionChange('read_only')}
              className={`cursor-pointer rounded-xl border p-3.5 text-left transition ${
                mcpKey?.permission === 'read_only'
                  ? 'border-amber-500 bg-amber-50 ring-2 ring-amber-500/20'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <span className="block font-mono text-xs font-extrabold text-slate-900">
                read_only
              </span>
              <span className="mt-1 block text-[11px] leading-relaxed text-slate-600">
                Gateway hard-blocks all POST/PATCH/DELETE tools and logs a{' '}
                <strong>DENIED</strong> audit row.
              </span>
            </button>

            <button
              type="button"
              disabled={updating || !mcpKey}
              onClick={() => handlePermissionChange('read_write')}
              className={`cursor-pointer rounded-xl border p-3.5 text-left transition ${
                mcpKey?.permission === 'read_write'
                  ? 'border-indigo-600 bg-indigo-50 ring-2 ring-indigo-600/20'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <span className="block font-mono text-xs font-extrabold text-slate-900">
                read_write
              </span>
              <span className="mt-1 block text-[11px] leading-relaxed text-slate-600">
                Write tools permitted only after passing LangGraph{' '}
                <strong>HITL Approval</strong>.
              </span>
            </button>
          </div>
        </div>

        {/* pgvector Hybrid RAG Index */}
        <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-6">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="h-5 w-5 text-violet-600" />
                <h2 className="text-sm font-bold text-slate-900">
                  pgvector Hybrid RAG Index (768-dim)
                </h2>
              </div>
              <button
                type="button"
                disabled={reindexing}
                onClick={handleReindex}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-violet-700 disabled:opacity-50"
              >
                {reindexing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>Re-index Knowledge</span>
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Fuses <code>gemini-embedding-001</code> HNSW cosine similarity +
              PostgreSQL <code>tsvector</code> GIN full-text search via RRF,
              strictly partitioned by <code>WHERE vendor_id = {vendor?.id}</code>.
            </p>

            <div className="mt-4 grid grid-cols-3 gap-2.5">
              {vendorStats.map((s) => (
                <div
                  key={`${s.vendor_id ?? 'global'}-${s.doc_type}`}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-center"
                >
                  <p className="font-mono text-xl font-extrabold text-slate-900">
                    {s.doc_count}
                  </p>
                  <p className="mt-0.5 text-[11px] font-bold capitalize text-slate-700">
                    {s.doc_type.replace('_', ' ')}s
                  </p>
                  <p className="text-[10px] text-slate-400">
                    {s.vendor_id === null ? 'Global Router' : `Tenant #${s.vendor_id}`}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <p className="mt-4 border-t border-slate-100 pt-2.5 text-[11px] text-slate-500">
            SHA-256 content-hash caching skips unchanged documents on re-index and
            auto-prunes deleted catalog entries.
          </p>
        </div>
      </div>

      {/* Auto-Discovered OpenAPI -> MCP Tools (Grouped Read vs Write) */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Auto-Discovered OpenAPI → MCP Tools ({tools.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Compiled dynamically from FastAPI&apos;s <code>/openapi.json</code>{' '}
              at gateway startup — zero hand-written REST wrappers.
            </p>
          </div>
          <span className="rounded-full bg-slate-100 px-2.5 py-1 font-mono text-[10px] font-semibold text-slate-600">
            Solves the N×M AI Integration Problem
          </span>
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/30 p-3.5">
            <p className="mb-2.5 text-[11px] font-extrabold uppercase tracking-wider text-emerald-800">
              Read Tools — Auto-Executed ({readTools.length})
            </p>
            <div className="flex flex-wrap gap-1.5">
              {readTools.map((t) => (
                <span
                  key={t.name}
                  title={`${t.http_method} ${t.http_path} — ${t.summary}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-xs font-medium text-emerald-900"
                >
                  <span className="font-mono text-[10px] font-bold text-emerald-600">
                    {t.http_method}
                  </span>
                  <span className="font-mono text-[11px] font-semibold">
                    {t.name}
                  </span>
                </span>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-rose-200/80 bg-rose-50/30 p-3.5">
            <p className="mb-2.5 text-[11px] font-extrabold uppercase tracking-wider text-rose-800">
              Write Tools — HITL &amp; RBAC Gated ({writeTools.length})
            </p>
            <div className="flex flex-wrap gap-1.5">
              {writeTools.map((t) => (
                <span
                  key={t.name}
                  title={`${t.http_method} ${t.http_path} — ${t.summary}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-xs font-medium text-rose-900"
                >
                  <span className="font-mono text-[10px] font-bold text-rose-600">
                    {t.http_method}
                  </span>
                  <span className="font-mono text-[11px] font-semibold">
                    {t.name}
                  </span>
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Live MCP Gateway Audit Log */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <Activity className="h-5 w-5 text-indigo-600" />
            <h2 className="text-sm font-bold text-slate-900">
              Live MCP Gateway Audit Log
            </h2>
            <div className="ml-1 flex flex-wrap gap-1">
              {(
                [
                  { id: 'all', label: `All (${logCounts.all})` },
                  { id: 'success', label: `Allowed (${logCounts.success})` },
                  { id: 'denied', label: `Blocked (${logCounts.denied})` },
                  ...(logCounts.error > 0
                    ? [{ id: 'error' as LogFilter, label: `Error (${logCounts.error})` }]
                    : []),
                ] as Array<{ id: LogFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setLogFilter(tab.id)}
                  className={`cursor-pointer rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                    logFilter === tab.id
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                autoRefresh
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-slate-200 bg-white text-slate-600'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  autoRefresh ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                }`}
              />
              <span>Live 5s</span>
            </button>
            <button
              type="button"
              onClick={() => load()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {loading && logs.length === 0 ? (
          <div className="flex justify-center py-10 text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
          </div>
        ) : filteredLogs.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-400">
            No matching MCP tool executions recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3 py-2.5">MCP Tool</th>
                  <th className="px-3 py-2.5">Arguments</th>
                  <th className="px-3 py-2.5">Access</th>
                  <th className="px-3 py-2.5">Outcome</th>
                  <th className="px-3 py-2.5">Latency</th>
                  <th className="px-3 py-2.5">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLogs.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5">
                      <span className="block font-semibold text-slate-900">
                        {humanizeTool(row.tool_name)}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {row.tool_name}
                      </span>
                      {row.error_message && (
                        <p className="mt-0.5 max-w-sm truncate font-normal text-rose-600">
                          {row.error_message}
                        </p>
                      )}
                    </td>
                    <td className="max-w-xs px-3 py-2.5">
                      <code className="block truncate rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-700">
                        {row.arguments && Object.keys(row.arguments).length > 0
                          ? JSON.stringify(row.arguments)
                          : '{}'}
                      </code>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          row.access_level === 'write'
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-sky-100 text-sky-700'
                        }`}
                      >
                        {row.access_level}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          row.status === 'success'
                            ? 'bg-emerald-100 text-emerald-700'
                            : row.status === 'denied'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-rose-100 text-rose-700'
                        }`}
                      >
                        {row.status === 'denied' ? 'Blocked (RBAC)' : row.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-slate-600">
                      {row.latency_ms}ms
                    </td>
                    <td className="px-3 py-2.5 text-slate-500">
                      {row.created_at
                        ? new Date(row.created_at).toLocaleTimeString()
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
