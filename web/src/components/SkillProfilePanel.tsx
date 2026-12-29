import { useMemo } from 'react';
import type { Key } from 'chessground/types';
import { Loader2, Square, Target } from 'lucide-react';
import { ChessBoard } from './ChessBoard';
import { EvalBar } from './EvalBar';

export interface SkillScores {
  opening: number | null;
  tactics: number | null;
  endgame: number | null;
  conversion: number | null;
  resource: number | null;
  control: number | null;
}

export interface ColorSplitStats {
  whiteGames: number;
  whiteWins: number;
  whiteAccSum: number;
  whiteAccCount: number;
  blackGames: number;
  blackWins: number;
  blackAccSum: number;
  blackAccCount: number;
}

export interface LiveScanSnapshot {
  currentIndex: number; // 1-based game index being scanned
  totalGames: number;
  completedGames: number;
  currentLabel: string;
  currentFen: string;
  currentLastMove?: [Key, Key];
  currentEvalCp: number;
  currentEvalMate: number | null;
  currentPly: number;
  currentTotalPlies: number;
  totalMovesChecked: number;
  overallAccuracy: number | null;
  gameAccuracies: number[];
}

const AXES: { key: keyof SkillScores; label: string }[] = [
  { key: 'opening', label: 'Opening' },
  { key: 'tactics', label: 'Tactics' },
  { key: 'endgame', label: 'Endgame' },
  { key: 'conversion', label: 'Conversion' },
  { key: 'resource', label: 'Resource' },
  { key: 'control', label: 'Control' },
];

export function findWeakestSkill(
  scores: SkillScores,
): { key: keyof SkillScores; label: string; score: number } | null {
  let worst: { key: keyof SkillScores; label: string; score: number } | null = null;
  for (const ax of AXES) {
    const val = scores[ax.key];
    if (val === null) continue;
    if (!worst || val < worst.score) {
      worst = { key: ax.key, label: ax.label, score: Math.round(val) };
    }
  }
  return worst;
}

/** Pure-SVG 6-axis hexagon radar chart for Opening/Tactics/Endgame/Conversion/Resource/Control. */
export function SkillRadarChart({
  scores,
  subtitle,
  compact = false,
}: {
  scores: SkillScores;
  subtitle?: string;
  compact?: boolean;
}) {
  const size = compact ? 210 : 250;
  const cx = size / 2;
  const cy = size / 2;
  const maxR = compact ? 64 : 76;

  const pointAt = (idx: number, ratio: number): [number, number] => {
    const angle = (-Math.PI / 2) + (idx * (Math.PI * 2)) / AXES.length;
    return [cx + Math.cos(angle) * maxR * ratio, cy + Math.sin(angle) * maxR * ratio];
  };

  const rings = [0.25, 0.5, 0.75, 1];
  const polyPoints = useMemo(() => {
    return AXES.map((ax, i) => {
      const raw = scores[ax.key];
      const clamped = raw === null ? 0.15 : Math.max(0.08, Math.min(1, raw / 100));
      const [x, y] = pointAt(i, clamped);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scores, compact]);

  const weakest = findWeakestSkill(scores);

  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-border-subtle bg-surface-bg p-3">
      <div className="flex w-full items-center justify-between text-[11px] mb-1">
        <span className="font-semibold text-ink-primary">Your skill profile</span>
        {subtitle && <span className="text-ink-muted tabular-nums">{subtitle}</span>}
      </div>

      <svg
        viewBox={`0 0 ${size} ${size}`}
        className={compact ? 'h-[195px] w-[195px]' : 'h-[230px] w-[230px]'}
        role="img"
        aria-label="Six-axis chess skill profile radar chart"
      >
        {rings.map((r) => (
          <polygon
            key={r}
            points={AXES.map((_, i) => pointAt(i, r).map((n) => n.toFixed(1)).join(',')).join(' ')}
            fill="none"
            stroke="currentColor"
            className="text-border-subtle"
            strokeWidth={r === 1 ? 1.2 : 0.8}
          />
        ))}
        {AXES.map((_, i) => {
          const [x, y] = pointAt(i, 1);
          return (
            <line
              key={i}
              x1={cx}
              y1={cy}
              x2={x}
              y2={y}
              stroke="currentColor"
              className="text-border-subtle"
              strokeWidth={0.8}
            />
          );
        })}

        <polygon
          points={polyPoints}
          fill="rgba(234, 179, 8, 0.24)"
          stroke="#eab308"
          strokeWidth={2}
          strokeLinejoin="round"
        />

        {AXES.map((ax, i) => {
          const val = scores[ax.key];
          const [lx, ly] = pointAt(i, 1.32);
          const isWorst = weakest?.key === ax.key;
          return (
            <g key={ax.key}>
              <text
                x={lx}
                y={ly - 5}
                textAnchor="middle"
                className={`text-[11px] font-bold tabular-nums ${
                  isWorst ? 'fill-amber-400' : 'fill-zinc-100'
                }`}
              >
                {val === null ? '—' : Math.round(val)}
              </text>
              <text
                x={lx}
                y={ly + 8}
                textAnchor="middle"
                className="fill-zinc-400 text-[9.5px] font-medium"
              >
                {ax.label}
              </text>
            </g>
          );
        })}
      </svg>

      {weakest && (
        <p className="mt-0.5 text-[11px] text-amber-300 text-center">
          Biggest leak: <strong>{weakest.label}</strong> ({weakest.score})
        </p>
      )}
    </div>
  );
}

/** Lumichess-style live scan theater shown while batch-analyzing games. */
export function LiveScanTheater({
  snapshot,
  scores,
  onStop,
}: {
  snapshot: LiveScanSnapshot;
  scores: SkillScores;
  onStop: () => void;
}) {
  const pct =
    snapshot.totalGames > 0
      ? Math.min(
          100,
          Math.round(
            ((snapshot.completedGames +
              (snapshot.currentTotalPlies > 0
                ? snapshot.currentPly / snapshot.currentTotalPlies
                : 0)) /
              snapshot.totalGames) *
              100,
          ),
        )
      : 0;
  const sparkBars = snapshot.gameAccuracies.slice(-40);
  const slotCount = Math.max(sparkBars.length, Math.min(40, snapshot.totalGames));

  return (
    <section className="rounded-xl border border-amber-500/35 bg-surface-panel p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-base font-bold text-ink-primary">
            <Loader2 className="h-4 w-4 animate-spin text-amber-400 shrink-0" />
            <span className="truncate">
              Reading your {snapshot.totalGames} games
            </span>
          </h3>
          <p className="text-xs text-ink-secondary truncate">
            Game {snapshot.currentIndex} of {snapshot.totalGames} · {snapshot.currentLabel}
          </p>
        </div>
        <button
          type="button"
          onClick={onStop}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-semibold text-ink-primary hover:border-red-500/50 hover:text-red-400 cursor-pointer"
        >
          <Square className="h-3 w-3 fill-current" />
          Stop
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,260px)_1fr_210px] lg:items-stretch">
        {/* Live board replay */}
        <div className="rounded-xl border border-border-subtle bg-surface-bg p-2.5 flex flex-col gap-2">
          <div className="flex items-center justify-between text-[11px] text-ink-muted">
            <span className="font-medium text-ink-secondary">Now checking</span>
            <span className="tabular-nums">game {snapshot.currentIndex}</span>
          </div>
          <div className="flex items-stretch gap-1.5">
            <div className="w-3.5 shrink-0">
              <EvalBar
                evalCp={snapshot.currentEvalCp}
                evalMate={snapshot.currentEvalMate}
                orientation="white"
              />
            </div>
            <div className="flex-1 min-w-0 pointer-events-none">
              <ChessBoard
                fen={snapshot.currentFen}
                orientation="white"
                turnColor={snapshot.currentFen.split(' ')[1] === 'b' ? 'black' : 'white'}
                lastMove={snapshot.currentLastMove}
              />
            </div>
          </div>
          <p className="text-[10px] text-ink-muted text-center tabular-nums">
            Move {snapshot.currentPly} / {snapshot.currentTotalPlies || '—'}
          </p>
        </div>

        {/* Live 6-axis radar */}
        <SkillRadarChart
          scores={scores}
          subtitle={`from ${snapshot.completedGames} game${snapshot.completedGames === 1 ? '' : 's'}`}
        />

        {/* KPI cards */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-1 flex-col justify-between rounded-xl bg-amber-400/90 p-3.5 text-zinc-950 shadow-sm">
            <p className="text-[11px] font-semibold opacity-80">Games read</p>
            <div className="flex items-baseline gap-1 mt-1">
              <span className="text-4xl font-black tracking-tight tabular-nums">
                {snapshot.completedGames}
              </span>
              <span className="text-base font-bold opacity-70 tabular-nums">
                / {snapshot.totalGames}
              </span>
            </div>
            <div className="mt-3 flex h-10 items-end gap-[2px]">
              {Array.from({ length: slotCount }).map((_, i) => {
                const acc = sparkBars[i];
                const hPct = acc !== undefined ? Math.max(18, Math.round(acc)) : 10;
                return (
                  <span
                    key={i}
                    className={`flex-1 rounded-t-xs transition-all duration-200 ${
                      acc !== undefined ? 'bg-zinc-950/85' : 'bg-zinc-950/20'
                    }`}
                    style={{ height: `${hPct}%` }}
                  />
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-border-subtle bg-surface-bg p-3.5 space-y-1.5">
            <p className="text-[11px] font-medium text-ink-muted">Accuracy so far</p>
            <p className="text-3xl font-black text-ink-primary tabular-nums">
              {snapshot.overallAccuracy === null
                ? '—'
                : `${snapshot.overallAccuracy.toFixed(1)}%`}
            </p>
            <p className="text-[11px] text-ink-muted tabular-nums">
              {snapshot.totalMovesChecked.toLocaleString()} moves checked
            </p>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
              <div
                className="h-full rounded-full bg-emerald-400 transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Wide bottom progress bar */}
      <div className="relative h-9 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface-bg">
        <div
          className="h-full bg-amber-400/85 transition-all duration-300"
          style={{ width: `${pct}%` }}
        />
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs font-bold text-ink-primary drop-shadow-sm tabular-nums">
          Reading game {snapshot.currentIndex} of {snapshot.totalGames} ({pct}%)
        </span>
      </div>
    </section>
  );
}

/** White vs Black split + 6-axis radar summary rendered inside Performance Breakdown. */
export function SkillProfileExtras({
  scores,
  colorSplit,
  gamesScanned,
  onFocusWeakest,
}: {
  scores: SkillScores;
  colorSplit: ColorSplitStats;
  gamesScanned: number;
  onFocusWeakest?: () => void;
}) {
  const wAcc =
    colorSplit.whiteAccCount > 0
      ? colorSplit.whiteAccSum / colorSplit.whiteAccCount
      : null;
  const bAcc =
    colorSplit.blackAccCount > 0
      ? colorSplit.blackAccSum / colorSplit.blackAccCount
      : null;
  const wWinPct =
    colorSplit.whiteGames > 0
      ? Math.round((colorSplit.whiteWins / colorSplit.whiteGames) * 100)
      : null;
  const bWinPct =
    colorSplit.blackGames > 0
      ? Math.round((colorSplit.blackWins / colorSplit.blackGames) * 100)
      : null;

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-[240px_1fr] items-stretch">
      <SkillRadarChart
        scores={scores}
        subtitle={`from ${gamesScanned}g`}
        compact
      />
      <div className="flex flex-col justify-between gap-3 rounded-xl border border-border-subtle bg-surface-bg p-3.5 text-xs">
        <div className="space-y-2.5">
          <p className="font-semibold text-ink-primary">Color Performance Split</p>
          <div className="grid grid-cols-2 gap-2.5 tabular-nums">
            <div className="rounded-lg border border-border-subtle bg-surface-elevated p-2.5 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-ink-primary">
                <span className="h-2.5 w-2.5 rounded-full bg-white border border-border-strong" />
                White ({colorSplit.whiteGames}g)
              </div>
              <p className="text-lg font-bold text-ink-primary">
                {wAcc === null ? '—' : `${wAcc.toFixed(1)}%`}
              </p>
              <p className="text-[11px] text-ink-muted">
                Win rate: {wWinPct === null ? '—' : `${wWinPct}%`}
              </p>
            </div>
            <div className="rounded-lg border border-border-subtle bg-surface-elevated p-2.5 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-ink-primary">
                <span className="h-2.5 w-2.5 rounded-full bg-zinc-900 border border-border-strong" />
                Black ({colorSplit.blackGames}g)
              </div>
              <p className="text-lg font-bold text-ink-primary">
                {bAcc === null ? '—' : `${bAcc.toFixed(1)}%`}
              </p>
              <p className="text-[11px] text-ink-muted">
                Win rate: {bWinPct === null ? '—' : `${bWinPct}%`}
              </p>
            </div>
          </div>
        </div>

        {onFocusWeakest && (
          <button
            type="button"
            onClick={onFocusWeakest}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 cursor-pointer"
          >
            <Target className="h-3.5 w-3.5" />
            Smart Focus: Drill Weakest Spots (75% targeted)
          </button>
        )}
      </div>
    </div>
  );
}
