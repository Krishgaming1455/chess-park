import { cpToWinProbWhite, formatEvalScore } from '../chess/reviewEngine';

interface EvalBarProps {
  evalCp: number;
  evalMate: number | null;
  orientation: 'white' | 'black';
}

export function EvalBar({ evalCp, evalMate, orientation }: EvalBarProps) {
  const whiteProb = cpToWinProbWhite(evalCp, evalMate);
  const whitePct = Math.min(97, Math.max(3, Math.round(whiteProb * 100)));
  const label = formatEvalScore(evalCp, evalMate, true);
  const fullLabel = formatEvalScore(evalCp, evalMate, false);
  const whiteAdvantage =
    evalMate !== null ? (evalMate === 0 ? evalCp >= 0 : evalMate > 0) : evalCp >= 0;

  return (
    <div
      className="relative flex h-full w-6 sm:w-7 shrink-0 flex-col overflow-hidden rounded-md border border-border-subtle bg-zinc-900 select-none"
      aria-label={`Evaluation: ${fullLabel}`}
      title={fullLabel}
    >
      {orientation === 'white' ? (
        <>
          <div
            className="w-full bg-zinc-900 transition-all duration-300"
            style={{ height: `${100 - whitePct}%` }}
          />
          <div
            className="w-full bg-zinc-100 transition-all duration-300"
            style={{ height: `${whitePct}%` }}
          />
        </>
      ) : (
        <>
          <div
            className="w-full bg-zinc-100 transition-all duration-300"
            style={{ height: `${whitePct}%` }}
          />
          <div
            className="w-full bg-zinc-900 transition-all duration-300"
            style={{ height: `${100 - whitePct}%` }}
          />
        </>
      )}

      <span
        className={`pointer-events-none absolute inset-x-0 px-0.5 truncate text-center text-[9px] font-bold tabular-nums leading-none ${
          whiteAdvantage
            ? orientation === 'white'
              ? 'bottom-1 text-zinc-900'
              : 'top-1 text-zinc-900'
            : orientation === 'white'
              ? 'top-1 text-zinc-100'
              : 'bottom-1 text-zinc-100'
        }`}
      >
        {label}
      </span>
    </div>
  );
}
