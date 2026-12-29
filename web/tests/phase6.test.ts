import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import {
  loadEcoDataset,
  getStarterOpenings,
  searchOpenings,
  identifyOpening,
  getBookContinuations,
  getOpeningFens,
  importPgn,
  exportOpeningPgn,
} from '../src/openings/ecoDataset.ts';
import {
  createTrainerSession,
  submitPlayerMove,
  applyBotMove,
  undoTrainerMove,
  restartTrainer,
} from '../src/openings/trainerEngine.ts';
import {
  parseGameInput,
  cpToWinProbWhite,
  formatEvalScore,
  estimatePerformanceElo,
  classifyGamePhase,
  countNonKingPieces,
  computePhaseAccuracy,
  type AnalyzedMove,
} from '../src/chess/reviewEngine.ts';
import { OPENING_TRAPS } from '../src/openings/traps.ts';

async function loadLocalDataset() {
  const ecoPath = resolve(import.meta.dirname, '../public/openings/eco.json');
  const rawJson = await readFile(ecoPath, 'utf8');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(rawJson, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  try {
    return await loadEcoDataset('/openings/eco.json');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describe('ecoDataset', async () => {
  const dataset = await loadLocalDataset();

  it('loads ECO dataset and all 9 starter openings', () => {
    assert.ok(dataset.openings.length > 3000);
    const starters = getStarterOpenings(dataset);
    assert.equal(starters.length, 9);
    const keys = starters.map((s) => s.key);
    assert.ok(keys.includes('italian'));
    assert.ok(keys.includes('sicilian'));
    assert.ok(keys.includes('queens-gambit'));
  });

  it('identifies openings and searches by ECO or name', () => {
    const identified = identifyOpening(dataset, ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4']);
    assert.ok(identified);
    assert.equal(identified.eco, 'C50');
    assert.match(identified.name, /Italian/i);

    const results = searchOpenings(dataset, 'Sicilian', { ecoPrefix: 'B', limit: 10 });
    assert.ok(results.length > 0);
    assert.ok(results.every((o) => o.eco.startsWith('B')));
  });

  it('computes book continuations, FENs, and PGN import/export', () => {
    const conts = getBookContinuations(dataset, ['e4', 'e5']);
    assert.ok(conts.some((c) => c.move === 'Nf3'));

    const fens = getOpeningFens(['e4', 'e5']);
    assert.equal(fens.length, 3);

    const sicilian = getStarterOpenings(dataset).find((s) => s.key === 'sicilian')!.opening;
    const pgn = exportOpeningPgn(sicilian, ['e4', 'c5']);
    assert.match(pgn, new RegExp(`\\[ECO "${sicilian.eco}"\\]`));
    const imported = importPgn(pgn, dataset);
    assert.equal(imported.ok, true);
    if (imported.ok) {
      assert.deepEqual(imported.moves, ['e4', 'c5']);
      assert.equal(imported.opening?.eco, 'B20');
    }
  });
});

describe('trainerEngine', async () => {
  const dataset = await loadLocalDataset();
  const italian = getStarterOpenings(dataset).find((s) => s.key === 'italian')!.opening;

  it('evaluates mainline, variation, and incorrect moves and supports undo/restart', () => {
    let state = createTrainerSession(dataset, italian, { playerSide: 'w', mode: 'mainline' });
    assert.equal(state.status, 'playing');
    assert.equal(state.turn, 'w');

    // Mainline 1. e4
    const res1 = submitPlayerMove(dataset, state, { from: 'e2', to: 'e4' });
    assert.equal(res1.legal, true);
    assert.equal(res1.evaluation?.feedback, 'mainline');
    state = res1.state;
    assert.equal(state.stats.mainlineCount, 1);

    // Bot plays 1... e5
    const botRes = applyBotMove(dataset, state);
    assert.equal(botRes.move, 'e5');
    state = botRes.state;
    assert.deepEqual(state.moves, ['e4', 'e5']);

    // Incorrect off-book move 2. Na3 (blocked by default)
    const resBad = submitPlayerMove(dataset, state, { from: 'b1', to: 'a3' });
    assert.equal(resBad.legal, true);
    assert.equal(resBad.evaluation?.feedback, 'incorrect');
    assert.deepEqual(resBad.state.moves, ['e4', 'e5']);

    // Variation 2. d4 (book move, not Italian mainline Nf3)
    const resVar = submitPlayerMove(dataset, state, { from: 'd2', to: 'd4' });
    assert.equal(resVar.legal, true);
    assert.equal(resVar.evaluation?.feedback, 'variation');
    assert.equal(resVar.state.stats.variationCount, 1);

    // Undo and restart
    const undone = undoTrainerMove(dataset, resVar.state);
    assert.deepEqual(undone.moves, ['e4', 'e5']);
    const restarted = restartTrainer(dataset, undone);
    assert.equal(restarted.moves.length, 0);
    assert.equal(restarted.stats.mainlineCount, 0);
  });
});

describe('reviewEngine', () => {
  it('parseGameInput parses PGN strings, UCI/SAN arrays, and empty input', () => {
    const pgnParsed = parseGameInput('[Event "Casual"]\n1. f3 e5 2. g4 Qh4# 0-1');
    assert.equal(pgnParsed.headers.Event, 'Casual');
    assert.equal(pgnParsed.moves.length, 4);
    assert.equal(pgnParsed.moves[0].san, 'f3');
    assert.equal(pgnParsed.moves[0].uci, 'f2f3');
    assert.equal(pgnParsed.moves[3].san, 'Qh4#');
    assert.equal(pgnParsed.moves[3].uci, 'd8h4');

    const uciParsed = parseGameInput(['e2e4', 'e7e5', 'g1f3']);
    assert.equal(uciParsed.moves.length, 3);
    assert.equal(uciParsed.moves[2].san, 'Nf3');

    const emptyParsed = parseGameInput('   ');
    assert.equal(emptyParsed.moves.length, 0);
  });

  it('cpToWinProbWhite maps centipawns and mates to [0, 1]', () => {
    assert.ok(Math.abs(cpToWinProbWhite(0, null) - 0.5) < 1e-6);
    assert.ok(cpToWinProbWhite(300, null) > 0.7);
    assert.ok(cpToWinProbWhite(-300, null) < 0.3);
    assert.ok(cpToWinProbWhite(500, null) > cpToWinProbWhite(100, null));
    assert.equal(cpToWinProbWhite(0, 3), 1);
    assert.equal(cpToWinProbWhite(0, -2), 0);
    assert.equal(cpToWinProbWhite(10000, 0), 1);
    assert.equal(cpToWinProbWhite(-10000, 0), 0);
  });

  it('formatEvalScore displays #, Mate in N, M-compact, and pawn scores', () => {
    assert.equal(formatEvalScore(10000, 0), '#');
    assert.equal(formatEvalScore(-10000, 0, true), '#');
    assert.equal(formatEvalScore(10000, 3), 'Mate in 3');
    assert.equal(formatEvalScore(-10000, -2, true), 'M2');
    assert.equal(formatEvalScore(150, null), '+1.5');
    assert.equal(formatEvalScore(-80, null), '-0.8');
    assert.equal(formatEvalScore(2, null), '0.0');
  });

  it('estimates performance Elo, piece counts, and phase accuracy', () => {
    assert.ok(estimatePerformanceElo(95) > estimatePerformanceElo(70));
    assert.ok(estimatePerformanceElo(100) <= 2600);
    assert.ok(estimatePerformanceElo(0) >= 400);

    assert.equal(
      countNonKingPieces('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'),
      30,
    );
    assert.equal(countNonKingPieces('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1'), 1);

    assert.equal(
      classifyGamePhase(4, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'),
      'opening',
    );
    assert.equal(
      classifyGamePhase(20, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'),
      'middlegame',
    );
    assert.equal(
      classifyGamePhase(40, '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1'),
      'endgame',
    );

    const sampleMoves = [
      { ply: 1, color: 'w', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', moveAccuracy: 95 },
      { ply: 2, color: 'b', fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', moveAccuracy: 80 },
      { ply: 25, color: 'w', fen: '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', moveAccuracy: 70 },
    ] as unknown as AnalyzedMove[];
    const phases = computePhaseAccuracy(sampleMoves);
    assert.equal(phases.white.opening, 95);
    assert.equal(phases.white.middlegame, null);
    assert.equal(phases.white.endgame, 70);
    assert.equal(phases.black.opening, 80);
  });
});

describe('OPENING_TRAPS', () => {
  it('contains 12 curated traps with valid metadata and keyTrapPly', () => {
    assert.equal(OPENING_TRAPS.length, 12);
    for (const trap of OPENING_TRAPS) {
      assert.ok(trap.id.length > 0);
      assert.ok(trap.name.length > 0);
      assert.ok(trap.eco.length === 3);
      assert.ok(trap.side === 'w' || trap.side === 'b');
      assert.ok(trap.movesSan.length > trap.keyTrapPly);
      assert.ok(trap.keyTrapPly >= 0);
    }
  });
});
