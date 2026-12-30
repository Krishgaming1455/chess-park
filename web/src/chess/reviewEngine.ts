import { Chess } from 'chess.js';
import { isBookPrefix, loadEcoDataset } from '../openings/ecoDataset.ts';
import {
  StockfishAbortedError,
  StockfishWorker,
  type StockfishPvLine,
} from '../workers/stockfishWorker.ts';

export type MoveClassification =
  | 'brilliant'
  | 'great'
  | 'best'
  | 'excellent'
  | 'good'
  | 'tricky'
  | 'inaccuracy'
  | 'mistake'
  | 'miss'
  | 'blunder'
  | 'book';

export interface ClassificationThresholds {
  /** Max expected-points loss for 'excellent' (default 0.02). */
  excellentMaxLoss: number;
  /** Max expected-points loss for 'good' (default 0.05). */
  goodMaxLoss: number;
  /** Max expected-points loss for 'inaccuracy' (default 0.10). */
  inaccuracyMaxLoss: number;
  /** Max expected-points loss for 'mistake' (default 0.20); above this is 'blunder'. */
  mistakeMaxLoss: number;
}

export const DEFAULT_CLASSIFICATION_THRESHOLDS: ClassificationThresholds = {
  excellentMaxLoss: 0.02,
  goodMaxLoss: 0.05,
  inaccuracyMaxLoss: 0.1,
  mistakeMaxLoss: 0.2,
};

export const ACCURACY_FORMULA_NOTE =
  'Accuracy (0–100) is an independent open approximation computed from per-move win-probability loss (logistic curve on White-perspective centipawns, mapped via 103.17 * exp(-4.354 * loss) - 3.17, clamped to 0–100). It does not replicate Chess.com’s proprietary CAPS/accuracy formula.';

export interface TopEngineLine {
  movesSan: string[];
  movesUci: string[];
  evalCp: number;
  evalMate: number | null;
}

export interface PhaseScores {
  opening: number | null;
  middlegame: number | null;
  endgame: number | null;
}

export interface RetryMoveRequest {
  fenBefore: string;
  bestMoveUci: string | null;
  triedUci: string;
  color: 'w' | 'b';
  depth?: number;
  movetimeMs?: number;
  signal?: AbortSignal;
  /** Optional existing StockfishWorker to reuse instead of spawning a new one. */
  worker?: StockfishWorker;
}

export interface RetryMoveResult {
  triedUci: string;
  triedSan: string;
  classification: MoveClassification;
  evalCp: number;
  evalMate: number | null;
  expectedPointsLoss: number;
  isGoodEnough: boolean;
  feedback: string;
  bestMoveUci: string | null;
  bestMoveSan: string | null;
  afterBestMoveUci: string | null;
  afterTopLines: TopEngineLine[];
}

export interface AnalyzedMove {
  /** 1-based ply index. */
  ply: number;
  /** Side that played this move ('w' | 'b'). */
  color: 'w' | 'b';
  /** Played move in UCI format (e.g. "e2e4"). */
  uci: string;
  /** Played move in SAN format (e.g. "e4"). */
  san: string;
  /** Board FEN after this move was played. */
  fen: string;
  /** Evaluation after this move in centipawns from White's perspective (mate mapped to +/-10000). */
  evalCp: number;
  /** Mate in N moves from White's perspective (+N = White mates, -N = Black mates), or null. */
  evalMate: number | null;
  /** Engine's recommended best move before this ply in UCI format, or null if unavailable. */
  bestMoveUci: string | null;
  /** Engine's recommended best move before this ply in SAN format, or null if unavailable. */
  bestMoveSan: string | null;
  /** Move quality classification based on win-probability / expected-points loss. */
  classification: MoveClassification;
  /** White's win probability [0..1] after this move. */
  winProbWhite: number;
  /** Expected-points loss [0..1] for the moving player on this ply. */
  expectedPointsLoss: number;
  /** Per-move accuracy [0..100] for the moving player. */
  moveAccuracy: number;
  /** Top MultiPV engine lines from the post-move position (up to 3). */
  topLines?: TopEngineLine[];
  /** Best engine continuation from before this move was played (SAN). */
  bestLineSan?: string[];
  /** Best engine continuation from before this move was played (UCI). */
  bestLineUci?: string[];
  /** Opponent's refutation PV in SAN (for inaccuracies/mistakes/blunders). */
  refutationSan?: string[];
  /** Opponent's refutation PV in UCI (for inaccuracies/mistakes/blunders). */
  refutationUci?: string[];
  /** Immediate opponent threat move in UCI (first move of refutation PV). */
  threatUci?: string | null;
}

export interface ClassificationCounts {
  brilliant: number;
  great: number;
  best: number;
  excellent: number;
  good: number;
  tricky: number;
  inaccuracy: number;
  mistake: number;
  miss: number;
  blunder: number;
  book: number;
}

export interface ReviewAnalysisResult {
  initialFen: string;
  /** Initial position evaluation in centipawns from White's perspective. */
  initialEvalCp: number;
  initialEvalMate: number | null;
  moves: AnalyzedMove[];
  whiteAccuracy: number;
  blackAccuracy: number;
  whiteAcpl: number;
  blackAcpl: number;
  estimatedWhiteElo: number;
  estimatedBlackElo: number;
  phaseAccuracy: {
    white: PhaseScores;
    black: PhaseScores;
  };
  whiteCounts: ClassificationCounts;
  blackCounts: ClassificationCounts;
  depth: number;
  fromCache: boolean;
  analyzedAt: string;
}

export interface AnalysisProgress {
  completedPlies: number;
  totalPlies: number;
  percent: number;
  latestMove?: AnalyzedMove;
}

export interface AnalysisOptions {
  /** Stockfish search depth per position (default 12). */
  depth?: number;
  /** Per-position movetime cap in ms (default 450). */
  movetimeMs?: number;
  /** Custom classification thresholds (optional). */
  thresholds?: Partial<ClassificationThresholds>;
  /** Skip reading from local cache (still writes result on completion). */
  bypassCache?: boolean;
  /** Progress callback fired after each ply is evaluated. */
  onProgress?: (progress: AnalysisProgress) => void;
  /** Optional AbortSignal to cancel analysis. */
  signal?: AbortSignal;
  /** Optional pause (ms) between plies to yield CPU in Eco mode. */
  yieldMs?: number;
  /** Skip persisting the result to the local review cache (used by quick post-game previews). */
  skipCacheWrite?: boolean;
  /** Optional cap on parallel Stockfish WASM workers (defaults to auto based on device CPU/RAM). */
  maxWorkers?: number;
  /** Use all detected CPU threads (still respecting basic browser RAM safety). */
  useAllCores?: boolean;
}

export function getMaxSafeWorkerCount(): number {
  if (typeof navigator === 'undefined') return 1;
  const cores = Math.max(1, navigator.hardwareConcurrency || 2);
  const memGb = (navigator as { deviceMemory?: number }).deviceMemory;
  // Each lite-single Stockfish WASM worker uses ~20–30 MB RAM; cap only if device reports very low RAM
  if (memGb !== undefined && memGb <= 2) return Math.min(cores, 2);
  if (memGb !== undefined && memGb <= 4) return Math.min(cores, 4);
  return Math.min(cores, 32);
}

function getRecommendedWorkerCount(
  yieldMs?: number,
  maxWorkers?: number,
  useAllCores?: boolean,
): number {
  if (yieldMs && yieldMs > 0) return 1;
  if (typeof navigator === 'undefined') return 1;
  if (useAllCores) {
    const all = getMaxSafeWorkerCount();
    return maxWorkers !== undefined ? Math.max(1, Math.min(all, maxWorkers)) : all;
  }
  const cores = Math.max(1, navigator.hardwareConcurrency || 2);
  const memGb = (navigator as { deviceMemory?: number }).deviceMemory;
  let count: number;
  if (cores <= 2 || (memGb !== undefined && memGb <= 2)) {
    count = 1;
  } else if (cores <= 4 || (memGb !== undefined && memGb <= 4)) {
    count = 2;
  } else {
    // Leave 1 core free in Auto mode; cap at 8 (users can pick Max to use every thread)
    count = Math.min(8, Math.max(2, cores - 1));
  }
  return maxWorkers !== undefined ? Math.max(1, Math.min(count, maxWorkers)) : count;
}

export interface ParsedGameMove {
  ply: number;
  color: 'w' | 'b';
  uci: string;
  san: string;
  fen: string;
}

export interface ParsedGameInput {
  initialFen: string;
  moves: ParsedGameMove[];
  headers: Record<string, string>;
}

const CACHE_STORAGE_KEY = 'chesspark_review_cache_v5';
const MAX_CACHED_REVIEWS = 25;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * Convert White-perspective centipawns to White's expected win probability [0..1].
 */
export function cpToWinProbWhite(cp: number, mate: number | null): number {
  if (mate !== null) {
    if (mate > 0) return 1;
    if (mate < 0) return 0;
    // mate === 0 means the position is already checkmate; evalCp > 0 => White won, < 0 => Black won.
    return cp >= 0 ? 1 : 0;
  }
  const raw = 1 / (1 + Math.exp(-0.00368208 * clamp(cp, -3000, 3000)));
  return clamp(raw, 0, 1);
}

/**
 * Format an evaluation score for UI display ("#", "Mate in N", or pawn score).
 */
export function formatEvalScore(
  evalCp: number,
  evalMate: number | null,
  compact = false,
): string {
  if (evalMate !== null) {
    if (evalMate === 0) return '#';
    const n = Math.abs(evalMate);
    return compact ? `M${n}` : `Mate in ${n}`;
  }
  const pawns = evalCp / 100;
  if (Math.abs(pawns) < 0.05) return '0.0';
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
}

/**
 * Count non-king pieces (pawns, knights, bishops, rooks, queens) in a FEN string.
 */
export function countNonKingPieces(fen: string): number {
  const placement = fen.split(' ')[0] ?? '';
  let count = 0;
  for (let i = 0; i < placement.length; i++) {
    const ch = placement[i];
    if ('pnbrqPNBRQ'.includes(ch)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Classify a ply into opening (<= 16 plies), endgame (<= 12 non-king pieces),
 * or middlegame.
 */
export function classifyGamePhase(
  ply: number,
  fen: string,
): 'opening' | 'middlegame' | 'endgame' {
  if (countNonKingPieces(fen) <= 12) {
    return 'endgame';
  }
  if (ply <= 16) {
    return 'opening';
  }
  return 'middlegame';
}

/**
 * Compute per-phase mean accuracy for White and Black.
 */
export function computePhaseAccuracy(moves: AnalyzedMove[]): {
  white: PhaseScores;
  black: PhaseScores;
} {
  const buckets = {
    w: { opening: [] as number[], middlegame: [] as number[], endgame: [] as number[] },
    b: { opening: [] as number[], middlegame: [] as number[], endgame: [] as number[] },
  };

  for (const m of moves) {
    const phase = classifyGamePhase(m.ply, m.fen);
    buckets[m.color][phase].push(m.moveAccuracy);
  }

  const avg = (arr: number[]): number | null => {
    if (arr.length === 0) return null;
    const sum = arr.reduce((a, b) => a + b, 0);
    return Math.round((sum / arr.length) * 10) / 10;
  };

  return {
    white: {
      opening: avg(buckets.w.opening),
      middlegame: avg(buckets.w.middlegame),
      endgame: avg(buckets.w.endgame),
    },
    black: {
      opening: avg(buckets.b.opening),
      middlegame: avg(buckets.b.middlegame),
      endgame: avg(buckets.b.endgame),
    },
  };
}

/**
 * Open, non-proprietary performance Elo estimate (400..2600) derived from
 * overall game accuracy (0..100).
 */
export function estimatePerformanceElo(
  accuracy: number,
  counts?: ClassificationCounts,
  opponentElo?: number | null,
  resultScore?: 0 | 0.5 | 1 | null,
): number {
  const norm = clamp(accuracy, 0, 100) / 100;
  // Base open-estimate curve when opponent rating is unknown
  let elo = 400 + Math.pow(norm, 4.5) * 1900;

  if (typeof opponentElo === 'number' && opponentElo > 0) {
    // Anchor to opponent rating so beating a 400-Elo bot doesn't claim 2300+
    const resultDelta =
      resultScore === 1 ? 350 : resultScore === 0 ? -250 : 0;
    const accDelta = (accuracy - 75) * 8;
    const anchored = opponentElo + resultDelta + accDelta;
    elo = Math.min(elo, anchored);
  }

  if (counts) {
    const penalty = Math.min(350, counts.blunder * 60 + counts.mistake * 25 + counts.inaccuracy * 8);
    elo -= penalty;
  }
  return Math.round(clamp(elo, 400, 2600));
}

/**
 * Convert a UCI principal variation into parallel UCI and SAN move arrays.
 */
export function uciPvToSan(
  fen: string,
  pvUci: string[],
  maxMoves = 6,
): { movesUci: string[]; movesSan: string[] } {
  const movesUci: string[] = [];
  const movesSan: string[] = [];
  try {
    const chess = new Chess(fen);
    const limit = Math.min(pvUci.length, maxMoves);
    for (let i = 0; i < limit; i++) {
      const uci = pvUci[i];
      if (!uci || uci.length < 4) break;
      const from = uci.slice(0, 2);
      const to = uci.slice(2, 4);
      const promotion = uci.length > 4 ? uci[4] : undefined;
      const played = chess.move({ from, to, promotion });
      movesUci.push(uci);
      movesSan.push(played.san);
    }
  } catch {
    // Stop on invalid move in PV
  }
  return { movesUci, movesSan };
}

/**
 * Compute per-move accuracy [0..100] from expected-points loss [0..1].
 */
export function lossToMoveAccuracy(loss: number, cpLoss?: number): number {
  const safeLoss = Math.max(0, loss);
  const winAcc = clamp(103.1668 * Math.exp(-5.2 * safeLoss) - 3.1669, 0, 100);
  if (cpLoss === undefined) {
    return Math.round(winAcc * 10) / 10;
  }
  const safeCp = Math.max(0, cpLoss);
  const cpAcc = clamp(100 * Math.exp(-0.0045 * safeCp), 0, 100);
  return clamp(Math.round((0.55 * winAcc + 0.45 * cpAcc) * 10) / 10, 0, 100);
}

function classifyMove(
  playedUci: string,
  bestMoveUci: string | null,
  loss: number,
  thresholds: ClassificationThresholds,
): MoveClassification {
  if (bestMoveUci && playedUci === bestMoveUci) {
    return 'best';
  }
  if (loss <= thresholds.excellentMaxLoss) return 'excellent';
  if (loss <= thresholds.goodMaxLoss) return 'good';
  if (loss <= thresholds.inaccuracyMaxLoss) return 'inaccuracy';
  if (loss <= thresholds.mistakeMaxLoss) return 'mistake';
  return 'blunder';
}

function emptyCounts(): ClassificationCounts {
  return {
    brilliant: 0,
    great: 0,
    best: 0,
    excellent: 0,
    good: 0,
    tricky: 0,
    inaccuracy: 0,
    mistake: 0,
    miss: 0,
    blunder: 0,
    book: 0,
  };
}

const PIECE_VALUES: Record<string, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
};

function hasLegalRecaptureOnSquare(
  fenAfter: string,
  oppCapture: { from: string; to: string; promotion?: string },
): boolean {
  try {
    const ch = new Chess(fenAfter);
    const played = ch.move({
      from: oppCapture.from,
      to: oppCapture.to,
      promotion: oppCapture.promotion,
    });
    if (!played) return true;
    return ch.moves({ verbose: true }).some((r) => r.to === oppCapture.to);
  } catch {
    return true;
  }
}

function isSacrificeCandidate(
  fenAfter: string,
  playedUci: string,
): boolean {
  try {
    const chAfter = new Chess(fenAfter);
    const dest = playedUci.slice(2, 4) as Parameters<Chess['get']>[0];
    const movedPiece = chAfter.get(dest);
    const movedVal = movedPiece ? (PIECE_VALUES[movedPiece.type] ?? 0) : 0;

    // Check ACTUAL legal opponent captures in the resulting position AND verify legal recapture availability
    const legalMoves = chAfter.moves({ verbose: true });
    for (const m of legalMoves) {
      if (!m.captured || m.to !== dest) continue;
      if (!movedPiece || movedVal < 3) continue;
      const capturerVal = PIECE_VALUES[m.piece] ?? 99;
      if (capturerVal < movedVal || !hasLegalRecaptureOnSquare(fenAfter, m)) {
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
}

function isTrickyMove(
  fenBefore: string,
  fenAfter: string,
  playedUci: string,
  playedSan: string,
  moverColor: 'w' | 'b',
  baseClassification: MoveClassification,
  loss: number,
  moverWinAfter: number,
  nextEval: PositionEval,
): boolean {
  // Tricky (!?) is a playable suboptimal move (good or inaccuracy) that creates
  // a practical tactical trap where the opponent has a narrow path to defend.
  if (baseClassification !== 'good' && baseClassification !== 'inaccuracy') {
    return false;
  }
  if (loss > 0.1 || moverWinAfter < 0.25 || nextEval.topLines.length < 2) {
    return false;
  }

  const oppW0 = cpToWinProbWhite(
    nextEval.topLines[0].evalCp,
    nextEval.topLines[0].evalMate,
  );
  const oppW1 = cpToWinProbWhite(
    nextEval.topLines[1].evalCp,
    nextEval.topLines[1].evalMate,
  );
  const oppM0 = moverColor === 'w' ? 1 - oppW0 : oppW0;
  const oppM1 = moverColor === 'w' ? 1 - oppW1 : oppW1;
  const oppTrapGap = oppM0 - oppM1;
  if (oppTrapGap < 0.14) {
    return false;
  }

  if (playedSan.includes('+')) {
    return true;
  }

  try {
    const chBefore = new Chess(fenBefore);
    const chAfter = new Chess(fenAfter);
    const dest = playedUci.slice(2, 4) as Parameters<Chess['get']>[0];
    const orig = playedUci.slice(0, 2);
    const movedPiece = chAfter.get(dest);
    const capturedTarget = chBefore.get(dest);

    // Exclude passive retreats (backward moves without capture)
    const fromRank = Number(orig[1]);
    const toRank = Number(dest[1]);
    const movedBackward =
      moverColor === 'w' ? toRank < fromRank : toRank > fromRank;
    if (movedBackward && !capturedTarget && oppTrapGap < 0.22) {
      return false;
    }

    // Check if the moved piece or resulting position leaves an aggressive trap/sacrifice
    if (isSacrificeCandidate(fenAfter, playedUci)) {
      return true;
    }

    // Aggressive advance into opponent's side or non-trivial threat creating narrow defense
    const enteredEnemyHalf = moverColor === 'w' ? toRank >= 5 : toRank <= 4;
    if (movedPiece && movedPiece.type !== 'k' && enteredEnemyHalf) {
      return true;
    }

    return oppTrapGap >= 0.2;
  } catch {
    return oppTrapGap >= 0.2;
  }
}

function uciToSan(fen: string, uci: string | null): string | null {
  if (!uci || uci === '(none)' || uci.length < 4) return null;
  try {
    const chess = new Chess(fen);
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci.length > 4 ? uci[4] : undefined;
    const move = chess.move({ from, to, promotion });
    return move.san;
  } catch {
    return null;
  }
}

/**
 * Parse either a PGN string or an array of UCI/SAN moves into a canonical sequence
 * of moves with FENs.
 */
export function parseGameInput(pgnOrMoves: string | string[]): ParsedGameInput {
  const chess = new Chess();
  const headers: Record<string, string> = {};

  if (typeof pgnOrMoves === 'string') {
    const trimmed = pgnOrMoves.trim();
    if (!trimmed) {
      return { initialFen: chess.fen(), moves: [], headers };
    }
    chess.loadPgn(trimmed);
    const rawHeaders = chess.getHeaders();
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (v !== undefined) headers[k] = String(v);
    }

    const history = chess.history({ verbose: true });
    const startFen = headers.FEN || new Chess().fen();
    const replay = new Chess(startFen);
    const moves: ParsedGameMove[] = [];

    for (let i = 0; i < history.length; i++) {
      const h = history[i];
      const played = replay.move({
        from: h.from,
        to: h.to,
        promotion: h.promotion,
      });
      moves.push({
        ply: i + 1,
        color: played.color,
        uci: `${played.from}${played.to}${played.promotion ?? ''}`,
        san: played.san,
        fen: replay.fen(),
      });
    }

    return { initialFen: startFen, moves, headers };
  }

  const initialFen = chess.fen();
  const moves: ParsedGameMove[] = [];
  for (let i = 0; i < pgnOrMoves.length; i++) {
    const token = pgnOrMoves[i].trim();
    if (!token) continue;
    let played;
    if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(token)) {
      played = chess.move({
        from: token.slice(0, 2),
        to: token.slice(2, 4),
        promotion: token.length > 4 ? token[4] : undefined,
      });
    } else {
      played = chess.move(token);
    }
    moves.push({
      ply: moves.length + 1,
      color: played.color,
      uci: `${played.from}${played.to}${played.promotion ?? ''}`,
      san: played.san,
      fen: chess.fen(),
    });
  }

  return { initialFen, moves, headers };
}

function hashCacheKey(initialFen: string, moves: ParsedGameMove[], depth: number): string {
  const payload = `${initialFen}|${moves.map((m) => m.uci).join(' ')}|d${depth}|v9`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `rev_${(hash >>> 0).toString(16)}`;
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors
  }
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

function readCachedReview(key: string): ReviewAnalysisResult | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(CACHE_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, ReviewAnalysisResult>;
    const hit = map[key];
    if (!hit) return null;
    return {
      ...hit,
      whiteAcpl: hit.whiteAcpl ?? 0,
      blackAcpl: hit.blackAcpl ?? 0,
      fromCache: true,
    };
  } catch {
    return null;
  }
}

function writeCachedReview(key: string, result: ReviewAnalysisResult): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(CACHE_STORAGE_KEY);
    const map: Record<string, ReviewAnalysisResult> = raw ? JSON.parse(raw) : {};
    map[key] = { ...result, fromCache: false };

    const entries = Object.entries(map);
    if (entries.length > MAX_CACHED_REVIEWS) {
      entries.sort((a, b) => a[1].analyzedAt.localeCompare(b[1].analyzedAt));
      const trimmed = entries.slice(entries.length - MAX_CACHED_REVIEWS);
      const nextMap: Record<string, ReviewAnalysisResult> = {};
      for (const [k, v] of trimmed) {
        nextMap[k] = v;
      }
      storage.setItem(CACHE_STORAGE_KEY, JSON.stringify(nextMap));
    } else {
      storage.setItem(CACHE_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore quota or serialization errors
  }
}

export interface PositionEval {
  evalCp: number;
  evalMate: number | null;
  bestMoveUci: string | null;
  topLines: TopEngineLine[];
}

function lineToWhitePerspective(
  line: StockfishPvLine | undefined,
  turn: 'w' | 'b',
): { evalCp: number; evalMate: number | null } {
  const sign = turn === 'w' ? 1 : -1;
  let evalCp = 0;
  let evalMate: number | null = null;

  if (line) {
    if (line.scoreMate !== null) {
      evalMate = line.scoreMate * sign;
      evalCp = evalMate > 0 ? 10000 : -10000;
    } else if (line.scoreCp !== null) {
      evalCp = line.scoreCp === 0 ? 0 : line.scoreCp * sign;
    }
  }

  return { evalCp, evalMate };
}

function toWhitePerspective(
  lines: StockfishPvLine[],
  bestMove: string,
  fen: string,
  turn: 'w' | 'b',
): PositionEval {
  const primary = lineToWhitePerspective(lines[0], turn);
  const topLines: TopEngineLine[] = lines.slice(0, 3).map((line) => {
    const score = lineToWhitePerspective(line, turn);
    const { movesUci, movesSan } = uciPvToSan(fen, line.pv, 6);
    return {
      movesSan,
      movesUci,
      evalCp: score.evalCp,
      evalMate: score.evalMate,
    };
  });

  return {
    evalCp: primary.evalCp,
    evalMate: primary.evalMate,
    bestMoveUci:
      bestMove && bestMove !== '(none)' && bestMove !== '0000' ? bestMove : null,
    topLines,
  };
}

async function evaluateFenWithWorker(
  worker: StockfishWorker,
  fen: string,
  depth: number,
  movetimeMs: number | undefined,
  multiPv: number,
  signal?: AbortSignal,
): Promise<PositionEval> {
  const chess = new Chess(fen);
  const turn = chess.turn();

  if (chess.isCheckmate()) {
    const winnerIsWhite = turn === 'b';
    return {
      evalCp: winnerIsWhite ? 10000 : -10000,
      evalMate: 0,
      bestMoveUci: null,
      topLines: [],
    };
  }

  if (chess.isDraw() || chess.moves().length === 0) {
    return {
      evalCp: 0,
      evalMate: null,
      bestMoveUci: null,
      topLines: [],
    };
  }

  const res = await worker.search({
    fen,
    depth,
    movetimeMs,
    multiPv,
    signal,
  });

  return toWhitePerspective(res.lines, res.bestMove, fen, turn);
}

/**
 * Local Stockfish WASM game review engine.
 * Evaluates each position in a Web Worker, computes win-probability loss,
 * move classifications, and player accuracies, and caches results locally.
 */
export class ReviewEngine {
  private readonly worker = new StockfishWorker();
  private activeController: AbortController | null = null;

  public isTerminated(): boolean {
    return this.worker.isTerminated();
  }

  public stop(): void {
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = null;
    }
    this.worker.stop();
  }

  public terminate(): void {
    this.stop();
    this.worker.terminate();
  }

  public async evaluatePosition(
    fen: string,
    depth = 12,
    movetimeMs?: number,
    signal?: AbortSignal,
  ): Promise<PositionEval> {
    if (this.worker.isTerminated()) {
      throw new Error('ReviewEngine has been terminated');
    }
    await this.worker.init();
    return evaluateFenWithWorker(this.worker, fen, depth, movetimeMs, 3, signal);
  }

  public async evaluateRetryMove(
    request: Omit<RetryMoveRequest, 'worker'>,
  ): Promise<RetryMoveResult> {
    return evaluateRetryMove({ ...request, worker: this.worker });
  }

  public async startAnalysis(
    pgnOrMoves: string | string[],
    options: AnalysisOptions = {},
  ): Promise<ReviewAnalysisResult> {
    if (this.worker.isTerminated()) {
      throw new Error('ReviewEngine has been terminated');
    }

    this.stop();
    const controller = new AbortController();
    this.activeController = controller;

    const onExternalAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const depth = Math.max(4, Math.min(20, options.depth ?? 12));
    // Omit movetime unless explicitly provided so fixed-depth reviews produce identical results across devices/accounts
    const movetimeMs =
      options.movetimeMs !== undefined ? Math.max(80, options.movetimeMs) : undefined;
    const thresholds: ClassificationThresholds = {
      ...DEFAULT_CLASSIFICATION_THRESHOLDS,
      ...options.thresholds,
    };

    try {
      const parsed = parseGameInput(pgnOrMoves);
      const cacheKey = hashCacheKey(parsed.initialFen, parsed.moves, depth);

      if (!options.bypassCache) {
        const cached = readCachedReview(cacheKey);
        if (cached) {
          options.onProgress?.({
            completedPlies: cached.moves.length,
            totalPlies: cached.moves.length,
            percent: 100,
          });
          return cached;
        }
      }

      if (controller.signal.aborted) {
        throw new StockfishAbortedError('Analysis cancelled');
      }

      const totalPlies = parsed.moves.length;
      const allFens = [parsed.initialFen, ...parsed.moves.map((m) => m.fen)];
      const workerCount =
        totalPlies >= 2
          ? Math.min(
              allFens.length,
              getRecommendedWorkerCount(
                options.yieldMs,
                options.maxWorkers,
                options.useAllCores,
              ),
            )
          : 1;

      const evals = new Array<PositionEval>(allFens.length);

      if (workerCount > 1) {
        const extraWorkers = Array.from(
          { length: workerCount - 1 },
          () => new StockfishWorker(),
        );
        const pool = [this.worker, ...extraWorkers];
        const abortPool = () => {
          for (const w of pool) w.stop();
        };
        controller.signal.addEventListener('abort', abortPool, { once: true });
        try {
          await Promise.all(
            pool.map(async (w) => {
              await w.init();
              await w.newGame();
            }),
          );
          let nextPosIdx = 0;
          let completedPos = 0;
          const runWorker = async (w: StockfishWorker) => {
            while (!controller.signal.aborted) {
              const idx = nextPosIdx++;
              if (idx >= allFens.length) return;
              evals[idx] = await evaluateFenWithWorker(
                w,
                allFens[idx],
                depth,
                movetimeMs,
                3,
                controller.signal,
              );
              completedPos += 1;
              if (!controller.signal.aborted && totalPlies > 0) {
                const approxPlies = Math.min(
                  totalPlies,
                  Math.max(0, completedPos - 1),
                );
                options.onProgress?.({
                  completedPlies: approxPlies,
                  totalPlies,
                  percent: Math.min(
                    99,
                    Math.round((completedPos / allFens.length) * 100),
                  ),
                });
              }
            }
          };
          await Promise.all(pool.map((w) => runWorker(w)));
          if (controller.signal.aborted) {
            throw new StockfishAbortedError('Analysis cancelled');
          }
        } catch (err) {
          controller.abort();
          throw err;
        } finally {
          controller.signal.removeEventListener('abort', abortPool);
          for (const w of extraWorkers) {
            w.terminate();
          }
        }
      } else {
        await this.worker.init();
        await this.worker.newGame();
        evals[0] = await this.evaluatePosition(
          parsed.initialFen,
          depth,
          movetimeMs,
          controller.signal,
        );
      }

      const initialEval = evals[0];

      if (totalPlies === 0) {
        const emptyResult: ReviewAnalysisResult = {
          initialFen: parsed.initialFen,
          initialEvalCp: initialEval.evalCp,
          initialEvalMate: initialEval.evalMate,
          moves: [],
          whiteAccuracy: 100,
          blackAccuracy: 100,
          whiteAcpl: 0,
          blackAcpl: 0,
          estimatedWhiteElo: 2600,
          estimatedBlackElo: 2600,
          phaseAccuracy: {
            white: { opening: null, middlegame: null, endgame: null },
            black: { opening: null, middlegame: null, endgame: null },
          },
          whiteCounts: emptyCounts(),
          blackCounts: emptyCounts(),
          depth,
          fromCache: false,
          analyzedAt: new Date().toISOString(),
        };
        return emptyResult;
      }

      const analyzedMoves: AnalyzedMove[] = [];
      const whiteCounts = emptyCounts();
      const blackCounts = emptyCounts();
      let whiteAccSum = 0;
      let whiteCpLossSum = 0;
      let whiteMoveCount = 0;
      let blackAccSum = 0;
      let blackCpLossSum = 0;
      let blackMoveCount = 0;

      let prevFen = parsed.initialFen;
      let prevEval = initialEval;
      let prevWinWhite = cpToWinProbWhite(prevEval.evalCp, prevEval.evalMate);

      const ecoDataset = await loadEcoDataset().catch(() => null);
      let inBook =
        ecoDataset !== null &&
        parsed.initialFen.startsWith(
          'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR ',
        );

      for (let i = 0; i < parsed.moves.length; i++) {
        if (controller.signal.aborted) {
          throw new StockfishAbortedError('Analysis cancelled');
        }

        const move = parsed.moves[i];
        const nextEval =
          evals[i + 1] ??
          (await this.evaluatePosition(
            move.fen,
            depth,
            movetimeMs,
            controller.signal,
          ));
        const nextWinWhite = cpToWinProbWhite(nextEval.evalCp, nextEval.evalMate);

        const moverWinBefore = move.color === 'w' ? prevWinWhite : 1 - prevWinWhite;
        const moverWinAfter = move.color === 'w' ? nextWinWhite : 1 - nextWinWhite;
        const loss = Math.max(0, moverWinBefore - moverWinAfter);
        const moveCpLoss = clamp(
          move.color === 'w'
            ? prevEval.evalCp - nextEval.evalCp
            : nextEval.evalCp - prevEval.evalCp,
          0,
          1000,
        );

        let classification: MoveClassification;
        let isBookMove = false;
        if (inBook && ecoDataset) {
          const prefixSans = parsed.moves.slice(0, i + 1).map((m) => m.san);
          if (isBookPrefix(ecoDataset, prefixSans)) {
            isBookMove = true;
          } else {
            inBook = false;
          }
        }

        if (isBookMove) {
          classification = 'book';
        } else if (nextEval.evalMate === 0) {
          classification = 'best';
        } else {
          classification = classifyMove(
            move.uci,
            prevEval.bestMoveUci,
            loss,
            thresholds,
          );
          const topGap = (() => {
            if (prevEval.topLines.length < 2) return 1;
            const w0 = cpToWinProbWhite(prevEval.topLines[0].evalCp, prevEval.topLines[0].evalMate);
            const w1 = cpToWinProbWhite(prevEval.topLines[1].evalCp, prevEval.topLines[1].evalMate);
            const m0 = move.color === 'w' ? w0 : 1 - w0;
            const m1 = move.color === 'w' ? w1 : 1 - w1;
            return m0 - m1;
          })();

          if (
            classification === 'best' &&
            prevEval.topLines.length >= 2 &&
            loss <= 0.01 &&
            moverWinBefore < 0.85 &&
            moverWinAfter >= 0.65 &&
            topGap >= 0.1 &&
            isSacrificeCandidate(move.fen, move.uci)
          ) {
            classification = 'brilliant';
          } else if (
            classification === 'best' &&
            prevEval.topLines.length >= 2 &&
            (topGap >= 0.12 ||
              (moverWinBefore <= 0.5 && moverWinAfter >= 0.62 && topGap >= 0.08))
          ) {
            classification = 'great';
          } else if (
            (classification === 'mistake' || classification === 'blunder') &&
            moverWinAfter >= 0.44 &&
            !isSacrificeCandidate(move.fen, move.uci) &&
            (moverWinBefore >= 0.68 ||
              (analyzedMoves.length > 0 &&
                (analyzedMoves[analyzedMoves.length - 1].classification ===
                  'mistake' ||
                  analyzedMoves[analyzedMoves.length - 1].classification ===
                    'blunder')))
          ) {
            classification = 'miss';
          } else if (
            isTrickyMove(
              prevFen,
              move.fen,
              move.uci,
              move.san,
              move.color,
              classification,
              loss,
              moverWinAfter,
              nextEval,
            )
          ) {
            classification = 'tricky';
          }
        }
        const moveAccuracy = isBookMove ? 100 : lossToMoveAccuracy(loss, moveCpLoss);
        const bestMoveSan = uciToSan(prevFen, prevEval.bestMoveUci);

        const isErrorMove =
          classification === 'inaccuracy' ||
          classification === 'mistake' ||
          classification === 'miss' ||
          classification === 'blunder';
        const refutationLine = isErrorMove ? nextEval.topLines[0] : undefined;
        const bestPreLine = prevEval.topLines[0];

        const analyzed: AnalyzedMove = {
          ply: move.ply,
          color: move.color,
          uci: move.uci,
          san: move.san,
          fen: move.fen,
          evalCp: nextEval.evalCp,
          evalMate: nextEval.evalMate,
          bestMoveUci: prevEval.bestMoveUci,
          bestMoveSan,
          classification,
          winProbWhite: nextWinWhite,
          expectedPointsLoss: Math.round(loss * 1000) / 1000,
          moveAccuracy,
          topLines: nextEval.topLines,
          bestLineSan: bestPreLine ? bestPreLine.movesSan.slice(0, 6) : undefined,
          bestLineUci: bestPreLine ? bestPreLine.movesUci.slice(0, 6) : undefined,
          refutationSan: refutationLine ? refutationLine.movesSan.slice(0, 4) : undefined,
          refutationUci: refutationLine ? refutationLine.movesUci.slice(0, 4) : undefined,
          threatUci: refutationLine ? (refutationLine.movesUci[0] ?? null) : null,
        };

        analyzedMoves.push(analyzed);

        if (move.color === 'w') {
          whiteCounts[classification] += 1;
          whiteAccSum += moveAccuracy;
          whiteCpLossSum += moveCpLoss;
          whiteMoveCount += 1;
        } else {
          blackCounts[classification] += 1;
          blackAccSum += moveAccuracy;
          blackCpLossSum += moveCpLoss;
          blackMoveCount += 1;
        }

        options.onProgress?.({
          completedPlies: i + 1,
          totalPlies,
          percent: Math.round(((i + 1) / totalPlies) * 100),
          latestMove: analyzed,
        });

        prevFen = move.fen;
        prevEval = nextEval;
        prevWinWhite = nextWinWhite;

        if (options.yieldMs && options.yieldMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, options.yieldMs));
        }
      }

      const whiteAccuracy =
        whiteMoveCount > 0 ? Math.round((whiteAccSum / whiteMoveCount) * 10) / 10 : 100;
      const blackAccuracy =
        blackMoveCount > 0 ? Math.round((blackAccSum / blackMoveCount) * 10) / 10 : 100;
      const whiteAcpl =
        whiteMoveCount > 0 ? Math.round((whiteCpLossSum / whiteMoveCount) * 10) / 10 : 0;
      const blackAcpl =
        blackMoveCount > 0 ? Math.round((blackCpLossSum / blackMoveCount) * 10) / 10 : 0;

      const result: ReviewAnalysisResult = {
        initialFen: parsed.initialFen,
        initialEvalCp: initialEval.evalCp,
        initialEvalMate: initialEval.evalMate,
        moves: analyzedMoves,
        whiteAccuracy,
        blackAccuracy,
        whiteAcpl,
        blackAcpl,
        estimatedWhiteElo: estimatePerformanceElo(whiteAccuracy, whiteCounts),
        estimatedBlackElo: estimatePerformanceElo(blackAccuracy, blackCounts),
        phaseAccuracy: computePhaseAccuracy(analyzedMoves),
        whiteCounts,
        blackCounts,
        depth,
        fromCache: false,
        analyzedAt: new Date().toISOString(),
      };

      if (!options.skipCacheWrite) {
        writeCachedReview(cacheKey, result);
      }
      return result;
    } finally {
      options.signal?.removeEventListener('abort', onExternalAbort);
      if (this.activeController === controller) {
        this.activeController = null;
      }
    }
  }
}

function buildRetryFeedback(
  triedSan: string,
  classification: MoveClassification,
  bestMoveSan: string | null,
): string {
  switch (classification) {
    case 'best':
      return `Spot on! ${triedSan} is the top engine move.`;
    case 'excellent':
      return `Great find! ${triedSan} keeps nearly all of your advantage.`;
    case 'good':
      return `Solid choice! ${triedSan} is a playable improvement.`;
    case 'tricky':
      return `Tricky !? — ${triedSan} sets a sharp practical trap with only a narrow defense for your opponent.`;
    case 'inaccuracy':
      return bestMoveSan
        ? `${triedSan} is slightly imprecise. Look for a sharper idea like ${bestMoveSan}.`
        : `${triedSan} is slightly imprecise. Try a more active move.`;
    case 'mistake':
      return bestMoveSan
        ? `${triedSan} is still a mistake. Hint: consider ${bestMoveSan}.`
        : `${triedSan} is still a mistake. Look more closely at opponent threats.`;
    case 'blunder':
      return bestMoveSan
        ? `${triedSan} blunders material or tactics! Hint: look at ${bestMoveSan}.`
        : `${triedSan} blunders! Check all captures and checks first.`;
    default:
      return `${triedSan} evaluated.`;
  }
}

/**
 * Evaluate a user's candidate move in interactive "Retry Mistake" mode.
 * Reuses `request.worker` if provided, or spawns and terminates a temporary worker.
 */
export async function evaluateRetryMove(
  request: RetryMoveRequest,
): Promise<RetryMoveResult> {
  const chess = new Chess(request.fenBefore);
  const from = request.triedUci.slice(0, 2);
  const to = request.triedUci.slice(2, 4);
  const promotion = request.triedUci.length > 4 ? request.triedUci[4] : undefined;
  const played = chess.move({ from, to, promotion });
  const triedSan = played.san;
  const fenAfter = chess.fen();

  const ownsWorker = !request.worker;
  const worker = request.worker ?? new StockfishWorker();
  const depth = request.depth ?? 10;
  const movetimeMs = request.movetimeMs ?? 350;

  try {
    await worker.init();
    const beforeEval = await evaluateFenWithWorker(
      worker,
      request.fenBefore,
      depth,
      movetimeMs,
      3,
      request.signal,
    );
    const afterEval = await evaluateFenWithWorker(
      worker,
      fenAfter,
      depth,
      movetimeMs,
      3,
      request.signal,
    );

    const winBeforeWhite = cpToWinProbWhite(beforeEval.evalCp, beforeEval.evalMate);
    const winAfterWhite = cpToWinProbWhite(afterEval.evalCp, afterEval.evalMate);
    const moverWinBefore = request.color === 'w' ? winBeforeWhite : 1 - winBeforeWhite;
    const moverWinAfter = request.color === 'w' ? winAfterWhite : 1 - winAfterWhite;
    const loss = Math.max(0, moverWinBefore - moverWinAfter);

    const effectiveBest = request.bestMoveUci ?? beforeEval.bestMoveUci;
    let classification: MoveClassification =
      afterEval.evalMate === 0
        ? 'best'
        : classifyMove(
            request.triedUci,
            effectiveBest,
            loss,
            DEFAULT_CLASSIFICATION_THRESHOLDS,
          );

    const topGap = (() => {
      if (beforeEval.topLines.length < 2) return 1;
      const w0 = cpToWinProbWhite(beforeEval.topLines[0].evalCp, beforeEval.topLines[0].evalMate);
      const w1 = cpToWinProbWhite(beforeEval.topLines[1].evalCp, beforeEval.topLines[1].evalMate);
      const m0 = request.color === 'w' ? w0 : 1 - w0;
      const m1 = request.color === 'w' ? w1 : 1 - w1;
      return m0 - m1;
    })();

    if (
      classification === 'best' &&
      beforeEval.topLines.length >= 2 &&
      loss <= 0.01 &&
      moverWinBefore < 0.85 &&
      moverWinAfter >= 0.65 &&
      topGap >= 0.1 &&
      isSacrificeCandidate(fenAfter, request.triedUci)
    ) {
      classification = 'brilliant';
    } else if (
      classification === 'best' &&
      beforeEval.topLines.length >= 2 &&
      (topGap >= 0.12 ||
        (moverWinBefore <= 0.5 && moverWinAfter >= 0.62 && topGap >= 0.08))
    ) {
      classification = 'great';
    } else if (
      (classification === 'mistake' || classification === 'blunder') &&
      moverWinAfter >= 0.44 &&
      moverWinBefore >= 0.68
    ) {
      classification = 'miss';
    } else if (
      isTrickyMove(
        request.fenBefore,
        fenAfter,
        request.triedUci,
        triedSan,
        request.color,
        classification,
        loss,
        moverWinAfter,
        afterEval,
      )
    ) {
      classification = 'tricky';
    }

    const bestMoveSan = uciToSan(request.fenBefore, effectiveBest);
    const isGoodEnough =
      classification === 'brilliant' ||
      classification === 'great' ||
      classification === 'best' ||
      classification === 'excellent' ||
      classification === 'good' ||
      (classification === 'tricky' && loss <= 0.06);

    return {
      triedUci: request.triedUci,
      triedSan,
      classification,
      evalCp: afterEval.evalCp,
      evalMate: afterEval.evalMate,
      expectedPointsLoss: Math.round(loss * 1000) / 1000,
      isGoodEnough,
      feedback: buildRetryFeedback(triedSan, classification, bestMoveSan),
      bestMoveUci: effectiveBest,
      bestMoveSan,
      afterBestMoveUci: afterEval.bestMoveUci,
      afterTopLines: afterEval.topLines,
    };
  } finally {
    if (ownsWorker) {
      worker.terminate();
    }
  }
}

export { StockfishAbortedError };
