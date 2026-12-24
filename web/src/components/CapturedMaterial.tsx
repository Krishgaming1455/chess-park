import { useMemo } from 'react';

interface CapturedMaterialProps {
  fen: string;
  /** The player color whose captured trophies (opponent's lost pieces) are shown. */
  color: 'white' | 'black';
}

const START_COUNTS: Record<'q' | 'r' | 'b' | 'n' | 'p', number> = {
  q: 1,
  r: 2,
  b: 2,
  n: 2,
  p: 8,
};

const PIECE_VALUES: Record<'q' | 'r' | 'b' | 'n' | 'p', number> = {
  q: 9,
  r: 5,
  b: 3,
  n: 3,
  p: 1,
};

// Unicode chess glyphs (filled glyphs styled via CSS color)
const PIECE_GLYPHS: Record<'q' | 'r' | 'b' | 'n' | 'p', string> = {
  q: '♛',
  r: '♜',
  b: '♝',
  n: '♞',
  p: '♟',
};

export function CapturedMaterial({ fen, color }: CapturedMaterialProps) {
  const { captured, advantage } = useMemo(() => {
    const boardPart = fen.split(' ')[0] ?? '';
    const whiteCounts = { q: 0, r: 0, b: 0, n: 0, p: 0 };
    const blackCounts = { q: 0, r: 0, b: 0, n: 0, p: 0 };

    for (const ch of boardPart) {
      const lower = ch.toLowerCase() as 'q' | 'r' | 'b' | 'n' | 'p';
      if (!(lower in START_COUNTS)) continue;
      if (ch >= 'A' && ch <= 'Z') {
        whiteCounts[lower] += 1;
      } else {
        blackCounts[lower] += 1;
      }
    }

    const whiteValue = (['q', 'r', 'b', 'n', 'p'] as const).reduce(
      (sum, k) => sum + whiteCounts[k] * PIECE_VALUES[k],
      0,
    );
    const blackValue = (['q', 'r', 'b', 'n', 'p'] as const).reduce(
      (sum, k) => sum + blackCounts[k] * PIECE_VALUES[k],
      0,
    );

    const oppCounts = color === 'white' ? blackCounts : whiteCounts;
    const list: { piece: 'q' | 'r' | 'b' | 'n' | 'p'; count: number }[] = [];
    for (const k of ['q', 'r', 'b', 'n', 'p'] as const) {
      const missing = Math.max(0, START_COUNTS[k] - oppCounts[k]);
      if (missing > 0) list.push({ piece: k, count: missing });
    }

    const diff = color === 'white' ? whiteValue - blackValue : blackValue - whiteValue;
    return { captured: list, advantage: diff > 0 ? diff : 0 };
  }, [fen, color]);

  if (captured.length === 0 && advantage === 0) {
    return <div className="h-4" aria-hidden="true" />;
  }

  return (
    <div className="flex h-4 flex-nowrap items-center gap-1 overflow-hidden whitespace-nowrap text-xs leading-none select-none">
      {captured.map(({ piece, count }) => (
        <span
          key={piece}
          className="inline-flex items-center tracking-tighter text-ink-secondary"
          title={`Captured ${piece.toUpperCase()} ×${count}`}
        >
          {Array.from({ length: count }).map((_, i) => (
            <span key={i} className="-ml-0.5 first:ml-0 text-[13px]">
              {PIECE_GLYPHS[piece]}
            </span>
          ))}
        </span>
      ))}
      {advantage > 0 && (
        <span className="ml-0.5 rounded bg-surface-elevated px-1 py-0.5 text-[10px] font-bold tabular-nums text-ink-primary">
          +{advantage}
        </span>
      )}
    </div>
  );
}
