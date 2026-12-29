import { useEffect, useRef, useState } from 'react';
import type { Key } from 'chessground/types';
import { Flame, Loader2, Play, RotateCcw, ShieldAlert, Timer, Trophy, Zap } from 'lucide-react';
import { api } from '../services/api';
import { soundService } from '../services/sound';
import { ChessBoard } from './ChessBoard';

type StormMode = '3m' | '5m' | 'survival';

interface StormPuzzle {
  id: string;
  fenBefore: string;
  color: 'w' | 'b';
  oppLastMove?: [Key, Key];
  bestSan: string;
  bestUci: string;
  rating: number;
}

const BEST_SCORE_KEY = 'chesspark_storm_best_v1';

function loadBestScores(): Record<StormMode, number> {
  try {
    const raw = window.localStorage.getItem(BEST_SCORE_KEY);
    if (!raw) return { '3m': 0, '5m': 0, survival: 0 };
    return { '3m': 0, '5m': 0, survival: 0, ...JSON.parse(raw) };
  } catch {
    return { '3m': 0, '5m': 0, survival: 0 };
  }
}

export function PuzzleStorm() {
  const [mode, setMode] = useState<StormMode>('3m');
  const [phase, setPhase] = useState<'idle' | 'playing' | 'ended'>('idle');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queue, setQueue] = useState<StormPuzzle[]>([]);
  const [idx, setIdx] = useState(0);
  const [score, setScore] = useState(0);
  const [streak, setStreak] = useState(0);
  const [strikes, setStrikes] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(180);
  const [syncKey, setSyncKey] = useState(0);
  const [bestScores, setBestScores] = useState<Record<StormMode, number>>(() => loadBestScores());
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (phase !== 'playing' || mode === 'survival') return;
    timerRef.current = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          setPhase('ended');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    };
  }, [phase, mode]);

  useEffect(() => {
    if (phase !== 'ended') return;
    setBestScores((prev) => {
      if (score <= prev[mode]) return prev;
      const next = { ...prev, [mode]: score };
      try {
        window.localStorage.setItem(BEST_SCORE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, [phase, score, mode]);

  const startStorm = async (chosen: StormMode) => {
    setMode(chosen);
    setLoading(true);
    setError(null);
    try {
      const res = await api.listCommunityPuzzles('all', 120);
      if (res.puzzles.length === 0) {
        setError('No puzzles loaded yet — scan games in My Mistakes or import a puzzle CSV.');
        return;
      }
      const sorted = [...res.puzzles]
        .map((p) => ({
          id: p.id,
          fenBefore: p.fenBefore,
          color: p.color,
          oppLastMove: p.oppLastMove
            ? ([p.oppLastMove[0] as Key, p.oppLastMove[1] as Key] as [Key, Key])
            : undefined,
          bestSan: p.bestSan,
          bestUci: p.bestUci,
          rating: p.rating ?? 1200,
        }))
        .sort((a, b) => a.rating - b.rating);
      setQueue(sorted);
      setIdx(0);
      setScore(0);
      setStreak(0);
      setStrikes(0);
      setSecondsLeft(chosen === '5m' ? 300 : 180);
      setSyncKey((k) => k + 1);
      setPhase('playing');
    } catch {
      setError('Failed to load puzzles for Puzzle Storm.');
    } finally {
      setLoading(false);
    }
  };

  const current = queue[idx] ?? null;

  const handleMove = (uci: string) => {
    if (phase !== 'playing' || !current) return;
    const isHit =
      uci === current.bestUci ||
      (current.bestUci.length === 4 && uci.slice(0, 4) === current.bestUci);

    if (isHit) {
      soundService.play('promote');
      const nextStreak = streak + 1;
      setScore((s) => s + 1);
      setStreak(nextStreak);
      if (mode !== 'survival' && nextStreak % 5 === 0) {
        setSecondsLeft((t) => t + 5);
      }
    } else {
      soundService.play('offer');
      setStreak(0);
      const nextStrikes = strikes + 1;
      setStrikes(nextStrikes);
      if (mode === 'survival' && nextStrikes >= 3) {
        setPhase('ended');
        return;
      }
    }

    if (idx + 1 >= queue.length) {
      setPhase('ended');
      return;
    }
    setIdx((i) => i + 1);
    setSyncKey((k) => k + 1);
  };

  const fmtTime = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  if (phase === 'idle') {
    return (
      <div className="rounded-xl border border-border-subtle bg-surface-panel p-6 space-y-5 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/15 text-amber-400">
          <Zap className="h-6 w-6" />
        </div>
        <div className="space-y-1">
          <h3 className="text-lg font-bold text-ink-primary">Puzzle Storm &amp; Survival</h3>
          <p className="text-xs text-ink-secondary">
            Solve tactical puzzles as fast as you can. Every 5-streak adds +5 bonus seconds in timed runs!
          </p>
        </div>
        {error && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            {error}
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {(
            [
              ['3m', '3-Minute Storm', Timer, `Best: ${bestScores['3m']}`],
              ['5m', '5-Minute Storm', Flame, `Best: ${bestScores['5m']}`],
              ['survival', 'Survival (3 Strikes)', ShieldAlert, `Best: ${bestScores.survival}`],
            ] as const
          ).map(([id, label, Icon, sub]) => (
            <button
              key={id}
              type="button"
              disabled={loading}
              onClick={() => void startStorm(id)}
              className="flex flex-col items-center gap-1.5 rounded-xl border border-border-subtle bg-surface-bg p-4 hover:border-amber-400/50 hover:bg-surface-elevated cursor-pointer disabled:opacity-50"
            >
              {loading && mode === id ? (
                <Loader2 className="h-5 w-5 animate-spin text-amber-400" />
              ) : (
                <Icon className="h-5 w-5 text-amber-400" />
              )}
              <span className="text-sm font-bold text-ink-primary">{label}</span>
              <span className="text-[11px] text-ink-muted tabular-nums">{sub}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (phase === 'ended') {
    return (
      <div className="rounded-xl border border-border-subtle bg-surface-panel p-6 text-center space-y-4">
        <Trophy className="mx-auto h-10 w-10 text-amber-400" />
        <div>
          <h3 className="text-xl font-bold text-ink-primary">Run Complete!</h3>
          <p className="text-3xl font-black text-amber-400 mt-1 tabular-nums">{score} Solved</p>
          <p className="text-xs text-ink-muted mt-1 tabular-nums">
            Personal Best ({mode === 'survival' ? 'Survival' : mode}): {bestScores[mode]}
          </p>
        </div>
        <div className="flex justify-center gap-2">
          <button
            type="button"
            onClick={() => void startStorm(mode)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2 text-xs font-bold text-zinc-950 hover:bg-amber-300 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            Play Again
          </button>
          <button
            type="button"
            onClick={() => setPhase('idle')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-4 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Change Mode
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,520px)_1fr] lg:items-start">
      <div className="mx-auto w-full max-w-[520px]">
        {current && (
          <ChessBoard
            fen={current.fenBefore}
            orientation={current.color === 'w' ? 'white' : 'black'}
            turnColor={current.color === 'w' ? 'white' : 'black'}
            movableColor={current.color === 'w' ? 'white' : 'black'}
            lastMove={current.oppLastMove}
            boardSyncKey={syncKey}
            onMove={handleMove}
          />
        )}
      </div>
      <div className="rounded-xl border border-border-subtle bg-surface-panel p-5 space-y-4 tabular-nums">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg bg-surface-bg p-3">
            <p className="text-2xl font-black text-emerald-400">{score}</p>
            <p className="text-[11px] text-ink-muted">Score</p>
          </div>
          <div className="rounded-lg bg-surface-bg p-3">
            <p className="text-2xl font-black text-amber-400">{streak}</p>
            <p className="text-[11px] text-ink-muted">Streak</p>
          </div>
          <div className="rounded-lg bg-surface-bg p-3">
            <p className="text-2xl font-black text-ink-primary">
              {mode === 'survival' ? `${3 - strikes}/3` : fmtTime(secondsLeft)}
            </p>
            <p className="text-[11px] text-ink-muted">
              {mode === 'survival' ? 'Lives' : 'Clock'}
            </p>
          </div>
        </div>
        <p className="text-xs text-ink-secondary text-center">
          {current?.color === 'w' ? 'White' : 'Black'} to move (~{current?.rating ?? 1200} Elo)
        </p>
        <button
          type="button"
          onClick={() => setPhase('ended')}
          className="w-full rounded-lg border border-border-subtle bg-surface-elevated py-2 text-xs font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
        >
          End Run
        </button>
      </div>
    </div>
  );
}
