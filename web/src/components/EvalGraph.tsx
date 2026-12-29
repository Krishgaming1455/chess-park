import { cpToWinProbWhite, type AnalyzedMove } from '../chess/reviewEngine';

interface EvalGraphProps {
  initialEvalCp: number;
  initialEvalMate: number | null;
  moves: AnalyzedMove[];
  currentPly: number;
  onSelectPly: (ply: number) => void;
}

const DOT_COLORS: Partial<Record<AnalyzedMove['classification'], string>> = {
  tricky: '#a855f7',
  inaccuracy: '#eab308',
  mistake: '#f97316',
  miss: '#fb7185',
  blunder: '#ef4444',
};

export function EvalGraph({
  initialEvalCp,
  initialEvalMate,
  moves,
  currentPly,
  onSelectPly,
}: EvalGraphProps) {
  if (moves.length === 0) return null;

  const width = 400;
  const height = 96;
  const totalPoints = moves.length + 1;

  const clampCp = (cp: number) => Math.max(-1000, Math.min(1000, cp));
  const toY = (cp: number, mate: number | null) => {
    const prob = cpToWinProbWhite(clampCp(cp), mate);
    const rawY = (1 - prob) * height;
    return Math.max(3, Math.min(height - 3, rawY));
  };

  const points = [
    {
      ply: 0,
      y: toY(initialEvalCp, initialEvalMate),
      classification: undefined as AnalyzedMove['classification'] | undefined,
    },
    ...moves.map((m) => ({
      ply: m.ply,
      y: toY(m.evalCp, m.evalMate),
      classification: m.classification,
    })),
  ];

  const getX = (ply: number) =>
    totalPoints <= 1 ? 0 : (ply / (totalPoints - 1)) * width;

  const linePath = points
    .map(
      (pt, idx) =>
        `${idx === 0 ? 'M' : 'L'} ${getX(pt.ply).toFixed(1)} ${pt.y.toFixed(1)}`
    )
    .join(' ');

  const areaPath = `${linePath} L ${width} ${height} L 0 ${height} Z`;
  const cursorX = getX(Math.min(currentPly, moves.length));

  return (
    <div className="rounded-lg border border-border-subtle bg-surface-bg p-2">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-24 w-full cursor-pointer overflow-visible"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = Math.min(
            1,
            Math.max(0, (e.clientX - rect.left) / rect.width)
          );
          const ply = Math.round(ratio * moves.length);
          onSelectPly(ply);
        }}
      >
        <rect x={0} y={0} width={width} height={height} fill="#181e26" rx={4} />
        <path d={areaPath} fill="rgba(241, 245, 249, 0.85)" />
        <line
          x1={0}
          y1={height / 2}
          x2={width}
          y2={height / 2}
          stroke="rgba(148, 163, 184, 0.45)"
          strokeDasharray="3 3"
          strokeWidth={1}
        />
        <path
          d={linePath}
          fill="none"
          stroke="#10b981"
          strokeWidth={1.75}
          strokeLinejoin="round"
        />

        {points.map((pt) => {
          const dotColor = pt.classification
            ? DOT_COLORS[pt.classification]
            : undefined;
          if (!dotColor) return null;
          return (
            <circle
              key={pt.ply}
              cx={getX(pt.ply)}
              cy={pt.y}
              r={3}
              fill={dotColor}
              stroke="#0c1015"
              strokeWidth={1}
            />
          );
        })}

        <line
          x1={cursorX}
          y1={0}
          x2={cursorX}
          y2={height}
          stroke="#10b981"
          strokeWidth={2}
        />
      </svg>
    </div>
  );
}
