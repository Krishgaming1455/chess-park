import { Chess } from 'chess.js';
import {
  StockfishAbortedError,
  StockfishWorker,
  type StockfishPvLine,
} from '../workers/stockfishWorker';
import {
  BOT_ENGINES,
  BOT_PROFILES,
  LEVEL_CONFIGS,
  type BotEngineId,
  type BotEngineInfo,
  type BotLevel,
  type BotProfile,
  type LevelConfig,
} from './botLevels';
import {
  applyDeviceScaling,
  detectDeviceAiProfile,
  type DeviceAiProfile,
} from './deviceCapabilities';
import { api } from '../services/api';

export {
  BOT_ENGINES,
  BOT_PROFILES,
  LEVEL_CONFIGS,
  type BotEngineId,
  type BotEngineInfo,
  type BotLevel,
  type BotProfile,
  type LevelConfig,
};

export interface BotMoveRequest {
  /** Current position FEN (optional; defaults to standard starting position). */
  fen?: string;
  /** UCI move history from the starting position (e.g. ["e2e4", "e7e5"]). */
  moves: string[];
  /** Bot difficulty level 1..8. */
  level: BotLevel;
  /** Selected engine persona ('stockfish' | 'human' | 'patricia'). */
  engine?: BotEngineId;
  /** Bot's remaining clock time in milliseconds (optional; scales thinking delay). */
  botTimeMs?: number;
  /** Skip artificial post-search thinking delay (e.g. Fast pace in Engine vs Engine). */
  skipDelay?: boolean;
  /** Optional AbortSignal to cancel move computation. */
  signal?: AbortSignal;
}

export interface BotMoveResult {
  /** Chosen move in UCI format (e.g. "e7e5", "e7e8q"). */
  uci: string;
  /** Engine evaluation in centipawns from the bot's perspective (mate mapped to +/-10000). */
  evalCp: number | null;
  /** Mate in N moves from the bot's perspective, if applicable. */
  evalMate: number | null;
  /** Whether the bot has decided to resign in a hopeless position. */
  shouldResign: boolean;
  /** Whether the bot wants to offer a draw in a dead-drawn endgame. */
  shouldOfferDraw: boolean;
  /** Actual thinking time spent in milliseconds (including natural delay). */
  thinkingMs: number;
}

export interface DrawOfferEvalRequest {
  fen?: string;
  moves: string[];
  level: BotLevel;
  signal?: AbortSignal;
}

interface WeightedMove {
  uci: string;
  weight: number;
}

const WHITE_OPENINGS: WeightedMove[] = [
  { uci: 'e2e4', weight: 40 },
  { uci: 'd2d4', weight: 35 },
  { uci: 'c2c4', weight: 15 },
  { uci: 'g1f3', weight: 10 },
];

const BLACK_RESPONSES: Record<string, WeightedMove[]> = {
  e2e4: [
    { uci: 'e7e5', weight: 35 },
    { uci: 'c7c5', weight: 30 },
    { uci: 'e7e6', weight: 18 },
    { uci: 'c7c6', weight: 17 },
  ],
  d2d4: [
    { uci: 'd7d5', weight: 40 },
    { uci: 'g8f6', weight: 35 },
    { uci: 'e7e6', weight: 15 },
    { uci: 'f7f5', weight: 10 },
  ],
  c2c4: [
    { uci: 'e7e5', weight: 35 },
    { uci: 'g8f6', weight: 35 },
    { uci: 'c7c5', weight: 30 },
  ],
  g1f3: [
    { uci: 'd7d5', weight: 40 },
    { uci: 'g8f6', weight: 40 },
    { uci: 'c7c5', weight: 20 },
  ],
};

function pickWeighted(items: WeightedMove[]): string {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let r = Math.random() * total;
  for (const item of items) {
    r -= item.weight;
    if (r <= 0) return item.uci;
  }
  return items[0].uci;
}

function buildChessFromPosition(fen: string | undefined, moves: string[]): Chess {
  const chess = fen ? new Chess(fen) : new Chess();
  if (!fen) {
    for (const uci of moves) {
      const from = uci.slice(0, 2);
      const to = uci.slice(2, 4);
      const promotion = uci.length > 4 ? uci[4] : undefined;
      chess.move({ from, to, promotion });
    }
  }
  return chess;
}

function isLegalUci(chess: Chess, uci: string): boolean {
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const promotion = uci.length > 4 ? uci[4] : undefined;
  return chess.moves({ verbose: true }).some(
    (m) => m.from === from && m.to === to && (promotion ? m.promotion === promotion : true),
  );
}

function normalizeEvalCp(line: StockfishPvLine | undefined): {
  evalCp: number | null;
  evalMate: number | null;
} {
  if (!line) return { evalCp: null, evalMate: null };
  if (line.scoreMate !== null) {
    return {
      evalCp: line.scoreMate > 0 ? 10000 : -10000,
      evalMate: line.scoreMate,
    };
  }
  return { evalCp: line.scoreCp, evalMate: null };
}

function cancellableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new StockfishAbortedError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new StockfishAbortedError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function computeTargetDelayMs(
  cfg: LevelConfig,
  plyCount: number,
  legalMoveCount: number,
  botTimeMs?: number,
): number {
  if (legalMoveCount <= 1) {
    return 180;
  }

  let minMs = cfg.minDelayMs;
  let maxMs = cfg.maxDelayMs;

  if (plyCount < 6) {
    minMs = Math.round(minMs * 0.65);
    maxMs = Math.round(maxMs * 0.65);
  }

  if (botTimeMs !== undefined) {
    if (botTimeMs < 5000) {
      return 80;
    }
    if (botTimeMs < 15000) {
      minMs = Math.min(minMs, 200);
      maxMs = Math.min(maxMs, 400);
    } else if (botTimeMs < 30000) {
      minMs = Math.min(minMs, 350);
      maxMs = Math.min(maxMs, 650);
    }
  }

  return Math.round(minMs + Math.random() * Math.max(0, maxMs - minMs));
}

function selectMoveFromLines(
  lines: StockfishPvLine[],
  bestMove: string,
  cfg: LevelConfig,
  isOpening: boolean,
): { uci: string; chosenLine: StockfishPvLine | undefined } {
  const validLines = lines.filter((l) => l.pv.length > 0);
  if (validLines.length === 0) {
    return { uci: bestMove, chosenLine: undefined };
  }

  const topLine = validLines[0];
  const topEval = normalizeEvalCp(topLine).evalCp ?? 0;

  // Early opening variety: pick among strong top lines within a narrow centipawn band
  if (isOpening && validLines.length > 1) {
    const openingBand = cfg.skillLevel <= 4 ? 110 : 50;
    const candidates = validLines.filter((l) => {
      if (l.scoreMate !== null && l.scoreMate < 0) return false;
      const cp = normalizeEvalCp(l).evalCp ?? 0;
      return topEval - cp <= openingBand;
    });
    if (candidates.length > 1) {
      const idx = Math.floor(Math.random() * candidates.length);
      const picked = candidates[idx];
      return { uci: picked.pv[0], chosenLine: picked };
    }
  }

  // Controlled human-like inaccuracies at low levels
  if (cfg.inaccuracyChance > 0 && validLines.length > 1 && Math.random() < cfg.inaccuracyChance) {
    const alternatives = validLines.slice(1).filter((l) => {
      // Avoid walking into forced mate unless level 1
      if (l.scoreMate !== null && l.scoreMate < 0 && cfg.skillLevel > 0) {
        return false;
      }
      const cp = normalizeEvalCp(l).evalCp ?? 0;
      return topEval - cp <= cfg.maxInaccuracyCpLoss;
    });

    if (alternatives.length > 0) {
      const idx = Math.floor(Math.random() * alternatives.length);
      const picked = alternatives[idx];
      return { uci: picked.pv[0], chosenLine: picked };
    }
  }

  return { uci: topLine.pv[0] || bestMove, chosenLine: topLine };
}

const CENTRAL_SQUARES = new Set(['d4', 'd5', 'e4', 'e5', 'c4', 'c5', 'f4', 'f5']);

function selectHumanLikeMove(
  chess: Chess,
  lines: StockfishPvLine[],
  bestMove: string,
  level: BotLevel,
  plyCount: number,
  lastMoveTo?: string,
): { uci: string; chosenLine?: StockfishPvLine } {
  const validLines = lines.filter((l) => l.pv.length > 0 && isLegalUci(chess, l.pv[0]));
  if (validLines.length === 0) {
    return { uci: bestMove, chosenLine: lines[0] };
  }
  const topLine = validLines[0];
  const topEval = normalizeEvalCp(topLine).evalCp ?? 0;

  // Max centipawn tolerance & temperature tuned per tier for natural human play
  const maxLossByLevel: Record<BotLevel, number> = {
    1: 260,
    2: 180,
    3: 120,
    4: 80,
    5: 50,
    6: 35,
    7: 20,
    8: 12,
    9: 6,
    10: 0,
  };
  const tempByLevel: Record<BotLevel, number> = {
    1: 110,
    2: 80,
    3: 55,
    4: 38,
    5: 25,
    6: 18,
    7: 12,
    8: 8,
    9: 4,
    10: 1,
  };
  const maxLoss = maxLossByLevel[level];
  const temp = tempByLevel[level];

  const scored = validLines
    .map((line) => {
      const uci = line.pv[0];
      const cp = normalizeEvalCp(line).evalCp ?? topEval;
      const loss = Math.max(0, topEval - cp);
      if (loss > maxLoss) return null;

      let humanBias = 0;
      try {
        const test = new Chess(chess.fen());
        const m = test.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci.length > 4 ? uci[4] : undefined,
        });
        if (lastMoveTo && m.to === lastMoveTo && m.captured) humanBias += 28;
        if (m.san === 'O-O' || m.san === 'O-O-O') humanBias += 30;
        if (plyCount < 24 && (m.piece === 'n' || m.piece === 'b')) {
          const fromRank = m.from[1];
          if (fromRank === '1' || fromRank === '8') humanBias += 22;
        }
        if (CENTRAL_SQUARES.has(m.to)) humanBias += 14;
        if (test.inCheck()) humanBias += 12;
        if (
          plyCount < 30 &&
          m.piece === 'r' &&
          (m.from[0] === 'a' || m.from[0] === 'h') &&
          !m.captured
        ) {
          humanBias -= 25;
        }
        if (
          (m.piece === 'q' || m.piece === 'b') &&
          !m.captured &&
          (m.to[1] === '1' || m.to[1] === '8')
        ) {
          humanBias -= 18;
        }
      } catch {
        // ignore
      }

      const utility = -loss + humanBias;
      return { line, uci, weight: Math.exp(utility / temp) };
    })
    .filter((x): x is { line: StockfishPvLine; uci: string; weight: number } => x !== null);

  if (scored.length === 0) {
    return { uci: topLine.pv[0], chosenLine: topLine };
  }

  const totalW = scored.reduce((s, x) => s + x.weight, 0);
  let r = Math.random() * totalW;
  for (const item of scored) {
    r -= item.weight;
    if (r <= 0) {
      return { uci: item.uci, chosenLine: item.line };
    }
  }
  return { uci: scored[0].uci, chosenLine: scored[0].line };
}

/**
 * High-level 8-level Stockfish bot engine running in a Web Worker.
 * Provides opening variety, natural thinking delays, resign/draw evaluation,
 * and clean worker termination to release WASM memory.
 */
export class BotEngine {
  private readonly worker = new StockfishWorker();
  private readonly deviceProfile: DeviceAiProfile = detectDeviceAiProfile();
  private configuredLevel: BotLevel | null = null;
  private consecutiveLosingTurns = 0;
  private lastDrawOfferPly = -100;

  public getDeviceProfile(): DeviceAiProfile {
    return this.deviceProfile;
  }

  public async init(): Promise<void> {
    await this.worker.init();
    await this.worker.setOptions({
      Hash: this.deviceProfile.hashMb,
    });
  }

  public setDebugUci(enabled: boolean): void {
    this.worker.setDebugUci(enabled);
  }

  public async newGame(): Promise<void> {
    this.consecutiveLosingTurns = 0;
    this.lastDrawOfferPly = -100;
    this.configuredLevel = null;
    await this.worker.newGame();
  }

  public isTerminated(): boolean {
    return this.worker.isTerminated();
  }

  public stop(): void {
    this.worker.stop();
  }

  public terminate(): void {
    this.worker.terminate();
  }

  private async ensureLevelConfigured(level: BotLevel): Promise<LevelConfig> {
    const cfg = LEVEL_CONFIGS[level];
    if (this.configuredLevel !== level) {
      await this.worker.setOptions({
        UCI_LimitStrength: cfg.uciLimitStrength,
        UCI_Elo: cfg.uciElo,
        'Skill Level': cfg.skillLevel,
      });
      this.configuredLevel = level;
    }
    return cfg;
  }

  public async selectMove(request: BotMoveRequest): Promise<BotMoveResult> {
    const startedAt = performance.now();
    const cfg = await this.ensureLevelConfigured(request.level);
    const chess = buildChessFromPosition(request.fen, request.moves);
    const legalMoves = chess.moves({ verbose: true });

    if (legalMoves.length === 0) {
      throw new Error('No legal moves available for bot');
    }

    const plyCount = request.moves.length;
    const isOpening = !request.fen && plyCount < 6;

    // Curated opening variety for ply 0 and ply 1
    if (!request.fen && plyCount === 0) {
      const bookMove = pickWeighted(WHITE_OPENINGS);
      if (isLegalUci(chess, bookMove)) {
        if (!request.skipDelay) {
          const delayMs = computeTargetDelayMs(cfg, plyCount, legalMoves.length, request.botTimeMs);
          await cancellableDelay(delayMs, request.signal);
        }
        return {
          uci: bookMove,
          evalCp: 20,
          evalMate: null,
          shouldResign: false,
          shouldOfferDraw: false,
          thinkingMs: Math.round(performance.now() - startedAt),
        };
      }
    } else if (!request.fen && plyCount === 1) {
      const responses = BLACK_RESPONSES[request.moves[0]];
      if (responses) {
        const bookMove = pickWeighted(responses);
        if (isLegalUci(chess, bookMove)) {
          if (!request.skipDelay) {
            const delayMs = computeTargetDelayMs(cfg, plyCount, legalMoves.length, request.botTimeMs);
            await cancellableDelay(delayMs, request.signal);
          }
          return {
            uci: bookMove,
            evalCp: 0,
            evalMate: null,
            shouldResign: false,
            shouldOfferDraw: false,
            thinkingMs: Math.round(performance.now() - startedAt),
          };
        }
      }
    }

    // Controlled beginner blunders: occasional random legal move (Stockfish classic only)
    if (
      request.engine !== 'human' &&
      request.engine !== 'patricia' &&
      cfg.randomMoveChance > 0 &&
      plyCount >= 2 &&
      Math.random() < cfg.randomMoveChance
    ) {
      const picked = legalMoves[Math.floor(Math.random() * legalMoves.length)];
      const randUci = `${picked.from}${picked.to}${picked.promotion ?? ''}`;
      if (!request.skipDelay) {
        const delayMs = computeTargetDelayMs(cfg, plyCount, legalMoves.length, request.botTimeMs);
        await cancellableDelay(delayMs, request.signal);
      }
      return {
        uci: randUci,
        evalCp: null,
        evalMate: null,
        shouldResign: false,
        shouldOfferDraw: false,
        thinkingMs: Math.round(performance.now() - startedAt),
      };
    }

    // Patricia 5.0 server-hosted engine path
    if (request.engine === 'patricia') {
      try {
        const patRes = await api.getPatriciaMove({
          fen: request.fen,
          moves: request.fen ? [] : request.moves,
          level: request.level,
          movetimeMs:
            request.botTimeMs !== undefined && request.botTimeMs < 8000
              ? 120
              : undefined,
        });
        if (request.signal?.aborted) {
          throw new StockfishAbortedError();
        }
        if (patRes.uci && isLegalUci(chess, patRes.uci)) {
          if (!request.skipDelay) {
            const elapsed = performance.now() - startedAt;
            const targetDelay = computeTargetDelayMs(
              cfg,
              plyCount,
              legalMoves.length,
              request.botTimeMs,
            );
            if (targetDelay > elapsed) {
              await cancellableDelay(targetDelay - elapsed, request.signal);
            }
          }
          return {
            uci: patRes.uci,
            evalCp: patRes.evalCp,
            evalMate: patRes.evalMate,
            shouldResign: false,
            shouldOfferDraw: false,
            thinkingMs: Math.round(performance.now() - startedAt),
          };
        }
      } catch (err) {
        if (err instanceof StockfishAbortedError) throw err;
        // Fall through to Stockfish WASM if Patricia server binary is unavailable
      }
    }

    const scaledCfg = applyDeviceScaling(cfg, this.deviceProfile);
    const isHuman = request.engine === 'human';
    const effectiveMultiPv = isHuman
      ? 6
      : isOpening
        ? Math.max(cfg.multiPv, 4)
        : cfg.multiPv;
    const effectiveDepth = isHuman
      ? Math.min(12, Math.max(5, scaledCfg.depth + 2), this.deviceProfile.maxDepth)
      : scaledCfg.depth;
    const effectiveMovetime =
      request.botTimeMs !== undefined && request.botTimeMs < 8000
        ? Math.min(scaledCfg.movetimeMs, 150)
        : isHuman
          ? Math.max(scaledCfg.movetimeMs, 220)
          : scaledCfg.movetimeMs;

    const searchResult = await this.worker.search({
      fen: request.fen,
      moves: request.fen ? undefined : request.moves,
      depth: effectiveDepth,
      movetimeMs: effectiveMovetime,
      multiPv: effectiveMultiPv,
      signal: request.signal,
    });

    const lastMoveTo =
      request.moves.length > 0
        ? request.moves[request.moves.length - 1].slice(2, 4)
        : undefined;

    const { uci: selectedUci, chosenLine } = isHuman
      ? selectHumanLikeMove(
          chess,
          searchResult.lines,
          searchResult.bestMove,
          request.level,
          plyCount,
          lastMoveTo,
        )
      : selectMoveFromLines(
          searchResult.lines,
          searchResult.bestMove,
          cfg,
          isOpening,
        );

    let finalUci = selectedUci;
    if (!finalUci || finalUci === '(none)' || !isLegalUci(chess, finalUci)) {
      const fallback = legalMoves[0];
      finalUci = `${fallback.from}${fallback.to}${fallback.promotion ?? ''}`;
    }

    const { evalCp, evalMate } = normalizeEvalCp(chosenLine ?? searchResult.lines[0]);

    // Resign evaluation (only after move 12 = 24 plies)
    const isHopeless =
      plyCount >= 24 &&
      ((evalCp !== null && evalCp <= cfg.resignCp) ||
        (evalMate !== null && evalMate < 0 && evalMate >= -4));

    if (isHopeless) {
      this.consecutiveLosingTurns += 1;
    } else {
      this.consecutiveLosingTurns = 0;
    }
    const shouldResign = this.consecutiveLosingTurns >= cfg.resignConsecutiveTurns;

    // Draw offer evaluation in long dead-equal endgames
    let shouldOfferDraw = false;
    if (
      !shouldResign &&
      plyCount >= 80 &&
      plyCount - this.lastDrawOfferPly >= 16 &&
      evalMate === null &&
      evalCp !== null &&
      Math.abs(evalCp) <= 15 &&
      Math.random() < 0.25
    ) {
      shouldOfferDraw = true;
      this.lastDrawOfferPly = plyCount;
    }

    // Natural thinking delay (subtract elapsed search time)
    if (!request.skipDelay) {
      const targetDelayMs = computeTargetDelayMs(cfg, plyCount, legalMoves.length, request.botTimeMs);
      const elapsedMs = performance.now() - startedAt;
      const remainingDelayMs = Math.max(0, targetDelayMs - elapsedMs);
      await cancellableDelay(remainingDelayMs, request.signal);
    }

    return {
      uci: finalUci,
      evalCp,
      evalMate,
      shouldResign,
      shouldOfferDraw,
      thinkingMs: Math.round(performance.now() - startedAt),
    };
  }

  public async evaluateDrawOffer(request: DrawOfferEvalRequest): Promise<boolean> {
    if (request.moves.length < 20) {
      return false;
    }

    const cfg = LEVEL_CONFIGS[request.level];
    const searchResult = await this.worker.search({
      fen: request.fen,
      moves: request.fen ? undefined : request.moves,
      depth: 8,
      movetimeMs: 250,
      multiPv: 1,
      signal: request.signal,
    });

    const { evalCp, evalMate } = normalizeEvalCp(searchResult.lines[0]);
    if (evalMate !== null) {
      // Accept if bot is getting mated, decline if bot has forced mate
      return evalMate < 0;
    }
    if (evalCp === null) {
      return false;
    }

    return evalCp <= cfg.drawAcceptCp;
  }
}

export { StockfishAbortedError };
