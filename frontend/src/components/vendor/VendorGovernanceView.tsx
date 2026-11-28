import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Shield,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ApiError,
  fetchAuditLogs,
  fetchMcpTools,
  updateVendorMcpPermission,
} from '../../lib/api';
import type { AuditLog, McpToolInfo } from '../../types/api';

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
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!vendor) return;
    setLoading(true);
    setError(null);
    try {
      const [auditData, toolData] = await Promise.all([
        fetchAuditLogs(vendor.id, 60),
        fetchMcpTools(),
      ]);
      setLogs(auditData);
      setTools(toolData.tools);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to load assistant activity.'
      );
    } finally {
      setLoading(false);
    }
  }, [vendor]);

  useEffect(() => {
    void load();
  }, [load]);

  const handlePermissionChange = async (next: 'read_only' | 'read_write') => {
    if (!vendor || !mcpKey || mcpKey.permission === next) return;
    setUpdating(true);
    setError(null);
    try {
      await updateVendorMcpPermission(vendor.id, next);
      await refreshMcpKey();
      setNotice(
        next === 'read_only'
          ? 'Assistant set to View-Only Mode. Store changes are now blocked.'
          : 'Assistant set to Full Operations Mode (changes still require your approval).'
      );
      setTimeout(() => setNotice(null), 4000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update permissions.');
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          AI Permissions &amp; Activity Log
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Control what actions your Store AI Assistant is allowed to perform and
          audit every operation.
        </p>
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

      {/* Assistant Access Control */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-5">
          <div className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-indigo-600" />
            <h2 className="text-sm font-bold text-slate-900">
              Assistant Permission Level
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Changes take effect immediately across all active assistant sessions.
          </p>

          <div className="mt-4 grid grid-cols-2 gap-3">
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
              <span className="block text-xs font-bold text-slate-900">
                View-Only Mode
              </span>
              <span className="mt-1 block text-[11px] text-slate-600">
                Can inspect orders, stock, and policies. All store edits blocked.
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
              <span className="block text-xs font-bold text-slate-900">
                Full Operations
              </span>
              <span className="mt-1 block text-[11px] text-slate-600">
                Can ship orders, update stock, and refund with your approval.
              </span>
            </button>
          </div>
        </div>

        {/* Enabled Capabilities */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-7">
          <h2 className="text-sm font-bold text-slate-900">
            Enabled Store Capabilities ({tools.length})
          </h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {tools.map((t) => (
              <span
                key={t.name}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium ${
                  t.access_level === 'write'
                    ? 'border-rose-200 bg-rose-50 text-rose-800'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                }`}
              >
                <span>{humanizeTool(t.name)}</span>
                <span className="text-[10px] font-bold uppercase opacity-70">
                  {t.access_level === 'write' ? 'Action' : 'Read'}
                </span>
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Activity Log */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="h-5 w-5 text-indigo-600" />
            <h2 className="text-sm font-bold text-slate-900">
              Recent Assistant Activity ({logs.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={load}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {loading && logs.length === 0 ? (
          <div className="flex justify-center py-10 text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
          </div>
        ) : logs.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-400">
            No assistant actions recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">Action</th>
                  <th className="px-3 py-2.5 font-semibold">Type</th>
                  <th className="px-3 py-2.5 font-semibold">Outcome</th>
                  <th className="px-3 py-2.5 font-semibold">Response Time</th>
                  <th className="px-3 py-2.5 font-semibold">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-semibold text-slate-900">
                      {humanizeTool(row.tool_name)}
                      {row.error_message && (
                        <p className="mt-0.5 max-w-md truncate font-normal text-rose-600">
                          {row.error_message}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          row.access_level === 'write'
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-sky-100 text-sky-700'
                        }`}
                      >
                        {row.access_level === 'write' ? 'Store Edit' : 'Read'}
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
                        {row.status === 'denied' ? 'Blocked' : row.status}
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
