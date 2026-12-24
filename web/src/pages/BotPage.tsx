import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Chess } from 'chess.js';
import type { Key } from 'chessground/types';
import {
  Bot,
  Check,
  Cpu,
  Flag,
  GraduationCap,
  Handshake,
  Loader2,
  Play,
  RotateCcw,
  RotateCw,
  SearchCheck,
  Share2,
  Trophy,
  Undo2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { DrawShape } from 'chessground/draw';
import {
  BOT_ENGINES,
  BOT_PROFILES,
  BotEngine,
  StockfishAbortedError,
  type BotEngineId,
  type BotLevel,
} from '../chess/botEngine';
import { CoachEvaluator, type CoachEvaluation } from '../chess/coachEvaluator';
import {
  detectDeviceAiProfile,
  formatDeviceAiPill,
} from '../chess/deviceCapabilities';
import { CapturedMaterial } from '../components/CapturedMaterial';
import { ChessBoard } from '../components/ChessBoard';
import { PgnExportMenu } from '../components/PgnExportMenu';
import { api, apiFetch } from '../services/api';
import { coachVoice } from '../services/coachVoice';
import { buildPgn } from '../services/pgnExport';
import { soundService } from '../services/sound';
import { useAuth } from '../store/auth';
import { usePreferences } from '../store/preferences';
import type {
  ColorPref,
  GameResult,
  TerminationReason,
  TimeControl,
} from '../types/contracts';

const TIME_CONTROLS: { value: TimeControl; label: string; baseMs: number; incMs: number }[] = [
  { value: '1+0', label: '1+0', baseMs: 60_000, incMs: 0 },
  { value: '3+0', label: '3+0', baseMs: 180_000, incMs: 0 },
  { value: '5+0', label: '5+0', baseMs: 300_000, incMs: 0 },
  { value: '10+0', label: '10+0', baseMs: 600_000, incMs: 0 },
  { value: '15+10', label: '15+10', baseMs: 900_000, incMs: 10_000 },
  { value: 'unlimited', label: '∞', baseMs: 0, incMs: 0 },
];

function getTimeSpec(tc: TimeControl) {
  return TIME_CONTROLS.find((t) => t.value === tc) ?? TIME_CONTROLS[3];
}

function formatClock(ms: number, isUnlimited: boolean): string {
  if (isUnlimited) return '∞';
  const clamped = Math.max(0, ms);
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (clamped < 10_000) {
    const tenths = Math.floor((clamped % 1000) / 100);
    return `${minutes}:${seconds.toString().padStart(2, '0')}.${tenths}`;
  }
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function detectChessOver(chess: Chess): {
  result: GameResult;
  termination: TerminationReason;
} | null {
  if (chess.isCheckmate()) {
    return {
      result: chess.turn() === 'w' ? '0-1' : '1-0',
      termination: 'checkmate',
    };
  }
  if (chess.isStalemate()) {
    return { result: '1/2-1/2', termination: 'stalemate' };
  }
  if (chess.isInsufficientMaterial()) {
    return { result: '1/2-1/2', termination: 'insufficient_material' };
  }
  if (chess.isThreefoldRepetition()) {
    return { result: '1/2-1/2', termination: 'threefold_repetition' };
  }
  if (chess.isDraw()) {
    return { result: '1/2-1/2', termination: 'fifty_move_rule' };
  }
  return null;
}

export function BotPage() {
  const { user } = useAuth();
  const { prefs, setTutorVoiceEnabled } = usePreferences();
  const teacherVoice = prefs.tutorVoiceEnabled;
  const [searchParams] = useSearchParams();
  const tournamentId = searchParams.get('tournamentId');
  const tournamentMatchId = searchParams.get('matchId');
  const tournamentAutoStartedRef = useRef<string | null>(null);

  // Setup state
  const [selectedEngine, setSelectedEngine] = useState<BotEngineId>('stockfish');
  const [patriciaAvailable, setPatriciaAvailable] = useState(false);
  const [selectedLevel, setSelectedLevel] = useState<BotLevel>(3);
  const [colorPref, setColorPref] = useState<ColorPref>('random');
  const [timeControl, setTimeControl] = useState<TimeControl>('10+0');
  const [coachMode, setCoachMode] = useState(false);

  const toggleTeacherVoice = useCallback(() => {
    const next = !teacherVoice;
    setTutorVoiceEnabled(next);
    if (next) {
      coachVoice.prime();
    }
  }, [teacherVoice, setTutorVoiceEnabled]);

  // Active game state
  const [phase, setPhase] = useState<'setup' | 'playing' | 'ended'>('setup');
  const [playerColor, setPlayerColor] = useState<'white' | 'black'>('white');
  const [flipped, setFlipped] = useState(false);
  const [fen, setFen] = useState(() => new Chess().fen());
  const [uciMoves, setUciMoves] = useState<string[]>([]);
  const [sanMoves, setSanMoves] = useState<string[]>([]);
  const [whiteMs, setWhiteMs] = useState(600_000);
  const [blackMs, setBlackMs] = useState(600_000);
  const [botThinking, setBotThinking] = useState(false);
  const [coachThinking, setCoachThinking] = useState(false);
  const [drawPending, setDrawPending] = useState(false);
  const [boardSyncKey, setBoardSyncKey] = useState(0);
  const [coachWarning, setCoachWarning] = useState<{
    evaluation: CoachEvaluation;
    prevFen: string;
    prevUci: string[];
    prevSan: string[];
    nextUci: string[];
    nextFen: string;
  } | null>(null);
  const [botDrawOffer, setBotDrawOffer] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [confirmResign, setConfirmResign] = useState(false);
  const [result, setResult] = useState<GameResult | null>(null);
  const [termination, setTermination] = useState<TerminationReason | null>(null);
  const [savedGameId, setSavedGameId] = useState<string | null>(null);
  const [gameShared, setGameShared] = useState(false);
  const [sharingGame, setSharingGame] = useState(false);

  useEffect(() => {
    setGameShared(false);
  }, [savedGameId]);

  const handleShareBotGame = useCallback(async () => {
    if (!savedGameId) return;
    setSharingGame(true);
    try {
      const nextShared = !gameShared;
      const res = await api.shareGame(savedGameId, nextShared);
      setGameShared(res.isShared);
      if (res.isShared) {
        const shareUrl = `${window.location.origin}/review?gameId=${encodeURIComponent(savedGameId)}`;
        void navigator.clipboard?.writeText(shareUrl).catch(() => {});
      }
    } catch {
      // Ignore transient share errors
    } finally {
      setSharingGame(false);
    }
  }, [savedGameId, gameShared]);
  const [savingGame, setSavingGame] = useState(false);
  const [showResultModal, setShowResultModal] = useState(false);

  const deviceProfile = useMemo(() => detectDeviceAiProfile(), []);
  const devicePillText = useMemo(
    () => formatDeviceAiPill(deviceProfile),
    [deviceProfile],
  );
  const devicePillTitle = `Local WASM AI: ${deviceProfile.label} (${deviceProfile.cores} cores${deviceProfile.memoryGb ? `, ${deviceProfile.memoryGb} GB RAM` : ''}, ${deviceProfile.hashMb} MB Hash)`;

  const chessRef = useRef<Chess>(new Chess());
  const engineRef = useRef<BotEngine | null>(null);
  const coachRef = useRef<CoachEvaluator | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastTickRef = useRef<number>(Date.now());
  const whiteMsRef = useRef<number>(600_000);
  const blackMsRef = useRef<number>(600_000);
  const activeLevelRef = useRef<BotLevel>(selectedLevel);
  const activeEngineRef = useRef<BotEngineId>(selectedEngine);
  const activeTcRef = useRef<TimeControl>(timeControl);

  useEffect(() => {
    api
      .getBotEngines()
      .then((res) => setPatriciaAvailable(res.patriciaAvailable))
      .catch(() => setPatriciaAvailable(false));
  }, []);
  const drawEvalActiveRef = useRef<boolean>(false);
  const lowTimePlayedRef = useRef<boolean>(false);
  const movesEndRef = useRef<HTMLDivElement | null>(null);
  whiteMsRef.current = whiteMs;
  blackMsRef.current = blackMs;

  const botProfile = useMemo(
    () => BOT_PROFILES.find((b) => b.level === selectedLevel) ?? BOT_PROFILES[2],
    [selectedLevel]
  );

  useEffect(() => {
    coachVoice.setEnabled(teacherVoice);
  }, [teacherVoice]);

  useEffect(() => {
    if (phase !== 'playing' || timeControl === 'unlimited') return;
    const myMs = playerColor === 'white' ? whiteMs : blackMs;
    if (myMs > 0 && myMs < 15_000) {
      if (!lowTimePlayedRef.current) {
        lowTimePlayedRef.current = true;
        soundService.play('lowTime');
      }
    } else if (myMs >= 15_000) {
      lowTimePlayedRef.current = false;
    }
  }, [phase, timeControl, playerColor, whiteMs, blackMs]);

  // Clean worker termination on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      engineRef.current?.terminate();
      engineRef.current = null;
      coachRef.current?.terminate();
      coachRef.current = null;
      coachVoice.stop();
    };
  }, []);

  const persistBotGame = useCallback(
    async (
      finalResult: GameResult,
      finalTerm: TerminationReason,
      movesToSave: string[],
      pColor: 'white' | 'black',
      bLevel: BotLevel,
      tc: TimeControl
    ) => {
      let savedId: string | undefined;
      if (movesToSave.length > 0 && movesToSave.length <= 500) {
        setSavingGame(true);
        try {
          const res = await api.saveBotGame({
            playerColor: pColor,
            botLevel: bLevel,
            timeControl: tc,
            result: finalResult,
            termination: finalTerm,
            moves: movesToSave,
          });
          savedId = res.gameId;
          setSavedGameId(res.gameId);
        } catch {
          // Non-fatal: user can still inspect board or start a new game
        }
      }
      if (tournamentId && tournamentMatchId) {
        setSavingGame(true);
        try {
          await apiFetch(
            `/tournaments/${encodeURIComponent(tournamentId)}/matches/${encodeURIComponent(tournamentMatchId)}/bot-result`,
            {
              method: 'POST',
              body: JSON.stringify({
                result: finalResult,
                gameId: savedId ?? null,
              }),
            }
          );
        } catch {
          // Non-fatal
        }
      }
      setSavingGame(false);
    },
    [tournamentId, tournamentMatchId]
  );

  const finishGame = useCallback(
    (
      finalResult: GameResult,
      finalTerm: TerminationReason,
      movesToSave: string[],
      pColor: 'white' | 'black'
    ) => {
      abortRef.current?.abort();
      drawEvalActiveRef.current = false;
      setBotThinking(false);
      setBotDrawOffer(false);
      setConfirmResign(false);
      setResult(finalResult);
      setTermination(finalTerm);
      setPhase('ended');
      setShowResultModal(true);
      soundService.play('gameEnd');
      void persistBotGame(
        finalResult,
        finalTerm,
        movesToSave,
        pColor,
        activeLevelRef.current,
        activeTcRef.current
      );
    },
    [persistBotGame]
  );

  const triggerBotMove = useCallback(
    async (
      currentMoves: string[],
      currentFen: string,
      pColor: 'white' | 'black',
      bTimeMs: number
    ) => {
      if (!engineRef.current || engineRef.current.isTerminated()) {
        engineRef.current = new BotEngine();
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setBotThinking(true);
      setStatusNotice(null);

      try {
        await engineRef.current.init();
        const levelToUse = activeLevelRef.current;
        const tcToUse = activeTcRef.current;
        const res = await engineRef.current.selectMove({
          fen: currentFen,
          moves: currentMoves,
          level: levelToUse,
          engine: activeEngineRef.current,
          botTimeMs: tcToUse === 'unlimited' ? undefined : bTimeMs,
          signal: controller.signal,
        });

        if (controller.signal.aborted) return;

        if (res.shouldResign) {
          const winResult: GameResult = pColor === 'white' ? '1-0' : '0-1';
          finishGame(winResult, 'resignation', currentMoves, pColor);
          return;
        }

        const chess = chessRef.current;
        const from = res.uci.slice(0, 2);
        const to = res.uci.slice(2, 4);
        const promotion = res.uci.length > 4 ? res.uci[4] : undefined;
        const moveObj = chess.move({ from, to, promotion });
        if (!moveObj) {
          setBotThinking(false);
          return;
        }

        const activeTc = activeTcRef.current;
        const spec = getTimeSpec(activeTc);
        if (activeTc !== 'unlimited' && currentMoves.length >= 2) {
          if (pColor === 'white') {
            setBlackMs((m) => m + spec.incMs);
          } else {
            setWhiteMs((m) => m + spec.incMs);
          }
        }
        lastTickRef.current = Date.now();

        const nextUci = [...currentMoves, res.uci];
        const nextFen = chess.fen();
        setUciMoves(nextUci);
        setSanMoves((prev) => [...prev, moveObj.san]);
        setFen(nextFen);
        setBotThinking(false);

        if (chess.inCheck()) {
          soundService.play('check');
        } else if (res.uci.length > 4 || moveObj.promotion) {
          soundService.play('promote');
        } else if (moveObj.san.startsWith('O-O')) {
          soundService.play('castle');
        } else if (moveObj.captured) {
          soundService.play('capture');
        } else {
          soundService.play('move');
        }

        const over = detectChessOver(chess);
        if (over) {
          finishGame(over.result, over.termination, nextUci, pColor);
        } else if (res.shouldOfferDraw) {
          setBotDrawOffer(true);
        }
      } catch (err) {
        if (err instanceof StockfishAbortedError) return;
        setBotThinking(false);
        setStatusNotice('Engine error. Try starting a new game.');
      }
    },
    [finishGame]
  );

  const startGameWith = useCallback(
    async (
      overrideLevel?: BotLevel,
      overrideColor?: 'white' | 'black',
      overrideTc?: TimeControl
    ) => {
      abortRef.current?.abort();
      const effectiveLevel = overrideLevel ?? selectedLevel;
      const effectiveTc = overrideTc ?? timeControl;
      activeLevelRef.current = effectiveLevel;
      activeTcRef.current = effectiveTc;
      activeEngineRef.current = selectedEngine;
      if (overrideLevel) setSelectedLevel(overrideLevel);
      if (overrideColor) setColorPref(overrideColor);
      if (overrideTc) setTimeControl(overrideTc);

      const resolvedColor: 'white' | 'black' =
        overrideColor ??
        (colorPref === 'random'
          ? Math.random() < 0.5
            ? 'white'
            : 'black'
          : colorPref);

      const chess = new Chess();
      chessRef.current = chess;
      const spec = getTimeSpec(effectiveTc);
      whiteMsRef.current = spec.baseMs;
      blackMsRef.current = spec.baseMs;

      setPlayerColor(resolvedColor);
      setFlipped(false);
      setFen(chess.fen());
      setUciMoves([]);
      setSanMoves([]);
      setWhiteMs(spec.baseMs);
      setBlackMs(spec.baseMs);
      setBotDrawOffer(false);
      setCoachWarning(null);
      setCoachThinking(false);
      setStatusNotice(null);
      setConfirmResign(false);
      setResult(null);
      setTermination(null);
      setSavedGameId(null);
      setShowResultModal(false);
      setPhase('playing');
      lowTimePlayedRef.current = false;
      lastTickRef.current = Date.now();
      soundService.play('gameStart');
      window.scrollTo({ top: 0, behavior: 'smooth' });

      if (!engineRef.current || engineRef.current.isTerminated()) {
        engineRef.current = new BotEngine();
      }
      try {
        await engineRef.current.init();
        await engineRef.current.newGame();
      } catch {
        // Handled on move
      }

      if (resolvedColor === 'black') {
        void triggerBotMove([], chess.fen(), 'black', spec.baseMs);
      }
    },
    [colorPref, selectedEngine, selectedLevel, timeControl, triggerBotMove]
  );

  const startNewGame = () => {
    void startGameWith();
  };

  useEffect(() => {
    if (!tournamentId || !tournamentMatchId) return;
    if (tournamentAutoStartedRef.current === tournamentMatchId) return;
    tournamentAutoStartedRef.current = tournamentMatchId;
    const rawLevel = Number(searchParams.get('level') ?? '3');
    const lvl = (
      Number.isInteger(rawLevel) && rawLevel >= 1 && rawLevel <= 10
        ? rawLevel
        : 3
    ) as BotLevel;
    const rawColor = searchParams.get('color');
    const col: 'white' | 'black' =
      rawColor === 'black' ? 'black' : 'white';
    const rawTc = searchParams.get('tc');
    const matchedTc = TIME_CONTROLS.find((t) => t.value === rawTc)?.value;
    void startGameWith(lvl, col, matchedTc);
  }, [searchParams, startGameWith, tournamentId, tournamentMatchId]);

  // Broadcast live tournament bot match state so other players & spectators can watch
  useEffect(() => {
    if (!tournamentId || !tournamentMatchId) return;
    if (phase !== 'playing' && phase !== 'ended') return;
    const turnPart = fen.split(' ')[1] === 'b' ? 'b' : 'w';
    const lastUci = uciMoves.length > 0 ? uciMoves[uciMoves.length - 1] : null;
    void fetch(
      `/api/v1/tournaments/${encodeURIComponent(tournamentId)}/matches/${encodeURIComponent(tournamentMatchId)}/bot-state`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fen,
          lastMove: lastUci,
          sanMoves,
          whiteMs: whiteMsRef.current,
          blackMs: blackMsRef.current,
          turn: turnPart,
          status: phase === 'ended' ? 'completed' : 'active',
          result: phase === 'ended' ? result : null,
        }),
      }
    ).catch(() => {});
  }, [tournamentId, tournamentMatchId, phase, fen, sanMoves, uciMoves, result]);

  // Local clock tick (pauses while coach is evaluating/warning so bot isn't flagged)
  useEffect(() => {
    if (
      phase !== 'playing' ||
      timeControl === 'unlimited' ||
      uciMoves.length < 2 ||
      coachThinking ||
      Boolean(coachWarning)
    ) {
      return;
    }

    lastTickRef.current = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const delta = now - lastTickRef.current;
      lastTickRef.current = now;
      const turn = chessRef.current.turn();

      if (turn === 'w') {
        const next = Math.max(0, whiteMsRef.current - delta);
        whiteMsRef.current = next;
        setWhiteMs(next);
        if (next === 0) {
          window.clearInterval(timer);
          finishGame('0-1', 'timeout', uciMoves, playerColor);
        }
      } else {
        const next = Math.max(0, blackMsRef.current - delta);
        blackMsRef.current = next;
        setBlackMs(next);
        if (next === 0) {
          window.clearInterval(timer);
          finishGame('1-0', 'timeout', uciMoves, playerColor);
        }
      }
    }, 100);

    return () => window.clearInterval(timer);
  }, [phase, timeControl, uciMoves, playerColor, coachThinking, coachWarning, finishGame]);

  useEffect(() => {
    const el = movesEndRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [sanMoves.length]);

  const handlePlayerMove = async (uci: string) => {
    if (
      phase !== 'playing' ||
      botThinking ||
      coachThinking ||
      coachWarning ||
      drawEvalActiveRef.current
    ) {
      setBoardSyncKey((k) => k + 1);
      return;
    }
    const chess = chessRef.current;
    const currentTurn = chess.turn() === 'w' ? 'white' : 'black';
    if (currentTurn !== playerColor) return;

    const prevFen = chess.fen();
    const prevUci = uciMoves;
    const prevSan = sanMoves;

    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci.length > 4 ? uci[4] : undefined;
    const moveObj = chess.move({ from, to, promotion });
    if (!moveObj) return;

    const spec = getTimeSpec(timeControl);
    if (timeControl !== 'unlimited' && uciMoves.length >= 2) {
      if (playerColor === 'white') {
        setWhiteMs((m) => m + spec.incMs);
      } else {
        setBlackMs((m) => m + spec.incMs);
      }
    }
    lastTickRef.current = Date.now();

    const nextUci = [...uciMoves, uci];
    const nextFen = chess.fen();
    setUciMoves(nextUci);
    setSanMoves((prev) => [...prev, moveObj.san]);
    setFen(nextFen);
    setBotDrawOffer(false);
    setConfirmResign(false);
    setStatusNotice(null);

    if (chess.inCheck()) {
      soundService.play('check');
    } else if (uci.length > 4 || moveObj.promotion) {
      soundService.play('promote');
    } else if (moveObj.san.startsWith('O-O')) {
      soundService.play('castle');
    } else if (moveObj.captured) {
      soundService.play('capture');
    } else {
      soundService.play('move');
    }

    const over = detectChessOver(chess);
    if (over) {
      if (teacherVoice) {
        coachVoice.speak(over.termination === 'checkmate' ? 'Checkmate!' : 'Game over.');
      }
      finishGame(over.result, over.termination, nextUci, playerColor);
      return;
    }

    const botTime = playerColor === 'white' ? blackMs : whiteMs;

    if (coachMode) {
      if (!coachRef.current) {
        coachRef.current = new CoachEvaluator();
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setCoachThinking(true);
      try {
        const evaluation = await coachRef.current.evaluatePlayerMove({
          fenBefore: prevFen,
          fenAfter: nextFen,
          playedUci: uci,
          playedSan: moveObj.san,
          playerColor: playerColor === 'white' ? 'w' : 'b',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setCoachThinking(false);
        if (evaluation.shouldWarn) {
          setCoachWarning({
            evaluation,
            prevFen,
            prevUci,
            prevSan,
            nextUci,
            nextFen,
          });
          coachVoice.speak(evaluation.speechText);
          return;
        }
        setStatusNotice(evaluation.message);
        if (evaluation.classification === 'best' || evaluation.classification === 'inaccuracy') {
          coachVoice.speak(evaluation.speechText);
        }
      } catch (err) {
        setCoachThinking(false);
        if (err instanceof StockfishAbortedError) return;
      }
    }

    void triggerBotMove(nextUci, nextFen, playerColor, botTime);
  };

  const handleCoachTakeBack = () => {
    if (!coachWarning) return;
    coachVoice.stop();
    chessRef.current = new Chess(coachWarning.prevFen);
    setFen(coachWarning.prevFen);
    setUciMoves(coachWarning.prevUci);
    setSanMoves(coachWarning.prevSan);
    setCoachWarning(null);
    setStatusNotice('Move taken back — try a stronger move!');
  };

  const handleCoachContinue = () => {
    if (!coachWarning) return;
    const { nextUci, nextFen } = coachWarning;
    setCoachWarning(null);
    const botTime = playerColor === 'white' ? blackMs : whiteMs;
    void triggerBotMove(nextUci, nextFen, playerColor, botTime);
  };

  const handleOfferDraw = async () => {
    if (phase !== 'playing' || botThinking || drawEvalActiveRef.current) return;
    if (!engineRef.current || engineRef.current.isTerminated()) {
      engineRef.current = new BotEngine();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    drawEvalActiveRef.current = true;
    setDrawPending(true);
    const movesSnapshot = uciMoves;
    setStatusNotice('Bot is considering draw offer...');
    try {
      await engineRef.current.init();
      const accepted = await engineRef.current.evaluateDrawOffer({
        fen,
        moves: movesSnapshot,
        level: activeLevelRef.current,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (accepted) {
        finishGame('1/2-1/2', 'draw_agreement', movesSnapshot, playerColor);
      } else {
        setStatusNotice(`${botProfile.name} declined the draw offer.`);
      }
    } catch (err) {
      if (!(err instanceof StockfishAbortedError)) {
        setStatusNotice('Could not evaluate draw offer.');
      }
    } finally {
      drawEvalActiveRef.current = false;
      setDrawPending(false);
    }
  };

  const canTakeBack =
    phase === 'playing' &&
    (playerColor === 'white' ? uciMoves.length >= 1 : uciMoves.length >= 2);

  const handleTakeBack = () => {
    if (!canTakeBack) return;
    abortRef.current?.abort();
    drawEvalActiveRef.current = false;
    coachVoice.stop();
    lastTickRef.current = Date.now();
    setBotThinking(false);
    setCoachThinking(false);
    setCoachWarning(null);
    setBotDrawOffer(false);
    setConfirmResign(false);

    const playerTurnChar = playerColor === 'white' ? 'w' : 'b';
    const pliesToUndo = chessRef.current.turn() === playerTurnChar ? 2 : 1;
    const nextCount = Math.max(0, uciMoves.length - pliesToUndo);
    const nextUci = uciMoves.slice(0, nextCount);
    const nextSan = sanMoves.slice(0, nextCount);

    const nextChess = new Chess();
    for (const uci of nextUci) {
      nextChess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
    }

    chessRef.current = nextChess;
    setFen(nextChess.fen());
    setUciMoves(nextUci);
    setSanMoves(nextSan);
    setStatusNotice('Move taken back.');
  };

  const handleResign = () => {
    if (phase !== 'playing') return;
    if (!confirmResign) {
      setConfirmResign(true);
      return;
    }
    const res: GameResult = playerColor === 'white' ? '0-1' : '1-0';
    finishGame(res, 'resignation', uciMoves, playerColor);
  };

  const movePairs = useMemo(() => {
    const pairs: { moveNumber: number; white?: string; black?: string }[] = [];
    for (let i = 0; i < sanMoves.length; i += 2) {
      pairs.push({
        moveNumber: Math.floor(i / 2) + 1,
        white: sanMoves[i],
        black: sanMoves[i + 1],
      });
    }
    return pairs;
  }, [sanMoves]);

  if (phase === 'setup') {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <section className="rounded-xl border border-border-subtle bg-surface-panel p-6 sm:p-8 space-y-6">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold text-ink-primary">
                  Play vs Stockfish
                </h1>
                <span
                  title={devicePillTitle}
                  className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface-elevated px-2 py-0.5 text-[11px] font-medium text-ink-muted"
                >
                  <Cpu className="h-3 w-3 text-accent" />
                  <span>{devicePillText}</span>
                </span>
              </div>
              <p className="text-xs text-ink-secondary">
                Runs locally in your browser via WebAssembly.
              </p>
            </div>
          </div>

          {/* Engine Selector */}
          <div>
            <label className="mb-2.5 block text-xs font-medium text-ink-secondary">
              Select Chess Engine
            </label>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {BOT_ENGINES.map((eng) => {
                const disabled = eng.id === 'patricia' && !patriciaAvailable;
                const active = selectedEngine === eng.id;
                return (
                  <button
                    key={eng.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => setSelectedEngine(eng.id)}
                    className={`rounded-xl border p-3 text-left transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{eng.name}</span>
                      <span className="rounded bg-surface-panel px-1.5 py-0.5 text-[10px] font-medium text-ink-muted border border-border-subtle">
                        {disabled ? 'Unavailable' : eng.badge}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-ink-muted">
                      {eng.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 8-level bot selector */}
          <div>
            <label className="mb-2.5 block text-xs font-medium text-ink-secondary">
              Select Bot Level
            </label>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {BOT_PROFILES.map((profile) => {
                const active = selectedLevel === profile.level;
                return (
                  <button
                    key={profile.level}
                    type="button"
                    onClick={() => setSelectedLevel(profile.level)}
                    className={`rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold">
                        Lvl {profile.level}
                      </span>
                      <span className="text-[11px] font-semibold tabular-nums text-ink-muted">
                        ~{profile.approxElo}
                      </span>
                    </div>
                    <div className="mt-1 text-sm font-semibold">
                      {profile.name}
                    </div>
                    <div className="mt-0.5 text-[11px] leading-snug text-ink-muted">
                      {profile.description}
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] text-ink-muted">
              {botProfile.eloDisclaimer}
            </p>
          </div>

          {/* Color & Time Control */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-2 block text-xs font-medium text-ink-secondary">
                Play As
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(['random', 'white', 'black'] as ColorPref[]).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColorPref(c)}
                    className={`min-h-[40px] rounded-lg border py-2 text-xs font-medium capitalize transition-colors cursor-pointer ${
                      colorPref === c
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-2 block text-xs font-medium text-ink-secondary">
                Time Control
              </label>
              <div className="grid grid-cols-3 gap-2">
                {TIME_CONTROLS.map((tc) => (
                  <button
                    key={tc.value}
                    type="button"
                    onClick={() => setTimeControl(tc.value)}
                    className={`min-h-[40px] rounded-lg border py-2 text-xs font-semibold tabular-nums transition-colors cursor-pointer ${
                      timeControl === tc.value
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {tc.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Lucas-style Coach & Teacher Voice */}
          <div className="grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setCoachMode((v) => !v)}
              aria-pressed={coachMode}
              className={`flex items-center justify-between rounded-xl border p-3.5 text-left transition-colors cursor-pointer ${
                coachMode
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <GraduationCap className="h-4 w-4 shrink-0" />
                <div>
                  <div className="text-xs font-semibold">Coach / Tutor Mode</div>
                  <div className="text-[11px] text-ink-muted">
                    Pauses on mistakes &amp; lets you take back
                  </div>
                </div>
              </div>
              <span className="text-xs font-bold">{coachMode ? 'ON' : 'OFF'}</span>
            </button>

            <button
              type="button"
              onClick={toggleTeacherVoice}
              aria-pressed={teacherVoice}
              disabled={!coachVoice.isSupported()}
              className={`flex items-center justify-between rounded-xl border p-3.5 text-left transition-colors cursor-pointer disabled:opacity-50 ${
                teacherVoice
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover'
              }`}
            >
              <div className="flex items-center gap-2.5">
                {teacherVoice ? (
                  <Volume2 className="h-4 w-4 shrink-0" />
                ) : (
                  <VolumeX className="h-4 w-4 shrink-0" />
                )}
                <div>
                  <div className="text-xs font-semibold">Teacher Voice</div>
                  <div className="text-[11px] text-ink-muted">
                    Speaks coaching feedback aloud
                  </div>
                </div>
              </div>
              <span className="text-xs font-bold">{teacherVoice ? 'ON' : 'OFF'}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => void startNewGame()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-accent-hover cursor-pointer"
          >
            <Play className="h-4 w-4" />
            Start Game vs {botProfile.name} (~{botProfile.approxElo})
          </button>
        </section>
      </div>
    );
  }

  const orientation: 'white' | 'black' = flipped
    ? playerColor === 'white'
      ? 'black'
      : 'white'
    : playerColor;
  const turnColor: 'white' | 'black' =
    chessRef.current.turn() === 'w' ? 'white' : 'black';
  const movableColor: 'white' | 'black' | undefined =
    phase === 'playing' ? playerColor : undefined;

  const lastUci = uciMoves[uciMoves.length - 1];
  const lastMove: [Key, Key] | undefined =
    lastUci && lastUci.length >= 4
      ? [lastUci.slice(0, 2) as Key, lastUci.slice(2, 4) as Key]
      : undefined;

  const isUnlimited = timeControl === 'unlimited';
  const topColor: 'white' | 'black' =
    orientation === 'white' ? 'black' : 'white';
  const bottomColor: 'white' | 'black' = orientation;

  const playerLabel = user?.username ?? 'You';
  const botLabel = `${botProfile.name} (Bot ${botProfile.level} • ~${botProfile.approxElo})`;

  const renderBar = (color: 'white' | 'black') => {
    const isBotSide = color !== playerColor;
    const ms = color === 'white' ? whiteMs : blackMs;
    const activeTurn = phase === 'playing' && turnColor === color;
    const lowTime = !isUnlimited && ms < 20_000 && activeTurn;

    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface-panel px-3.5 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`h-3 w-3 shrink-0 rounded-full border border-border-strong ${
              color === 'white' ? 'bg-white' : 'bg-zinc-900'
            }`}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-ink-primary">
                {isBotSide ? botLabel : playerLabel}
              </span>
              {isBotSide && botThinking && (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
              )}
            </div>
            <CapturedMaterial fen={fen} color={color} />
          </div>
        </div>
        <div
          className={`rounded-md px-3 py-1 font-mono text-base font-bold tabular-nums transition-colors ${
            lowTime
              ? 'bg-red-600 text-white shadow-sm'
              : activeTurn
                ? 'bg-white text-zinc-900 shadow-sm'
                : 'bg-surface-elevated text-ink-muted'
          }`}
        >
          {formatClock(ms, isUnlimited)}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-[minmax(0,560px)_1fr] lg:items-start">
        <div className="mx-auto w-full min-w-0 max-w-[560px] space-y-2 sm:space-y-2.5">
          {renderBar(topColor)}

          <ChessBoard
            fen={fen}
            orientation={orientation}
            turnColor={turnColor}
            movableColor={coachWarning || drawPending ? undefined : movableColor}
            lastMove={lastMove}
            inCheck={chessRef.current.inCheck()}
            plyCount={uciMoves.length}
            boardSyncKey={boardSyncKey}
            autoShapes={
              coachWarning?.evaluation.bestMoveUci
                ? [
                    {
                      orig: coachWarning.evaluation.bestMoveUci.slice(0, 2) as Key,
                      dest: coachWarning.evaluation.bestMoveUci.slice(2, 4) as Key,
                      brush: 'green',
                    } satisfies DrawShape,
                  ]
                : undefined
            }
            onMove={(uci) => void handlePlayerMove(uci)}
          />

          {renderBar(bottomColor)}
        </div>

        <div className="min-w-0 flex flex-col gap-4 rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5">
          <div className="flex items-center justify-between border-b border-border-subtle pb-3">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-ink-muted">
                <span>
                  {timeControl} • {BOT_ENGINES.find((e) => e.id === selectedEngine)?.name ?? 'Stockfish 19'} • Unrated
                </span>
                {selectedEngine !== 'patricia' && (
                  <span
                    title={devicePillTitle}
                    className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-ink-muted"
                  >
                    <Cpu className="h-2.5 w-2.5 text-accent" />
                    <span>{devicePillText}</span>
                  </span>
                )}
              </p>
              <p className="truncate text-sm font-semibold text-ink-primary">
                {phase === 'playing'
                  ? botThinking
                    ? `${botProfile.name} is thinking...`
                    : `${turnColor === 'white' ? 'White' : 'Black'} to move`
                  : `Game Over (${result ?? '*'})`}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCoachMode((v) => !v)}
                title="Toggle Coach / Tutor Mode"
                aria-label="Toggle Coach Mode"
                className={`inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium cursor-pointer ${
                  coachMode
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                }`}
              >
                <GraduationCap className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Coach</span>
              </button>
              <button
                type="button"
                onClick={toggleTeacherVoice}
                title="Toggle Teacher Voice"
                aria-label="Toggle Teacher Voice"
                className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border cursor-pointer ${
                  teacherVoice
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {teacherVoice ? (
                  <Volume2 className="h-4 w-4" />
                ) : (
                  <VolumeX className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setFlipped((f) => !f)}
                title="Flip board"
                aria-label="Flip board"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-secondary hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
              >
                <RotateCw className="h-4 w-4" />
              </button>
            </div>
          </div>

          {coachThinking && (
            <div className="flex items-center gap-2 rounded-lg border border-accent/30 bg-accent-soft px-3 py-2 text-xs text-accent">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Coach is checking your move...</span>
            </div>
          )}

          {coachWarning && phase === 'playing' && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-2">
              <div className="flex items-start gap-2 font-medium text-amber-300">
                <GraduationCap className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{coachWarning.evaluation.message}</span>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleCoachTakeBack}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-accent py-1.5 font-semibold text-white hover:bg-accent-hover cursor-pointer"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  Take Back &amp; Retry
                </button>
                <button
                  type="button"
                  onClick={handleCoachContinue}
                  className="flex-1 rounded-md border border-border-subtle bg-surface-panel py-1.5 font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                >
                  Play Anyway
                </button>
              </div>
            </div>
          )}

          {botDrawOffer && phase === 'playing' && (
            <div className="rounded-lg border border-accent/40 bg-accent-soft p-3 text-xs">
              <p className="font-medium text-ink-primary">
                {botProfile.name} offers a draw.
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() =>
                    finishGame(
                      '1/2-1/2',
                      'draw_agreement',
                      uciMoves,
                      playerColor
                    )
                  }
                  className="flex-1 rounded-md bg-accent py-1.5 font-semibold text-white hover:bg-accent-hover cursor-pointer"
                >
                  Accept
                </button>
                <button
                  type="button"
                  onClick={() => setBotDrawOffer(false)}
                  className="flex-1 rounded-md border border-border-subtle bg-surface-panel py-1.5 font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                >
                  Decline
                </button>
              </div>
            </div>
          )}

          <div className="min-h-[34px] flex items-center rounded-lg border border-border-subtle bg-surface-elevated/60 px-3 py-1.5 text-xs text-ink-secondary">
            {statusNotice ?? (botThinking ? `${botProfile.name} is thinking...` : 'Ready')}
          </div>

          <div
            ref={movesEndRef}
            className="h-56 sm:h-72 overflow-y-auto rounded-lg border border-border-subtle bg-surface-bg p-2 text-xs tabular-nums"
          >
            {movePairs.length === 0 ? (
              <p className="py-8 text-center text-ink-muted">
                Make your first move on the board.
              </p>
            ) : (
              <div className="space-y-0.5">
                {movePairs.map((pair) => (
                  <div
                    key={pair.moveNumber}
                    className="grid grid-cols-[36px_1fr_1fr] items-center rounded px-2 py-1 hover:bg-surface-elevated"
                  >
                    <span className="text-ink-muted">{pair.moveNumber}.</span>
                    <span className="font-medium text-ink-primary">
                      {pair.white ?? ''}
                    </span>
                    <span className="font-medium text-ink-primary">
                      {pair.black ?? ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {phase === 'playing' ? (
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={!canTakeBack}
                onClick={handleTakeBack}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
              >
                <Undo2 className="h-4 w-4 shrink-0" />
                <span className="truncate">Takeback</span>
              </button>
              <button
                type="button"
                disabled={botThinking || coachThinking || drawPending || uciMoves.length < 2}
                onClick={() => void handleOfferDraw()}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
              >
                <Handshake className="h-4 w-4 shrink-0" />
                <span className="truncate">Draw</span>
              </button>
              <button
                type="button"
                onClick={handleResign}
                className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                  confirmResign
                    ? 'border-red-500 bg-red-500 text-white'
                    : 'border-border-subtle bg-surface-elevated text-ink-primary hover:border-red-500/50 hover:text-red-400'
                }`}
              >
                <Flag className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  {confirmResign ? 'Confirm?' : 'Resign'}
                </span>
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {tournamentId && (
                <Link
                  to={`/tournaments/${encodeURIComponent(tournamentId)}`}
                  aria-disabled={savingGame}
                  onClick={(e) => {
                    if (savingGame) e.preventDefault();
                  }}
                  className={`inline-flex flex-1 min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-500 ${
                    savingGame ? 'opacity-60 pointer-events-none' : ''
                  }`}
                >
                  <Trophy className="h-4 w-4" />
                  {savingGame ? 'Saving Result...' : 'Back to Tournament'}
                </Link>
              )}
              <button
                type="button"
                onClick={() => setPhase('setup')}
                className="inline-flex flex-1 min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer"
              >
                <RotateCcw className="h-4 w-4" />
                New Game
              </button>
              {savedGameId && (
                <>
                  <Link
                    to={`/review?gameId=${encodeURIComponent(savedGameId)}`}
                    className="inline-flex flex-1 min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover"
                  >
                    <SearchCheck className="h-4 w-4 text-accent" />
                    Review
                  </Link>
                  <button
                    type="button"
                    disabled={sharingGame}
                    onClick={() => void handleShareBotGame()}
                    title={
                      gameShared
                        ? 'Shared (click to make private again)'
                        : 'Private bot game — click to share & copy link'
                    }
                    className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer disabled:opacity-50"
                  >
                    {gameShared ? (
                      <>
                        <Check className="h-4 w-4 text-accent" />
                        Shared
                      </>
                    ) : (
                      <>
                        <Share2 className="h-4 w-4" />
                        Share
                      </>
                    )}
                  </button>
                </>
              )}
              <PgnExportMenu
                label="PGN"
                disabled={sanMoves.length === 0}
                filename={`chess-park-bot-lvl${selectedLevel}.pgn`}
                getPgn={() =>
                  buildPgn({
                    event: `Chess Park vs Bot Level ${selectedLevel}`,
                    white: playerColor === 'white' ? (user?.username ?? 'Guest') : `Stockfish Lvl ${selectedLevel}`,
                    black: playerColor === 'black' ? (user?.username ?? 'Guest') : `Stockfish Lvl ${selectedLevel}`,
                    result: result ?? '*',
                    movesSan: sanMoves,
                  })
                }
              />
            </div>
          )}
        </div>
      </div>

      {showResultModal && phase === 'ended' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowResultModal(false);
          }}
        >
          <div className="w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-xl border border-border-subtle bg-surface-panel p-6 shadow-2xl text-center space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-accent">
              <Trophy className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-ink-primary">
                {result === '1/2-1/2'
                  ? 'Draw'
                  : (result === '1-0' && playerColor === 'white') ||
                      (result === '0-1' && playerColor === 'black')
                    ? 'You Won!'
                    : 'Bot Won'}
              </h2>
              <p className="mt-1 text-xs text-ink-secondary">
                {result} • {termination?.replace(/_/g, ' ')}
              </p>
            </div>

            <div className="flex flex-col gap-2 pt-2">
              <button
                type="button"
                onClick={() => void startNewGame()}
                className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-hover cursor-pointer"
              >
                Play Again
              </button>
              {savingGame ? (
                <p className="text-xs text-ink-muted">Saving game...</p>
              ) : savedGameId ? (
                <>
                  <Link
                    to={`/review?gameId=${encodeURIComponent(savedGameId)}`}
                    className="w-full rounded-lg border border-border-subtle bg-surface-elevated px-4 py-2.5 text-sm font-medium text-ink-primary hover:bg-surface-hover"
                  >
                    Review Game
                  </Link>
                  <button
                    type="button"
                    disabled={sharingGame}
                    onClick={() => void handleShareBotGame()}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-border-subtle bg-surface-elevated px-4 py-2 text-xs font-medium text-ink-secondary hover:text-ink-primary hover:bg-surface-hover cursor-pointer disabled:opacity-50"
                  >
                    {gameShared ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-accent" />
                        Shared — Link Copied (Click to Make Private)
                      </>
                    ) : (
                      <>
                        <Share2 className="h-3.5 w-3.5" />
                        Share Bot Game (Private by Default)
                      </>
                    )}
                  </button>
                </>
              ) : null}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowResultModal(false)}
                  className="flex-1 rounded-lg border border-border-subtle px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-hover cursor-pointer"
                >
                  Inspect Board
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowResultModal(false);
                    setPhase('setup');
                  }}
                  className="flex-1 rounded-lg border border-border-subtle px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-hover cursor-pointer"
                >
                  Change Bot
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
