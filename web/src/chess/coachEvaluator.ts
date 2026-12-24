import { Chess } from 'chess.js';
import { sanToSpoken } from '../services/coachVoice';
import { StockfishWorker } from '../workers/stockfishWorker';
import { cpToWinProbWhite, type MoveClassification } from './reviewEngine';

export interface CoachEvaluation {
  playedSan: string;
  playedUci: string;
  bestMoveUci: string | null;
  bestMoveSan: string | null;
  classification: MoveClassification;
  shouldWarn: boolean;
  message: string;
  speechText: string;
}

function uciToSan(fen: string, uci: string | null): string | null {
  if (!uci || uci === '(none)' || uci === '0000' || uci.length < 4) return null;
  try {
    const ch = new Chess(fen);
    const m = ch.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined,
    });
    return m.san;
  } catch {
    return null;
  }
}

export class CoachEvaluator {
  private readonly worker = new StockfishWorker();

  public terminate(): void {
    this.worker.terminate();
  }

  public async evaluatePlayerMove(params: {
    fenBefore: string;
    fenAfter: string;
    playedUci: string;
    playedSan: string;
    playerColor: 'w' | 'b';
    signal?: AbortSignal;
  }): Promise<CoachEvaluation> {
    const { fenBefore, fenAfter, playedUci, playedSan, playerColor, signal } = params;

    await this.worker.init();

    const evalPos = async (fen: string) => {
      const ch = new Chess(fen);
      const turn = ch.turn();
      if (ch.isCheckmate()) {
        return {
          evalCp: turn === 'b' ? 10000 : -10000,
          evalMate: 0 as number | null,
          bestMoveUci: null as string | null,
        };
      }
      if (ch.isDraw() || ch.moves().length === 0) {
        return { evalCp: 0, evalMate: null as number | null, bestMoveUci: null as string | null };
      }
      const res = await this.worker.search({
        fen,
        depth: 8,
        movetimeMs: 160,
        multiPv: 1,
        signal,
      });
      const l = res.lines[0];
      const sign = turn === 'w' ? 1 : -1;
      let evalCp = 0;
      let evalMate: number | null = null;
      if (l?.scoreMate !== null && l?.scoreMate !== undefined) {
        evalMate = l.scoreMate * sign;
        evalCp = evalMate > 0 ? 10000 : -10000;
      } else if (l?.scoreCp !== null && l?.scoreCp !== undefined) {
        evalCp = l.scoreCp * sign;
      }
      const bestMoveUci =
        res.bestMove && res.bestMove !== '(none)' && res.bestMove !== '0000'
          ? res.bestMove
          : null;
      return { evalCp, evalMate, bestMoveUci };
    };

    const before = await evalPos(fenBefore);
    const after = await evalPos(fenAfter);

    const winBeforeWhite = cpToWinProbWhite(before.evalCp, before.evalMate);
    const winAfterWhite = cpToWinProbWhite(after.evalCp, after.evalMate);
    const moverBefore = playerColor === 'w' ? winBeforeWhite : 1 - winBeforeWhite;
    const moverAfter = playerColor === 'w' ? winAfterWhite : 1 - winAfterWhite;
    const loss = Math.max(0, moverBefore - moverAfter);

    let classification: MoveClassification = 'good';
    if (after.evalMate === 0 || (before.bestMoveUci && playedUci === before.bestMoveUci)) {
      classification = 'best';
    } else if (loss <= 0.02) {
      classification = 'excellent';
    } else if (loss <= 0.05) {
      classification = 'good';
    } else if (loss <= 0.10) {
      classification = 'inaccuracy';
    } else if (loss <= 0.20) {
      classification = 'mistake';
    } else {
      classification = 'blunder';
    }

    const bestMoveSan = uciToSan(fenBefore, before.bestMoveUci);
    const shouldWarn = classification === 'mistake' || classification === 'blunder';

    let message = '';
    let speechText = '';

    if (after.evalMate === 0) {
      message = `Checkmate with ${playedSan}!`;
      speechText = `Checkmate! Well played.`;
    } else if (classification === 'best') {
      message = `Best move! ${playedSan} is the engine's top choice.`;
      speechText = `${sanToSpoken(playedSan)}. Best move!`;
    } else if (classification === 'excellent' || classification === 'good') {
      message = `Solid move (${playedSan}).`;
      speechText = `Good move.`;
    } else if (classification === 'inaccuracy') {
      message = bestMoveSan
        ? `Inaccuracy (${playedSan}). ${bestMoveSan} was slightly stronger.`
        : `Inaccuracy (${playedSan}).`;
      speechText = bestMoveSan
        ? `Small inaccuracy. ${sanToSpoken(bestMoveSan)} was slightly better.`
        : `Small inaccuracy.`;
    } else if (classification === 'mistake') {
      message = bestMoveSan
        ? `Mistake (${playedSan})! Consider ${bestMoveSan} instead.`
        : `Mistake (${playedSan})!`;
      speechText = bestMoveSan
        ? `Careful, that's a mistake. Try ${sanToSpoken(bestMoveSan)} instead.`
        : `Careful, that's a mistake.`;
    } else {
      message = bestMoveSan
        ? `Blunder (${playedSan})! ${bestMoveSan} was much better.`
        : `Blunder (${playedSan})!`;
      speechText = bestMoveSan
        ? `Watch out, that's a blunder! ${sanToSpoken(bestMoveSan)} was much better.`
        : `Watch out, that's a blunder!`;
    }

    return {
      playedSan,
      playedUci,
      bestMoveUci: before.bestMoveUci,
      bestMoveSan,
      classification,
      shouldWarn,
      message,
      speechText,
    };
  }
}
