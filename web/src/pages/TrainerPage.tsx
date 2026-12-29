import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Chess } from 'chess.js';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import {
  CheckCircle2,
  Compass,
  Flame,
  GraduationCap,
  HelpCircle,
  Loader2,
  RotateCcw,
  RotateCw,
  Search,
  Target,
  Undo2,
  Volume2,
  VolumeX,
  XCircle,
  Zap,
} from 'lucide-react';
import { CoachEvaluator } from '../chess/coachEvaluator';
import { ChessBoard } from '../components/ChessBoard';
import { MistakeTrainer } from '../components/MistakeTrainer';
import { PuzzleStorm } from '../components/PuzzleStorm';
import { WoodpeckerTrainer } from '../components/WoodpeckerTrainer';
import { coachVoice, sanToSpoken } from '../services/coachVoice';
import { usePreferences } from '../store/preferences';
import {
  getDeepOpeningVariations,
  getOpeningByEco,
  getStarterOpenings,
  loadEcoDataset,
  searchOpenings,
  type EcoDataset,
  type EcoOpening,
} from '../openings/ecoDataset';
import {
  applyBotMove,
  createTrainerSession,
  restartTrainer,
  submitPlayerMove,
  undoTrainerMove,
  type TrainerMode,
  type TrainerState,
} from '../openings/trainerEngine';
import { OPENING_TRAPS, type OpeningTrap } from '../openings/traps';

export function TrainerPage() {
  const { prefs, setTutorVoiceEnabled } = usePreferences();
  const teacherVoice = prefs.tutorVoiceEnabled;
  const [searchParams] = useSearchParams();
  const ecoParam = searchParams.get('eco');
  const idParam = searchParams.get('id');

  const [dataset, setDataset] = useState<EcoDataset | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [state, setState] = useState<TrainerState | null>(null);
  const [playerSide, setPlayerSide] = useState<'w' | 'b'>('w');
  const [mode, setMode] = useState<TrainerMode>('mainline');
  const [drillTab, setDrillTab] = useState<'openings' | 'traps' | 'mistakes' | 'woodpecker' | 'storm'>(
    ecoParam || idParam ? 'openings' : 'mistakes',
  );
  const [selectedTrap, setSelectedTrap] = useState<OpeningTrap>(
    OPENING_TRAPS[0]
  );
  const [trapPly, setTrapPly] = useState(0);
  const [trapFeedback, setTrapFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [allowOffBook, setAllowOffBook] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [coachExplain, setCoachExplain] = useState<{
    whyWrong: string;
    betterUci?: string;
    betterSan?: string;
  } | null>(null);
  const coachRef = useRef<CoachEvaluator | null>(null);

  useEffect(() => {
    coachVoice.setEnabled(teacherVoice);
  }, [teacherVoice]);

  useEffect(() => {
    return () => {
      coachRef.current?.terminate();
      coachRef.current = null;
      coachVoice.stop();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadEcoDataset()
      .then((ds) => {
        if (cancelled) return;
        setDataset(ds);
        const starters = getStarterOpenings(ds);
        let initialOpening: EcoOpening | null = ecoParam
          ? getOpeningByEco(ds, ecoParam, idParam ?? undefined)
          : null;
        let side: 'w' | 'b' = 'w';
        if (!initialOpening && starters.length > 0) {
          initialOpening = starters[0].opening;
          side = starters[0].recommendedSide;
        } else if (initialOpening) {
          const starterMatch = starters.find(
            (s) => s.opening.id === initialOpening?.id
          );
          if (starterMatch) side = starterMatch.recommendedSide;
        }

        if (initialOpening) {
          setPlayerSide(side);
          setState(
            createTrainerSession(ds, initialOpening, {
              playerSide: side,
              mode: 'mainline',
            })
          );
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Failed to load openings.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [ecoParam, idParam]);

  // Bot / opponent move when it's not player's turn (openings mode)
  useEffect(() => {
    if (drillTab !== 'openings' || !dataset || !state) return;
    if (state.status !== 'playing' || state.turn === state.playerSide) return;

    const timer = window.setTimeout(() => {
      const res = applyBotMove(dataset, state);
      setState(res.state);
      setShowHint(false);
    }, 260);

    return () => window.clearTimeout(timer);
  }, [drillTab, dataset, state]);

  // Bot / opponent move in Trap Drills mode
  useEffect(() => {
    if (drillTab !== 'traps') return;
    if (trapPly >= selectedTrap.movesSan.length) return;
    const turn: 'w' | 'b' = trapPly % 2 === 0 ? 'w' : 'b';
    if (turn === selectedTrap.side) return;

    const timer = window.setTimeout(() => {
      setTrapPly((p) => p + 1);
      setShowHint(false);
    }, 260);

    return () => window.clearTimeout(timer);
  }, [drillTab, trapPly, selectedTrap]);

  const starters = useMemo(
    () => (dataset ? getStarterOpenings(dataset) : []),
    [dataset]
  );

  const searchResults = useMemo(() => {
    if (!dataset || !searchQuery.trim()) return [];
    return searchOpenings(dataset, searchQuery, { limit: 15 });
  }, [dataset, searchQuery]);

  const deepVariations = useMemo(() => {
    if (!dataset || !state) return { extensions: [], related: [] };
    return getDeepOpeningVariations(dataset, state.opening, 10);
  }, [dataset, state]);

  const startSession = useCallback(
    (opening: EcoOpening, side: 'w' | 'b', nextMode: TrainerMode) => {
      if (!dataset) return;
      setPlayerSide(side);
      setMode(nextMode);
      setFlipped(false);
      setShowHint(false);
      setState(
        createTrainerSession(dataset, opening, {
          playerSide: side,
          mode: nextMode,
        })
      );
    },
    [dataset]
  );

  const handleTrapMove = (uci: string) => {
    if (trapPly >= selectedTrap.movesSan.length) return;
    const turn: 'w' | 'b' = trapPly % 2 === 0 ? 'w' : 'b';
    if (turn !== selectedTrap.side) return;

    const chess = new Chess();
    for (let i = 0; i < trapPly; i++) {
      chess.move(selectedTrap.movesSan[i]);
    }
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci.length > 4 ? uci[4] : undefined;
    const played = chess.move({ from, to, promotion });
    if (!played) return;

    const expected = selectedTrap.movesSan[trapPly];
    if (played.san === expected) {
      const isKey = trapPly === selectedTrap.keyTrapPly;
      setTrapPly((p) => p + 1);
      setShowHint(false);
      setCoachExplain(null);
      const msg = isKey
        ? `Key Trap Move! ${played.san} — ${selectedTrap.tip}`
        : `Good! ${played.san} matches the trap line.`;
      setTrapFeedback({ ok: true, message: msg });
      if (teacherVoice && isKey) {
        coachVoice.speak(`${sanToSpoken(played.san)}! ${selectedTrap.tip}`);
      }
    } else {
      const fenBefore = chess.fen();
      // Undo played move on local chess instance to find expected UCI
      chess.undo();
      const beforeFen = chess.fen();
      const expectedMoveObj = chess.move(expected);
      const expectedUci = expectedMoveObj
        ? `${expectedMoveObj.from}${expectedMoveObj.to}${expectedMoveObj.promotion ?? ''}`
        : undefined;

      const baseMsg = `You played ${played.san}, missing ${expected}. ${selectedTrap.tip}`;
      setTrapFeedback({ ok: false, message: baseMsg });
      setCoachExplain({
        whyWrong: baseMsg,
        betterUci: expectedUci,
        betterSan: expected,
      });
      if (teacherVoice) {
        coachVoice.speak(
          `Not quite. ${sanToSpoken(expected)} is better here. ${selectedTrap.tip}`,
        );
      }
      if (!coachRef.current) coachRef.current = new CoachEvaluator();
      void coachRef.current
        .evaluatePlayerMove({
          fenBefore: beforeFen,
          fenAfter: fenBefore,
          playedUci: uci,
          playedSan: played.san,
          playerColor: selectedTrap.side,
        })
        .then((ev) => {
          setCoachExplain((prev) =>
            prev
              ? {
                  ...prev,
                  whyWrong: `${ev.message} In ${selectedTrap.name}, ${expected} is the tactical move: ${selectedTrap.tip}`,
                }
              : prev,
          );
        })
        .catch(() => {});
    }
  };

  const trapBoardState = useMemo(() => {
    const chess = new Chess();
    let last: { from: string; to: string } | null = null;
    for (let i = 0; i < trapPly; i++) {
      const m = chess.move(selectedTrap.movesSan[i]);
      if (m) last = m;
    }
    return {
      fen: chess.fen(),
      turn: chess.turn(),
      lastMove: last
        ? ([last.from as Key, last.to as Key] as [Key, Key])
        : undefined,
    };
  }, [selectedTrap, trapPly]);

  const handlePlayerMove = (uci: string) => {
    if (!dataset || !state) return;
    if (state.status !== 'playing' || state.turn !== state.playerSide) return;

    const fenBefore = state.fen;
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci.length > 4 ? uci[4] : undefined;

    const res = submitPlayerMove(
      dataset,
      state,
      { from, to, promotion },
      { allowOffBook }
    );
    setState(res.state);
    if (res.evaluation?.feedback !== 'incorrect') {
      setShowHint(false);
      setCoachExplain(null);
    } else if (res.evaluation) {
      const expectedSan = res.evaluation.expectedMove;
      let expectedUci: string | undefined;
      if (expectedSan) {
        try {
          const ch = new Chess(fenBefore);
          const m = ch.move(expectedSan);
          if (m) expectedUci = `${m.from}${m.to}${m.promotion ?? ''}`;
        } catch {
          // ignore
        }
      }
      const chAfter = new Chess(fenBefore);
      const playedMove = chAfter.move({ from, to, promotion });
      const fenAfter = chAfter.fen();
      const playedSan = playedMove?.san ?? uci;

      setCoachExplain({
        whyWrong: expectedSan
          ? `${playedSan} leaves ${state.opening.name} theory. ${expectedSan} is better for development and central control.`
          : `${playedSan} leaves ${state.opening.name} theory.`,
        betterUci: expectedUci,
        betterSan: expectedSan ?? undefined,
      });

      if (teacherVoice) {
        coachVoice.speak(
          expectedSan
            ? `${sanToSpoken(playedSan)} leaves theory. Try ${sanToSpoken(expectedSan)} for better development and center control.`
            : `${sanToSpoken(playedSan)} leaves opening theory.`,
        );
      }

      if (!coachRef.current) coachRef.current = new CoachEvaluator();
      void coachRef.current
        .evaluatePlayerMove({
          fenBefore,
          fenAfter,
          playedUci: uci,
          playedSan,
          playerColor: state.playerSide,
        })
        .then((ev) => {
          const better = expectedSan ?? ev.bestMoveSan;
          setCoachExplain((prev) =>
            prev
              ? {
                  ...prev,
                  whyWrong: `${ev.message}${better ? ` Book prefers ${better} to stay on plan in ${state.opening.name}.` : ''}`,
                }
              : prev,
          );
        })
        .catch(() => {});
    }
  };

  const lastMove: [Key, Key] | undefined = useMemo(() => {
    if (!state || state.moves.length === 0) return undefined;
    try {
      const chess = new Chess();
      let last: { from: string; to: string } | null = null;
      for (const san of state.moves) {
        const m = chess.move(san);
        if (m) last = m;
      }
      return last ? [last.from as Key, last.to as Key] : undefined;
    } catch {
      return undefined;
    }
  }, [state]);

  if (loading) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-border-subtle bg-surface-panel p-8 text-center">
        <Loader2 className="mx-auto h-6 w-6 animate-spin text-accent" />
        <p className="mt-3 text-sm text-ink-secondary">
          Loading opening trainer...
        </p>
      </div>
    );
  }

  if (error || !dataset || !state) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-border-subtle bg-surface-panel p-8 text-center text-sm text-red-400">
        {error ?? 'Unable to initialize opening trainer.'}
      </div>
    );
  }

  const isTrapMode = drillTab === 'traps';
  const isMistakeMode = drillTab === 'mistakes';
  const isWoodpeckerMode = drillTab === 'woodpecker';
  const isStormMode = drillTab === 'storm';
  const isSubTrainerMode = isMistakeMode || isWoodpeckerMode || isStormMode;
  const baseOrientation: 'white' | 'black' = isTrapMode
    ? selectedTrap.side === 'b'
      ? 'black'
      : 'white'
    : state.playerSide === 'b'
      ? 'black'
      : 'white';
  const orientation: 'white' | 'black' = flipped
    ? baseOrientation === 'white'
      ? 'black'
      : 'white'
    : baseOrientation;
  const turnColor: 'white' | 'black' = isTrapMode
    ? trapBoardState.turn === 'w'
      ? 'white'
      : 'black'
    : state.turn === 'w'
      ? 'white'
      : 'black';
  const movableColor: 'white' | 'black' | undefined = isTrapMode
    ? trapPly < selectedTrap.movesSan.length &&
      trapBoardState.turn === selectedTrap.side
      ? selectedTrap.side === 'w'
        ? 'white'
        : 'black'
      : undefined
    : state.status === 'playing' && state.turn === state.playerSide
      ? state.playerSide === 'w'
        ? 'white'
        : 'black'
      : undefined;

  const evalFeedback = state.lastEvaluation;

  return (
    <div className="space-y-6">
      {/* Opening Picker & Settings */}
      <section className="rounded-xl border border-border-subtle bg-surface-panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {isMistakeMode ? (
              <Target className="h-5 w-5 text-accent" />
            ) : isTrapMode ? (
              <Flame className="h-5 w-5 text-accent" />
            ) : (
              <GraduationCap className="h-5 w-5 text-accent" />
            )}
            <div>
              <h1 className="text-lg font-bold text-ink-primary">
                {isMistakeMode
                  ? 'Mistake & Blunder Trainer'
                  : isTrapMode
                    ? 'Opening Trap Drills'
                    : 'Opening Trainer'}
              </h1>
              <p className="text-xs text-ink-secondary">
                {isMistakeMode
                  ? 'Import games from Chess Park, Lichess, or Chess.com and practice fixing your mistakes'
                  : isTrapMode
                    ? `${selectedTrap.eco} — ${selectedTrap.name}`
                    : `${state.opening.eco} — ${state.opening.name}`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                const next = !teacherVoice;
                setTutorVoiceEnabled(next);
                coachVoice.setEnabled(next);
                if (next) {
                  coachVoice.prime();
                } else {
                  coachVoice.stop();
                }
              }}
              disabled={!coachVoice.isSupported()}
              title="Toggle Teacher Voice"
              aria-label="Toggle Teacher Voice"
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 ${
                teacherVoice
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
              }`}
            >
              {teacherVoice ? (
                <Volume2 className="h-3.5 w-3.5" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" />
              )}
              <span>Voice</span>
            </button>

            <div className="inline-flex flex-wrap rounded-lg border border-border-subtle bg-surface-elevated p-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setDrillTab('openings');
                  setShowHint(false);
                }}
                className={`min-h-[34px] rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  drillTab === 'openings'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary'
                }`}
              >
                Openings
              </button>
              <button
                type="button"
                onClick={() => {
                  setDrillTab('traps');
                  setTrapPly(0);
                  setTrapFeedback(null);
                  setShowHint(false);
                  setFlipped(false);
                }}
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  drillTab === 'traps'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary'
                }`}
              >
                <Flame className="h-3 w-3 text-amber-400" />
                Trap Drills
              </button>
              <button
                type="button"
                onClick={() => {
                  setDrillTab('mistakes');
                  setShowHint(false);
                }}
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  drillTab === 'mistakes'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary'
                }`}
              >
                <Target className="h-3 w-3 text-accent" />
                My Mistakes
              </button>
              <button
                type="button"
                onClick={() => {
                  setDrillTab('woodpecker');
                  setShowHint(false);
                }}
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  drillTab === 'woodpecker'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary'
                }`}
              >
                <RotateCw className="h-3 w-3 text-amber-400" />
                Woodpecker
              </button>
              <button
                type="button"
                onClick={() => {
                  setDrillTab('storm');
                  setShowHint(false);
                }}
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  drillTab === 'storm'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary'
                }`}
              >
                <Zap className="h-3 w-3 text-amber-400" />
                Storm
              </button>
            </div>

            {!isTrapMode && !isSubTrainerMode && (
              <>
                <div className="inline-flex rounded-lg border border-border-subtle bg-surface-elevated p-1 text-xs">
              <button
                type="button"
                onClick={() => startSession(state.opening, 'w', mode)}
                className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  playerSide === 'w'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary'
                }`}
              >
                White
              </button>
              <button
                type="button"
                onClick={() => startSession(state.opening, 'b', mode)}
                className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  playerSide === 'b'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary'
                }`}
              >
                Black
              </button>
            </div>

            <div className="inline-flex rounded-lg border border-border-subtle bg-surface-elevated p-1 text-xs">
              <button
                type="button"
                onClick={() =>
                  startSession(state.opening, playerSide, 'mainline')
                }
                className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  mode === 'mainline'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary'
                }`}
              >
                Main Line
              </button>
              <button
                type="button"
                onClick={() => startSession(state.opening, playerSide, 'bot')}
                className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                  mode === 'bot'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary'
                }`}
              >
                Book Bot
              </button>
            </div>
              </>
            )}
          </div>
        </div>

        {isSubTrainerMode ? null : isTrapMode ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {OPENING_TRAPS.map((trap) => {
                const active = selectedTrap.id === trap.id;
                return (
                  <button
                    key={trap.id}
                    type="button"
                    onClick={() => {
                      setSelectedTrap(trap);
                      setTrapPly(0);
                      setTrapFeedback(null);
                      setShowHint(false);
                      setFlipped(false);
                    }}
                    className={`inline-flex min-h-[38px] items-center rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {trap.name} ({trap.side === 'w' ? 'White' : 'Black'})
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-ink-secondary">
              {selectedTrap.description}
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
          {starters.map((s) => {
            const active = state.opening.id === s.opening.id;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() =>
                  startSession(s.opening, s.recommendedSide, mode)
                }
                className={`inline-flex min-h-[38px] items-center rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {s.label}
              </button>
            );
          })}
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Or search any ECO opening to practice..."
            className="w-full rounded-lg border border-border-subtle bg-surface-bg py-2 pl-9 pr-3 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none"
          />
          {searchResults.length > 0 && (
            <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-lg border border-border-subtle bg-surface-panel shadow-xl divide-y divide-border-subtle">
              {searchResults.map((op) => (
                <button
                  key={op.id}
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    startSession(op, playerSide, mode);
                  }}
                  className="w-full px-3 py-2 text-left text-xs hover:bg-surface-elevated cursor-pointer"
                >
                  <span className="mr-2 font-bold text-accent">{op.eco}</span>
                  <span className="font-medium text-ink-primary">{op.name}</span>
                  <span className="ml-2 text-[10px] text-ink-muted tabular-nums">
                    ({op.plyCount} plies)
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {(deepVariations.extensions.length > 0 || deepVariations.related.length > 0) && (
          <div className="space-y-1.5 border-t border-border-subtle pt-2.5">
            <p className="text-[11px] font-medium text-ink-muted">
              {deepVariations.extensions.length > 0
                ? 'Continue Deeper Sub-Lines:'
                : 'Deep Variations in this Family:'}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {(deepVariations.extensions.length > 0
                ? deepVariations.extensions
                : deepVariations.related
              )
                .slice(0, 6)
                .map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => startSession(v, playerSide, mode)}
                    className="inline-flex min-h-[30px] items-center gap-1.5 rounded-md border border-border-subtle bg-surface-bg px-2 py-1 text-[11px] text-ink-secondary hover:border-accent/50 hover:text-ink-primary cursor-pointer"
                  >
                    <span className="font-semibold text-accent">{v.eco}</span>
                    <span className="truncate max-w-[220px]">{v.name}</span>
                    <span className="text-[10px] text-ink-muted tabular-nums">
                      {Math.ceil(v.plyCount / 2)}m
                    </span>
                  </button>
                ))}
            </div>
          </div>
        )}
          </>
        )}
      </section>

      {isWoodpeckerMode ? (
        <WoodpeckerTrainer />
      ) : isStormMode ? (
        <PuzzleStorm />
      ) : isMistakeMode ? (
        <MistakeTrainer teacherVoice={teacherVoice} />
      ) : isTrapMode ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,560px)_1fr] lg:items-start">
          <div className="mx-auto w-full min-w-0 max-w-[560px]">
            <ChessBoard
              fen={trapBoardState.fen}
              orientation={orientation}
              turnColor={turnColor}
              movableColor={movableColor}
              lastMove={trapBoardState.lastMove}
              autoShapes={
                coachExplain?.betterUci
                  ? [
                      {
                        orig: coachExplain.betterUci.slice(0, 2) as Key,
                        dest: coachExplain.betterUci.slice(2, 4) as Key,
                        brush: 'green',
                      } satisfies DrawShape,
                    ]
                  : undefined
              }
              onMove={handleTrapMove}
            />
          </div>

          <div className="flex min-w-0 flex-col gap-4 rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5">
            {trapPly >= selectedTrap.movesSan.length ? (
              <div className="flex items-start gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Trap Completed!</p>
                  <p className="mt-0.5 opacity-90">{selectedTrap.tip}</p>
                </div>
              </div>
            ) : trapFeedback ? (
              <div
                className={`flex items-start gap-2.5 rounded-lg border p-3 text-xs ${
                  trapFeedback.ok
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-red-500/30 bg-red-500/10 text-red-300'
                }`}
              >
                {trapFeedback.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                )}
                <p>
                  {!trapFeedback.ok && coachExplain?.whyWrong
                    ? coachExplain.whyWrong
                    : trapFeedback.message}
                </p>
              </div>
            ) : (
              <div className="rounded-lg border border-border-subtle bg-surface-elevated p-3 text-xs text-ink-secondary">
                Play the {selectedTrap.side === 'w' ? 'White' : 'Black'} moves
                to spring the <strong className="text-ink-primary">{selectedTrap.name}</strong>.
              </div>
            )}

            <div className="min-h-[84px] rounded-lg border border-border-subtle bg-surface-bg p-3 text-xs">
              <p className="mb-2 text-[11px] font-medium text-ink-muted">
                Moves ({trapPly} / {selectedTrap.movesSan.length})
              </p>
              <div className="flex flex-wrap gap-1.5 tabular-nums">
                {selectedTrap.movesSan.slice(0, trapPly).map((san, idx) => (
                  <span
                    key={`${idx}-${san}`}
                    className={`rounded px-2 py-0.5 ${
                      idx === selectedTrap.keyTrapPly
                        ? 'bg-amber-500/20 text-amber-300 font-semibold'
                        : 'bg-surface-elevated text-ink-primary'
                    }`}
                  >
                    {idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ` : ''}
                    {san}
                  </span>
                ))}
              </div>
            </div>

            {showHint && trapPly < selectedTrap.movesSan.length && (
              <div className="rounded-lg border border-accent/30 bg-accent-soft px-3 py-2 text-xs text-accent">
                Hint: Play <strong>{selectedTrap.movesSan[trapPly]}</strong>
              </div>
            )}

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => {
                  setTrapPly(0);
                  setTrapFeedback(null);
                  setShowHint(false);
                }}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Restart
              </button>
              <button
                type="button"
                disabled={trapPly >= selectedTrap.movesSan.length}
                onClick={() => setShowHint(true)}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
              >
                <HelpCircle className="h-3.5 w-3.5" />
                Hint
              </button>
              <button
                type="button"
                onClick={() => setFlipped((f) => !f)}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
                Flip
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,560px)_1fr] lg:items-start">
        {/* Board */}
        <div className="mx-auto w-full min-w-0 max-w-[560px]">
          <ChessBoard
            fen={state.fen}
            orientation={orientation}
            turnColor={turnColor}
            movableColor={movableColor}
            lastMove={lastMove}
            autoShapes={
              coachExplain?.betterUci
                ? [
                    {
                      orig: coachExplain.betterUci.slice(0, 2) as Key,
                      dest: coachExplain.betterUci.slice(2, 4) as Key,
                      brush: 'green',
                    } satisfies DrawShape,
                  ]
                : undefined
            }
            onMove={handlePlayerMove}
          />
        </div>

        {/* Feedback & Controls */}
        <div className="flex min-w-0 flex-col gap-4 rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5">
          {/* Status / Feedback Banner */}
          {state.status === 'completed' ? (
            <div className="flex items-start gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="space-y-2">
                <div>
                  <p className="font-semibold">Line Completed!</p>
                  <p className="mt-0.5 text-emerald-300/80">
                    You completed {state.opening.name} ({state.opening.plyCount} plies).
                  </p>
                </div>
                {(deepVariations.extensions.length > 0 ||
                  deepVariations.related.length > 0) && (
                  <div className="flex flex-wrap gap-1.5">
                    {(deepVariations.extensions.length > 0
                      ? deepVariations.extensions
                      : deepVariations.related
                    )
                      .slice(0, 2)
                      .map((nextOp) => (
                        <button
                          key={nextOp.id}
                          type="button"
                          onClick={() => startSession(nextOp, playerSide, mode)}
                          className="rounded-md border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-100 hover:bg-emerald-500/30 cursor-pointer"
                        >
                          Drill {nextOp.name.split(':').pop()?.trim() ?? nextOp.name} ({nextOp.plyCount}p)
                        </button>
                      ))}
                  </div>
                )}
              </div>
            </div>
          ) : evalFeedback ? (
            <div
              className={`flex items-start gap-2.5 rounded-lg border p-3 text-xs ${
                evalFeedback.feedback === 'mainline'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : evalFeedback.feedback === 'variation'
                    ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                    : 'border-red-500/30 bg-red-500/10 text-red-300'
              }`}
            >
              {evalFeedback.feedback === 'mainline' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              ) : evalFeedback.feedback === 'variation' ? (
                <Compass className="h-4 w-4 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
              )}
              <div>
                <p className="font-semibold capitalize">
                  {evalFeedback.feedback === 'variation'
                    ? 'Common Variation'
                    : evalFeedback.feedback}
                </p>
                <p className="mt-0.5 opacity-90">
                  {evalFeedback.feedback === 'incorrect' && coachExplain?.whyWrong
                    ? coachExplain.whyWrong
                    : evalFeedback.message}
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-border-subtle bg-surface-elevated p-3 text-xs text-ink-secondary">
              Play the {state.playerSide === 'w' ? 'White' : 'Black'} moves for{' '}
              <strong className="text-ink-primary">{state.opening.name}</strong>.
            </div>
          )}

          {/* Stats */}
          <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
            <div className="rounded-lg border border-border-subtle bg-surface-elevated p-2.5">
              <p className="text-[11px] text-ink-muted">Mainline</p>
              <p className="text-base font-bold text-emerald-400">
                {state.stats.mainlineCount}
              </p>
            </div>
            <div className="rounded-lg border border-border-subtle bg-surface-elevated p-2.5">
              <p className="text-[11px] text-ink-muted">Variation</p>
              <p className="text-base font-bold text-sky-400">
                {state.stats.variationCount}
              </p>
            </div>
            <div className="rounded-lg border border-border-subtle bg-surface-elevated p-2.5">
              <p className="text-[11px] text-ink-muted">Incorrect</p>
              <p className="text-base font-bold text-red-400">
                {state.stats.incorrectCount}
              </p>
            </div>
          </div>

          {/* Moves played */}
          <div className="min-h-[84px] rounded-lg border border-border-subtle bg-surface-bg p-3 text-xs">
            <p className="mb-2 text-[11px] font-medium text-ink-muted">
              Moves ({state.ply} / {state.targetPlyCount})
            </p>
            {state.moves.length === 0 ? (
              <span className="text-ink-muted">No moves yet.</span>
            ) : (
              <div className="flex flex-wrap gap-1.5 tabular-nums">
                {state.moves.map((san, idx) => (
                  <span
                    key={`${idx}-${san}`}
                    className="rounded bg-surface-elevated px-2 py-0.5 text-ink-primary"
                  >
                    {idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ` : ''}
                    {san}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Hint */}
          {showHint && state.nextExpectedMove && (
            <div className="rounded-lg border border-accent/30 bg-accent-soft px-3 py-2 text-xs text-accent">
              Hint: Try <strong>{state.nextExpectedMove}</strong>
            </div>
          )}

          {/* Controls */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <button
              type="button"
              onClick={() => {
                setShowHint(false);
                setState(restartTrainer(dataset, state));
              }}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Restart
            </button>
            <button
              type="button"
              disabled={state.moves.length === 0}
              onClick={() => {
                setShowHint(false);
                setState(undoTrainerMove(dataset, state));
              }}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
            >
              <Undo2 className="h-3.5 w-3.5" />
              Undo
            </button>
            <button
              type="button"
              disabled={!state.nextExpectedMove}
              onClick={() => setShowHint(true)}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
            >
              <HelpCircle className="h-3.5 w-3.5" />
              Hint
            </button>
            <button
              type="button"
              onClick={() => setFlipped((f) => !f)}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
            >
              <RotateCw className="h-3.5 w-3.5" />
              Flip
            </button>
          </div>

          <label className="flex items-center gap-2 text-xs text-ink-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={allowOffBook}
              onChange={(e) => setAllowOffBook(e.target.checked)}
              className="rounded border-border-subtle accent-accent"
            />
            <span>Allow off-book moves for free exploration</span>
          </label>
        </div>
      </div>
      )}
    </div>
  );
}
