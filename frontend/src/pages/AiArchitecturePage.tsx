import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  Bot,
  Cpu,
  Database,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import {
  checkAllServicesHealth,
  fetchMcpTools,
  fetchRagStats,
  testHybridRag,
} from '../lib/api';
import type {
  McpToolInfo,
  RagStat,
  RagTestResponse,
  ServiceHealth,
} from '../types/api';

const PIPELINE_LAYERS = [
  {
    step: '01',
    name: 'Multi-Tenant Commerce API',
    tech: 'FastAPI • SQLAlchemy Async • WebSockets',
    desc: 'Row-level vendor_id isolation in PostgreSQL 17, multi-item orders, real-time customer WS notifications, and self-documenting /openapi.json.',
    icon: Database,
  },
  {
    step: '02',
    name: 'FastMCP Gateway + Hybrid RAG',
    tech: 'FastMCP Streamable HTTP • pgvector HNSW • tsvector GIN',
    desc: 'Dynamically translates OpenAPI specs into READ/WRITE MCP tools, enforces protocol-layer tenant RBAC, logs every call, and fuses 768-dim Gemini embeddings with keyword search via RRF.',
    icon: Server,
  },
  {
    step: '03',
    name: 'LangGraph Stateful Agent + HITL',
    tech: 'Gemini 2.5 Flash • AsyncPostgresSaver • Guardrails',
    desc: 'Cyclic state machine with persistent Postgres memory, interrupt_before=["write_tools"] human approval checkpoints, and <untrusted_data> XML prompt-injection defense.',
    icon: Bot,
  },
  {
    step: '04',
    name: 'Self-Hosted Langfuse Observability',
    tech: 'OpenTelemetry OTLP • ClickHouse • MinIO S3',
    desc: 'Full nested waterfalls for every agent turn, retriever, guardrail, and MCP tool span with PII/API-key masking and multi-turn session grouping.',
    icon: Activity,
  },
];

export function AiArchitecturePage() {
  const [services, setServices] = useState<ServiceHealth[]>([]);
  const [tools, setTools] = useState<McpToolInfo[]>([]);
  const [ragStats, setRagStats] = useState<RagStat[]>([]);
  const [toolFilter, setToolFilter] = useState<'all' | 'read' | 'write'>('all');
  const [loading, setLoading] = useState(true);

  // Live Hybrid RAG Interactive Tester
  const [ragMode, setRagMode] = useState<'knowledge' | 'tools'>('knowledge');
  const [ragQuery, setRagQuery] = useState('HK-CKW-001');
  const [ragRunning, setRagRunning] = useState(false);
  const [ragResult, setRagResult] = useState<RagTestResponse | null>(null);
  const [ragError, setRagError] = useState<string | null>(null);

  const loadTelemetry = useCallback(async () => {
    setLoading(true);
    const [healthRes, toolsRes, statsRes] = await Promise.allSettled([
      checkAllServicesHealth(),
      fetchMcpTools(),
      fetchRagStats(),
    ]);
    if (healthRes.status === 'fulfilled') setServices(healthRes.value);
    if (toolsRes.status === 'fulfilled') setTools(toolsRes.value.tools);
    if (statsRes.status === 'fulfilled') setRagStats(statsRes.value);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadTelemetry();
  }, [loadTelemetry]);

  const runRagDemo = async (
    customQuery?: string,
    customMode?: 'knowledge' | 'tools'
  ) => {
    const q = (customQuery ?? ragQuery).trim();
    const m = customMode ?? ragMode;
    if (!q) return;
    setRagQuery(q);
    setRagMode(m);
    setRagRunning(true);
    setRagError(null);
    try {
      const res = await testHybridRag({
        query: q,
        vendor_id: 4,
        mode: m,
        top_k: 4,
      });
      setRagResult(res);
    } catch (err) {
      setRagError(err instanceof Error ? err.message : 'Hybrid RAG query failed.');
    } finally {
      setRagRunning(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runRagDemo();
  };

  const filteredTools = tools.filter(
    (t) => toolFilter === 'all' || t.access_level === toolFilter
  );

  const onlineCount = services.filter((s) => s.online).length;

  return (
    <div className="mx-auto max-w-7xl space-y-8 px-4 py-8 pb-20 sm:px-6 lg:px-8">
      {/* Header */}
      <section className="rounded-2xl bg-slate-900 p-6 text-white shadow-sm sm:p-8">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-500/20 px-3 py-1 text-xs font-semibold text-indigo-200 ring-1 ring-indigo-400/30">
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI Systems Engineering Live Control Plane</span>
            </div>
            <h1 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">
              Multi-Tenant SaaS-to-Agent MCP Gateway Architecture
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-slate-300">
              Live technical telemetry behind NovaMarket: inspect real-time
              service health, test PostgreSQL Hybrid RAG (pgvector + tsvector
              RRF), browse dynamically generated MCP tools, and jump directly to
              Langfuse OTLP traces.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <a
              href="https://langfuse.merishiksha.com"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-500 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-indigo-400"
            >
              <Activity className="h-4 w-4" />
              <span>Open Live Langfuse Traces</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-4 py-2.5 text-xs font-semibold text-white hover:bg-white/20"
            >
              <span>Back to Storefront</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        {/* Live Microservice Health Strip */}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-400">
              Live Stack ({onlineCount}/{services.length || 3}):
            </span>
            {services.map((svc) => (
              <span
                key={svc.name}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-mono text-xs ${
                  svc.online
                    ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/30'
                    : 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-400/30'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    svc.online ? 'bg-emerald-400' : 'bg-rose-400'
                  }`}
                />
                {svc.name}
                {svc.latencyMs !== null && ` (${svc.latencyMs}ms)`}
              </span>
            ))}
          </div>
          <button
            type="button"
            onClick={loadTelemetry}
            disabled={loading}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/20"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Telemetry</span>
          </button>
        </div>
      </section>

      {/* 4-Layer Architecture Pipeline */}
      <section className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {PIPELINE_LAYERS.map((layer) => {
          const Icon = layer.icon;
          return (
            <div
              key={layer.step}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs"
            >
              <div className="flex items-center justify-between">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                  <Icon className="h-5 w-5" />
                </div>
                <span className="font-mono text-xs font-bold text-slate-400">
                  LAYER {layer.step}
                </span>
              </div>
              <h2 className="mt-3 text-sm font-bold text-slate-900">
                {layer.name}
              </h2>
              <p className="mt-1 font-mono text-[11px] font-semibold text-indigo-600">
                {layer.tech}
              </p>
              <p className="mt-2 text-xs leading-relaxed text-slate-600">
                {layer.desc}
              </p>
            </div>
          );
        })}
      </section>

      {/* Interactive Hybrid RAG Live Tester */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Search className="h-5 w-5 text-indigo-600" />
              <h2 className="text-base font-bold text-slate-900">
                Live Hybrid RAG Debugger (pgvector HNSW + PostgreSQL tsvector RRF)
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Demonstrate live why Hybrid Search beats naive vector-only RAG:
              test an exact SKU vs a conceptual policy question or dynamic tool
              routing intent.
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {ragStats.map((st, idx) => (
              <span
                key={`${st.doc_type}-${st.vendor_id}-${idx}`}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] text-slate-700"
              >
                <strong>{st.doc_count}</strong> {st.doc_type} (
                {st.vendor_id === null ? 'shared' : `V#${st.vendor_id}`})
              </span>
            ))}
          </div>
        </div>

        {/* Mode Toggle + Quick Presets */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-slate-100 p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setRagMode('knowledge')}
              className={`cursor-pointer rounded-md px-3 py-1 ${
                ragMode === 'knowledge'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600'
              }`}
            >
              Vendor Knowledge (Policies &amp; SKUs)
            </button>
            <button
              type="button"
              onClick={() => setRagMode('tools')}
              className={`cursor-pointer rounded-md px-3 py-1 ${
                ragMode === 'tools'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600'
              }`}
            >
              Dynamic OpenAPI Tool Router
            </button>
          </div>

          <button
            type="button"
            onClick={() => runRagDemo('HK-CKW-001', 'knowledge')}
            className="cursor-pointer rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            Exact SKU: HK-CKW-001
          </button>
          <button
            type="button"
            onClick={() =>
              runRagDemo(
                'Is there a fee if I open an air fryer and return it without defect?',
                'knowledge'
              )
            }
            className="cursor-pointer rounded-full border border-violet-200 bg-violet-50 px-3 py-1 text-[11px] font-semibold text-violet-700 hover:bg-violet-100"
          >
            Semantic Policy Query
          </button>
          <button
            type="button"
            onClick={() =>
              runRagDemo(
                'Customer wants money back for a delivered order',
                'tools'
              )
            }
            className="cursor-pointer rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100"
          >
            Tool Router: Refund Intent
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 flex gap-2">
          <input
            type="text"
            value={ragQuery}
            onChange={(e) => setRagQuery(e.target.value)}
            placeholder="Enter exact SKU (HK-APP-002), policy question, or tool intent..."
            className="flex-1 rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={ragRunning}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {ragRunning ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            <span>Run Hybrid Search</span>
          </button>
        </form>

        {ragError && (
          <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {ragError}
          </p>
        )}

        {ragResult && (
          <div className="mt-4 space-y-2.5">
            <p className="font-mono text-[11px] text-slate-500">
              {ragResult.embedding_model} • {ragResult.fusion}
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              {ragResult.results.map((hit, idx) => (
                <div
                  key={hit.source_key}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-bold text-slate-900">
                      #{idx + 1} {hit.title}
                    </span>
                    <span className="shrink-0 rounded bg-indigo-100 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-indigo-700">
                      {hit.doc_type}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-slate-600">
                    {hit.content}
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-2 font-mono text-[10px]">
                    <span className="rounded bg-violet-100 px-2 py-0.5 font-semibold text-violet-800">
                      semantic: {hit.semantic_score.toFixed(4)}
                    </span>
                    <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">
                      keyword: {hit.keyword_score.toFixed(4)}
                    </span>
                    <span className="rounded bg-emerald-100 px-2 py-0.5 font-bold text-emerald-800">
                      RRF: {hit.hybrid_rrf_score.toFixed(5)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Auto-Discovered OpenAPI -> MCP Tool Catalog */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <Wrench className="h-5 w-5 text-indigo-600" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Auto-Discovered OpenAPI → MCP Tools ({tools.length})
              </h2>
              <p className="text-xs text-slate-500">
                Dynamically ingested from /openapi.json with automatic READ vs
                WRITE RBAC &amp; LangGraph HITL classification.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {(['all', 'read', 'write'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setToolFilter(f)}
                className={`cursor-pointer rounded-lg px-3 py-1 text-xs font-bold uppercase ${
                  toolFilter === f
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">MCP Tool Name</th>
                <th className="px-3.5 py-2.5 font-semibold">Access / HITL</th>
                <th className="px-3.5 py-2.5 font-semibold">Downstream Route</th>
                <th className="hidden px-3.5 py-2.5 font-semibold md:table-cell">
                  Parameters
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {filteredTools.map((t) => (
                <tr key={t.name} className="hover:bg-slate-50">
                  <td className="px-3.5 py-2.5 font-mono font-semibold text-slate-900">
                    {t.name}
                  </td>
                  <td className="px-3.5 py-2.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                        t.access_level === 'write'
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-emerald-100 text-emerald-700'
                      }`}
                    >
                      {t.access_level === 'write' ? (
                        <>
                          <ShieldCheck className="h-3 w-3" />
                          WRITE (HITL)
                        </>
                      ) : (
                        <>
                          <Cpu className="h-3 w-3" />
                          READ (AUTO)
                        </>
                      )}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5 font-mono text-slate-600">
                    {t.http_method} {t.http_path}
                  </td>
                  <td className="hidden px-3.5 py-2.5 font-mono text-slate-500 md:table-cell">
                    {t.parameters.length ? t.parameters.join(', ') : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
