import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Chess } from 'chess.js';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Cpu,
  FileText,
  Globe,
  Info,
  Loader2,
  Lock,
  Play,
  RotateCcw,
  RotateCw,
  SearchCheck,
  Share2,
  Square,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { coachVoice, sanToSpoken } from '../services/coachVoice';
import { soundService } from '../services/sound';
import { CapturedMaterial } from '../components/CapturedMaterial';
import { BOT_PROFILES } from '../chess/botLevels';
import {
  detectDeviceAiProfile,
  formatDeviceAiPill,
} from '../chess/deviceCapabilities';
import {
  ACCURACY_FORMULA_NOTE,
  estimatePerformanceElo,
  parseGameInput,
  ReviewEngine,
  StockfishAbortedError,
  type AnalysisProgress,
  type AnalyzedMove,
  type MoveClassification,
  type ParsedGameInput,
  type RetryMoveResult,
  type ReviewAnalysisResult,
} from '../chess/reviewEngine';
import { ChessBoard } from '../components/ChessBoard';
import { EvalBar } from '../components/EvalBar';
import { EvalGraph } from '../components/EvalGraph';
import { ApiError, api } from '../services/api';
import { useAuth } from '../store/auth';
import {
  fetchChessComGames,
  fetchLichessGames,
  type ExternalGameItem,
  type ExternalSource,
} from '../services/externalImport';
import { PgnExportMenu } from '../components/PgnExportMenu';
import { buildPgn } from '../services/pgnExport';
import { usePreferences } from '../store/preferences';
import type { CompletedGameSummary, GameDetail } from '../types/contracts';

const CLASS_BADGE: Record<
  MoveClassification,
  { label: string; className: string; symbol?: string; hex?: string }
> = {
  brilliant: {
    label: 'Brilliant !!',
    className: 'bg-teal-500/20 text-teal-300 border-teal-400/40',
    symbol: '!!',
    hex: '#14b8a6',
  },
  great: {
    label: 'Great !',
    className: 'bg-sky-500/20 text-sky-300 border-sky-400/40',
    symbol: '!',
    hex: '#0ea5e9',
  },
  best: {
    label: 'Best',
    className: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    symbol: '★',
    hex: '#10b981',
  },
  excellent: {
    label: 'Excellent',
    className: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25',
    symbol: '✓✓',
    hex: '#34d399',
  },
  good: {
    label: 'Good',
    className: 'bg-sky-500/10 text-sky-300 border-sky-500/25',
    symbol: '✓',
    hex: '#38bdf8',
  },
  book: {
    label: 'Book',
    className: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    symbol: 'B',
    hex: '#f59e0b',
  },
  inaccuracy: {
    label: 'Inaccuracy',
    className: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30',
    symbol: '?!',
    hex: '#eab308',
  },
  mistake: {
    label: 'Mistake',
    className: 'bg-orange-500/15 text-orange-400 border-orange-500/30',
    symbol: '?',
    hex: '#f97316',
  },
  miss: {
    label: 'Miss',
    className: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
    symbol: '✕',
    hex: '#fb7185',
  },
  blunder: {
    label: 'Blunder',
    className: 'bg-red-500/15 text-red-400 border-red-500/30',
    symbol: '??',
    hex: '#ef4444',
  },
};

function formatLineEval(cp: number, mate: number | null): string {
  if (mate !== null) {
    if (mate === 0) return '#';
    return mate < 0 ? `-M${Math.abs(mate)}` : `M${mate}`;
  }
  const normalized = Object.is(cp, -0) || Math.abs(cp) < 0.5 ? 0 : cp;
  const p = normalized / 100;
  return `${p > 0 ? '+' : ''}${p.toFixed(2)}`;
}

function formatPhaseScore(score: number | null): string {
  return score === null ? '—' : `${score.toFixed(0)}%`;
}

export function ReviewPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const gameIdParam = searchParams.get('gameId');
  const { prefs, setTutorVoiceEnabled } = usePreferences();
  const { user } = useAuth();
  const teacherVoice = prefs.tutorVoiceEnabled;

  const [gameDetail, setGameDetail] = useState<GameDetail | null>(null);
  const [sharingBotGame, setSharingBotGame] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [recentGames, setRecentGames] = useState<CompletedGameSummary[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [pgnInput, setPgnInput] = useState('');
  const [parsed, setParsed] = useState<ParsedGameInput | null>(null);
  const [rawSource, setRawSource] = useState<string | string[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingGame, setLoadingGame] = useState(false);

  const [currentPly, setCurrentPly] = useState(0);
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');

  const [analyzing, setAnalyzing] = useState(false);
  const [analysisSpeed, setAnalysisSpeed] = useState<'fast' | 'deep'>('fast');
  const [progress, setProgress] = useState<AnalysisProgress | null>(null);
  const [partialMoves, setPartialMoves] = useState<AnalyzedMove[]>([]);
  const [analysis, setAnalysis] = useState<ReviewAnalysisResult | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  // External import (Lichess / Chess.com)
  const [showExternal, setShowExternal] = useState(false);
  const [extSource, setExtSource] = useState<ExternalSource>('lichess');
  const [extUsername, setExtUsername] = useState('');
  const [extLoading, setExtLoading] = useState(false);
  const [extError, setExtError] = useState<string | null>(null);
  const [extGames, setExtGames] = useState<ExternalGameItem[]>([]);

  // Retry Mistake & Why Blunder
  const [retryPly, setRetryPly] = useState<number | null>(null);
  const [retryEvaluating, setRetryEvaluating] = useState(false);
  const [retryResult, setRetryResult] = useState<RetryMoveResult | null>(null);
  const [showThreatArrow, setShowThreatArrow] = useState(true);
  const [exploreMoves, setExploreMoves] = useState<
    {
      uci: string;
      san: string;
      fen: string;
      evaluating: boolean;
      result: RetryMoveResult | null;
    }[]
  >([]);

  useEffect(() => {
    setExploreMoves([]);
  }, [currentPly, retryPly]);

  const deviceProfile = useMemo(() => detectDeviceAiProfile(), []);
  const devicePillText = useMemo(
    () => formatDeviceAiPill(deviceProfile),
    [deviceProfile],
  );
  const devicePillTitle = `Local WASM AI: ${deviceProfile.label} (${deviceProfile.cores} cores${deviceProfile.memoryGb ? `, ${deviceProfile.memoryGb} GB RAM` : ''}, ${deviceProfile.hashMb} MB Hash)`;

  const engineRef = useRef<ReviewEngine | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    coachVoice.setEnabled(teacherVoice);
  }, [teacherVoice]);

  useEffect(() => {
    if (parsed || gameIdParam) return;
    let cancelled = false;
    setRecentLoading(true);
    api
      .getLobby()
      .then((snap) => {
        if (!cancelled) {
          setRecentGames(snap.recentGames.slice(0, 8));
        }
      })
      .catch(() => {
        // Non-fatal
      })
      .finally(() => {
        if (!cancelled) setRecentLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [parsed, gameIdParam]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      engineRef.current?.terminate();
      engineRef.current = null;
    };
  }, []);

  const loadSource = useCallback((source: string | string[]) => {
    abortRef.current?.abort();
    setAnalyzing(false);
    setProgress(null);
    setPartialMoves([]);
    setAnalysis(null);
    setAnalysisError(null);
    setRetryPly(null);
    setRetryResult(null);
    try {
      const p = parseGameInput(source);
      if (p.moves.length === 0) {
        setLoadError('No moves found in game input.');
        setParsed(null);
        setRawSource(null);
        return;
      }
      setParsed(p);
      setRawSource(source);
      setCurrentPly(0);
      setLoadError(null);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Invalid PGN or move list.'
      );
      setParsed(null);
      setRawSource(null);
    }
  }, []);

  useEffect(() => {
    if (!gameIdParam) return;
    let cancelled = false;
    setLoadingGame(true);
    setLoadError(null);

    api
      .getGame(gameIdParam)
      .then((detail) => {
        if (cancelled) return;
        setGameDetail(detail);
        if (detail.pgn && detail.pgn.trim().length > 0) {
          setPgnInput(detail.pgn);
          loadSource(detail.pgn);
        } else {
          loadSource(detail.moves.map((m) => m.uci));
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(
          err instanceof ApiError ? err.message : 'Failed to load game.'
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingGame(false);
      });

    return () => {
      cancelled = true;
    };
  }, [gameIdParam, loadSource]);

  const totalPlies = parsed?.moves.length ?? 0;
  const [showFormulaInfo, setShowFormulaInfo] = useState(false);

  const jumpToCategoryMove = useCallback(
    (color: 'w' | 'b', cls: MoveClassification) => {
      if (!analysis) return;
      const matching = analysis.moves.filter(
        (m) => m.color === color && m.classification === cls
      );
      if (matching.length === 0) return;

      const idx = matching.findIndex((m) => m.ply === currentPly);
      const next =
        idx === -1 ? matching[0] : matching[(idx + 1) % matching.length];
      setRetryPly(null);
      setRetryResult(null);
      setCurrentPly(next.ply);
    },
    [analysis, currentPly]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT') return;
      if (retryPly !== null) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setCurrentPly((p) => Math.max(0, p - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setCurrentPly((p) => Math.min(totalPlies, p + 1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setCurrentPly(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setCurrentPly(totalPlies);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [totalPlies, retryPly]);

  const handleAnalyze = async () => {
    if (!rawSource || analyzing) return;
    if (!engineRef.current || engineRef.current.isTerminated()) {
      engineRef.current = new ReviewEngine();
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setAnalyzing(true);
    setAnalysisError(null);
    setAnalysis(null);
    setPartialMoves([]);
    setRetryPly(null);
    setRetryResult(null);
    setProgress({ completedPlies: 0, totalPlies, percent: 0 });

    try {
      const result = await engineRef.current.startAnalysis(rawSource, {
        depth: analysisSpeed === 'fast' ? 10 : 13,
        movetimeMs: analysisSpeed === 'fast' ? 220 : 420,
        signal: controller.signal,
        onProgress: (prog) => {
          setProgress(prog);
          if (prog.latestMove) {
            const latest = prog.latestMove;
            setPartialMoves((prev) =>
              prev.some((m) => m.ply === latest.ply) ? prev : [...prev, latest]
            );
          }
        },
      });
      if (!controller.signal.aborted) {
        setAnalysis(result);
      }
    } catch (err) {
      if (err instanceof StockfishAbortedError) return;
      setAnalysisError(err instanceof Error ? err.message : 'Analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    engineRef.current?.stop();
    setAnalyzing(false);
  };

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPgnInput(reader.result);
        setGameDetail(null);
        loadSource(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleFetchExternal = async () => {
    setExtError(null);
    setExtLoading(true);
    try {
      const items =
        extSource === 'lichess'
          ? await fetchLichessGames(extUsername, 10)
          : await fetchChessComGames(extUsername, 10);
      setExtGames(items);
      if (items.length === 0) {
        setExtError('No recent games found for this user.');
      }
    } catch (err) {
      setExtError(
        err instanceof Error ? err.message : 'Failed to fetch external games.'
      );
      setExtGames([]);
    } finally {
      setExtLoading(false);
    }
  };

  const analyzedMoves = analysis?.moves ?? partialMoves;
  const analyzedByPly = useMemo(() => {
    const map = new Map<number, AnalyzedMove>();
    for (const m of analyzedMoves) map.set(m.ply, m);
    return map;
  }, [analyzedMoves]);

  const effectivePly = retryPly !== null ? Math.max(0, retryPly - 1) : currentPly;
  const currentMove =
    effectivePly > 0 && parsed ? parsed.moves[effectivePly - 1] : undefined;
  const currentAnalyzed =
    currentPly > 0 ? analyzedByPly.get(currentPly) : undefined;
  const nextAnalyzed =
    effectivePly < totalPlies ? analyzedByPly.get(effectivePly + 1) : undefined;
  const retryTarget =
    retryPly !== null ? analyzedByPly.get(retryPly) : undefined;

  const baseDisplayFen = currentMove
    ? currentMove.fen
    : (parsed?.initialFen ??
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');

  const latestExplore =
    exploreMoves.length > 0 ? exploreMoves[exploreMoves.length - 1] : null;
  const displayFen = latestExplore ? latestExplore.fen : baseDisplayFen;

  const turnColor: 'white' | 'black' =
    displayFen.split(' ')[1] === 'b' ? 'black' : 'white';

  const movableColor: 'white' | 'black' | undefined =
    retryPly !== null && retryTarget && !retryEvaluating
      ? retryTarget.color === 'w'
        ? 'white'
        : 'black'
      : retryPly === null && !latestExplore?.evaluating && parsed && !analyzing
        ? turnColor
        : undefined;

  const handleExploreMove = async (triedUci: string) => {
    if (latestExplore?.evaluating || analyzing) return;
    const fenBefore = displayFen;
    const stepIndex = exploreMoves.length;
    const knownBest =
      stepIndex === 0
        ? (nextAnalyzed?.bestMoveUci ?? null)
        : (latestExplore?.result?.afterBestMoveUci ?? null);

    let san = triedUci;
    let fenAfter = fenBefore;
    try {
      const ch = new Chess(fenBefore);
      const m = ch.move({
        from: triedUci.slice(0, 2),
        to: triedUci.slice(2, 4),
        promotion: triedUci.length > 4 ? triedUci[4] : undefined,
      });
      san = m.san;
      fenAfter = ch.fen();
      if (ch.inCheck()) {
        soundService.play('check');
      } else if (triedUci.length > 4) {
        soundService.play('promote');
      } else if (m.san.startsWith('O-O')) {
        soundService.play('castle');
      } else if (m.captured) {
        soundService.play('capture');
      } else {
        soundService.play('move');
      }
    } catch {
      return;
    }

    if (!engineRef.current || engineRef.current.isTerminated()) {
      engineRef.current = new ReviewEngine();
    }
    setExploreMoves((prev) => [
      ...prev,
      {
        uci: triedUci,
        san,
        fen: fenAfter,
        evaluating: true,
        result: null,
      },
    ]);
    const moverColor: 'w' | 'b' =
      fenBefore.split(' ')[1] === 'b' ? 'b' : 'w';
    try {
      const res = await engineRef.current.evaluateRetryMove({
        fenBefore,
        bestMoveUci: knownBest,
        triedUci,
        color: moverColor,
      });
      setExploreMoves((prev) =>
        prev.map((step, idx) =>
          idx === stepIndex && step.uci === triedUci
            ? { ...step, evaluating: false, result: res }
            : step,
        ),
      );
    } catch (err) {
      if (!(err instanceof StockfishAbortedError)) {
        setExploreMoves((prev) =>
          prev.map((step, idx) =>
            idx === stepIndex && step.uci === triedUci
              ? { ...step, evaluating: false }
              : step,
          ),
        );
      }
    }
  };

  const handleRetryMove = async (triedUci: string) => {
    if (!retryTarget || retryEvaluating) return;
    if (!engineRef.current || engineRef.current.isTerminated()) {
      engineRef.current = new ReviewEngine();
    }
    setRetryEvaluating(true);
    setRetryResult(null);
    try {
      const res = await engineRef.current.evaluateRetryMove({
        fenBefore: displayFen,
        bestMoveUci: retryTarget.bestMoveUci,
        triedUci,
        color: retryTarget.color,
      });
      setRetryResult(res);
    } catch (err) {
      if (!(err instanceof StockfishAbortedError)) {
        setAnalysisError('Failed to evaluate retry move.');
      }
    } finally {
      setRetryEvaluating(false);
    }
  };

  const lastMove: [Key, Key] | undefined =
    currentMove && currentMove.uci.length >= 4
      ? [
          currentMove.uci.slice(0, 2) as Key,
          currentMove.uci.slice(2, 4) as Key,
        ]
      : undefined;

  const autoShapes: DrawShape[] = useMemo(() => {
    if (retryPly !== null) {
      if (retryResult && retryTarget?.bestMoveUci && !retryResult.isGoodEnough) {
        return [
          {
            orig: retryTarget.bestMoveUci.slice(0, 2) as Key,
            dest: retryTarget.bestMoveUci.slice(2, 4) as Key,
            brush: 'green',
          },
        ];
      }
      return [];
    }

    if (latestExplore) {
      const nextBest = latestExplore.result?.afterBestMoveUci;
      if (nextBest && nextBest.length >= 4) {
        return [
          {
            orig: nextBest.slice(0, 2) as Key,
            dest: nextBest.slice(2, 4) as Key,
            brush: 'green',
          },
        ];
      }
      return [];
    }

    const shapes: DrawShape[] = [];
    const bestUci = nextAnalyzed?.bestMoveUci;
    if (bestUci && bestUci.length >= 4) {
      shapes.push({
        orig: bestUci.slice(0, 2) as Key,
        dest: bestUci.slice(2, 4) as Key,
        brush: 'green',
      });
    }
    if (
      showThreatArrow &&
      currentAnalyzed?.threatUci &&
      currentAnalyzed.threatUci.length >= 4
    ) {
      shapes.push({
        orig: currentAnalyzed.threatUci.slice(0, 2) as Key,
        dest: currentAnalyzed.threatUci.slice(2, 4) as Key,
        brush: 'red',
      });
    }
    return shapes;
  }, [
    retryPly,
    retryResult,
    retryTarget?.bestMoveUci,
    latestExplore,
    nextAnalyzed?.bestMoveUci,
    showThreatArrow,
    currentAnalyzed?.threatUci,
  ]);

  const evalAnalyzed =
    effectivePly > 0 ? analyzedByPly.get(effectivePly) : undefined;
  const evalCp = latestExplore?.result
    ? latestExplore.result.evalCp
    : evalAnalyzed
      ? evalAnalyzed.evalCp
      : (analysis?.initialEvalCp ?? 20);

  useEffect(() => {
    if (!teacherVoice || !currentAnalyzed) return;
    const label = CLASS_BADGE[currentAnalyzed.classification].label;
    const playedSpoken = sanToSpoken(currentAnalyzed.san);
    const bestNote =
      currentAnalyzed.bestMoveSan &&
      currentAnalyzed.bestMoveSan !== currentAnalyzed.san
        ? ` ${sanToSpoken(currentAnalyzed.bestMoveSan)} was better.`
        : '';
    const refutationNote =
      (currentAnalyzed.classification === 'mistake' ||
        currentAnalyzed.classification === 'blunder') &&
      currentAnalyzed.refutationSan?.[0]
        ? ` Watch out for ${sanToSpoken(currentAnalyzed.refutationSan[0])}.`
        : '';
    coachVoice.speakDebounced(
      `${playedSpoken}. ${label}.${bestNote}${refutationNote}`,
      110
    );
  }, [teacherVoice, currentAnalyzed]);

  useEffect(() => {
    return () => coachVoice.stop();
  }, []);
  const evalMate = latestExplore?.result
    ? latestExplore.result.evalMate
    : evalAnalyzed
      ? evalAnalyzed.evalMate
      : (analysis?.initialEvalMate ?? null);

  const movePairs = useMemo(() => {
    if (!parsed) return [];
    const pairs: {
      moveNumber: number;
      white?: ParsedGameInput['moves'][number];
      black?: ParsedGameInput['moves'][number];
    }[] = [];
    for (let i = 0; i < parsed.moves.length; i += 2) {
      pairs.push({
        moveNumber: Math.floor(i / 2) + 1,
        white: parsed.moves[i],
        black: parsed.moves[i + 1],
      });
    }
    return pairs;
  }, [parsed]);

  const whiteName =
    gameDetail?.white.username ?? parsed?.headers.White ?? 'White';
  const blackName =
    gameDetail?.black.username ?? parsed?.headers.Black ?? 'Black';
  const whiteRating =
    gameDetail?.whiteRatingBefore ??
    gameDetail?.white.rating ??
    (parsed?.headers.WhiteElo ? Number(parsed.headers.WhiteElo) || null : null);
  const blackRating =
    gameDetail?.blackRatingBefore ??
    gameDetail?.black.rating ??
    (parsed?.headers.BlackElo ? Number(parsed.headers.BlackElo) || null : null);
  const topColor: 'white' | 'black' = orientation === 'white' ? 'black' : 'white';
  const bottomColor: 'white' | 'black' = orientation;

  const renderReviewPlayerBar = (color: 'white' | 'black') => {
    const isWhite = color === 'white';
    const name = isWhite ? whiteName : blackName;
    const rating = isWhite ? whiteRating : blackRating;
    const playerSummary = isWhite ? gameDetail?.white : gameDetail?.black;
    const isRealUser = gameDetail && !playerSummary?.isBot;
    const resultStr = gameDetail?.result ?? parsed?.headers.Result;
    const isWinner =
      (isWhite && resultStr === '1-0') || (!isWhite && resultStr === '0-1');

    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-panel px-3.5 py-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`h-3 w-3 shrink-0 rounded-full border border-border-strong ${
              isWhite ? 'bg-white' : 'bg-zinc-900'
            }`}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              {isRealUser ? (
                <Link
                  to={`/profile/${encodeURIComponent(name)}`}
                  className="truncate text-sm font-semibold text-ink-primary hover:text-accent"
                >
                  {name}
                </Link>
              ) : (
                <span className="truncate text-sm font-semibold text-ink-primary">
                  {name}
                </span>
              )}
              {rating !== null && !Number.isNaN(rating) && (
                <span className="text-xs text-ink-muted tabular-nums">
                  ({rating})
                </span>
              )}
              <span className="rounded bg-surface-elevated px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
                {isWhite ? 'White' : 'Black'}
              </span>
            </div>
            <CapturedMaterial fen={displayFen} color={color} />
          </div>
        </div>
        {isWinner && (
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
            Won
          </span>
        )}
      </div>
    );
  };

  const isMistakeLike =
    currentAnalyzed &&
    (currentAnalyzed.classification === 'inaccuracy' ||
      currentAnalyzed.classification === 'mistake' ||
      currentAnalyzed.classification === 'miss' ||
      currentAnalyzed.classification === 'blunder');

  return (
    <div className="space-y-6">
      {/* PGN / Game Loader */}
      <section className="rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <SearchCheck className="h-5 w-5 text-accent" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-bold text-ink-primary">
                  Game Review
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
                {parsed
                  ? `${whiteName} vs ${blackName} (${totalPlies} plies)`
                  : 'Load a completed game, paste PGN, or import from Lichess / Chess.com.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-border-subtle bg-surface-elevated p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setAnalysisSpeed('fast')}
                disabled={analyzing}
                className={`min-h-[38px] rounded-md px-3 py-1 font-medium cursor-pointer ${
                  analysisSpeed === 'fast'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                Fast
              </button>
              <button
                type="button"
                onClick={() => setAnalysisSpeed('deep')}
                disabled={analyzing}
                className={`min-h-[38px] rounded-md px-3 py-1 font-medium cursor-pointer ${
                  analysisSpeed === 'deep'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                Deep
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                const next = !teacherVoice;
                setTutorVoiceEnabled(next);
                if (next) {
                  coachVoice.prime();
                }
              }}
              disabled={!coachVoice.isSupported()}
              title="Toggle Teacher Voice"
              aria-label="Toggle Teacher Voice"
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 ${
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
              <span className="hidden sm:inline">Voice</span>
            </button>

            <button
              type="button"
              onClick={() => setShowExternal((v) => !v)}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
            >
              <Globe className="h-3.5 w-3.5 text-accent" />
              <span>Lichess / Chess.com</span>
            </button>

            <label className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer">
              <Upload className="h-3.5 w-3.5" />
              <span>Upload PGN</span>
              <input
                type="file"
                accept=".pgn,text/plain"
                onChange={handleFileUpload}
                className="sr-only"
              />
            </label>

            {gameDetail?.opponentType === 'bot' &&
              user &&
              (gameDetail.white.id === user.id ||
                gameDetail.black.id === user.id) && (
                <button
                  type="button"
                  disabled={sharingBotGame}
                  onClick={async () => {
                    setSharingBotGame(true);
                    try {
                      const nextShared = !gameDetail.isShared;
                      const res = await api.shareGame(
                        gameDetail.gameId,
                        nextShared
                      );
                      setGameDetail((prev) =>
                        prev ? { ...prev, isShared: res.isShared } : prev
                      );
                      if (res.isShared) {
                        const shareUrl = `${window.location.origin}/review?gameId=${encodeURIComponent(gameDetail.gameId)}`;
                        void navigator.clipboard
                          ?.writeText(shareUrl)
                          .catch(() => {});
                        setShareCopied(true);
                        window.setTimeout(() => setShareCopied(false), 2200);
                      }
                    } catch {
                      // Ignore transient share errors
                    } finally {
                      setSharingBotGame(false);
                    }
                  }}
                  title={
                    gameDetail.isShared
                      ? 'Shared bot game (click to make private)'
                      : 'Private bot game — click to share & copy link'
                  }
                  className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 ${
                    gameDetail.isShared
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover'
                  }`}
                >
                  {shareCopied ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      <span>Link Copied</span>
                    </>
                  ) : gameDetail.isShared ? (
                    <>
                      <Lock className="h-3.5 w-3.5" />
                      <span>Shared (Make Private)</span>
                    </>
                  ) : (
                    <>
                      <Share2 className="h-3.5 w-3.5" />
                      <span>Share Bot Game</span>
                    </>
                  )}
                </button>
              )}

            {parsed && (
              <PgnExportMenu
                label="PGN"
                filename={
                  gameDetail
                    ? `chess-park-${gameDetail.gameId.slice(0, 8)}.pgn`
                    : 'chess-park-review.pgn'
                }
                getPgn={() =>
                  gameDetail?.pgn ||
                  buildPgn({
                    white: whiteName,
                    black: blackName,
                    result: gameDetail?.result ?? parsed.headers.Result ?? '*',
                    movesSan: parsed.moves.map((m) => m.san),
                  })
                }
              />
            )}

            {parsed &&
              (analyzing ? (
                <button
                  type="button"
                  onClick={handleStop}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-red-500 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-600 cursor-pointer"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop ({progress?.percent ?? 0}%)
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleAnalyze()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5" />
                  {analysis ? 'Re-analyze' : 'Analyze Game'}
                </button>
              ))}
          </div>
        </div>

        {/* External Import Panel */}
        {showExternal && (
          <div className="space-y-3 rounded-lg border border-border-subtle bg-surface-elevated p-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-md border border-border-subtle bg-surface-panel p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setExtSource('lichess')}
                  className={`rounded px-2.5 py-1 font-medium cursor-pointer ${
                    extSource === 'lichess'
                      ? 'bg-accent text-white'
                      : 'text-ink-secondary'
                  }`}
                >
                  Lichess
                </button>
                <button
                  type="button"
                  onClick={() => setExtSource('chesscom')}
                  className={`rounded px-2.5 py-1 font-medium cursor-pointer ${
                    extSource === 'chesscom'
                      ? 'bg-accent text-white'
                      : 'text-ink-secondary'
                  }`}
                >
                  Chess.com
                </button>
              </div>
              <input
                type="text"
                value={extUsername}
                onChange={(e) => setExtUsername(e.target.value)}
                placeholder={`Enter ${extSource === 'lichess' ? 'Lichess' : 'Chess.com'} username...`}
                className="min-w-[180px] flex-1 rounded-lg border border-border-subtle bg-surface-bg px-3 py-1.5 text-xs text-ink-primary focus:border-accent focus:outline-none"
              />
              <button
                type="button"
                disabled={extLoading || !extUsername.trim()}
                onClick={() => void handleFetchExternal()}
                className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
              >
                {extLoading ? 'Fetching...' : 'Fetch Games'}
              </button>
            </div>
            {extError && <p className="text-xs text-red-400">{extError}</p>}
            {extGames.length > 0 && (
              <div className="max-h-48 divide-y divide-border-subtle overflow-y-auto rounded-lg border border-border-subtle bg-surface-panel">
                {extGames.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => {
                      setGameDetail(null);
                      setPgnInput(g.pgn);
                      loadSource(g.pgn);
                      setShowExternal(false);
                    }}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-surface-elevated cursor-pointer"
                  >
                    <span className="truncate font-medium text-ink-primary">
                      {g.white} vs {g.black}
                    </span>
                    <span className="shrink-0 text-ink-muted tabular-nums">
                      {g.result} • {g.timeClass} • {g.playedAt}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {!gameIdParam && (
          <div className="flex flex-col gap-2 sm:flex-row">
            <textarea
              rows={2}
              value={pgnInput}
              onChange={(e) => setPgnInput(e.target.value)}
              placeholder="Paste PGN here (e.g. 1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 ...)"
              className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setGameDetail(null);
                loadSource(pgnInput);
              }}
              disabled={!pgnInput.trim()}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-4 py-2 text-xs font-semibold text-ink-primary hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5" />
              Load PGN
            </button>
          </div>
        )}

        {loadingGame && (
          <div className="flex items-center gap-2 text-xs text-ink-secondary">
            <Loader2 className="h-4 w-4 animate-spin text-accent" />
            <span>Loading game...</span>
          </div>
        )}

        {(loadError || analysisError) && (
          <div
            role="alert"
            className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400"
          >
            {loadError ?? analysisError}
          </div>
        )}

        {analyzing && progress && (
          <div className="space-y-1">
            <div className="flex justify-between text-[11px] text-ink-muted tabular-nums">
              <span>Analyzing with Stockfish WASM (MultiPV 3)...</span>
              <span>
                {progress.completedPlies} / {progress.totalPlies} plies (
                {progress.percent}%)
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
              <div
                className="h-full bg-accent transition-all duration-200"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </div>
        )}
      </section>

      {!parsed && !loadingGame && (
        <section className="rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-ink-primary">
                Quick Load Recent Game
              </h2>
              <p className="text-xs text-ink-muted">
                Pick a recent Chess Park game to inspect move-by-move with Stockfish.
              </p>
            </div>
            {recentLoading && (
              <Loader2 className="h-4 w-4 animate-spin text-accent" />
            )}
          </div>
          {recentGames.length === 0 ? (
            <p className="rounded-lg border border-border-subtle bg-surface-bg px-3 py-4 text-center text-xs text-ink-muted">
              {recentLoading
                ? 'Loading recent games...'
                : 'No recent completed games yet. Play a game or paste a PGN above.'}
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {recentGames.map((g) => (
                <button
                  key={g.gameId}
                  type="button"
                  onClick={() => setSearchParams({ gameId: g.gameId })}
                  className="flex min-h-[44px] items-center justify-between gap-3 rounded-lg border border-border-subtle bg-surface-elevated px-3.5 py-2.5 text-left text-xs transition-colors hover:border-accent/50 hover:bg-surface-hover cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-ink-primary">
                      {g.white.username} vs {g.black.username}
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-muted">
                      {g.timeControl} • {g.termination ? g.termination.replace(/_/g, ' ') : g.category}
                    </div>
                  </div>
                  <span className="shrink-0 rounded bg-surface-panel px-2 py-0.5 font-bold text-accent tabular-nums">
                    {g.result}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {parsed && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,590px)_1fr] lg:items-start">
          {/* Board + EvalBar + Player Bars */}
          <div className="mx-auto w-full max-w-[590px] space-y-2.5">
            {renderReviewPlayerBar(topColor)}
            <div className="flex items-stretch gap-1.5 sm:gap-2.5">
              <div className="w-6 sm:w-7 shrink-0">
                <EvalBar
                  evalCp={evalCp}
                  evalMate={evalMate}
                  orientation={orientation}
                />
              </div>
              <div className="flex-1 min-w-0">
                <ChessBoard
                  fen={displayFen}
                  orientation={orientation}
                  turnColor={turnColor}
                  movableColor={movableColor}
                  lastMove={
                    latestExplore
                      ? [
                          latestExplore.uci.slice(0, 2) as Key,
                          latestExplore.uci.slice(2, 4) as Key,
                        ]
                      : lastMove
                  }
                  autoShapes={autoShapes}
                  moveBadge={
                    retryPly === null &&
                    latestExplore?.result &&
                    latestExplore.uci.length >= 4 &&
                    CLASS_BADGE[latestExplore.result.classification].symbol
                      ? {
                          square: latestExplore.uci.slice(2, 4) as Key,
                          symbol:
                            CLASS_BADGE[latestExplore.result.classification]
                              .symbol!,
                          bgColor:
                            CLASS_BADGE[latestExplore.result.classification]
                              .hex!,
                        }
                      : retryPly === null &&
                          !latestExplore &&
                          currentAnalyzed &&
                          currentAnalyzed.uci.length >= 4 &&
                          CLASS_BADGE[currentAnalyzed.classification].symbol
                        ? {
                            square: currentAnalyzed.uci.slice(2, 4) as Key,
                            symbol:
                              CLASS_BADGE[currentAnalyzed.classification]
                                .symbol!,
                            bgColor:
                              CLASS_BADGE[currentAnalyzed.classification].hex!,
                          }
                        : null
                  }
                  onMove={(uci) => {
                    if (retryPly !== null) {
                      void handleRetryMove(uci);
                    } else {
                      void handleExploreMove(uci);
                    }
                  }}
                />
              </div>
            </div>
            {renderReviewPlayerBar(bottomColor)}
          </div>

          {/* Analysis Sidebar */}
          <div className="min-w-0 flex flex-col gap-4 rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5">
            {/* Accuracy & Estimated Elo & Phase Breakdown */}
            {analysis && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-3 tabular-nums">
                  <div className="rounded-lg border border-border-subtle bg-surface-elevated p-3">
                    <p className="truncate text-xs text-ink-muted">
                      {whiteName} (White)
                    </p>
                    <div className="mt-0.5 flex items-baseline justify-between">
                      <span className="text-xl font-bold text-ink-primary">
                        {analysis.whiteAccuracy.toFixed(1)}%
                      </span>
                      <span className="text-[11px] font-medium text-accent">
                        ~{(() => {
                          const botElo = gameDetail?.botLevel
                            ? (BOT_PROFILES.find((b) => b.level === gameDetail.botLevel)?.approxElo ?? null)
                            : null;
                          const blackOppElo = gameDetail
                            ? (gameDetail.black.isBot ? botElo : gameDetail.black.rating)
                            : null;
                          const wRes =
                            gameDetail?.result === '1-0'
                              ? 1
                              : gameDetail?.result === '0-1'
                                ? 0
                                : gameDetail?.result === '1/2-1/2'
                                  ? 0.5
                                  : null;
                          return estimatePerformanceElo(
                            analysis.whiteAccuracy,
                            analysis.whiteCounts,
                            blackOppElo,
                            wRes,
                          );
                        })()}{' '}
                        Elo
                      </span>
                    </div>
                    <p className="mt-1 text-[10px] text-ink-muted">
                      O {formatPhaseScore(analysis.phaseAccuracy.white.opening)} •
                      M {formatPhaseScore(analysis.phaseAccuracy.white.middlegame)} •
                      E {formatPhaseScore(analysis.phaseAccuracy.white.endgame)}
                    </p>
                  </div>

                  <div className="rounded-lg border border-border-subtle bg-surface-elevated p-3">
                    <p className="truncate text-xs text-ink-muted">
                      {blackName} (Black)
                    </p>
                    <div className="mt-0.5 flex items-baseline justify-between">
                      <span className="text-xl font-bold text-ink-primary">
                        {analysis.blackAccuracy.toFixed(1)}%
                      </span>
                      <span className="text-[11px] font-medium text-accent">
                        ~{(() => {
                          const botElo = gameDetail?.botLevel
                            ? (BOT_PROFILES.find((b) => b.level === gameDetail.botLevel)?.approxElo ?? null)
                            : null;
                          const whiteOppElo = gameDetail
                            ? (gameDetail.white.isBot ? botElo : gameDetail.white.rating)
                            : null;
                          const bRes =
                            gameDetail?.result === '0-1'
                              ? 1
                              : gameDetail?.result === '1-0'
                                ? 0
                                : gameDetail?.result === '1/2-1/2'
                                  ? 0.5
                                  : null;
                          return estimatePerformanceElo(
                            analysis.blackAccuracy,
                            analysis.blackCounts,
                            whiteOppElo,
                            bRes,
                          );
                        })()}{' '}
                        Elo
                      </span>
                    </div>
                    <p className="mt-1 text-[10px] text-ink-muted">
                      O {formatPhaseScore(analysis.phaseAccuracy.black.opening)} •
                      M {formatPhaseScore(analysis.phaseAccuracy.black.middlegame)} •
                      E {formatPhaseScore(analysis.phaseAccuracy.black.endgame)}
                    </p>
                  </div>
                </div>
                <div className="rounded-lg border border-border-subtle bg-surface-bg px-3 py-2.5 text-xs tabular-nums space-y-2">
                  <div className="flex items-center justify-between border-b border-border-subtle pb-1.5 text-[11px] text-ink-muted">
                    <span>Click any count to jump to move</span>
                    <button
                      type="button"
                      onClick={() => setShowFormulaInfo((v) => !v)}
                      title={ACCURACY_FORMULA_NOTE}
                      aria-label="Accuracy formula info"
                      aria-expanded={showFormulaInfo}
                      className={`inline-flex h-5 w-5 items-center justify-center rounded-full border transition-colors cursor-pointer ${
                        showFormulaInfo
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-border-subtle bg-surface-elevated text-ink-muted hover:text-ink-primary'
                      }`}
                    >
                      <Info className="h-3 w-3" />
                    </button>
                  </div>

                  {showFormulaInfo && (
                    <p className="rounded-md border border-border-subtle bg-surface-elevated p-2 text-[11px] leading-relaxed text-ink-secondary">
                      {ACCURACY_FORMULA_NOTE}
                    </p>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5">
                    {(
                      [
                        ['brilliant', 'Brilliant', '!!', 'bg-teal-500 text-white', 'text-teal-300'],
                        ['great', 'Great', '!', 'bg-sky-500 text-white', 'text-sky-300'],
                        ['book', 'Book', '📖', 'bg-amber-600 text-white', 'text-amber-300'],
                        ['best', 'Best', '★', 'bg-emerald-500 text-white', 'text-emerald-400'],
                        ['excellent', 'Excellent', '✓✓', 'bg-emerald-600 text-white', 'text-emerald-300'],
                        ['good', 'Good', '✓', 'bg-sky-600 text-white', 'text-sky-300'],
                        ['inaccuracy', 'Inaccuracy', '?!', 'bg-yellow-500 text-zinc-950', 'text-yellow-400'],
                        ['mistake', 'Mistake', '?', 'bg-orange-500 text-white', 'text-orange-400'],
                        ['miss', 'Miss', '✕', 'bg-rose-500 text-white', 'text-rose-400'],
                        ['blunder', 'Blunder', '??', 'bg-red-600 text-white', 'text-red-400'],
                      ] as const
                    ).map(([key, title, symbol, pillCls, textCls]) => {
                      const wCount = analysis.whiteCounts[key] ?? 0;
                      const bCount = analysis.blackCounts[key] ?? 0;
                      const isCurrentW =
                        currentAnalyzed?.color === 'w' &&
                        currentAnalyzed.classification === key;
                      const isCurrentB =
                        currentAnalyzed?.color === 'b' &&
                        currentAnalyzed.classification === key;
                      return (
                        <div
                          key={key}
                          className="flex items-center justify-between rounded px-1.5 py-0.5 hover:bg-surface-elevated/60"
                        >
                          <span className="font-medium text-ink-secondary">
                            {title}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={wCount === 0}
                              onClick={() =>
                                wCount > 0 && jumpToCategoryMove('w', key)
                              }
                              title={
                                wCount > 0
                                  ? `Jump to ${whiteName}'s ${title} move(s)`
                                  : undefined
                              }
                              className={`w-6 rounded px-1 py-0.5 text-right font-bold transition-colors ${textCls} ${
                                wCount > 0
                                  ? 'hover:bg-surface-elevated cursor-pointer'
                                  : 'opacity-40 cursor-default'
                              } ${isCurrentW ? 'ring-1 ring-accent bg-accent-soft' : ''}`}
                            >
                              {wCount}
                            </button>
                            <span
                              className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-extrabold leading-none ${pillCls}`}
                            >
                              {symbol}
                            </span>
                            <button
                              type="button"
                              disabled={bCount === 0}
                              onClick={() =>
                                bCount > 0 && jumpToCategoryMove('b', key)
                              }
                              title={
                                bCount > 0
                                  ? `Jump to ${blackName}'s ${title} move(s)`
                                  : undefined
                              }
                              className={`w-6 rounded px-1 py-0.5 text-left font-bold transition-colors ${textCls} ${
                                bCount > 0
                                  ? 'hover:bg-surface-elevated cursor-pointer'
                                  : 'opacity-40 cursor-default'
                              } ${isCurrentB ? 'ring-1 ring-accent bg-accent-soft' : ''}`}
                            >
                              {bCount}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Eval Graph */}
            {analyzedMoves.length > 0 && (
              <EvalGraph
                initialEvalCp={analysis?.initialEvalCp ?? 20}
                initialEvalMate={analysis?.initialEvalMate ?? null}
                moves={analyzedMoves}
                currentPly={currentPly}
                onSelectPly={(p) => {
                  setRetryPly(null);
                  setRetryResult(null);
                  setCurrentPly(p);
                }}
              />
            )}

            {/* Navigation Controls (pinned above variable-height cards so buttons never jump) */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-1 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setRetryPly(null);
                    setCurrentPly(0);
                  }}
                  disabled={currentPly === 0}
                  aria-label="First move"
                  className="inline-flex h-10 flex-1 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
                >
                  <ChevronFirst className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRetryPly(null);
                    setCurrentPly((p) => Math.max(0, p - 1));
                  }}
                  disabled={currentPly === 0}
                  aria-label="Previous move"
                  className="inline-flex h-10 flex-1 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRetryPly(null);
                    setCurrentPly((p) => Math.min(totalPlies, p + 1));
                  }}
                  disabled={currentPly >= totalPlies}
                  aria-label="Next move"
                  className="inline-flex h-10 flex-1 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRetryPly(null);
                    setCurrentPly(totalPlies);
                  }}
                  disabled={currentPly >= totalPlies}
                  aria-label="Last move"
                  className="inline-flex h-10 flex-1 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLast className="h-4 w-4" />
                </button>
              </div>
              <button
                type="button"
                onClick={() =>
                  setOrientation((o) => (o === 'white' ? 'black' : 'white'))
                }
                aria-label="Flip board"
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-secondary hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
              >
                <RotateCw className="h-4 w-4" />
              </button>
            </div>

            {/* Free Explore / Multi-Move Variation Banner */}
            {latestExplore && (
              <div className="rounded-lg border border-accent/40 bg-accent-soft p-3 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink-primary">
                    Explore Line ({exploreMoves.length}{' '}
                    {exploreMoves.length === 1 ? 'move' : 'moves'})
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setExploreMoves((prev) => prev.slice(0, -1))
                      }
                      className="rounded border border-border-subtle bg-surface-panel px-2 py-0.5 text-[11px] font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
                    >
                      Undo
                    </button>
                    <button
                      type="button"
                      onClick={() => setExploreMoves([])}
                      className="rounded border border-border-subtle bg-surface-panel px-2 py-0.5 text-[11px] font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1 tabular-nums">
                  {exploreMoves.map((step, i) => (
                    <button
                      key={`${i}-${step.uci}`}
                      type="button"
                      onClick={() =>
                        setExploreMoves((prev) => prev.slice(0, i + 1))
                      }
                      className={`rounded px-1.5 py-0.5 text-[11px] font-medium cursor-pointer ${
                        i === exploreMoves.length - 1
                          ? 'bg-accent text-white'
                          : 'bg-surface-panel text-ink-primary hover:bg-surface-hover'
                      }`}
                    >
                      {step.san}
                      {step.result &&
                        CLASS_BADGE[step.result.classification].symbol && (
                          <span className="ml-1 opacity-90">
                            {CLASS_BADGE[step.result.classification].symbol}
                          </span>
                        )}
                    </button>
                  ))}
                </div>

                {latestExplore.evaluating ? (
                  <p className="flex items-center gap-1.5 text-ink-secondary">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                    Engine evaluating {latestExplore.san}...
                  </p>
                ) : latestExplore.result ? (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          CLASS_BADGE[latestExplore.result.classification]
                            .className
                        }`}
                      >
                        {CLASS_BADGE[latestExplore.result.classification].label}
                      </span>
                      <span className="font-semibold text-ink-primary tabular-nums">
                        {formatLineEval(
                          latestExplore.result.evalCp,
                          latestExplore.result.evalMate,
                        )}
                      </span>
                    </div>
                    <p className="text-ink-primary">
                      {latestExplore.result.feedback}
                    </p>
                    {latestExplore.result.bestMoveSan &&
                      !latestExplore.result.isGoodEnough && (
                        <p className="text-ink-secondary">
                          Best here:{' '}
                          <strong className="text-accent">
                            {latestExplore.result.bestMoveSan}
                          </strong>
                        </p>
                      )}
                  </div>
                ) : null}
              </div>
            )}

            {/* Retry Mistake Mode Banner */}
            {retryPly !== null && retryTarget && (
              <div className="rounded-lg border border-accent/40 bg-accent-soft p-3 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink-primary">
                    Retry Move {Math.ceil(retryTarget.ply / 2)}
                    {retryTarget.color === 'w' ? '.' : '...'} (played{' '}
                    {retryTarget.san})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setRetryPly(null);
                      setRetryResult(null);
                    }}
                    className="rounded px-2 py-0.5 text-[11px] font-medium text-ink-secondary hover:bg-surface-panel cursor-pointer"
                  >
                    Exit Retry
                  </button>
                </div>

                {retryEvaluating ? (
                  <div className="flex items-center gap-2 text-ink-secondary">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                    <span>Evaluating your move...</span>
                  </div>
                ) : retryResult ? (
                  <div className="flex items-start gap-2">
                    {retryResult.isGoodEnough ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
                    ) : (
                      <AlertCircle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                    )}
                    <div>
                      <p className="font-semibold text-ink-primary">
                        {retryResult.triedSan} —{' '}
                        {CLASS_BADGE[retryResult.classification].label}
                      </p>
                      <p className="text-ink-secondary">
                        {retryResult.feedback}
                      </p>
                    </div>
                  </div>
                ) : (
                  <p className="text-ink-secondary">
                    Play a better move on the board for{' '}
                    {retryTarget.color === 'w' ? 'White' : 'Black'}.
                  </p>
                )}
              </div>
            )}

            {/* Current Move Classification + Top Engine Lines (stable min-height prevents layout jerk) */}
            {retryPly === null && analyzedMoves.length > 0 && (
              <div className="min-h-[168px] space-y-2.5">
                {currentAnalyzed ? (
                  <div className="rounded-lg border border-border-subtle bg-surface-elevated p-3 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-ink-primary">
                          {Math.ceil(currentAnalyzed.ply / 2)}
                          {currentAnalyzed.color === 'w' ? '.' : '...'}
                          {currentAnalyzed.san}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                            CLASS_BADGE[currentAnalyzed.classification].className
                          }`}
                        >
                          {CLASS_BADGE[currentAnalyzed.classification].label}
                        </span>
                      </div>
                      {currentAnalyzed.classification !== 'book' &&
                        currentAnalyzed.bestMoveSan &&
                        currentAnalyzed.bestMoveSan !== currentAnalyzed.san && (
                          <span className="text-ink-muted">
                            Best:{' '}
                            <strong className="text-ink-primary">
                              {currentAnalyzed.bestMoveSan}
                            </strong>
                          </span>
                        )}
                    </div>

                    {isMistakeLike && (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-2">
                        {currentAnalyzed.refutationSan &&
                          currentAnalyzed.refutationSan.length > 0 && (
                            <div className="text-[11px] text-red-400">
                              <span className="font-semibold">Why? </span>
                              <span className="tabular-nums">
                                {currentAnalyzed.refutationSan.join(' ')}
                              </span>
                            </div>
                          )}
                        <div className="flex items-center gap-1.5 ml-auto">
                          {currentAnalyzed.threatUci && (
                            <button
                              type="button"
                              onClick={() => setShowThreatArrow((v) => !v)}
                              className={`rounded border px-2 py-1 text-[11px] font-medium cursor-pointer ${
                                showThreatArrow
                                  ? 'border-red-500/40 bg-red-500/15 text-red-400'
                                  : 'border-border-subtle text-ink-muted'
                              }`}
                            >
                              Threat Arrow
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setRetryPly(currentAnalyzed.ply);
                              setRetryResult(null);
                            }}
                            className="inline-flex items-center gap-1 rounded bg-accent px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-accent-hover cursor-pointer"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Retry Mistake
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-lg border border-border-subtle bg-surface-elevated/50 p-3 text-xs text-ink-muted">
                    Starting position — step forward to inspect move analysis.
                  </div>
                )}

                {/* MultiPV 3 Top Lines (Variation or Main Game) */}
                {(() => {
                  const linesToShow = latestExplore?.result?.afterTopLines?.length
                    ? latestExplore.result.afterTopLines
                    : currentAnalyzed?.topLines;
                  if (!linesToShow || linesToShow.length === 0) return null;
                  return (
                    <div className="rounded-lg border border-border-subtle bg-surface-bg p-2.5 text-[11px] space-y-1">
                      <p className="font-semibold text-ink-muted">
                        {latestExplore ? 'Variation Engine Lines' : 'Top Engine Lines'}
                      </p>
                      {linesToShow.map((line, idx) => (
                        <div
                          key={idx}
                          className="flex items-baseline gap-2 truncate tabular-nums"
                        >
                          <span className="w-12 shrink-0 font-bold text-accent">
                            {formatLineEval(line.evalCp, line.evalMate)}
                          </span>
                          <span className="truncate text-ink-secondary">
                            {line.movesSan.slice(0, 6).join(' ')}
                          </span>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Move Table */}
            <div className="h-52 sm:h-60 overflow-y-auto rounded-lg border border-border-subtle bg-surface-bg p-2 text-xs tabular-nums">
              <div className="space-y-0.5">
                {movePairs.map((pair) => {
                  const wAnalyzed = pair.white
                    ? analyzedByPly.get(pair.white.ply)
                    : undefined;
                  const bAnalyzed = pair.black
                    ? analyzedByPly.get(pair.black.ply)
                    : undefined;

                  return (
                    <div
                      key={pair.moveNumber}
                      className="grid grid-cols-[36px_1fr_1fr] items-center gap-1"
                    >
                      <span className="px-2 py-1 text-ink-muted">
                        {pair.moveNumber}.
                      </span>
                      {pair.white ? (
                        <button
                          type="button"
                          onClick={() => {
                            setRetryPly(null);
                            setRetryResult(null);
                            setCurrentPly(pair.white!.ply);
                          }}
                          className={`flex items-center justify-between rounded px-2 py-1 text-left cursor-pointer ${
                            currentPly === pair.white.ply
                              ? 'bg-accent text-white font-semibold'
                              : 'text-ink-primary hover:bg-surface-elevated'
                          }`}
                        >
                          <span>{pair.white.san}</span>
                          {wAnalyzed &&
                            wAnalyzed.classification !== 'good' &&
                            wAnalyzed.classification !== 'excellent' && (
                              <span className="text-[10px] opacity-80">
                                {CLASS_BADGE[wAnalyzed.classification].label}
                              </span>
                            )}
                        </button>
                      ) : (
                        <span />
                      )}
                      {pair.black ? (
                        <button
                          type="button"
                          onClick={() => {
                            setRetryPly(null);
                            setRetryResult(null);
                            setCurrentPly(pair.black!.ply);
                          }}
                          className={`flex items-center justify-between rounded px-2 py-1 text-left cursor-pointer ${
                            currentPly === pair.black.ply
                              ? 'bg-accent text-white font-semibold'
                              : 'text-ink-primary hover:bg-surface-elevated'
                          }`}
                        >
                          <span>{pair.black.san}</span>
                          {bAnalyzed &&
                            bAnalyzed.classification !== 'good' &&
                            bAnalyzed.classification !== 'excellent' && (
                              <span className="text-[10px] opacity-80">
                                {CLASS_BADGE[bAnalyzed.classification].label}
                              </span>
                            )}
                        </button>
                      ) : (
                        <span />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
