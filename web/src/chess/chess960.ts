/**
 * Chess960 (Fischer Random) position generator using Scharnagl's numbering (0..=959).
 */

const KNIGHT_PAIRS: readonly [number, number][] = [
  [0, 1],
  [0, 2],
  [0, 3],
  [0, 4],
  [1, 2],
  [1, 3],
  [1, 4],
  [2, 3],
  [2, 4],
  [3, 4],
];

function normalizeIndex(index?: number): number {
  if (index === undefined || !Number.isFinite(index)) {
    return Math.floor(Math.random() * 960);
  }
  const int = Math.floor(index);
  return ((int % 960) + 960) % 960;
}

/**
 * Generates a Chess960 back-rank piece arrangement following Scharnagl's exact 960 numbering (0..=959).
 * Position #518 corresponds to the standard starting back rank ("RNBQKBNR").
 */
export function generateChess960BackRank(index?: number): {
  index: number;
  backRank: string;
} {
  const resolvedIndex = normalizeIndex(index);
  const rank = new Array<string>(8).fill('');

  // 1. Light-squared bishop (files b, d, f, h -> indices 1, 3, 5, 7)
  const b1 = resolvedIndex % 4;
  rank[b1 * 2 + 1] = 'B';
  const n2 = Math.floor(resolvedIndex / 4);

  // 2. Dark-squared bishop (files a, c, e, g -> indices 0, 2, 4, 6)
  const b2 = n2 % 4;
  rank[b2 * 2] = 'B';
  const n3 = Math.floor(n2 / 4);

  // 3. Queen on one of the remaining 6 empty squares
  const q = n3 % 6;
  const n4 = Math.floor(n3 / 6);
  const emptyAfterBishops: number[] = [];
  for (let i = 0; i < 8; i++) {
    if (!rank[i]) emptyAfterBishops.push(i);
  }
  rank[emptyAfterBishops[q]] = 'Q';

  // 4. Two knights on the remaining 5 empty squares
  const emptyAfterQueen: number[] = [];
  for (let i = 0; i < 8; i++) {
    if (!rank[i]) emptyAfterQueen.push(i);
  }
  const [k1, k2] = KNIGHT_PAIRS[n4] ?? KNIGHT_PAIRS[0];
  rank[emptyAfterQueen[k1]] = 'N';
  rank[emptyAfterQueen[k2]] = 'N';

  // 5. Remaining 3 empty squares in order: Rook, King, Rook
  const remaining: number[] = [];
  for (let i = 0; i < 8; i++) {
    if (!rank[i]) remaining.push(i);
  }
  rank[remaining[0]] = 'R';
  rank[remaining[1]] = 'K';
  rank[remaining[2]] = 'R';

  return {
    index: resolvedIndex,
    backRank: rank.join(''),
  };
}

/**
 * Generates a full 8-rank FEN for the given Chess960 position index (0..=959, random if omitted).
 * Only emits K/Q/k/q castling flags when the King is on file 'e' and Rooks are on 'a'/'h',
 * ensuring `new Chess(fen)` succeeds cleanly in chess.js v1.4.0 and shakmaty.
 */
export function generateChess960Fen(index?: number): {
  index: number;
  fen: string;
} {
  const { index: resolvedIndex, backRank } = generateChess960BackRank(index);
  const upper = backRank.toUpperCase();
  const lower = backRank.toLowerCase();

  let castling = '-';
  if (upper[4] === 'K') {
    const k = upper[7] === 'R' ? 'K' : '';
    const q = upper[0] === 'R' ? 'Q' : '';
    const flags = `${k}${q}${k.toLowerCase()}${q.toLowerCase()}`;
    if (flags) {
      castling = flags;
    }
  }

  return {
    index: resolvedIndex,
    fen: `${lower}/pppppppp/8/8/8/8/PPPPPPPP/${upper} w ${castling} - 0 1`,
  };
}
