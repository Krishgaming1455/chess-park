import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, SearchCheck, Sparkles } from 'lucide-react';
import {
  parseGameInput,
  ReviewEngine,
  StockfishAbortedError,
  type ClassificationCounts,
  type MoveClassification,
  type ReviewAnalysisResult,
} from '../chess/reviewEngine';

interface PostGameSummaryCardProps {
  pgnOrMoves: string | string[];
  focusColor: 'w' | 'b';
  reviewTo?: string;
  onReviewClick?: () => void;
}

interface HighlightMeta {
  key: MoveClassification;
  label: string;
  pluralLabel: string;
  symbol: string;
  badgeClass: string;
  textClass: string;
}

const HIGHLIGHT_PRIORITY: HighlightMeta[] = [
  {
    key: 'brilliant',
    label: 'Brilliant',
    pluralLabel: 'Brilliant',
    symbol: '!!',
    badgeClass: 'bg-teal-500 text-white',
    textClass: 'text-teal-300',
  },
  {
    key: 'blunder',
    label: 'Blunder',
    pluralLabel: 'Blunders',
    symbol: '??',
    badgeClass: 'bg-red-600 text-white',
    textClass: 'text-red-400',
  },
  {
    key: 'great',
    label: 'Great',
    pluralLabel: 'Great',
    symbol: '!',
    badgeClass: 'bg-sky-500 text-white',
    textClass: 'text-sky-300',
  },
  {
    key: 'miss',
    label: 'Miss',
    pluralLabel: 'Misses',
    symbol: '✕',
    badgeClass: 'bg-rose-500 text-white',
    textClass: 'text-rose-400',
  },
  {
    key: 'tricky',
    label: 'Tricky',
    pluralLabel: 'Tricky',
    symbol: '!?',
    badgeClass: 'bg-purple-500 text-white',
    textClass: 'text-purple-300',
  },
  {
    key: 'mistake',
    label: 'Mistake',
    pluralLabel: 'Mistakes',
    symbol: '?',
    badgeClass: 'bg-orange-500 text-white',
    textClass: 'text-orange-400',
  },
  {
    key: 'best',
    label: 'Best',
    pluralLabel: 'Best',
    symbol: '★',
    badgeClass: 'bg-emerald-500 text-white',
    textClass: 'text-emerald-400',
  },
  {
    key: 'inaccuracy',
    label: 'Inaccuracy',
    pluralLabel: 'Inaccuracies',
    symbol: '?!',
    badgeClass: 'bg-yellow-500 text-zinc-950',
    textClass: 'text-yellow-400',
  },
  {
    key: 'excellent',
    label: 'Excellent',
    pluralLabel: 'Excellent',
    symbol: '✓✓',
    badgeClass: 'bg-emerald-600 text-white',
    textClass: 'text-emerald-300',
  },
  {
    key: 'good',
    label: 'Good',
    pluralLabel: 'Good',
    symbol: '✓',
    badgeClass: 'bg-sky-600 text-white',
    textClass: 'text-sky-300',
  },
];

function pickTopThreeHighlights(
  counts: ClassificationCounts,
): { meta: HighlightMeta; count: number }[] {
  const nonZero = HIGHLIGHT_PRIORITY.filter((m) => (counts[m.key] ?? 0) > 0).map(
    (m) => ({ meta: m, count: counts[m.key] ?? 0 }),
  );
  if (nonZero.length >= 3) {
    return nonZero.slice(0, 3);
  }
  const picked = new Set(nonZero.map((x) => x.meta.key));
  const fallbackKeys: MoveClassification[] = ['best', 'great', 'blunder'];
  for (const key of fallbackKeys) {
    if (nonZero.length >= 3) break;
    if (!picked.has(key)) {
      const meta = HIGHLIGHT_PRIORITY.find((m) => m.key === key);
      if (meta) {
        nonZero.push({ meta, count: counts[key] ?? 0 });
        picked.add(key);
      }
    }
  }
  return nonZero.slice(0, 3);
}

/**
 * Chess.com-style post-game instant summary teaser: runs a fast client-side scan
 * when a game finishes to surface Top 3 key move badges (Brilliant, Blunders,
 * Great, Best, Mistakes, etc.) and invite players into full Game Review.
 */
export function PostGameSummaryCard({
  pgnOrMoves,
  focusColor,
  reviewTo,
  onReviewClick,
}: PostGameSummaryCardProps) {
  const [summary, setSummary] = useState<ReviewAnalysisResult | null>(null);
  const [progressPct, setProgressPct] = useState(0);
  const [loading, setLoading] = useState(false);

  const plyCount = (() => {
    try {
      return parseGameInput(pgnOrMoves).moves.length;
    } catch {
      return 0;
    }
  })();

  useEffect(() => {
    if (plyCount < 4 || plyCount > 240) {
      setSummary(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const engine = new ReviewEngine();
    setLoading(true);
    setSummary(null);
    setProgressPct(0);

    void engine
      .startAnalysis(pgnOrMoves, {
        depth: 8,
        movetimeMs: 80,
        skipCacheWrite: true,
        signal: controller.signal,
        onProgress: (p) => setProgressPct(p.percent),
      })
      .then((res) => {
        if (!controller.signal.aborted) {
          setSummary(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (err instanceof StockfishAbortedError || controller.signal.aborted) {
          return;
        }
        setLoading(false);
      });

    return () => {
      controller.abort();
      engine.terminate();
    };
  }, [pgnOrMoves, plyCount]);

  if (plyCount < 4) return null;

  const counts = summary
    ? focusColor === 'w'
      ? summary.whiteCounts
      : summary.blackCounts
    : null;
  const accuracy = summary
    ? focusColor === 'w'
      ? summary.whiteAccuracy
      : summary.blackAccuracy
    : null;
  const topThree = counts ? pickTopThreeHighlights(counts) : [];

  return (
    <div className="rounded-xl border border-emerald-500/30 bg-surface-bg/80 p-3 text-left space-y-2.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold text-ink-primary">
          <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
          Game Report Preview
        </span>
        {summary && accuracy !== null ? (
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300 tabular-nums">
            {accuracy.toFixed(1)}% Accuracy
          </span>
        ) : loading ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted tabular-nums">
            <Loader2 className="h-3 w-3 animate-spin text-accent" />
            {progressPct}%
          </span>
        ) : null}
      </div>

      {summary ? (
        <div className="grid grid-cols-3 gap-2">
          {topThree.map(({ meta, count }) => (
            <div
              key={meta.key}
              className="flex flex-col items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated px-2 py-2 text-center"
            >
              <div className="flex items-center gap-1.5">
                <span
                  className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[10px] font-black ${meta.badgeClass}`}
                >
                  {meta.symbol}
                </span>
                <span className={`text-base font-extrabold tabular-nums ${meta.textClass}`}>
                  {count}
                </span>
              </div>
              <span className="mt-1 text-[11px] font-medium text-ink-secondary">
                {count === 1 ? meta.label : meta.pluralLabel}
              </span>
            </div>
          ))}
        </div>
      ) : loading ? (
        <div className="grid grid-cols-3 gap-2 animate-pulse">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="h-14 rounded-lg border border-border-subtle bg-surface-elevated/60"
            />
          ))}
        </div>
      ) : null}

      {reviewTo ? (
        <Link
          to={reviewTo}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
        >
          <SearchCheck className="h-3.5 w-3.5" />
          Full Game Review (Depth 12–20)
        </Link>
      ) : onReviewClick ? (
        <button
          type="button"
          onClick={onReviewClick}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors cursor-pointer"
        >
          <SearchCheck className="h-3.5 w-3.5" />
          Full Game Review (Depth 12–20)
        </button>
      ) : null}
    </div>
  );
}
