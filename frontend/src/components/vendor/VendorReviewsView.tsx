import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Star,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ApiError,
  deleteVendorReview,
  fetchVendorReviews,
  fetchVendorReviewSummary,
  moderateVendorReview,
  replyToVendorReview,
  triggerRagReindex,
} from '../../lib/api';
import { resolveImageUrl } from '../../lib/format';
import type { VendorReviewItem, VendorReviewSummary } from '../../types/api';

interface Props {
  onAskAi?: (prompt: string) => void;
}

type FilterTab = 'all' | 'unanswered' | 'negative' | 'neutral' | 'positive';

const PAGE_SIZE = 20;

const SENTIMENT_STYLE: Record<string, string> = {
  positive: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  neutral: 'bg-amber-50 text-amber-800 border-amber-200',
  negative: 'bg-rose-50 text-rose-700 border-rose-200',
};

function renderStars(rating: number) {
  return (
    <div className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={`h-3.5 w-3.5 ${
            n <= rating
              ? 'fill-amber-400 text-amber-400'
              : 'fill-slate-100 text-slate-300'
          }`}
        />
      ))}
    </div>
  );
}

export function VendorReviewsView({ onAskAi }: Props) {
  const { token } = useAuth();

  const [summary, setSummary] = useState<VendorReviewSummary | null>(null);
  const [reviews, setReviews] = useState<VendorReviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [selectedProductId, setSelectedProductId] = useState<number | null>(null);
  const [selectedProductName, setSelectedProductName] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Inline reply state
  const [replyingId, setReplyingId] = useState<number | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [savingReply, setSavingReply] = useState(false);

  // Moderation & delete state
  const [busyId, setBusyId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<VendorReviewItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const buildQueryParams = useCallback(
    (offset: number) => ({
      product_id: selectedProductId ?? undefined,
      sentiment:
        activeTab === 'positive' ||
        activeTab === 'neutral' ||
        activeTab === 'negative'
          ? activeTab
          : undefined,
      unanswered_only: activeTab === 'unanswered' ? true : undefined,
      limit: PAGE_SIZE,
      offset,
    }),
    [activeTab, selectedProductId]
  );

  const loadSummary = useCallback(async () => {
    if (!token) return;
    const s = await fetchVendorReviewSummary(token);
    setSummary(s);
  }, [token]);

  const loadInitial = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const [s, list] = await Promise.all([
        fetchVendorReviewSummary(token),
        fetchVendorReviews(token, buildQueryParams(0)),
      ]);
      setSummary(s);
      setReviews(list);
      setHasMore(list.length === PAGE_SIZE);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load store reviews and sentiment.'
      );
    } finally {
      setLoading(false);
    }
  }, [token, buildQueryParams]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const handleLoadMore = async () => {
    if (!token || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await fetchVendorReviews(token, buildQueryParams(reviews.length));
      setReviews((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        const merged = [...prev];
        next.forEach((item) => {
          if (!seen.has(item.id)) merged.push(item);
        });
        return merged;
      });
      setHasMore(next.length === PAGE_SIZE);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load more reviews.');
    } finally {
      setLoadingMore(false);
    }
  };

  const filteredReviews = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return reviews;
    return reviews.filter(
      (r) =>
        r.product_name.toLowerCase().includes(q) ||
        r.product_sku.toLowerCase().includes(q) ||
        r.customer_name.toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q) ||
        r.comment.toLowerCase().includes(q) ||
        r.sentiment_tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [reviews, searchQuery]);

  const handleOpenReply = (r: VendorReviewItem) => {
    setReplyingId(r.id);
    setReplyDraft(r.vendor_reply || '');
  };

  const handleSaveReply = async (reviewId: number) => {
    if (!token || !replyDraft.trim()) return;
    setSavingReply(true);
    setError(null);
    try {
      const updated = await replyToVendorReview(token, reviewId, replyDraft.trim());
      setReviews((prev) => prev.map((r) => (r.id === reviewId ? updated : r)));
      setReplyingId(null);
      setReplyDraft('');
      void loadSummary();
      void triggerRagReindex();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save reply.');
    } finally {
      setSavingReply(false);
    }
  };

  const handleToggleVisibility = async (r: VendorReviewItem) => {
    if (!token) return;
    setBusyId(r.id);
    setError(null);
    try {
      const updated = await moderateVendorReview(token, r.id, !r.is_visible);
      setReviews((prev) => prev.map((item) => (item.id === r.id ? updated : item)));
      void loadSummary();
      void triggerRagReindex();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to update review visibility.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!token || !deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteVendorReview(token, deleteTarget.id);
      setReviews((prev) => prev.filter((item) => item.id !== deleteTarget.id));
      setDeleteTarget(null);
      void loadSummary();
      void triggerRagReindex();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete review.');
    } finally {
      setDeleting(false);
    }
  };

  const handleSelectProductFilter = (productId: number, productName: string) => {
    if (selectedProductId === productId) {
      setSelectedProductId(null);
      setSelectedProductName(null);
    } else {
      setSelectedProductId(productId);
      setSelectedProductName(productName);
    }
  };

  const totalForBars = summary?.total_reviews || 0;
  const positivePct = summary?.positive_percent ?? 0;
  const negativePct = summary?.negative_percent ?? 0;
  const neutralPct = Math.max(0, Number((100 - positivePct - negativePct).toFixed(1)));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Reviews &amp; Customer Sentiment
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Track live product ratings, aspect-level sentiment, and draft AI-governed replies.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadInitial()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-2xs transition hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          {onAskAi && (
            <button
              type="button"
              onClick={() =>
                onAskAi(
                  'Summarize customer sentiment across our store and draft replies to the 3 most recent unanswered negative reviews.'
                )
              }
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-indigo-700"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Ask AI Co-Pilot to Draft Replies →</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {/* 4-KPI Sentiment Strip */}
      {summary && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Store Avg Rating</span>
              <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-extrabold text-slate-900">
                {summary.avg_rating.toFixed(2)}
              </span>
              <span className="text-xs font-semibold text-amber-600">/ 5.0</span>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Across {summary.total_reviews.toLocaleString()} visible customer reviews
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Positive Sentiment</span>
              <ThumbsUp className="h-4 w-4 text-emerald-600" />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-emerald-700">
              {summary.positive_percent.toFixed(1)}%
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {summary.positive_count} positive • {summary.neutral_count} neutral
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Negative Alerts</span>
              <ThumbsDown className="h-4 w-4 text-rose-600" />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-rose-700">
              {summary.negative_count}
            </p>
            <p className="mt-1 text-xs text-rose-600">
              {summary.unanswered_negative_count} awaiting seller response
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Unanswered Reviews</span>
              <MessageSquare className="h-4 w-4 text-indigo-600" />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-slate-900">
              {summary.unanswered_count}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Reply manually or batch via AI Co-Pilot
            </p>
          </div>
        </div>
      )}

      {/* 2-Card Analytics Row */}
      {summary && summary.total_reviews > 0 && (
        <div className="grid gap-5 lg:grid-cols-2">
          {/* Left: Star Histogram + Sentiment Split + Top Aspect Tags */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <h2 className="text-sm font-bold text-slate-900">
              Rating Distribution &amp; Aspect Signals
            </h2>

            {/* 5★ to 1★ bars */}
            <div className="mt-4 space-y-2">
              {(['5', '4', '3', '2', '1'] as const).map((star) => {
                const count = summary.star_distribution[star] || 0;
                const pct =
                  totalForBars > 0 ? Math.round((count / totalForBars) * 100) : 0;
                return (
                  <div key={star} className="flex items-center gap-3 text-xs">
                    <span className="w-8 font-semibold text-slate-700">
                      {star} ★
                    </span>
                    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                      <div
                        className={`h-full rounded-full transition-all ${
                          Number(star) >= 4
                            ? 'bg-emerald-500'
                            : Number(star) === 3
                              ? 'bg-amber-400'
                              : 'bg-rose-500'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="w-16 text-right font-mono text-[11px] text-slate-500">
                      {count} ({pct}%)
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Sentiment Split Bar */}
            <div className="mt-5">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold">
                <span className="text-emerald-700">Positive {positivePct}%</span>
                <span className="text-amber-700">Neutral {neutralPct}%</span>
                <span className="text-rose-700">Negative {negativePct}%</span>
              </div>
              <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100">
                <div
                  className="bg-emerald-500"
                  style={{ width: `${positivePct}%` }}
                />
                <div
                  className="bg-amber-400"
                  style={{ width: `${neutralPct}%` }}
                />
                <div
                  className="bg-rose-500"
                  style={{ width: `${negativePct}%` }}
                />
              </div>
            </div>

            {/* Top Aspect Tags */}
            {summary.top_aspect_tags.length > 0 && (
              <div className="mt-5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Most Mentioned Topics
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {summary.top_aspect_tags.slice(0, 8).map((t) => (
                    <button
                      key={t.tag}
                      type="button"
                      onClick={() => setSearchQuery(t.tag)}
                      className="cursor-pointer rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                    >
                      {t.tag}{' '}
                      <span className="font-mono text-slate-400">({t.count})</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Right: Lowest-Rated & Top-Rated Products */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">
                Product Rating Radar
              </h2>
              <span className="text-[11px] text-slate-400">
                Click any product to filter
              </span>
            </div>

            {/* Needs Attention */}
            <div className="mt-4">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-rose-600">
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>Lowest Rated (Needs Attention)</span>
              </p>
              <div className="mt-2 space-y-1.5">
                {summary.lowest_rated_products.slice(0, 3).map((p) => {
                  const isSelected = selectedProductId === p.product_id;
                  return (
                    <button
                      key={`low-${p.product_id}`}
                      type="button"
                      onClick={() =>
                        handleSelectProductFilter(p.product_id, p.product_name)
                      }
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition ${
                        isSelected
                          ? 'border-indigo-500 bg-indigo-50/70'
                          : 'border-slate-200 bg-slate-50/50 hover:border-rose-300 hover:bg-rose-50/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-slate-900">
                          {p.product_name}
                        </p>
                        <p className="font-mono text-[10px] text-slate-500">
                          {p.product_sku} • {p.review_count} reviews •{' '}
                          <span className="font-semibold text-rose-600">
                            {p.negative_count} negative
                          </span>
                        </p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-50 px-2 py-1 text-xs font-extrabold text-amber-800">
                        <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                        {p.avg_rating.toFixed(1)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Top Rated */}
            <div className="mt-4">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Top Rated Bestsellers</span>
              </p>
              <div className="mt-2 space-y-1.5">
                {summary.top_rated_products.slice(0, 3).map((p) => {
                  const isSelected = selectedProductId === p.product_id;
                  return (
                    <button
                      key={`top-${p.product_id}`}
                      type="button"
                      onClick={() =>
                        handleSelectProductFilter(p.product_id, p.product_name)
                      }
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition ${
                        isSelected
                          ? 'border-indigo-500 bg-indigo-50/70'
                          : 'border-slate-200 bg-slate-50/50 hover:border-emerald-300 hover:bg-emerald-50/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-slate-900">
                          {p.product_name}
                        </p>
                        <p className="font-mono text-[10px] text-slate-500">
                          {p.product_sku} • {p.review_count} reviews
                        </p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-50 px-2 py-1 text-xs font-extrabold text-emerald-800">
                        <Star className="h-3 w-3 fill-emerald-500 text-emerald-500" />
                        {p.avg_rating.toFixed(1)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Filter Bar + Search */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: 'All Reviews' },
              {
                id: 'unanswered',
                label: `Unanswered${summary ? ` (${summary.unanswered_count})` : ''}`,
              },
              {
                id: 'negative',
                label: `Negative${summary ? ` (${summary.negative_count})` : ''}`,
              },
              {
                id: 'neutral',
                label: `Neutral${summary ? ` (${summary.neutral_count})` : ''}`,
              },
              {
                id: 'positive',
                label: `Positive${summary ? ` (${summary.positive_count})` : ''}`,
              },
            ] as Array<{ id: FilterTab; label: string }>
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {tab.label}
              </button>
            );
          })}

          {selectedProductId !== null && (
            <button
              type="button"
              onClick={() => {
                setSelectedProductId(null);
                setSelectedProductName(null);
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1.5 text-xs font-bold text-indigo-700 hover:bg-indigo-100"
            >
              <span className="max-w-[180px] truncate">
                {selectedProductName || 'Filtered product'}
              </span>
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search reviews, SKU, tags..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-slate-400 hover:text-slate-600"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Review Management Feed */}
      {loading ? (
        <div className="flex items-center justify-center py-16 text-sm text-slate-500">
          <Loader2 className="mr-2 h-5 w-5 animate-spin text-indigo-600" />
          Loading customer reviews &amp; sentiment...
        </div>
      ) : filteredReviews.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-14 text-center">
          <MessageSquare className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-3 text-sm font-bold text-slate-700">
            No matching reviews found
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Try switching filter tabs or clearing your product/search filter.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredReviews.map((r) => {
            const thumb = resolveImageUrl(r.product_image_url);
            const isReplying = replyingId === r.id;
            const isBusy = busyId === r.id;

            return (
              <div
                key={r.id}
                className={`rounded-2xl border bg-white p-4 shadow-2xs transition ${
                  !r.is_visible
                    ? 'border-slate-200 bg-slate-50/70 opacity-75'
                    : r.sentiment === 'negative' && !r.vendor_reply
                      ? 'border-rose-200/90'
                      : 'border-slate-200'
                }`}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                  {/* Product Thumbnail */}
                  <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={r.product_name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-slate-300">
                        <ImageIcon className="h-5 w-5" />
                      </div>
                    )}
                  </div>

                  {/* Review Body */}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            handleSelectProductFilter(r.product_id, r.product_name)
                          }
                          className="cursor-pointer text-xs font-bold text-indigo-700 hover:underline"
                        >
                          {r.product_name}
                        </button>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
                          {r.product_sku}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-bold capitalize ${
                            SENTIMENT_STYLE[r.sentiment] ||
                            'border-slate-200 bg-slate-50 text-slate-600'
                          }`}
                        >
                          {r.sentiment}
                        </span>
                        {!r.is_visible && (
                          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-white">
                            Hidden from Storefront
                          </span>
                        )}
                      </div>

                      <span className="text-[11px] text-slate-400">
                        {new Date(r.created_at).toLocaleDateString('en-IN', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </span>
                    </div>

                    {/* Stars + Reviewer */}
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      {renderStars(r.rating)}
                      <span className="text-xs font-bold text-slate-900">
                        {r.title}
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <span className="font-semibold text-slate-700">
                        {r.customer_name}
                      </span>
                      <span>({r.customer_email})</span>
                      {r.verified_purchase && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                          <ShieldCheck className="h-3 w-3" />
                          Verified Purchase
                        </span>
                      )}
                    </div>

                    <p className="mt-2 text-sm leading-relaxed text-slate-700">
                      {r.comment}
                    </p>

                    {/* Aspect Tags */}
                    {r.sentiment_tags.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {r.sentiment_tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Existing Seller Reply */}
                    {r.vendor_reply && !isReplying && (
                      <div className="mt-3 rounded-xl border border-indigo-100 bg-indigo-50/50 px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-bold text-indigo-800">
                            Official Seller Reply
                          </span>
                          {r.vendor_replied_at && (
                            <span className="text-slate-400">
                              {new Date(r.vendor_replied_at).toLocaleDateString('en-IN')}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-700">
                          {r.vendor_reply}
                        </p>
                      </div>
                    )}

                    {/* Inline Reply Composer */}
                    {isReplying && (
                      <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50/30 p-3">
                        <label className="block text-[11px] font-bold text-indigo-900">
                          Official Seller Response
                        </label>
                        <textarea
                          rows={3}
                          value={replyDraft}
                          onChange={(e) => setReplyDraft(e.target.value)}
                          placeholder="Thank the buyer or offer a resolution / replacement..."
                          className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                        />
                        <div className="mt-2 flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setReplyingId(null);
                              setReplyDraft('');
                            }}
                            className="cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-200/70"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={savingReply || !replyDraft.trim()}
                            onClick={() => void handleSaveReply(r.id)}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-indigo-700 disabled:opacity-50"
                          >
                            {savingReply ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                            <span>Publish Reply</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Action Footer */}
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5">
                      <button
                        type="button"
                        onClick={() => handleOpenReply(r)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 transition hover:border-indigo-300 hover:text-indigo-700"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                        <span>{r.vendor_reply ? 'Edit Reply' : 'Reply'}</span>
                      </button>

                      {onAskAi && !r.vendor_reply && (
                        <button
                          type="button"
                          onClick={() =>
                            onAskAi(
                              `Draft a helpful, empathetic seller reply to ${r.customer_name}'s ${r.rating}-star review on "${r.product_name}" (${r.product_sku}) titled "${r.title}" and submit it for my approval.`
                            )
                          }
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
                        >
                          <Bot className="h-3.5 w-3.5" />
                          <span>Draft with AI</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleVisibility(r)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : r.is_visible ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                        <span>{r.is_visible ? 'Hide' : 'Restore'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setDeleteTarget(r)}
                        className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-rose-600 transition hover:bg-rose-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}

          {hasMore && (
            <div className="pt-2 text-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-xs font-bold text-slate-700 shadow-2xs transition hover:bg-slate-50 disabled:opacity-50"
              >
                {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Load More Reviews</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Delete Review Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-600">
                <Trash2 className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Delete Customer Review?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  This permanently removes{' '}
                  <span className="font-semibold text-slate-900">
                    {deleteTarget.customer_name}&apos;s
                  </span>{' '}
                  {deleteTarget.rating}-star review on{' '}
                  <span className="font-semibold text-slate-900">
                    {deleteTarget.product_name}
                  </span>
                  . Use <strong>Hide</strong> if you prefer soft moderation.
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="cursor-pointer rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Delete Permanently</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
