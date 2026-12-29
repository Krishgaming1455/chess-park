import { useEffect, useMemo, useRef, useState } from 'react';
import type { Key } from 'chessground/types';
import { ArrowRight, CheckCircle2, Flame, Loader2, RotateCcw, XCircle } from 'lucide-react';
import { api } from '../services/api';
import { soundService } from '../services/sound';
import { ChessBoard } from './ChessBoard';

interface WpPuzzle {
  id: string;
  fenBefore: string;
  color: 'w' | 'b';
  oppLastMove?: [Key, Key];
  bestSan: string;
  bestUci: string;
  rating: number;
  phase: 'opening' | 'middlegame' | 'endgame';
}

interface WpSetProgress {
  id: string;
  name: string;
  subtitle: string;
  minRating: number;
  maxRating: number;
  cycle: number;
  maxCycles: number;
  puzzles: WpPuzzle[];
  cursor: number;
  attempts: number;
  cleanHits: number;
  totalSolveMs: number;
}

interface WpStorage {
  sets: Record<string, WpSetProgress>;
  retrainQueue: WpPuzzle[];
}

const WP_KEY = 'chesspark_woodpecker_v1';

const PRESET_SETS: {
  id: string;
  name: string;
  subtitle: string;
  minRating: number;
  maxRating: number;
  size: number;
}[] = [
  { id: 'mixed-600', name: 'Mixed · 600–999', subtitle: 'Beginner tactics & hanging pieces', minRating: 400, maxRating: 999, size: 50 },
  { id: 'mixed-1000', name: 'Mixed · 1000–1399', subtitle: 'Core forks, pins & mating nets', minRating: 1000, maxRating: 1399, size: 50 },
  { id: 'mixed-1400', name: 'Mixed · 1400–1799', subtitle: 'Multi-move tactical shots', minRating: 1400, maxRating: 1799, size: 50 },
  { id: 'mixed-1800', name: 'Mixed · 1800+', subtitle: 'Deep calculation & sacrifices', minRating: 1800, maxRating: 3000, size: 50 },
];

function loadWp(): WpStorage {
  try {
    const raw = window.localStorage.getItem(WP_KEY);
    if (!raw) return { sets: {}, retrainQueue: [] };
    const parsed = JSON.parse(raw) as Partial<WpStorage>;
    return {
      sets: parsed.sets && typeof parsed.sets === 'object' ? parsed.sets : {},
      retrainQueue: Array.isArray(parsed.retrainQueue) ? parsed.retrainQueue : [],
    };
  } catch {
    return { sets: {}, retrainQueue: [] };
  }
}

function saveWp(data: WpStorage) {
  try {
    window.localStorage.setItem(WP_KEY, JSON.stringify(data));
  } catch {
    // Ignore quota errors
  }
}

function ProgressRing({ pct }: { pct: number }) {
  const r = 18;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - Math.max(0, Math.min(100, pct)) / 100);
  return (
    <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
      <svg className="h-11 w-11 -rotate-90" viewBox="0 0 44 44">
        <circle cx="22" cy="22" r={r} fill="none" stroke="currentColor" className="text-border-subtle" strokeWidth="3.5" />
        <circle
          cx="22"
          cy="22"
          r={r}
          fill="none"
          stroke="#eab308"
          strokeWidth="3.5"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          strokeLinecap="round"
        />
      </svg>
      <span className="absolute text-[10px] font-bold text-ink-primary tabular-nums">{pct}%</span>
    </div>
  );
}

export function WoodpeckerTrainer() {
  const [store, setStore] = useState<WpStorage>(() => loadWp());
  const [activeSetId, setActiveSetId] = useState<string | null>(null);
  const [retraining, setRetraining] = useState(false);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [syncKey, setSyncKey] = useState(0);
  const puzzleStartRef = useRef<number>(Date.now());
  const nextTimerRef = useRef<number | null>(null);

  useEffect(() => {
    saveWp(store);
  }, [store]);

  useEffect(() => {
    return () => {
      if (nextTimerRef.current !== null) window.clearTimeout(nextTimerRef.current);
    };
  }, []);

  const aggregate = useMemo(() => {
    let attempts = 0;
    let clean = 0;
    let solveMs = 0;
    for (const s of Object.values(store.sets)) {
      attempts += s.attempts;
      clean += s.cleanHits;
      solveMs += s.totalSolveMs;
    }
    return {
      attempts,
      cleanPct: attempts > 0 ? Math.round((clean / attempts) * 100) : 0,
      avgSec: attempts > 0 ? (solveMs / attempts / 1000).toFixed(1) : '0.0',
    };
  }, [store.sets]);

  const startOrResumeSet = async (preset: (typeof PRESET_SETS)[number]) => {
    setError(null);
    setFeedback(null);
    const existing = store.sets[preset.id];
    if (existing && existing.puzzles.length > 0) {
      setRetraining(false);
      setActiveSetId(preset.id);
      puzzleStartRef.current = Date.now();
      setSyncKey((k) => k + 1);
      return;
    }
    setLoadingId(preset.id);
    try {
      // Try exact rating band first, fall back to full community bank if small
      let res = await api.listCommunityPuzzles('all', preset.size, {
        minRating: preset.minRating,
        maxRating: preset.maxRating,
      });
      if (res.puzzles.length < 5) {
        res = await api.listCommunityPuzzles('all', preset.size);
      }
      if (res.puzzles.length === 0) {
        setError('No puzzles in the bank yet — scan games in My Mistakes or import a Lichess puzzle CSV.');
        return;
      }
      const mapped: WpPuzzle[] = res.puzzles.map((p) => ({
        id: p.id,
        fenBefore: p.fenBefore,
        color: p.color,
        oppLastMove: p.oppLastMove ? [p.oppLastMove[0] as Key, p.oppLastMove[1] as Key] : undefined,
        bestSan: p.bestSan,
        bestUci: p.bestUci,
        rating: p.rating ?? 1200,
        phase: p.phase,
      }));
      const nextSet: WpSetProgress = {
        id: preset.id,
        name: preset.name,
        subtitle: preset.subtitle,
        minRating: preset.minRating,
        maxRating: preset.maxRating,
        cycle: 1,
        maxCycles: 7,
        puzzles: mapped,
        cursor: 0,
        attempts: 0,
        cleanHits: 0,
        totalSolveMs: 0,
      };
      setStore((prev) => ({
        ...prev,
        sets: { ...prev.sets, [preset.id]: nextSet },
      }));
      setRetraining(false);
      setActiveSetId(preset.id);
      puzzleStartRef.current = Date.now();
      setSyncKey((k) => k + 1);
    } catch {
      setError('Failed to load puzzle set from server.');
    } finally {
      setLoadingId(null);
    }
  };

  const activeSet = activeSetId ? store.sets[activeSetId] ?? null : null;
  const currentPuzzle = retraining
    ? (store.retrainQueue[0] ?? null)
    : activeSet
      ? (activeSet.puzzles[activeSet.cursor] ?? null)
      : null;

  const handleMove = (uci: string) => {
    if (!currentPuzzle) return;
    if (nextTimerRef.current !== null) window.clearTimeout(nextTimerRef.current);
    const elapsed = Math.min(120_000, Math.max(200, Date.now() - puzzleStartRef.current));
    const isCorrect =
      uci === currentPuzzle.bestUci ||
      (currentPuzzle.bestUci.length === 4 && uci.slice(0, 4) === currentPuzzle.bestUci);

    if (retraining) {
      if (isCorrect) {
        soundService.play('promote');
        setFeedback({ ok: true, text: `Solved! ${currentPuzzle.bestSan} cleared from retry queue.` });
        nextTimerRef.current = window.setTimeout(() => {
          setStore((prev) => {
            const nextQueue = prev.retrainQueue.slice(1);
            if (nextQueue.length === 0) setRetraining(false);
            return { ...prev, retrainQueue: nextQueue };
          });
          setFeedback(null);
          puzzleStartRef.current = Date.now();
          setSyncKey((k) => k + 1);
        }, 550);
      } else {
        soundService.play('offer');
        setFeedback({ ok: false, text: `Not quite — best move is ${currentPuzzle.bestSan}. Try again!` });
        setSyncKey((k) => k + 1);
      }
      return;
    }

    if (!activeSet) return;
    if (isCorrect) {
      soundService.play('promote');
      setFeedback({ ok: true, text: `Correct! ${currentPuzzle.bestSan}` });
    } else {
      soundService.play('offer');
      setFeedback({
        ok: false,
        text: `Missed! ${currentPuzzle.bestSan} was best — queued to retrain later.`,
      });
    }

    nextTimerRef.current = window.setTimeout(() => {
      setStore((prev) => {
        const s = prev.sets[activeSet.id];
        if (!s) return prev;
        const nextQueue =
          !isCorrect && !prev.retrainQueue.some((q) => q.id === currentPuzzle.id)
            ? [...prev.retrainQueue, currentPuzzle]
            : prev.retrainQueue;
        const nextCursor = s.cursor + 1;
        const cycleDone = nextCursor >= s.puzzles.length;
        const nextSet: WpSetProgress = {
          ...s,
          attempts: s.attempts + 1,
          cleanHits: s.cleanHits + (isCorrect ? 1 : 0),
          totalSolveMs: s.totalSolveMs + elapsed,
          cursor: cycleDone ? 0 : nextCursor,
          cycle: cycleDone ? Math.min(s.maxCycles, s.cycle + 1) : s.cycle,
        };
        return {
          sets: { ...prev.sets, [s.id]: nextSet },
          retrainQueue: nextQueue,
        };
      });
      setFeedback(null);
      puzzleStartRef.current = Date.now();
      setSyncKey((k) => k + 1);
    }, isCorrect ? 500 : 1000);
  };

  if (currentPuzzle && (activeSet || retraining)) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-panel px-4 py-3 text-xs">
          <div>
            <p className="font-bold text-ink-primary">
              {retraining
                ? `Retrain Queue (${store.retrainQueue.length} left)`
                : `${activeSet?.name} · Cycle ${activeSet?.cycle} / ${activeSet?.maxCycles}`}
            </p>
            <p className="text-ink-muted tabular-nums">
              {retraining
                ? 'Clearing this puzzle leaves your cycle stats untouched.'
                : `Puzzle ${(activeSet?.cursor ?? 0) + 1} of ${activeSet?.puzzles.length ?? 0} · ~${currentPuzzle.rating} Elo`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setActiveSetId(null);
              setRetraining(false);
              setFeedback(null);
            }}
            className="rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
          >
            Back to Sets
          </button>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,520px)_1fr] lg:items-start">
          <div className="mx-auto w-full max-w-[520px]">
            <ChessBoard
              fen={currentPuzzle.fenBefore}
              orientation={currentPuzzle.color === 'w' ? 'white' : 'black'}
              turnColor={currentPuzzle.color === 'w' ? 'white' : 'black'}
              movableColor={currentPuzzle.color === 'w' ? 'white' : 'black'}
              lastMove={currentPuzzle.oppLastMove}
              boardSyncKey={syncKey}
              onMove={handleMove}
            />
          </div>
          <div className="rounded-xl border border-border-subtle bg-surface-panel p-4 space-y-3 text-xs">
            <p className="font-semibold text-ink-primary">
              {currentPuzzle.color === 'w' ? 'White' : 'Black'} to move — find the best tactical shot!
            </p>
            {feedback && (
              <div
                className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 ${
                  feedback.ok
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-red-500/30 bg-red-500/10 text-red-400'
                }`}
              >
                {feedback.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <XCircle className="h-4 w-4 shrink-0" />}
                <span>{feedback.text}</span>
              </div>
            )}
            <div className="grid grid-cols-3 gap-2 pt-1 tabular-nums text-center">
              <div className="rounded-lg bg-surface-bg p-2.5">
                <p className="text-lg font-extrabold text-amber-400">{aggregate.cleanPct}%</p>
                <p className="text-[11px] text-ink-muted">clean</p>
              </div>
              <div className="rounded-lg bg-surface-bg p-2.5">
                <p className="text-lg font-extrabold text-ink-primary">{aggregate.avgSec}s</p>
                <p className="text-[11px] text-ink-muted">a puzzle</p>
              </div>
              <div className="rounded-lg bg-surface-bg p-2.5">
                <p className="text-lg font-extrabold text-ink-primary">{aggregate.attempts}</p>
                <p className="text-[11px] text-ink-muted">attempts</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {store.retrainQueue.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs">
          <div className="flex items-center gap-2.5 text-red-200">
            <XCircle className="h-4 w-4 text-red-400 shrink-0" />
            <span>
              <strong>{store.retrainQueue.length}</strong> puzzle{store.retrainQueue.length === 1 ? '' : 's'} you got wrong, queued to solve again. Your cycles are untouched.
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setActiveSetId(null);
              setRetraining(true);
              puzzleStartRef.current = Date.now();
              setSyncKey((k) => k + 1);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-red-400/40 bg-red-500/20 px-3 py-1.5 font-semibold text-red-100 hover:bg-red-500/30 cursor-pointer"
          >
            Retrain
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-6 rounded-xl border border-border-subtle bg-surface-panel px-5 py-4 tabular-nums">
        <div>
          <p className="text-2xl font-black text-amber-400">{aggregate.cleanPct}%</p>
          <p className="text-[11px] text-ink-muted">clean</p>
        </div>
        <div>
          <p className="text-2xl font-black text-ink-primary">{aggregate.avgSec}s</p>
          <p className="text-[11px] text-ink-muted">a puzzle</p>
        </div>
        <div>
          <p className="text-2xl font-black text-ink-primary">{aggregate.attempts}</p>
          <p className="text-[11px] text-ink-muted">attempts</p>
        </div>
        <p className="ml-auto hidden sm:flex items-center gap-1.5 text-xs text-ink-muted">
          <Flame className="h-4 w-4 text-amber-400" />
          7 cycles of the same set build automatic pattern recognition
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          {error}
        </div>
      )}

      <div className="space-y-2.5">
        {PRESET_SETS.map((preset) => {
          const saved = store.sets[preset.id];
          const total = saved?.puzzles.length ?? preset.size;
          const done = saved?.cursor ?? 0;
          const pct = saved && total > 0 ? Math.round((done / total) * 100) : 0;
          return (
            <div
              key={preset.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border-subtle bg-surface-panel px-5 py-4"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-ink-primary">{preset.name}</span>
                  <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-300 tabular-nums">
                    CYCLE {saved?.cycle ?? 1} / {saved?.maxCycles ?? 7}
                  </span>
                </div>
                <p className="text-xs text-ink-secondary">{preset.subtitle}</p>
                <p className="text-[11px] text-ink-muted tabular-nums">
                  {saved ? `${done} of ${total} done this cycle` : `${preset.size} puzzles`}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <ProgressRing pct={pct} />
                <button
                  type="button"
                  disabled={loadingId === preset.id}
                  onClick={() => void startOrResumeSet(preset)}
                  className="inline-flex min-w-[100px] items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-bold text-zinc-950 hover:bg-amber-300 cursor-pointer disabled:opacity-50"
                >
                  {loadingId === preset.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <>
                      {saved ? 'Resume' : 'Start'}
                      <ArrowRight className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
                {saved && (
                  <button
                    type="button"
                    title="Reset set"
                    onClick={() =>
                      setStore((prev) => {
                        const next = { ...prev.sets };
                        delete next[preset.id];
                        return { ...prev, sets: next };
                      })
                    }
                    className="rounded-lg border border-border-subtle p-2 text-ink-muted hover:text-ink-primary cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
