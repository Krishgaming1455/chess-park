import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CheckCircle2,
  ImagePlus,
  Loader2,
  MessageSquarePlus,
  RotateCcw,
  Send,
  X,
} from 'lucide-react';
import { ApiError, api } from '../services/api';
import type { FeedbackCategory, FeedbackItem } from '../types/contracts';

const CATEGORY_LABELS: Record<FeedbackCategory, { label: string; cls: string }> = {
  bug: { label: 'Bug', cls: 'bg-red-500/15 text-red-400 border-red-500/30' },
  feature: { label: 'Feature', cls: 'bg-sky-500/15 text-sky-400 border-sky-500/30' },
  analysis: { label: 'Analysis / Bot', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  other: { label: 'Other', cls: 'bg-surface-elevated text-ink-secondary border-border-subtle' },
};

export function FeedbackPage() {
  const [items, setItems] = useState<FeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'open' | 'resolved'>('open');

  const [category, setCategory] = useState<FeedbackCategory>('bug');
  const [message, setMessage] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.listFeedback(filter === 'all' ? undefined : filter);
      setItems(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load feedback.');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleImageChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setError('Screenshot must be 2 MB or smaller.');
      return;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setImageFile(file);
    setPreviewUrl(URL.createObjectURL(file));
    setError(null);
  };

  const clearImage = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setImageFile(null);
    setPreviewUrl(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!message.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      await api.submitFeedback({
        category,
        message: message.trim(),
        pageUrl: document.referrer || window.location.pathname,
        image: imageFile,
      });
      setMessage('');
      clearImage();
      setNotice('Feedback submitted — thank you!');
      if (filter !== 'open') {
        setFilter('open');
      } else {
        await load();
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not submit feedback.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolve = async (id: string) => {
    const note = window.prompt('Optional resolution note (or leave blank):') ?? undefined;
    try {
      await api.resolveFeedback(id, note);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve item.');
    }
  };

  const handleReopen = async (id: string) => {
    try {
      await api.reopenFeedback(id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reopen item.');
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      {/* Submit Form */}
      <section className="rounded-xl border border-border-subtle bg-surface-panel p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <MessageSquarePlus className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-ink-primary">Feedback &amp; Bug Reports</h1>
            <p className="text-xs text-ink-secondary">
              Report what is missing or broken and attach a screenshot so it can be reviewed and resolved.
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {(['bug', 'feature', 'analysis', 'other'] as FeedbackCategory[]).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                  category === cat
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {CATEGORY_LABELS[cat].label}
              </button>
            ))}
          </div>

          <textarea
            rows={3}
            maxLength={2000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Describe what happened, what is missing, or what you'd like improved..."
            className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer">
              <ImagePlus className="h-4 w-4 text-accent" />
              <span>{imageFile ? imageFile.name : 'Attach Screenshot (PNG/JPG/WebP, max 2 MB)'}</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={handleImageChange}
                className="sr-only"
              />
            </label>

            <button
              type="submit"
              disabled={submitting || !message.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              <span>Submit Feedback</span>
            </button>
          </div>

          {previewUrl && (
            <div className="relative inline-block rounded-lg border border-border-subtle bg-surface-bg p-1.5">
              <img
                src={previewUrl}
                alt="Attachment preview"
                className="max-h-40 rounded object-contain"
              />
              <button
                type="button"
                onClick={clearImage}
                aria-label="Remove screenshot"
                className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full border border-border-subtle bg-surface-panel text-ink-secondary hover:text-ink-primary cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
              {notice}
            </div>
          )}
        </form>
      </section>

      {/* Feedback List */}
      <section className="rounded-xl border border-border-subtle bg-surface-panel p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink-primary">Submitted Items</h2>
          <div className="inline-flex rounded-lg border border-border-subtle bg-surface-elevated p-0.5 text-xs">
            {(['open', 'resolved', 'all'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`rounded-md px-2.5 py-1 font-medium capitalize cursor-pointer ${
                  filter === tab
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-8 text-xs text-ink-secondary">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-accent" />
            Loading feedback...
          </div>
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-xs text-ink-muted">
            No {filter === 'all' ? '' : filter} feedback items yet.
          </p>
        ) : (
          <div className="space-y-3">
            {items.map((item) => {
              const badge = CATEGORY_LABELS[item.category] ?? CATEGORY_LABELS.other;
              return (
                <div
                  key={item.id}
                  className="rounded-lg border border-border-subtle bg-surface-elevated p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs">
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}>
                        {badge.label}
                      </span>
                      <span className="font-semibold text-ink-primary">{item.username}</span>
                      <span className="text-ink-muted">
                        {new Date(item.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {item.status === 'open' ? (
                        <button
                          type="button"
                          onClick={() => void handleResolve(item.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          Mark Resolved
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleReopen(item.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface-panel px-2.5 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Reopen
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="whitespace-pre-wrap text-xs text-ink-primary">{item.message}</p>

                  {item.imageUrl && (
                    <a
                      href={item.imageUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="block w-fit rounded-lg border border-border-subtle bg-surface-bg p-1"
                    >
                      <img
                        src={item.imageUrl}
                        alt="Attached screenshot"
                        className="max-h-56 rounded object-contain"
                      />
                    </a>
                  )}

                  {item.status === 'resolved' && item.resolutionNote && (
                    <p className="rounded bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-300">
                      Resolution: {item.resolutionNote}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
