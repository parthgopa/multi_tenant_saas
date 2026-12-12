import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  BadgeCheck,
  CheckCircle2,
  Loader2,
  MessageSquare,
  PenLine,
  Star,
  Store,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  ApiError,
  createProductReview,
  fetchProductReviews,
  triggerRagReindex,
} from '../lib/api';
import type { StoreProductReviewsResponse } from '../types/api';

interface Props {
  productPublicId: string;
  productName: string;
  vendorName: string;
  onRatingUpdated?: (avg: number, total: number) => void;
}

const PAGE_SIZE = 8;

export function ProductReviewsSection({
  productPublicId,
  productName,
  vendorName,
  onRatingUpdated,
}: Props) {
  const { customer, customerToken } = useAuth();

  const [bundle, setBundle] = useState<StoreProductReviewsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedStar, setSelectedStar] = useState<number | null>(null);
  const [selectedSentiment, setSelectedSentiment] = useState<string>('all');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // Write Review Form state
  const [showForm, setShowForm] = useState(false);
  const [rating, setRating] = useState(5);
  const [hoverStar, setHoverStar] = useState(0);
  const [title, setTitle] = useState('');
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const onRatingUpdatedRef = useRef(onRatingUpdated);
  onRatingUpdatedRef.current = onRatingUpdated;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchProductReviews(productPublicId, {
        rating: selectedStar ?? undefined,
        sentiment: selectedSentiment !== 'all' ? selectedSentiment : undefined,
        limit: 100,
      });
      setBundle(data);
      onRatingUpdatedRef.current?.(data.avg_rating, data.total_reviews);
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, [productPublicId, selectedStar, selectedSentiment]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    void load();
  }, [load]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!customerToken) return;
    setFormError(null);
    setSubmitting(true);
    try {
      await createProductReview(customerToken, productPublicId, {
        rating,
        title: title.trim(),
        comment: comment.trim(),
      });
      setTitle('');
      setComment('');
      setRating(5);
      setShowForm(false);
      setSelectedStar(null);
      setSelectedSentiment('all');
      setFormSuccess('Thank you! Your review is now live and analyzed.');
      setTimeout(() => setFormSuccess(null), 4000);
      await load();
      void triggerRagReindex();
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : 'Unable to submit review.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const total = bundle?.total_reviews ?? 0;
  const displayedReviews = (bundle?.reviews ?? []).slice(0, visibleCount);
  const hasMore = (bundle?.reviews.length ?? 0) > visibleCount;

  return (
    <section
      id="reviews"
      className="mt-10 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs sm:p-8"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-5">
        <div>
          <h2 className="text-xl font-extrabold tracking-tight text-slate-900">
            Customer Reviews &amp; Ratings
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Verified shopper ratings with automated sentiment &amp; topic highlights
            for {productName}.
          </p>
        </div>

        {customer ? (
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-indigo-700"
          >
            <PenLine className="h-3.5 w-3.5" />
            <span>{showForm ? 'Close Review Form' : 'Write a Review'}</span>
          </button>
        ) : (
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-bold text-slate-700 hover:border-indigo-300 hover:text-indigo-700"
          >
            <PenLine className="h-3.5 w-3.5" />
            <span>Sign in to Write a Review</span>
          </Link>
        )}
      </div>

      {formSuccess && (
        <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <span>{formSuccess}</span>
        </div>
      )}

      {/* Interactive Write a Review Form */}
      {showForm && customer && (
        <form
          onSubmit={handleSubmit}
          className="mt-5 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-5"
        >
          <h3 className="text-sm font-bold text-slate-900">
            Share your experience with {productName}
          </h3>
          {formError && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              <AlertCircle className="h-4 w-4 text-rose-600" />
              <span>{formError}</span>
            </div>
          )}

          <div className="mt-4 space-y-3.5">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Overall Rating
              </label>
              <div className="flex items-center gap-1.5">
                {[1, 2, 3, 4, 5].map((star) => {
                  const active = star <= (hoverStar || rating);
                  return (
                    <button
                      key={star}
                      type="button"
                      onMouseEnter={() => setHoverStar(star)}
                      onMouseLeave={() => setHoverStar(0)}
                      onClick={() => setRating(star)}
                      className="cursor-pointer p-0.5 transition hover:scale-110"
                    >
                      <Star
                        className={`h-6 w-6 ${
                          active
                            ? 'fill-amber-400 text-amber-400'
                            : 'text-slate-300'
                        }`}
                      />
                    </button>
                  );
                })}
                <span className="ml-2 text-xs font-bold text-slate-700">
                  {rating} / 5
                </span>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Review Headline
              </label>
              <input
                type="text"
                required
                minLength={2}
                maxLength={180}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Even heat distribution and sturdy build!"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Detailed Review
              </label>
              <textarea
                rows={3}
                required
                minLength={5}
                maxLength={2000}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="What did you like or dislike? How was the quality, delivery, and packaging?"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="cursor-pointer rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-5 py-2 text-xs font-bold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Publish Review</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Main 2-Column Layout: Left Rating Histogram + Right Review Feed */}
      <div className="mt-6 grid gap-8 lg:grid-cols-12">
        {/* Left Summary Column */}
        <div className="space-y-5 lg:col-span-4">
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-5">
            <div className="flex items-baseline gap-3">
              <span className="text-4xl font-extrabold text-slate-900">
                {bundle ? bundle.avg_rating.toFixed(1) : '—'}
              </span>
              <div>
                <div className="flex items-center gap-0.5 text-amber-400">
                  {[1, 2, 3, 4, 5].map((s) => (
                    <Star
                      key={s}
                      className={`h-4 w-4 ${
                        s <= Math.round(bundle?.avg_rating ?? 0)
                          ? 'fill-amber-400 text-amber-400'
                          : 'text-slate-300'
                      }`}
                    />
                  ))}
                </div>
                <p className="mt-0.5 text-xs font-medium text-slate-500">
                  Based on {total} customer rating{total === 1 ? '' : 's'}
                </p>
              </div>
            </div>

            {/* 5★ to 1★ Interactive Bar Histogram */}
            <div className="mt-5 space-y-2">
              {[5, 4, 3, 2, 1].map((star) => {
                const count = bundle?.star_distribution?.[String(star)] ?? 0;
                const pct = total > 0 ? Math.round((count / total) * 100) : 0;
                const active = selectedStar === star;
                return (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setSelectedStar(active ? null : star)}
                    className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-1.5 py-1 text-xs transition ${
                      active ? 'bg-indigo-50 ring-1 ring-indigo-300' : 'hover:bg-slate-100'
                    }`}
                  >
                    <span className="w-8 shrink-0 text-left font-semibold text-slate-700">
                      {star} ★
                    </span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200">
                      <div
                        className={`h-full rounded-full transition-all ${
                          star >= 4
                            ? 'bg-emerald-500'
                            : star === 3
                              ? 'bg-amber-400'
                              : 'bg-rose-500'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="w-10 shrink-0 text-right font-mono text-[11px] text-slate-500">
                      {pct}%
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Sentiment Breakdown */}
            {bundle && total > 0 && (
              <div className="mt-5 border-t border-slate-200 pt-4">
                <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Buyer Sentiment
                </p>
                <div className="grid grid-cols-3 gap-1.5 text-center text-[11px]">
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 py-1.5">
                    <span className="block font-mono font-extrabold text-emerald-700">
                      {Math.round(
                        ((bundle.sentiment_breakdown.positive ?? 0) / total) * 100
                      )}
                      %
                    </span>
                    <span className="text-[10px] font-semibold text-emerald-800">
                      Positive
                    </span>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white py-1.5">
                    <span className="block font-mono font-extrabold text-slate-700">
                      {Math.round(
                        ((bundle.sentiment_breakdown.neutral ?? 0) / total) * 100
                      )}
                      %
                    </span>
                    <span className="text-[10px] font-semibold text-slate-600">
                      Neutral
                    </span>
                  </div>
                  <div className="rounded-lg border border-rose-200 bg-rose-50 py-1.5">
                    <span className="block font-mono font-extrabold text-rose-700">
                      {Math.round(
                        ((bundle.sentiment_breakdown.negative ?? 0) / total) * 100
                      )}
                      %
                    </span>
                    <span className="text-[10px] font-semibold text-rose-800">
                      Negative
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Top Mentioned Topics */}
            {bundle && bundle.top_tags.length > 0 && (
              <div className="mt-4 border-t border-slate-200 pt-4">
                <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Buyers Mention Often
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {bundle.top_tags.map((t) => (
                    <span
                      key={t.tag}
                      className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-700"
                    >
                      {t.tag}{' '}
                      <span className="font-mono text-slate-400">({t.count})</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Review Feed */}
        <div className="lg:col-span-8">
          {/* Filter Pills */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {(['all', 'positive', 'neutral', 'negative'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSelectedSentiment(s)}
                  className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold capitalize transition ${
                    selectedSentiment === s
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {s === 'all' ? 'All Reviews' : s}
                </button>
              ))}
              {selectedStar !== null && (
                <button
                  type="button"
                  onClick={() => setSelectedStar(null)}
                  className="cursor-pointer rounded-full bg-indigo-100 px-3 py-1 text-xs font-bold text-indigo-700 hover:bg-indigo-200"
                >
                  {selectedStar} ★ ×
                </button>
              )}
            </div>
            <span className="text-xs text-slate-400">
              Showing {displayedReviews.length} of {bundle?.reviews.length ?? 0}
            </span>
          </div>

          {loading && !bundle ? (
            <div className="flex justify-center py-12 text-slate-400">
              <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
            </div>
          ) : displayedReviews.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-200 py-12 text-center">
              <MessageSquare className="mx-auto h-8 w-8 text-slate-300" />
              <p className="mt-2 text-sm font-semibold text-slate-700">
                No reviews match this filter
              </p>
              <p className="mt-0.5 text-xs text-slate-400">
                Try clearing the star or sentiment filter above.
              </p>
            </div>
          ) : (
            <div className="space-y-3.5">
              {displayedReviews.map((rev) => (
                <article
                  key={rev.id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 transition hover:border-slate-300"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-100 text-xs font-extrabold text-indigo-700">
                        {rev.customer_name.charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-bold text-slate-900">
                            {rev.customer_name}
                          </span>
                          {rev.verified_purchase && (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                              <BadgeCheck className="h-3 w-3" />
                              Verified Purchase
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2">
                          <div className="flex items-center text-amber-400">
                            {[1, 2, 3, 4, 5].map((n) => (
                              <Star
                                key={n}
                                className={`h-3 w-3 ${
                                  n <= rev.rating
                                    ? 'fill-amber-400 text-amber-400'
                                    : 'text-slate-200'
                                }`}
                              />
                            ))}
                          </div>
                          <span className="text-[11px] text-slate-400">
                            {new Date(rev.created_at).toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <p className="mt-3 text-sm font-bold text-slate-900">
                    {rev.title}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    {rev.comment}
                  </p>

                  {rev.sentiment_tags.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1">
                      {rev.sentiment_tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Official Seller Response */}
                  {rev.vendor_reply && (
                    <div className="mt-3 rounded-xl border border-indigo-100 bg-indigo-50/50 p-3">
                      <div className="flex items-center gap-1.5 text-[11px] font-bold text-indigo-800">
                        <Store className="h-3.5 w-3.5" />
                        <span>Response from {vendorName}</span>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-slate-700">
                        {rev.vendor_reply}
                      </p>
                    </div>
                  )}
                </article>
              ))}

              {hasMore && (
                <button
                  type="button"
                  onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                  className="w-full cursor-pointer rounded-xl border border-slate-200 bg-slate-50 py-2.5 text-xs font-bold text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                >
                  Load More Reviews ({(bundle?.reviews.length ?? 0) - visibleCount}{' '}
                  remaining)
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
