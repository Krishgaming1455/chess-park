import { Chess } from 'chess.js';
import {
  type EcoDataset,
  type EcoOpening,
  getBookContinuations,
  identifyOpening,
  isBookPrefix,
} from './ecoDataset.ts';

export type TrainerMode = 'mainline' | 'bot';
export type TrainerMoveFeedback = 'mainline' | 'variation' | 'incorrect';
export type TrainerStatus = 'playing' | 'completed' | 'off_book';

export interface TrainerMoveEvaluation {
  san: string;
  uci: string;
  feedback: TrainerMoveFeedback;
  expectedMove: string | null;
  matchedOpening: EcoOpening | null;
  alternatives: string[];
  message: string;
}

export interface TrainerStats {
  mainlineCount: number;
  variationCount: number;
  incorrectCount: number;
}

export interface TrainerState {
  opening: EcoOpening;
  playerSide: 'w' | 'b';
  mode: TrainerMode;
  moves: string[];
  fen: string;
  turn: 'w' | 'b';
  ply: number;
  targetPlyCount: number;
  status: TrainerStatus;
  lastEvaluation: TrainerMoveEvaluation | null;
  history: TrainerMoveEvaluation[];
  matchedOpening: EcoOpening | null;
  nextExpectedMove: string | null;
  bookContinuations: string[];
  stats: TrainerStats;
}

export interface CreateTrainerOptions {
  playerSide?: 'w' | 'b';
  mode?: TrainerMode;
}

export interface SubmitMoveOptions {
  /** When true, an off-book ('incorrect') move is still applied to the board for free exploration. */
  allowOffBook?: boolean;
}

export interface SubmitMoveResult {
  legal: boolean;
  state: TrainerState;
  evaluation: TrainerMoveEvaluation | null;
}

function replayMoves(moves: string[]): Chess {
  const chess = new Chess();
  for (const san of moves) {
    chess.move(san);
  }
  return chess;
}

function isOnTargetLine(opening: EcoOpening, moves: string[]): boolean {
  if (moves.length > opening.moves.length) return false;
  for (let i = 0; i < moves.length; i++) {
    if (moves[i] !== opening.moves[i]) return false;
  }
  return true;
}

function computeStatus(
  opening: EcoOpening,
  moves: string[],
  mode: TrainerMode,
  dataset: EcoDataset,
): TrainerStatus {
  if (!isBookPrefix(dataset, moves)) {
    return 'off_book';
  }
  if (mode === 'mainline' && isOnTargetLine(opening, moves) && moves.length === opening.moves.length) {
    return 'completed';
  }
  if (mode === 'bot' && getBookContinuations(dataset, moves).length === 0) {
    return 'completed';
  }
  return 'playing';
}

function buildState(
  dataset: EcoDataset,
  opening: EcoOpening,
  playerSide: 'w' | 'b',
  mode: TrainerMode,
  moves: string[],
  history: TrainerMoveEvaluation[],
  lastEvaluation: TrainerMoveEvaluation | null,
  stats: TrainerStats,
): TrainerState {
  const chess = replayMoves(moves);
  const ply = moves.length;
  const onLine = isOnTargetLine(opening, moves);
  const nextExpectedMove =
    onLine && ply < opening.moves.length ? opening.moves[ply] : null;
  const bookContinuations = getBookContinuations(dataset, moves).map((c) => c.move);
  const matchedOpening = identifyOpening(dataset, moves);
  const status = computeStatus(opening, moves, mode, dataset);

  return {
    opening,
    playerSide,
    mode,
    moves,
    fen: chess.fen(),
    turn: chess.turn(),
    ply,
    targetPlyCount: opening.moves.length,
    status,
    lastEvaluation,
    history,
    matchedOpening,
    nextExpectedMove,
    bookContinuations,
    stats,
  };
}

/**
 * Create a new opening training session at the starting position.
 */
export function createTrainerSession(
  dataset: EcoDataset,
  opening: EcoOpening,
  options?: CreateTrainerOptions,
): TrainerState {
  const playerSide = options?.playerSide ?? 'w';
  const mode = options?.mode ?? 'mainline';
  return buildState(
    dataset,
    opening,
    playerSide,
    mode,
    [],
    [],
    null,
    { mainlineCount: 0, variationCount: 0, incorrectCount: 0 },
  );
}

/**
 * Restart the current training session back to ply 0, keeping opening, side, and mode.
 */
export function restartTrainer(
  dataset: EcoDataset,
  state: TrainerState,
): TrainerState {
  return createTrainerSession(dataset, state.opening, {
    playerSide: state.playerSide,
    mode: state.mode,
  });
}

/**
 * Jump to an earlier ply in the current session to explore alternative lines.
 */
export function jumpToPly(
  dataset: EcoDataset,
  state: TrainerState,
  ply: number,
): TrainerState {
  const clamped = Math.max(0, Math.min(ply, state.moves.length));
  const nextMoves = state.moves.slice(0, clamped);
  const nextHistory = state.history.slice(0, clamped);
  const lastEval = nextHistory.length > 0 ? nextHistory[nextHistory.length - 1] : null;
  return buildState(
    dataset,
    state.opening,
    state.playerSide,
    state.mode,
    nextMoves,
    nextHistory,
    lastEval,
    state.stats,
  );
}

/**
 * Undo the last half-move in the trainer session.
 */
export function undoTrainerMove(
  dataset: EcoDataset,
  state: TrainerState,
): TrainerState {
  if (state.moves.length === 0) return state;
  return jumpToPly(dataset, state, state.moves.length - 1);
}

/**
 * Evaluate and submit a player's move in the trainer.
 * By default, `'incorrect'` (off-book) moves are not applied to the board so the player can retry,
 * unless `options.allowOffBook` is true.
 */
export function submitPlayerMove(
  dataset: EcoDataset,
  state: TrainerState,
  move: { from: string; to: string; promotion?: string } | string,
  options?: SubmitMoveOptions,
): SubmitMoveResult {
  const chess = replayMoves(state.moves);
  let played;
  try {
    played = chess.move(move);
  } catch {
    return { legal: false, state, evaluation: null };
  }
  if (!played) {
    return { legal: false, state, evaluation: null };
  }

  const san = played.san;
  const uci = `${played.from}${played.to}${played.promotion ?? ''}`;
  const nextMoves = [...state.moves, san];
  const onTargetBefore = isOnTargetLine(state.opening, state.moves);
  const expectedMove =
    onTargetBefore && state.ply < state.opening.moves.length
      ? state.opening.moves[state.ply]
      : null;

  const alternatives = getBookContinuations(dataset, state.moves)
    .map((c) => c.move)
    .filter((m) => m !== san);

  const inBook = isBookPrefix(dataset, nextMoves);
  const matchedOpening = inBook ? identifyOpening(dataset, nextMoves) : null;

  let feedback: TrainerMoveFeedback;
  let message: string;

  if (expectedMove && san === expectedMove) {
    feedback = 'mainline';
    message = `Main line: ${san} matches ${state.opening.name}.`;
  } else if (inBook) {
    feedback = 'variation';
    message = matchedOpening
      ? `Common variation: ${san} (${matchedOpening.eco} ${matchedOpening.name}).`
      : `Book variation: ${san} is a known ECO continuation${expectedMove ? ` (target line was ${expectedMove})` : ''}.`;
  } else {
    feedback = 'incorrect';
    message = expectedMove
      ? `Off-book: ${san} leaves opening theory. Expected ${expectedMove}.`
      : `Off-book: ${san} leaves ECO opening theory.`;
  }

  const evaluation: TrainerMoveEvaluation = {
    san,
    uci,
    feedback,
    expectedMove,
    matchedOpening,
    alternatives,
    message,
  };

  const nextStats: TrainerStats = {
    mainlineCount: state.stats.mainlineCount + (feedback === 'mainline' ? 1 : 0),
    variationCount: state.stats.variationCount + (feedback === 'variation' ? 1 : 0),
    incorrectCount: state.stats.incorrectCount + (feedback === 'incorrect' ? 1 : 0),
  };

  if (feedback === 'incorrect' && !options?.allowOffBook) {
    const updated: TrainerState = {
      ...state,
      lastEvaluation: evaluation,
      stats: nextStats,
    };
    return { legal: true, state: updated, evaluation };
  }

  const nextState = buildState(
    dataset,
    state.opening,
    state.playerSide,
    state.mode,
    nextMoves,
    [...state.history, evaluation],
    evaluation,
    nextStats,
  );

  return { legal: true, state: nextState, evaluation };
}

/**
 * Pick the book-following bot's next SAN move from the current trainer position.
 * Returns null if the position is off-book or no book continuations exist.
 */
export function pickBookBotMove(
  dataset: EcoDataset,
  state: TrainerState,
): string | null {
  const onTarget = isOnTargetLine(state.opening, state.moves);
  const expected =
    onTarget && state.ply < state.opening.moves.length
      ? state.opening.moves[state.ply]
      : null;

  if (state.mode === 'mainline') {
    return expected;
  }

  const continuations = getBookContinuations(dataset, state.moves);
  if (continuations.length === 0) {
    return null;
  }

  // In 'bot' mode, prefer the target mainline 70% of the time when on-line,
  // otherwise sample among top book continuations weighted by theory depth.
  if (expected && Math.random() < 0.7) {
    return expected;
  }

  const pool = continuations.slice(0, Math.min(4, continuations.length));
  const totalWeight = pool.reduce((sum, c) => sum + c.openings.length, 0);
  let r = Math.random() * totalWeight;
  for (const candidate of pool) {
    r -= candidate.openings.length;
    if (r <= 0) {
      return candidate.move;
    }
  }
  return pool[0].move;
}

/**
 * Advance the trainer by one book-following bot move if it is the bot's turn.
 */
export function applyBotMove(
  dataset: EcoDataset,
  state: TrainerState,
): { state: TrainerState; move: string | null } {
  if (state.turn === state.playerSide || state.status !== 'playing') {
    return { state, move: null };
  }

  const botSan = pickBookBotMove(dataset, state);
  if (!botSan) {
    return { state, move: null };
  }

  const chess = replayMoves(state.moves);
  const played = chess.move(botSan);
  if (!played) {
    return { state, move: null };
  }

  const nextMoves = [...state.moves, played.san];
  const onTargetBefore = isOnTargetLine(state.opening, state.moves);
  const expectedMove =
    onTargetBefore && state.ply < state.opening.moves.length
      ? state.opening.moves[state.ply]
      : null;
  const matchedOpening = identifyOpening(dataset, nextMoves);
  const feedback: TrainerMoveFeedback =
    expectedMove && played.san === expectedMove ? 'mainline' : 'variation';

  const evaluation: TrainerMoveEvaluation = {
    san: played.san,
    uci: `${played.from}${played.to}${played.promotion ?? ''}`,
    feedback,
    expectedMove,
    matchedOpening,
    alternatives: getBookContinuations(dataset, state.moves)
      .map((c) => c.move)
      .filter((m) => m !== played.san),
    message:
      feedback === 'mainline'
        ? `Bot played main line: ${played.san}.`
        : `Bot played book variation: ${played.san}${matchedOpening ? ` (${matchedOpening.name})` : ''}.`,
  };

  const nextState = buildState(
    dataset,
    state.opening,
    state.playerSide,
    state.mode,
    nextMoves,
    [...state.history, evaluation],
    evaluation,
    state.stats,
  );

  return { state: nextState, move: played.san };
}
