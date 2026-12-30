import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  Globe,
  HelpCircle,
  Loader2,
  RotateCcw,
  Search,
  Shuffle,
  Sparkles,
  Target,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import {
  classifyGamePhase,
  parseGameInput,
  ReviewEngine,
  StockfishAbortedError,
  type MoveClassification,
  type ReviewAnalysisResult,
} from '../chess/reviewEngine';
import { api, ApiError } from '../services/api';
import { coachVoice, sanToSpoken } from '../services/coachVoice';
import {
  fetchChessComGames,
  fetchLichessGames,
  type ExternalGameItem,
  type ExternalSource,
} from '../services/externalImport';
import { soundService } from '../services/sound';
import { useAuth } from '../store/auth';
import type { CompletedGameSummary } from '../types/contracts';
import { ChessBoard } from './ChessBoard';
import {
  LiveScanTheater,
  SkillProfileExtras,
  type ColorSplitStats,
  type LiveScanSnapshot,
  type SkillScores,
} from './SkillProfilePanel';

type GamePhase = 'opening' | 'middlegame' | 'endgame';

interface MistakePuzzle {
  id: string;
  gameLabel: string;
  ply: number;
  moveNumber: number;
  color: 'w' | 'b';
  phase: GamePhase;
  fenBefore: string;
  oppLastMove?: [Key, Key];
  playedSan: string;
  playedUci: string;
  bestSan: string;
  bestUci: string;
  classification: MoveClassification;
  refutationLine: string;
}

interface PhaseReport {
  gamesScanned: number;
  totalMoves: number;
  overallAccuracy: number | null;
  overallAcpl: number | null;
  openingAccuracy: number | null;
  middlegameAccuracy: number | null;
  endgameAccuracy: number | null;
  phaseMistakes: Record<GamePhase, number>;
  blunders: number;
  misses: number;
  mistakes: number;
  inaccuracies: number;
  weakestPhase: GamePhase | null;
}

type ImportSourceTab = 'chesspark' | 'external' | 'pgn' | 'community';

const MISTAKE_BANK_STORAGE_KEY = 'chesspark_mistake_bank_v1';
const EXT_PROFILE_STORAGE_KEY = 'chesspark_ext_profile_v1';
const MAX_SAVED_PUZZLES = 1500;
const MAX_SAVED_FINGERPRINTS = 600;
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

type TimeFilter = 'all' | 'rapid' | 'blitz' | 'bullet';
type TrainPhaseFilter = 'all' | 'focus' | GamePhase;

interface SavedScanTotals {
  gamesScanned: number;
  allScoresCount: number;
  allScoresSum: number;
  phaseCounts: Record<GamePhase, number>;
  phaseSums: Record<GamePhase, number>;
  phaseMistakes: Record<GamePhase, number>;
  blunders: number;
  misses: number;
  mistakes: number;
  inaccuracies: number;
  acplWeightedSum: number;
  acplMoveCount: number;
  conversionOps: number;
  conversionHits: number;
  resourceOps: number;
  resourceHits: number;
  colorSplit: ColorSplitStats;
  gameAccuracies: number[];
}

function emptyColorSplit(): ColorSplitStats {
  return {
    whiteGames: 0,
    whiteWins: 0,
    whiteAccSum: 0,
    whiteAccCount: 0,
    blackGames: 0,
    blackWins: 0,
    blackAccSum: 0,
    blackAccCount: 0,
  };
}

interface SavedMistakeBank {
  ownerKey?: string;
  puzzles: MistakePuzzle[];
  solvedIds: string[];
  scannedFingerprints: string[];
  totals: SavedScanTotals;
}

function emptyScanTotals(): SavedScanTotals {
  return {
    gamesScanned: 0,
    allScoresCount: 0,
    allScoresSum: 0,
    phaseCounts: { opening: 0, middlegame: 0, endgame: 0 },
    phaseSums: { opening: 0, middlegame: 0, endgame: 0 },
    phaseMistakes: { opening: 0, middlegame: 0, endgame: 0 },
    blunders: 0,
    misses: 0,
    mistakes: 0,
    inaccuracies: 0,
    acplWeightedSum: 0,
    acplMoveCount: 0,
    conversionOps: 0,
    conversionHits: 0,
    resourceOps: 0,
    resourceHits: 0,
    colorSplit: emptyColorSplit(),
    gameAccuracies: [],
  };
}

function computeSkillScores(t: SavedScanTotals): SkillScores {
  const avg = (sum: number, count: number) =>
    count > 0 ? Math.max(0, Math.min(100, Math.round(sum / count))) : null;
  const totalMoves = Math.max(0, t.allScoresCount);
  const opening = avg(t.phaseSums.opening, t.phaseCounts.opening);
  const endgame = avg(t.phaseSums.endgame, t.phaseCounts.endgame);
  const tactics =
    totalMoves > 0
      ? Math.max(
          5,
          Math.min(100, Math.round(100 - ((t.blunders + t.misses) / totalMoves) * 350)),
        )
      : null;
  const control =
    totalMoves > 0
      ? Math.max(
          5,
          Math.min(
            100,
            Math.round(100 - ((t.inaccuracies + t.mistakes * 1.5) / totalMoves) * 180),
          ),
        )
      : null;
  const conversion =
    t.conversionOps > 0
      ? Math.max(0, Math.min(100, Math.round((t.conversionHits / t.conversionOps) * 100)))
      : null;
  const resource =
    t.resourceOps > 0
      ? Math.max(0, Math.min(100, Math.round((t.resourceHits / t.resourceOps) * 100)))
      : null;
  return { opening, tactics, endgame, conversion, resource, control };
}

function loadSavedExtProfile(): { source: ExternalSource; username: string } {
  try {
    const raw = window.localStorage.getItem(EXT_PROFILE_STORAGE_KEY);
    if (!raw) return { source: 'chesscom', username: '' };
    const parsed = JSON.parse(raw) as { source?: string; username?: string };
    return {
      source: parsed.source === 'lichess' ? 'lichess' : 'chesscom',
      username: typeof parsed.username === 'string' ? parsed.username : '',
    };
  } catch {
    return { source: 'chesscom', username: '' };
  }
}

function saveExtProfile(source: ExternalSource, username: string): void {
  try {
    window.localStorage.setItem(
      EXT_PROFILE_STORAGE_KEY,
      JSON.stringify({ source, username: username.trim() }),
    );
  } catch {
    // Ignore storage errors
  }
}

function matchesTimeFilter(timeClass: string | undefined, filter: TimeFilter): boolean {
  if (filter === 'all') return true;
  const tc = (timeClass ?? '').toLowerCase();
  return tc.includes(filter);
}

function buildPhaseReportFromTotals(t: SavedScanTotals): PhaseReport | null {
  if (t.gamesScanned === 0) return null;
  const avg = (sum: number, count: number) =>
    count > 0 ? Math.round((sum / count) * 10) / 10 : null;
  const openingAccuracy = avg(t.phaseSums.opening, t.phaseCounts.opening);
  const middlegameAccuracy = avg(t.phaseSums.middlegame, t.phaseCounts.middlegame);
  const endgameAccuracy = avg(t.phaseSums.endgame, t.phaseCounts.endgame);
  const phaseEntries = (
    [
      ['opening', openingAccuracy],
      ['middlegame', middlegameAccuracy],
      ['endgame', endgameAccuracy],
    ] as [GamePhase, number | null][]
  ).filter((e): e is [GamePhase, number] => e[1] !== null);
  phaseEntries.sort((a, b) => a[1] - b[1]);
  return {
    gamesScanned: t.gamesScanned,
    totalMoves: t.allScoresCount,
    overallAccuracy: avg(t.allScoresSum, t.allScoresCount),
    overallAcpl:
      t.acplMoveCount > 0
        ? Math.round((t.acplWeightedSum / t.acplMoveCount) * 10) / 10
        : null,
    openingAccuracy,
    middlegameAccuracy,
    endgameAccuracy,
    phaseMistakes: { ...t.phaseMistakes },
    blunders: t.blunders,
    misses: t.misses,
    mistakes: t.mistakes,
    inaccuracies: t.inaccuracies,
    weakestPhase: phaseEntries[0]?.[0] ?? null,
  };
}

function fingerprintGame(side: 'w' | 'b' | 'both', input: string | string[]): string {
  const payload = Array.isArray(input) ? input.join(' ') : input.trim();
  const str = `${side}|${payload}`;
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${side}:${(h >>> 0).toString(36)}:${payload.length}`;
}

function loadSavedMistakeBank(): SavedMistakeBank | null {
  try {
    const raw = window.localStorage.getItem(MISTAKE_BANK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedMistakeBank>;
    const base = emptyScanTotals();
    const rawTotals = (parsed.totals ?? {}) as Partial<SavedScanTotals>;
    return {
      ownerKey:
        typeof parsed.ownerKey === 'string' && parsed.ownerKey.trim()
          ? parsed.ownerKey.trim().toLowerCase()
          : undefined,
      puzzles: Array.isArray(parsed.puzzles) ? parsed.puzzles : [],
      solvedIds: Array.isArray(parsed.solvedIds) ? parsed.solvedIds : [],
      scannedFingerprints: Array.isArray(parsed.scannedFingerprints)
        ? parsed.scannedFingerprints
        : [],
      totals: {
        ...base,
        ...rawTotals,
        phaseCounts: { ...base.phaseCounts, ...(rawTotals.phaseCounts ?? {}) },
        phaseSums: { ...base.phaseSums, ...(rawTotals.phaseSums ?? {}) },
        phaseMistakes: { ...base.phaseMistakes, ...(rawTotals.phaseMistakes ?? {}) },
        colorSplit: { ...base.colorSplit, ...(rawTotals.colorSplit ?? {}) },
        gameAccuracies: Array.isArray(rawTotals.gameAccuracies)
          ? rawTotals.gameAccuracies
          : [],
      },
    };
  } catch {
    return null;
  }
}

function persistMistakeBank(bank: SavedMistakeBank): void {
  try {
    const trimmed: SavedMistakeBank = {
      ...(bank.ownerKey ? { ownerKey: bank.ownerKey } : {}),
      puzzles: bank.puzzles.slice(0, MAX_SAVED_PUZZLES),
      solvedIds: bank.solvedIds.slice(-MAX_SAVED_PUZZLES),
      scannedFingerprints: bank.scannedFingerprints.slice(-MAX_SAVED_FINGERPRINTS),
      totals: bank.totals,
    };
    window.localStorage.setItem(MISTAKE_BANK_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

function extractMistakes(
  analysis: ReviewAnalysisResult,
  gameLabel: string,
  targetSide: 'w' | 'b' | 'both'
): MistakePuzzle[] {
  const pickBySeverity = (allowInaccuracy: boolean): MistakePuzzle[] => {
    const out: MistakePuzzle[] = [];
    for (let i = 0; i < analysis.moves.length; i++) {
      const m = analysis.moves[i];
      if (targetSide !== 'both' && m.color !== targetSide) continue;
      const isBad =
        m.classification === 'blunder' ||
        m.classification === 'miss' ||
        m.classification === 'mistake' ||
        (allowInaccuracy && m.classification === 'inaccuracy');
      if (!isBad || !m.bestMoveUci || m.bestMoveUci === m.uci) continue;

      const prev = i > 0 ? analysis.moves[i - 1] : null;
      const fenBefore = prev ? prev.fen : analysis.initialFen;
      const oppLastMove: [Key, Key] | undefined =
        prev && prev.uci.length >= 4
          ? [prev.uci.slice(0, 2) as Key, prev.uci.slice(2, 4) as Key]
          : undefined;

      out.push({
        id: `${gameLabel}-${m.ply}-${m.uci}`,
        gameLabel,
        ply: m.ply,
        moveNumber: Math.ceil(m.ply / 2),
        color: m.color,
        phase: classifyGamePhase(m.ply, m.fen),
        fenBefore,
        oppLastMove,
        playedSan: m.san,
        playedUci: m.uci,
        bestSan: m.bestMoveSan ?? m.bestMoveUci,
        bestUci: m.bestMoveUci,
        classification: m.classification,
        refutationLine: m.refutationSan?.slice(0, 4).join(' ') ?? '',
      });
    }
    return out;
  };

  const primary = pickBySeverity(false);
  return primary.length > 0 ? primary : pickBySeverity(true);
}

function shuffleGames<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function MistakeTrainer({ teacherVoice }: { teacherVoice: boolean }) {
  const { user } = useAuth();
  const savedExt = useMemo(() => loadSavedExtProfile(), []);
  // Most players import Chess.com games directly into My Mistakes
  const [sourceTab, setSourceTab] = useState<ImportSourceTab>('external');

  // Import & Background Scan Preferences
  const [importLimit, setImportLimit] = useState<number>(100);
  const [timeFilter, setTimeFilter] = useState<TimeFilter>('all');
  const [scanOrder, setScanOrder] = useState<'random' | 'latest'>('latest');
  const [scanSampleSize, setScanSampleSize] = useState<number>(25);

  // Chess Park games
  const [cpUsername, setCpUsername] = useState('');
  const [cpGames, setCpGames] = useState<CompletedGameSummary[]>([]);
  const [cpLoading, setCpLoading] = useState(false);

  // External (Chess.com default / Lichess)
  const [extSource, setExtSource] = useState<ExternalSource>(savedExt.source);
  const [extUsername, setExtUsername] = useState(savedExt.username);
  const [extGames, setExtGames] = useState<ExternalGameItem[]>([]);
  const [extLoading, setExtLoading] = useState(false);

  useEffect(() => {
    const linked =
      extSource === 'chesscom' ? user?.chesscomUsername : user?.lichessUsername;
    if (linked && !extUsername.trim()) {
      setExtUsername(linked);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extSource, user?.chesscomUsername, user?.lichessUsername]);

  // PGN paste
  const [pgnText, setPgnText] = useState('');
  const [sideFilter, setSideFilter] = useState<'both' | 'w' | 'b'>('both');

  const initialBank = useMemo(() => loadSavedMistakeBank(), []);

  // Scanning & Drill State
  const [scanning, setScanning] = useState(false);
  const [liveSnapshot, setLiveSnapshot] = useState<LiveScanSnapshot | null>(null);
  const [scanStatus, setScanStatus] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [puzzles, setPuzzles] = useState<MistakePuzzle[]>(
    () => initialBank?.puzzles ?? [],
  );
  const [phaseReport, setPhaseReport] = useState<PhaseReport | null>(() =>
    initialBank ? buildPhaseReportFromTotals(initialBank.totals) : null,
  );
  const [phaseFilter, setPhaseFilter] = useState<TrainPhaseFilter>('all');
  const [puzzleIdx, setPuzzleIdx] = useState(0);
  const [solvedIds, setSolvedIds] = useState<Set<string>>(
    () => new Set(initialBank?.solvedIds ?? []),
  );
  const [scannedFingerprints, setScannedFingerprints] = useState<string[]>(
    () => initialBank?.scannedFingerprints ?? [],
  );
  const [totalsState, setTotalsState] = useState<SavedScanTotals>(
    () => initialBank?.totals ?? emptyScanTotals(),
  );
  const [bankOwnerKey, setBankOwnerKey] = useState<string | undefined>(
    () => initialBank?.ownerKey,
  );
  const [communityCount, setCommunityCount] = useState<number | null>(null);
  const [communityLoading, setCommunityLoading] = useState(false);
  const [isViewingCommunity, setIsViewingCommunity] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [revealedSolution, setRevealedSolution] = useState(false);
  const [checkingMove, setCheckingMove] = useState(false);
  const [boardSyncKey, setBoardSyncKey] = useState(0);
  const [feedback, setFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  const engineRef = useRef<ReviewEngine | null>(null);
  const retryEngineRef = useRef<ReviewEngine | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const autoNextTimerRef = useRef<number | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const retryAbortRef = useRef<AbortController | null>(null);
  const retryAttemptRef = useRef(0);
  const didInitCpUserRef = useRef(false);
  const puzzlesRef = useRef(puzzles);
  puzzlesRef.current = puzzles;
  const scannedFingerprintsRef = useRef(scannedFingerprints);
  scannedFingerprintsRef.current = scannedFingerprints;
  const totalsRef = useRef(totalsState);
  totalsRef.current = totalsState;
  const bankOwnerKeyRef = useRef(bankOwnerKey);
  bankOwnerKeyRef.current = bankOwnerKey;

  useEffect(() => {
    if (isViewingCommunity) return;
    persistMistakeBank({
      ownerKey: bankOwnerKey,
      puzzles,
      solvedIds: Array.from(solvedIds),
      scannedFingerprints,
      totals: totalsState,
    });
  }, [bankOwnerKey, puzzles, solvedIds, scannedFingerprints, totalsState, isViewingCommunity]);

  useEffect(() => {
    api
      .listCommunityPuzzles('all', 1)
      .then((res) => setCommunityCount(res.totalCount))
      .catch(() => {});
  }, []);

  useEffect(() => {
    return () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
      }
      if (autoNextTimerRef.current !== null) {
        window.clearTimeout(autoNextTimerRef.current);
      }
      scanAbortRef.current?.abort();
      retryAbortRef.current?.abort();
      engineRef.current?.terminate();
      engineRef.current = null;
      retryEngineRef.current?.terminate();
      retryEngineRef.current = null;
    };
  }, []);

  const loadChessParkGames = useCallback(
    async (uname: string, limitOverride?: number) => {
      const clean = uname.trim();
      if (!clean) return;
      setCpLoading(true);
      setScanError(null);
      try {
        const reqLimit = Math.min(200, limitOverride ?? importLimit);
        const profile = await api.getUserProfile(clean, reqLimit);
        setCpGames(profile.recentGames);
      } catch (err) {
        setScanError(
          err instanceof ApiError ? err.message : 'Could not load player games.'
        );
        setCpGames([]);
      } finally {
        setCpLoading(false);
      }
    },
    [importLimit]
  );

  useEffect(() => {
    if (user?.username && !didInitCpUserRef.current) {
      didInitCpUserRef.current = true;
      setCpUsername(user.username);
      void loadChessParkGames(user.username);
    }
  }, [user?.username, loadChessParkGames]);

  const handleLoadExternal = async (autoAnalyze = false) => {
    const clean = extUsername.trim();
    if (!clean) return;
    saveExtProfile(extSource, clean);
    setExtLoading(true);
    setScanError(null);
    try {
      const items =
        extSource === 'lichess'
          ? await fetchLichessGames(clean, importLimit)
          : await fetchChessComGames(clean, importLimit);
      setExtGames(items);
      if (items.length === 0) {
        setScanError(`No recent games found for "${clean}".`);
        return;
      }
      if (autoAnalyze && !scanning) {
        const filtered = items.filter((g) => matchesTimeFilter(g.timeClass, timeFilter));
        const pool = scanOrder === 'random' ? shuffleGames(filtered) : filtered;
        const slice = scanSampleSize <= 0 ? pool : pool.slice(0, scanSampleSize);
        if (slice.length === 0) {
          setScanError(`No ${timeFilter} games found in the last ${items.length} imported games.`);
          return;
        }
        const targetName = clean.toLowerCase();
        await scanInputs(
          slice.map((g) => ({
            label: `${g.white} vs ${g.black}`,
            input: g.pgn,
            result: g.result,
            side:
              g.white.toLowerCase() === targetName
                ? 'w'
                : g.black.toLowerCase() === targetName
                  ? 'b'
                  : sideFilter,
          })),
          undefined,
          `${extSource}:${targetName}`,
        );
      }
    } catch (err) {
      setScanError(
        err instanceof Error ? err.message : 'Failed to load external games.'
      );
    } finally {
      setExtLoading(false);
    }
  };

  const scanInputs = async (
    items: {
      label: string;
      input: string | string[];
      side: 'w' | 'b' | 'both';
      result?: string;
    }[],
    existingController?: AbortController,
    ownerKey?: string,
  ) => {
    if (items.length === 0) {
      setScanning(false);
      setScanStatus(null);
      setScanError('No valid games with moves found to scan.');
      return;
    }

    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (autoNextTimerRef.current !== null) {
      window.clearTimeout(autoNextTimerRef.current);
      autoNextTimerRef.current = null;
    }
    retryAbortRef.current?.abort();
    retryAttemptRef.current += 1;
    setCheckingMove(false);

    const controller = existingController ?? new AbortController();
    scanAbortRef.current = controller;

    setScanning(true);
    setScanError(null);
    setFeedback(null);
    setShowHint(false);
    setRevealedSolution(false);
    setBoardSyncKey((k) => k + 1);

    if (!engineRef.current || engineRef.current.isTerminated()) {
      engineRef.current = new ReviewEngine();
    }
    const engine = engineRef.current;

    // Restore personal bank if user previously viewed Community Tactics
    let basePuzzles = puzzlesRef.current;
    let baseTotals = totalsRef.current;
    let knownPrints = new Set(scannedFingerprintsRef.current);
    let currentOwnerKey = bankOwnerKeyRef.current;
    if (isViewingCommunity) {
      const saved = loadSavedMistakeBank();
      basePuzzles = saved?.puzzles ?? [];
      baseTotals = saved?.totals ?? emptyScanTotals();
      knownPrints = new Set(saved?.scannedFingerprints ?? []);
      currentOwnerKey = saved?.ownerKey;
      setIsViewingCommunity(false);
      setSolvedIds(new Set(saved?.solvedIds ?? []));
      setPuzzles(basePuzzles);
      setTotalsState(baseTotals);
      setPhaseReport(buildPhaseReportFromTotals(baseTotals));
      setScannedFingerprints(Array.from(knownPrints));
      setBankOwnerKey(currentOwnerKey);
    }

    // Automatically reset the bank when switching to a different player/source so accounts never mix
    const nextOwnerKey = ownerKey?.trim().toLowerCase() || undefined;
    if (nextOwnerKey && nextOwnerKey !== currentOwnerKey) {
      basePuzzles = [];
      baseTotals = emptyScanTotals();
      knownPrints = new Set();
      setBankOwnerKey(nextOwnerKey);
      bankOwnerKeyRef.current = nextOwnerKey;
      setSolvedIds(new Set());
      setPuzzles([]);
      setTotalsState(baseTotals);
      setPhaseReport(null);
      setPhaseFilter('all');
      setPuzzleIdx(0);
      setScannedFingerprints([]);
    }

    const itemsWithPrints = items.map((item) => ({
      item,
      fp: fingerprintGame(item.side, item.input),
    }));
    const pendingItems = itemsWithPrints.filter((x) => !knownPrints.has(x.fp));
    const alreadyCachedCount = items.length - pendingItems.length;

    if (pendingItems.length === 0) {
      setScanning(false);
      setScanError(null);
      setScanStatus(
        `All ${items.length} selected game${items.length === 1 ? '' : 's'} already analyzed — loaded ${basePuzzles.length} saved puzzle${basePuzzles.length === 1 ? '' : 's'} (click Clear Bank to rescan).`
      );
      return;
    }

    const collected: MistakePuzzle[] = [...basePuzzles];
    const seenPuzzleIds = new Set(collected.map((p) => p.id));
    const totals: SavedScanTotals = {
      ...baseTotals,
      phaseCounts: { ...baseTotals.phaseCounts },
      phaseSums: { ...baseTotals.phaseSums },
      phaseMistakes: { ...baseTotals.phaseMistakes },
      colorSplit: { ...baseTotals.colorSplit },
      gameAccuracies: [...baseTotals.gameAccuracies],
    };
    let newlyScanned = 0;
    let newlyAddedPuzzles = 0;
    let skippedGames = 0;
    let liveMovesSoFar = baseTotals.allScoresCount;
    const communityQueue: {
      fenBefore: string;
      playedUci: string;
      bestUci: string;
      phase: GamePhase;
      moveNumber: number;
      classification: string;
      refutationLine?: string;
      oppLastFrom?: string;
      oppLastTo?: string;
    }[] = [];

    const flushReport = () => {
      setTotalsState({
        ...totals,
        phaseCounts: { ...totals.phaseCounts },
        phaseSums: { ...totals.phaseSums },
        phaseMistakes: { ...totals.phaseMistakes },
        colorSplit: { ...totals.colorSplit },
        gameAccuracies: [...totals.gameAccuracies],
      });
      setPhaseReport(buildPhaseReportFromTotals(totals));
    };

    const flushCommunityBatch = () => {
      if (communityQueue.length === 0) return;
      const batch = communityQueue.splice(0, 50);
      void api
        .contributeCommunityPuzzles(batch)
        .then((res) => setCommunityCount(res.totalCount))
        .catch(() => {});
    };

    let initializedDrill = basePuzzles.length > 0;
    try {
      setPhaseFilter('all');

      for (let idx = 0; idx < pendingItems.length; idx++) {
        if (controller.signal.aborted) {
          throw new StockfishAbortedError('Scan cancelled');
        }
        const { item, fp } = pendingItems[idx];
        let parsedCheck;
        try {
          parsedCheck = parseGameInput(item.input);
        } catch {
          skippedGames += 1;
          continue;
        }
        if (parsedCheck.moves.length === 0) {
          skippedGames += 1;
          continue;
        }

        setLiveSnapshot({
          currentIndex: idx + 1,
          totalGames: pendingItems.length,
          completedGames: newlyScanned,
          currentLabel: item.label,
          currentFen: parsedCheck.initialFen || START_FEN,
          currentEvalCp: 20,
          currentEvalMate: null,
          currentPly: 0,
          currentTotalPlies: parsedCheck.moves.length,
          totalMovesChecked: liveMovesSoFar,
          overallAccuracy:
            totals.allScoresCount > 0
              ? Math.round((totals.allScoresSum / totals.allScoresCount) * 10) / 10
              : null,
          gameAccuracies: totals.gameAccuracies.slice(-40),
        });
        setScanStatus(
          collected.length > 0
            ? `Analyzing new game ${idx + 1}/${pendingItems.length}: ${item.label} (${collected.length} puzzles saved${alreadyCachedCount > 0 ? `, ${alreadyCachedCount} skipped` : ''})`
            : `Analyzing game ${idx + 1}/${pendingItems.length}: ${item.label}...`
        );
        const analysis = await engine.startAnalysis(item.input, {
          depth: 9,
          movetimeMs: 220,
          skipCacheWrite: true,
          signal: controller.signal,
          onProgress: (p) => {
            const lm = p.latestMove;
            const countedMove =
              lm && (item.side === 'both' || lm.color === item.side) ? 1 : 0;
            liveMovesSoFar += countedMove;
            if (lm) {
              setLiveSnapshot({
                currentIndex: idx + 1,
                totalGames: pendingItems.length,
                completedGames: newlyScanned,
                currentLabel: item.label,
                currentFen: lm.fen,
                currentLastMove:
                  lm.uci.length >= 4
                    ? [lm.uci.slice(0, 2) as Key, lm.uci.slice(2, 4) as Key]
                    : undefined,
                currentEvalCp: lm.evalCp,
                currentEvalMate: lm.evalMate,
                currentPly: p.completedPlies,
                currentTotalPlies: p.totalPlies,
                totalMovesChecked: liveMovesSoFar,
                overallAccuracy:
                  totals.allScoresCount > 0
                    ? Math.round((totals.allScoresSum / totals.allScoresCount) * 10) / 10
                    : null,
                gameAccuracies: totals.gameAccuracies.slice(-40),
              });
            }
            setScanStatus(
              collected.length > 0
                ? `Game ${idx + 1}/${pendingItems.length}: ${item.label} (${p.completedPlies}/${p.totalPlies}) • ${collected.length} puzzles saved`
                : `Game ${idx + 1}/${pendingItems.length}: ${item.label} (move ${p.completedPlies}/${p.totalPlies})...`
            );
          },
        });
        newlyScanned += 1;
        totals.gamesScanned += 1;
        knownPrints.add(fp);
        setScannedFingerprints(Array.from(knownPrints));

        let wCount = 0;
        let bCount = 0;
        let gameScoreSum = 0;
        let gameScoreCount = 0;
        let reachedWinning = false;
        let reachedLosing = false;
        let lastPlayerEvalCp = 0;

        for (const m of analysis.moves) {
          if (m.color === 'w') wCount += 1;
          else bCount += 1;
          if (item.side !== 'both' && m.color !== item.side) continue;
          const phase = classifyGamePhase(m.ply, m.fen);
          totals.allScoresCount += 1;
          totals.allScoresSum += m.moveAccuracy;
          gameScoreSum += m.moveAccuracy;
          gameScoreCount += 1;
          totals.phaseCounts[phase] += 1;
          totals.phaseSums[phase] += m.moveAccuracy;

          const playerCp = m.color === 'w' ? m.evalCp : -m.evalCp;
          if (playerCp >= 200) reachedWinning = true;
          if (playerCp <= -200) reachedLosing = true;
          lastPlayerEvalCp = playerCp;

          if (m.classification === 'blunder') {
            totals.blunders += 1;
            totals.phaseMistakes[phase] += 1;
          } else if (m.classification === 'miss') {
            totals.misses += 1;
            totals.phaseMistakes[phase] += 1;
          } else if (m.classification === 'mistake') {
            totals.mistakes += 1;
            totals.phaseMistakes[phase] += 1;
          } else if (m.classification === 'inaccuracy') {
            totals.inaccuracies += 1;
          }
        }
        if (gameScoreCount > 0) {
          totals.gameAccuracies.push(
            Math.round((gameScoreSum / gameScoreCount) * 10) / 10,
          );
          if (totals.gameAccuracies.length > 60) {
            totals.gameAccuracies.shift();
          }
        }

        const gameRes = item.result ?? '';
        if (item.side === 'w') {
          totals.colorSplit.whiteGames += 1;
          if (gameRes === '1-0') totals.colorSplit.whiteWins += 1;
          totals.colorSplit.whiteAccSum += gameScoreSum;
          totals.colorSplit.whiteAccCount += gameScoreCount;
          if (reachedWinning) {
            totals.conversionOps += 1;
            if (gameRes === '1-0' || (!gameRes && lastPlayerEvalCp >= 150)) {
              totals.conversionHits += 1;
            }
          }
          if (reachedLosing) {
            totals.resourceOps += 1;
            if (gameRes === '1-0' || gameRes === '1/2-1/2') {
              totals.resourceHits += 1;
            }
          }
        } else if (item.side === 'b') {
          totals.colorSplit.blackGames += 1;
          if (gameRes === '0-1') totals.colorSplit.blackWins += 1;
          totals.colorSplit.blackAccSum += gameScoreSum;
          totals.colorSplit.blackAccCount += gameScoreCount;
          if (reachedWinning) {
            totals.conversionOps += 1;
            if (gameRes === '0-1' || (!gameRes && lastPlayerEvalCp >= 150)) {
              totals.conversionHits += 1;
            }
          }
          if (reachedLosing) {
            totals.resourceOps += 1;
            if (gameRes === '0-1' || gameRes === '1/2-1/2') {
              totals.resourceHits += 1;
            }
          }
        }

        if (item.side === 'w' || item.side === 'both') {
          totals.acplWeightedSum += (analysis.whiteAcpl ?? 0) * wCount;
          totals.acplMoveCount += wCount;
        }
        if (item.side === 'b' || item.side === 'both') {
          totals.acplWeightedSum += (analysis.blackAcpl ?? 0) * bCount;
          totals.acplMoveCount += bCount;
        }
        const gameMistakes = extractMistakes(analysis, item.label, item.side);
        for (const gm of gameMistakes) {
          if (!seenPuzzleIds.has(gm.id)) {
            seenPuzzleIds.add(gm.id);
            collected.push(gm);
            newlyAddedPuzzles += 1;
            communityQueue.push({
              fenBefore: gm.fenBefore,
              playedUci: gm.playedUci,
              bestUci: gm.bestUci,
              phase: gm.phase,
              moveNumber: gm.moveNumber,
              classification: gm.classification,
              refutationLine: gm.refutationLine,
              oppLastFrom: gm.oppLastMove?.[0],
              oppLastTo: gm.oppLastMove?.[1],
            });
          }
        }
        if (communityQueue.length >= 25) {
          flushCommunityBatch();
        }
        if (gameMistakes.length > 0) {
          setPuzzles([...collected.slice(0, MAX_SAVED_PUZZLES)]);
          if (!initializedDrill) {
            initializedDrill = true;
            setPuzzleIdx(0);
          }
        }
        flushReport();
      }

      flushCommunityBatch();

      if (newlyScanned === 0 && basePuzzles.length === 0) {
        setPuzzles([]);
        setScanStatus(null);
        setScanError('No valid games with moves were found to analyze.');
        return;
      }

      flushReport();
      setPuzzles(collected.slice(0, MAX_SAVED_PUZZLES));
      if (!initializedDrill) {
        setPuzzleIdx(0);
      }
      const skipParts: string[] = [];
      if (alreadyCachedCount > 0) {
        skipParts.push(`${alreadyCachedCount} already saved`);
      }
      if (skippedGames > 0) {
        skipParts.push(`${skippedGames} empty skipped`);
      }
      const skippedSuffix = skipParts.length > 0 ? ` (${skipParts.join(', ')})` : '';
      if (collected.length === 0) {
        setScanStatus(null);
        setScanError(
          `Great news — no mistakes or blunders were found in the scanned game(s)!${skippedSuffix}`
        );
      } else {
        setScanStatus(
          `Analyzed ${newlyScanned} new game${newlyScanned === 1 ? '' : 's'} (+${newlyAddedPuzzles} new, ${collected.length} saved total)!${skippedSuffix}`
        );
      }
    } catch (err) {
      flushCommunityBatch();
      if (err instanceof StockfishAbortedError) {
        flushReport();
        setPuzzles(collected.slice(0, MAX_SAVED_PUZZLES));
        setScanStatus(
          `Stopped early — analyzed ${newlyScanned} new game${newlyScanned === 1 ? '' : 's'}, ${collected.length} puzzle${collected.length === 1 ? '' : 's'} saved.`
        );
      } else {
        flushReport();
        if (collected.length > 0) {
          setPuzzles(collected.slice(0, MAX_SAVED_PUZZLES));
        }
        setScanStatus(null);
        setScanError(
          err instanceof Error ? err.message : 'Game scan failed.'
        );
      }
    } finally {
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
      }
      setLiveSnapshot(null);
      setScanning(false);
    }
  };

  const handleClearSavedBank = () => {
    if (scanning) return;
    const fresh = emptyScanTotals();
    setIsViewingCommunity(false);
    setBankOwnerKey(undefined);
    bankOwnerKeyRef.current = undefined;
    setPuzzles([]);
    setSolvedIds(new Set());
    setScannedFingerprints([]);
    setTotalsState(fresh);
    setPhaseReport(null);
    setPhaseFilter('all');
    setPuzzleIdx(0);
    setFeedback(null);
    setScanError(null);
    setScanStatus('Cleared saved mistake bank.');
    try {
      window.localStorage.removeItem(MISTAKE_BANK_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  };

  const handleLoadCommunityPuzzles = async (targetPhase: 'all' | GamePhase = 'all') => {
    if (scanning || communityLoading) return;
    setCommunityLoading(true);
    setScanError(null);
    setScanStatus(null);
    try {
      const res = await api.listCommunityPuzzles(targetPhase, 60);
      setCommunityCount(res.totalCount);
      if (res.puzzles.length === 0) {
        setScanError(
          'No community puzzles saved yet — scan a few of your games to start the shared bank!'
        );
        return;
      }
      setIsViewingCommunity(true);
      setPhaseReport(null);
      setPhaseFilter('all');
      setPuzzleIdx(0);
      setFeedback(null);
      setShowHint(false);
      setRevealedSolution(false);
      setBoardSyncKey((k) => k + 1);
      setPuzzles(
        res.puzzles.map((p) => ({
          id: p.id,
          gameLabel: 'Community Mistake',
          ply: p.ply,
          moveNumber: p.moveNumber,
          color: p.color,
          phase: p.phase,
          fenBefore: p.fenBefore,
          oppLastMove: p.oppLastMove
            ? [p.oppLastMove[0] as Key, p.oppLastMove[1] as Key]
            : undefined,
          playedSan: p.playedSan,
          playedUci: p.playedUci,
          bestSan: p.bestSan,
          bestUci: p.bestUci,
          classification: p.classification as MoveClassification,
          refutationLine: p.refutationLine,
        })),
      );
      setScanStatus(
        `Loaded ${res.puzzles.length} shared community tactics (${res.totalCount} total stored on server).`
      );
    } catch (err) {
      setScanError(
        err instanceof ApiError ? err.message : 'Failed to load community puzzles.'
      );
    } finally {
      setCommunityLoading(false);
    }
  };

  const handleStopScan = () => {
    scanAbortRef.current?.abort();
    engineRef.current?.stop();
  };

  const handleScanChessParkGame = async (g: CompletedGameSummary) => {
    if (scanning) return;
    setScanError(null);
    try {
      const detail = await api.getGame(g.gameId);
      const targetName = cpUsername.trim().toLowerCase();
      const side: 'w' | 'b' | 'both' =
        g.white.username.toLowerCase() === targetName
          ? 'w'
          : g.black.username.toLowerCase() === targetName
            ? 'b'
            : sideFilter;
      await scanInputs(
        [
          {
            label: `${g.white.username} vs ${g.black.username}`,
            input: detail.pgn || detail.moves.map((m) => m.uci),
            result: g.result,
            side,
          },
        ],
        undefined,
        targetName ? `chesspark:${targetName}` : undefined,
      );
    } catch (err) {
      setScanError(
        err instanceof ApiError ? err.message : 'Could not load game.'
      );
    }
  };

  const handleScanAllChessPark = async (orderOverride?: 'random' | 'latest') => {
    if (scanning) return;
    const effectiveOrder = orderOverride ?? scanOrder;
    const filtered = cpGames.filter((g) => matchesTimeFilter(g.category, timeFilter));
    const pool = effectiveOrder === 'random' ? shuffleGames(filtered) : filtered;
    const slice = scanSampleSize <= 0 ? pool : pool.slice(0, scanSampleSize);
    if (slice.length === 0) {
      setScanError(`No ${timeFilter} games found in the loaded Chess Park games.`);
      return;
    }

    const controller = new AbortController();
    scanAbortRef.current = controller;
    setScanning(true);
    setScanError(null);
    setScanStatus(
      `Loading ${slice.length} ${effectiveOrder === 'random' ? 'random ' : ''}Chess Park games...`
    );

    const targetName = cpUsername.trim().toLowerCase();
    const items: {
      label: string;
      input: string | string[];
      side: 'w' | 'b' | 'both';
      result?: string;
    }[] = [];

    for (let i = 0; i < slice.length; i++) {
      if (controller.signal.aborted) {
        setScanning(false);
        setScanStatus('Scan stopped.');
        if (scanAbortRef.current === controller) {
          scanAbortRef.current = null;
        }
        return;
      }
      const g = slice[i];
      setScanStatus(`Loading game ${i + 1}/${slice.length}...`);
      try {
        const detail = await api.getGame(g.gameId);
        const side: 'w' | 'b' | 'both' =
          g.white.username.toLowerCase() === targetName
            ? 'w'
            : g.black.username.toLowerCase() === targetName
              ? 'b'
              : sideFilter;
        items.push({
          label: `${g.white.username} vs ${g.black.username}`,
          input: detail.pgn || detail.moves.map((m) => m.uci),
          result: g.result,
          side,
        });
      } catch {
        // Skip failed game load
      }
    }
    if (controller.signal.aborted) {
      setScanning(false);
      setScanStatus('Scan stopped.');
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
      }
      return;
    }
    await scanInputs(
      items,
      controller,
      targetName ? `chesspark:${targetName}` : undefined,
    );
  };

  const handleScanExternalGame = async (g: ExternalGameItem) => {
    const targetName = extUsername.trim().toLowerCase();
    const side: 'w' | 'b' | 'both' =
      g.white.toLowerCase() === targetName
        ? 'w'
        : g.black.toLowerCase() === targetName
          ? 'b'
          : sideFilter;
    await scanInputs(
      [
        {
          label: `${g.white} vs ${g.black}`,
          input: g.pgn,
          result: g.result,
          side,
        },
      ],
      undefined,
      targetName ? `${extSource}:${targetName}` : undefined,
    );
  };

  const handleScanAllExternal = async (orderOverride?: 'random' | 'latest') => {
    if (scanning) return;
    const effectiveOrder = orderOverride ?? scanOrder;
    const filtered = extGames.filter((g) => matchesTimeFilter(g.timeClass, timeFilter));
    const pool = effectiveOrder === 'random' ? shuffleGames(filtered) : filtered;
    const slice = scanSampleSize <= 0 ? pool : pool.slice(0, scanSampleSize);
    if (slice.length === 0) {
      setScanError(`No ${timeFilter} games found in the loaded games.`);
      return;
    }
    const targetName = extUsername.trim().toLowerCase();
    await scanInputs(
      slice.map((g) => ({
        label: `${g.white} vs ${g.black}`,
        input: g.pgn,
        result: g.result,
        side:
          g.white.toLowerCase() === targetName
            ? 'w'
            : g.black.toLowerCase() === targetName
              ? 'b'
              : sideFilter,
      })),
      undefined,
      targetName ? `${extSource}:${targetName}` : undefined,
    );
  };

  const handleScanPgn = async () => {
    try {
      const parsed = parseGameInput(pgnText);
      if (parsed.moves.length === 0) {
        setScanError('No moves found in PGN.');
        return;
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Invalid PGN.');
      return;
    }
    await scanInputs(
      [
        {
          label: 'Pasted PGN',
          input: pgnText,
          side: sideFilter,
        },
      ],
      undefined,
      'pgn:custom',
    );
  };

  const phasePuzzleCounts = useMemo(() => {
    const counts: Record<GamePhase, number> = {
      opening: 0,
      middlegame: 0,
      endgame: 0,
    };
    for (const p of puzzles) {
      counts[p.phase] += 1;
    }
    return counts;
  }, [puzzles]);

  const skillScores = useMemo(() => computeSkillScores(totalsState), [totalsState]);

  const visiblePuzzles = useMemo(() => {
    if (phaseFilter === 'all') return puzzles;
    if (phaseFilter === 'focus') {
      const weakPhase = phaseReport?.weakestPhase ?? 'middlegame';
      const weak = puzzles.filter((p) => p.phase === weakPhase);
      const other = puzzles.filter((p) => p.phase !== weakPhase);
      // Elo Maxing style mix: 3 weak-phase puzzles followed by 1 other-phase puzzle
      const mixed: MistakePuzzle[] = [];
      let wi = 0;
      let oi = 0;
      while (wi < weak.length || oi < other.length) {
        for (let k = 0; k < 3 && wi < weak.length; k++) mixed.push(weak[wi++]);
        if (oi < other.length) mixed.push(other[oi++]);
      }
      return mixed;
    }
    return puzzles.filter((p) => p.phase === phaseFilter);
  }, [puzzles, phaseFilter, phaseReport?.weakestPhase]);

  const currentPuzzle = visiblePuzzles[puzzleIdx] ?? null;

  const selectPuzzle = (idx: number) => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (autoNextTimerRef.current !== null) {
      window.clearTimeout(autoNextTimerRef.current);
      autoNextTimerRef.current = null;
    }
    retryAbortRef.current?.abort();
    retryAbortRef.current = null;
    retryAttemptRef.current += 1;
    setCheckingMove(false);
    setPuzzleIdx(idx);
    setShowHint(false);
    setRevealedSolution(false);
    setBoardSyncKey((k) => k + 1);
    setFeedback(null);
  };

  const scheduleAutoNextPuzzle = (currentIdx: number) => {
    if (currentIdx >= visiblePuzzles.length - 1) return;
    if (autoNextTimerRef.current !== null) {
      window.clearTimeout(autoNextTimerRef.current);
    }
    const nextIdx = currentIdx + 1;
    autoNextTimerRef.current = window.setTimeout(() => {
      autoNextTimerRef.current = null;
      selectPuzzle(nextIdx);
    }, 700);
  };

  const handlePuzzleMove = async (uci: string) => {
    if (!currentPuzzle || checkingMove) return;
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (autoNextTimerRef.current !== null) {
      window.clearTimeout(autoNextTimerRef.current);
      autoNextTimerRef.current = null;
    }

    if (uci === currentPuzzle.bestUci) {
      soundService.play('promote');
      setSolvedIds((prev) => new Set(prev).add(currentPuzzle.id));
      const hasNext = puzzleIdx < visiblePuzzles.length - 1;
      setFeedback({
        ok: true,
        text: hasNext
          ? `Correct! ${currentPuzzle.bestSan} is the best move. Advancing...`
          : `Correct! ${currentPuzzle.bestSan} is the best move.`,
      });
      if (teacherVoice) {
        coachVoice.speak(
          `Great find! ${sanToSpoken(currentPuzzle.bestSan)} fixes the mistake.`
        );
      }
      scheduleAutoNextPuzzle(puzzleIdx);
      return;
    }

    retryAbortRef.current?.abort();
    const controller = new AbortController();
    retryAbortRef.current = controller;
    const attemptId = ++retryAttemptRef.current;

    setCheckingMove(true);
    try {
      if (!retryEngineRef.current || retryEngineRef.current.isTerminated()) {
        retryEngineRef.current = new ReviewEngine();
      }
      const res = await retryEngineRef.current.evaluateRetryMove({
        fenBefore: currentPuzzle.fenBefore,
        bestMoveUci: currentPuzzle.bestUci,
        triedUci: uci,
        color: currentPuzzle.color,
        depth: 10,
        movetimeMs: 240,
        signal: controller.signal,
      });

      if (controller.signal.aborted || attemptId !== retryAttemptRef.current) {
        return;
      }

      if (res.isGoodEnough) {
        soundService.play('promote');
        setSolvedIds((prev) => new Set(prev).add(currentPuzzle.id));
        const isBestFind = res.classification === 'best';
        const hasNext = puzzleIdx < visiblePuzzles.length - 1;
        setFeedback({
          ok: true,
          text: isBestFind
            ? hasNext
              ? `Correct! ${res.triedSan} is the best move. Advancing...`
              : `Correct! ${res.triedSan} is the best move.`
            : `Nice! ${res.triedSan} is ${res.classification} (best was ${currentPuzzle.bestSan}).`,
        });
        if (teacherVoice) {
          coachVoice.speak(
            isBestFind
              ? `Great find! ${sanToSpoken(res.triedSan)} fixes the mistake.`
              : `Good move! ${sanToSpoken(res.triedSan)} works well.`
          );
        }
        if (isBestFind) {
          scheduleAutoNextPuzzle(puzzleIdx);
        }
      } else {
        soundService.play('offer');
        setFeedback({
          ok: false,
          text: `${res.triedSan} is ${res.classification}. Try another move or use Hint!`,
        });
        setBoardSyncKey((k) => k + 1);
      }
    } catch (err) {
      if (
        err instanceof StockfishAbortedError ||
        controller.signal.aborted ||
        attemptId !== retryAttemptRef.current
      ) {
        return;
      }
      setFeedback({
        ok: false,
        text: `Not ${currentPuzzle.bestSan}. Try again or tap Hint!`,
      });
      setBoardSyncKey((k) => k + 1);
    } finally {
      if (retryAbortRef.current === controller) {
        retryAbortRef.current = null;
      }
      if (attemptId === retryAttemptRef.current) {
        setCheckingMove(false);
      }
    }
  };

  const hintShapes: DrawShape[] | undefined = useMemo(() => {
    if (!currentPuzzle || (!showHint && !revealedSolution)) return undefined;
    if (currentPuzzle.bestUci.length < 4) return undefined;
    return [
      {
        orig: currentPuzzle.bestUci.slice(0, 2) as Key,
        dest: currentPuzzle.bestUci.slice(2, 4) as Key,
        brush: 'green',
      },
    ];
  }, [currentPuzzle, showHint, revealedSolution]);

  return (
    <div className="space-y-4">
      {/* Game Importer & Scanner */}
      <section className="rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-ink-primary">
              <Target className="h-4 w-4 text-accent" />
              Learn From Your Mistakes (Chessis-Style Trainer)
            </h2>
            <p className="text-xs text-ink-secondary">
              Scan your Chess Park, Lichess, or Chess.com games to find blunders
              and practice finding the winning move.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap rounded-lg border border-border-subtle bg-surface-elevated p-0.5 text-xs">
              {(
                [
                  ['external', 'Chess.com / Lichess'],
                  ['chesspark', 'Chess Park'],
                  ['pgn', 'Paste PGN'],
                  [
                    'community',
                    communityCount !== null
                      ? `Community (${communityCount})`
                      : 'Community',
                  ],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setSourceTab(id);
                    if (id !== 'community' && isViewingCommunity) {
                      const saved = loadSavedMistakeBank();
                      setIsViewingCommunity(false);
                      setPuzzles(saved?.puzzles ?? []);
                      setSolvedIds(new Set(saved?.solvedIds ?? []));
                      setTotalsState(saved?.totals ?? emptyScanTotals());
                      setPhaseReport(
                        saved ? buildPhaseReportFromTotals(saved.totals) : null,
                      );
                      setPuzzleIdx(0);
                      setBoardSyncKey((k) => k + 1);
                    }
                  }}
                  className={`rounded-md px-3 py-1.5 font-medium cursor-pointer ${
                    sourceTab === id
                      ? 'bg-surface-panel text-ink-primary shadow-xs'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {(puzzles.length > 0 || scannedFingerprints.length > 0) &&
              !isViewingCommunity && (
                <button
                  type="button"
                  disabled={scanning}
                  onClick={handleClearSavedBank}
                  title={`Saved locally: ${puzzles.length} puzzles from ${scannedFingerprints.length} games (~${Math.max(1, Math.round(puzzles.length * 0.25))} KB). Click to clear and rescan fresh.`}
                  className="inline-flex items-center gap-1 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-1.5 text-[11px] font-medium text-ink-muted hover:border-red-500/40 hover:text-red-400 cursor-pointer disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear Bank ({puzzles.length})
                </button>
              )}
          </div>
        </div>

        {/* Import & Background Random Scan Settings */}
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-xs">
          <label className="flex items-center gap-1.5 text-ink-secondary">
            <span>Import pool:</span>
            <select
              value={importLimit}
              onChange={(e) => setImportLimit(Number(e.target.value))}
              className="rounded border border-border-subtle bg-surface-panel px-2 py-1 text-xs font-medium text-ink-primary focus:border-accent focus:outline-none"
            >
              <option value={25}>25 games</option>
              <option value={50}>50 games</option>
              <option value={100}>100 games</option>
              <option value={200}>200 games</option>
              <option value={300}>Up to 300 games</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-ink-secondary">
            <span>Time:</span>
            <select
              value={timeFilter}
              onChange={(e) => setTimeFilter(e.target.value as TimeFilter)}
              className="rounded border border-border-subtle bg-surface-panel px-2 py-1 text-xs font-medium text-ink-primary focus:border-accent focus:outline-none"
            >
              <option value="all">All</option>
              <option value="rapid">Rapid</option>
              <option value="blitz">Blitz</option>
              <option value="bullet">Bullet</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-ink-secondary">
            <span>Pick mode:</span>
            <select
              value={scanOrder}
              onChange={(e) =>
                setScanOrder(e.target.value as 'random' | 'latest')
              }
              className="rounded border border-border-subtle bg-surface-panel px-2 py-1 text-xs font-medium text-ink-primary focus:border-accent focus:outline-none"
            >
              <option value="random">Random Mix</option>
              <option value="latest">Latest First</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-ink-secondary">
            <span>Analyze:</span>
            <select
              value={scanSampleSize}
              onChange={(e) => setScanSampleSize(Number(e.target.value))}
              className="rounded border border-border-subtle bg-surface-panel px-2 py-1 text-xs font-medium text-ink-primary focus:border-accent focus:outline-none"
            >
              <option value={10}>10 games</option>
              <option value={25}>25 games</option>
              <option value={50}>50 games</option>
              <option value={0}>All imported</option>
            </select>
          </label>

          <span className="ml-auto text-[11px] text-ink-muted">
            Puzzles appear after Game 1 while the rest scan in background
          </span>
        </div>

        {sourceTab === 'chesspark' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={cpUsername}
                onChange={(e) => setCpUsername(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void loadChessParkGames(cpUsername);
                }}
                placeholder="Chess Park username..."
                className="flex-1 min-w-[180px] rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-xs text-ink-primary focus:border-accent focus:outline-none"
              />
              <button
                type="button"
                disabled={cpLoading || !cpUsername.trim()}
                onClick={() => void loadChessParkGames(cpUsername)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer disabled:opacity-50"
              >
                {cpLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                Load Games
              </button>
              {cpGames.length > 0 && (
                <>
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={() => void handleScanAllChessPark()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {scanSampleSize <= 0 || scanSampleSize >= cpGames.length
                      ? `Analyze All ${cpGames.length}`
                      : `Analyze ${scanOrder === 'random' ? 'Random ' : ''}${scanSampleSize} of ${cpGames.length}`}
                  </button>
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={() => void handleScanAllChessPark('random')}
                    title="Shuffle and analyze a fresh random batch"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer disabled:opacity-50"
                  >
                    <Shuffle className="h-3.5 w-3.5 text-accent" />
                    Random Mix
                  </button>
                </>
              )}
            </div>

            {cpGames.length > 0 && (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {cpGames.slice(0, 6).map((g) => (
                  <div
                    key={g.gameId}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink-primary">
                        {g.white.username} vs {g.black.username}
                      </p>
                      <p className="text-[11px] text-ink-muted">
                        {g.result} • {g.timeControl}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={scanning}
                      onClick={() => void handleScanChessParkGame(g)}
                      className="shrink-0 rounded-md bg-accent-soft px-2.5 py-1 text-[11px] font-semibold text-accent hover:bg-accent hover:text-white cursor-pointer disabled:opacity-50"
                    >
                      Scan
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {sourceTab === 'external' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-border-subtle bg-surface-elevated p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setExtSource('chesscom');
                    saveExtProfile('chesscom', extUsername);
                  }}
                  className={`rounded-md px-2.5 py-1.5 font-medium cursor-pointer ${
                    extSource === 'chesscom'
                      ? 'bg-surface-panel text-ink-primary'
                      : 'text-ink-secondary'
                  }`}
                >
                  Chess.com
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExtSource('lichess');
                    saveExtProfile('lichess', extUsername);
                  }}
                  className={`rounded-md px-2.5 py-1.5 font-medium cursor-pointer ${
                    extSource === 'lichess'
                      ? 'bg-surface-panel text-ink-primary'
                      : 'text-ink-secondary'
                  }`}
                >
                  Lichess
                </button>
              </div>
              <input
                type="text"
                value={extUsername}
                onChange={(e) => setExtUsername(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleLoadExternal(true);
                }}
                placeholder={`Enter ${extSource === 'lichess' ? 'Lichess' : 'Chess.com'} username...`}
                className="flex-1 min-w-[180px] rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-xs text-ink-primary focus:border-accent focus:outline-none"
              />
              <button
                type="button"
                disabled={extLoading || scanning || !extUsername.trim()}
                onClick={() => void handleLoadExternal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer disabled:opacity-50"
              >
                {extLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                Import &amp; Analyze
              </button>
              <button
                type="button"
                disabled={extLoading || !extUsername.trim()}
                onClick={() => void handleLoadExternal(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer disabled:opacity-50"
              >
                <Globe className="h-3.5 w-3.5 text-accent" />
                List Only
              </button>
              {extGames.length > 0 && (
                <>
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={() => void handleScanAllExternal()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {scanSampleSize <= 0 || scanSampleSize >= extGames.length
                      ? `Analyze All ${extGames.length}`
                      : `Analyze ${scanOrder === 'random' ? 'Random ' : ''}${scanSampleSize} of ${extGames.length}`}
                  </button>
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={() => void handleScanAllExternal('random')}
                    title="Shuffle and analyze a fresh random batch"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer disabled:opacity-50"
                  >
                    <Shuffle className="h-3.5 w-3.5 text-accent" />
                    Random Mix
                  </button>
                </>
              )}
            </div>

            {extGames.length > 0 && (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {extGames.slice(0, 6).map((g) => (
                  <div
                    key={g.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink-primary">
                        {g.white} vs {g.black}
                      </p>
                      <p className="text-[11px] text-ink-muted">
                        {g.result} • {g.timeClass}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={scanning}
                      onClick={() => void handleScanExternalGame(g)}
                      className="shrink-0 rounded-md bg-accent-soft px-2.5 py-1 text-[11px] font-semibold text-accent hover:bg-accent hover:text-white cursor-pointer disabled:opacity-50"
                    >
                      Scan
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {sourceTab === 'pgn' && (
          <div className="space-y-2.5">
            <textarea
              rows={3}
              value={pgnText}
              onChange={(e) => setPgnText(e.target.value)}
              placeholder="Paste PGN or moves here..."
              className="w-full rounded-lg border border-border-subtle bg-surface-bg p-3 text-xs font-mono text-ink-primary focus:border-accent focus:outline-none"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-ink-muted">Train side:</span>
                {(['both', 'w', 'b'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSideFilter(s)}
                    className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                      sideFilter === s
                        ? 'bg-accent text-white'
                        : 'bg-surface-elevated text-ink-secondary'
                    }`}
                  >
                    {s === 'both' ? 'Both' : s === 'w' ? 'White' : 'Black'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={scanning || !pgnText.trim()}
                onClick={() => void handleScanPgn()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer disabled:opacity-50"
              >
                <FileText className="h-3.5 w-3.5" />
                Find Mistakes
              </button>
            </div>
          </div>
        )}

        {sourceTab === 'community' && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-subtle bg-surface-bg p-3 text-xs">
            <div className="space-y-0.5">
              <p className="font-semibold text-ink-primary flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5 text-accent" />
                Shared Community Tactics Bank
                {communityCount !== null ? ` (${communityCount} puzzles)` : ''}
              </p>
              <p className="text-[11px] text-ink-muted">
                Train on real anonymized mistakes discovered across players’ scans — zero engine analysis needed.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['all', 'Mix All'],
                  ['opening', 'Opening'],
                  ['middlegame', 'Middlegame'],
                  ['endgame', 'Endgame'],
                ] as const
              ).map(([ph, lbl]) => (
                <button
                  key={ph}
                  type="button"
                  disabled={communityLoading || scanning}
                  onClick={() => void handleLoadCommunityPuzzles(ph)}
                  className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer disabled:opacity-50"
                >
                  {communityLoading ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : null}
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        )}

        {(scanning || scanStatus) && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent-soft px-3 py-2 text-xs text-accent">
            <div className="flex items-center gap-2 min-w-0">
              {scanning && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />}
              <span className="truncate">{scanStatus}</span>
            </div>
            {scanning && (
              <button
                type="button"
                onClick={handleStopScan}
                className="shrink-0 rounded border border-accent/40 px-2 py-0.5 text-[11px] font-semibold hover:bg-accent hover:text-white cursor-pointer"
              >
                Stop
              </button>
            )}
          </div>
        )}

        {scanError && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            {scanError}
          </div>
        )}
      </section>

      {/* Lumichess-style Live Scan Theater while batch scanning */}
      {scanning && liveSnapshot && (
        <LiveScanTheater
          snapshot={liveSnapshot}
          scores={skillScores}
          onStop={handleStopScan}
        />
      )}

      {/* Cross-Game Phase Accuracy & Weakness Report */}
      {phaseReport && (
        <section className="rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-ink-primary">
                Performance Breakdown ({phaseReport.gamesScanned} game
                {phaseReport.gamesScanned === 1 ? '' : 's'},{' '}
                {phaseReport.totalMoves} moves
                {phaseReport.overallAcpl !== null
                  ? ` · ${phaseReport.overallAcpl.toFixed(1)} ACPL`
                  : ''}
                )
              </h3>
              {phaseReport.weakestPhase && (
                <p className="text-xs text-amber-300 mt-0.5">
                  Weakest Phase:{' '}
                  <strong className="capitalize">
                    {phaseReport.weakestPhase}
                  </strong>{' '}
                  —{' '}
                  {phaseReport.weakestPhase === 'opening'
                    ? 'review opening principles, center control, and early traps.'
                    : phaseReport.weakestPhase === 'middlegame'
                      ? 'drill tactical calculations and piece coordination.'
                      : 'practice king activity, passed pawns, and rook endgames.'}
                </p>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5 text-[11px] tabular-nums">
              <span className="rounded bg-red-500/15 px-2 py-0.5 font-semibold text-red-400">
                {phaseReport.blunders} Blunders
              </span>
              <span className="rounded bg-rose-500/15 px-2 py-0.5 font-semibold text-rose-400">
                {phaseReport.misses} Misses
              </span>
              <span className="rounded bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-400">
                {phaseReport.mistakes} Mistakes
              </span>
              <span className="rounded bg-yellow-500/15 px-2 py-0.5 font-semibold text-yellow-400">
                {phaseReport.inaccuracies} Inaccuracies
              </span>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            {(
              [
                ['Overall', phaseReport.overallAccuracy, null],
                ['Opening', phaseReport.openingAccuracy, 'opening'],
                ['Middlegame', phaseReport.middlegameAccuracy, 'middlegame'],
                ['Endgame', phaseReport.endgameAccuracy, 'endgame'],
              ] as [string, number | null, GamePhase | null][]
            ).map(([label, val, ph]) => {
              const barColor =
                val === null
                  ? 'bg-border-strong'
                  : val >= 85
                    ? 'bg-emerald-500'
                    : val >= 70
                      ? 'bg-amber-400'
                      : 'bg-red-500';
              const isWeakest = ph !== null && ph === phaseReport.weakestPhase;
              return (
                <div
                  key={label}
                  className={`rounded-lg border p-3 space-y-1.5 ${
                    isWeakest
                      ? 'border-amber-500/40 bg-amber-500/5'
                      : 'border-border-subtle bg-surface-bg'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-ink-secondary">
                      {label}
                    </span>
                    <span className="font-bold text-ink-primary tabular-nums">
                      {val === null ? '—' : `${val.toFixed(1)}%`}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
                    <div
                      className={`h-full rounded-full ${barColor}`}
                      style={{ width: `${val ?? 0}%` }}
                    />
                  </div>
                  {ph !== null && (
                    <p className="text-[11px] text-ink-muted tabular-nums">
                      {phaseReport.phaseMistakes[ph]} bad move
                      {phaseReport.phaseMistakes[ph] === 1 ? '' : 's'}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          <SkillProfileExtras
            scores={skillScores}
            colorSplit={totalsState.colorSplit}
            gamesScanned={phaseReport.gamesScanned}
            onFocusWeakest={
              puzzles.length > 0
                ? () => {
                    setPhaseFilter('focus');
                    selectPuzzle(0);
                  }
                : undefined
            }
          />

          {puzzles.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-ink-muted mr-1">Train phase:</span>
              {(
                [
                  ['all', `All (${puzzles.length})`],
                  ['focus', 'Smart Focus (75% Weak)'],
                  ['opening', `Opening (${phasePuzzleCounts.opening})`],
                  [
                    'middlegame',
                    `Middlegame (${phasePuzzleCounts.middlegame})`,
                  ],
                  ['endgame', `Endgame (${phasePuzzleCounts.endgame})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setPhaseFilter(id);
                    selectPuzzle(0);
                  }}
                  className={`rounded-md px-2.5 py-1 font-medium cursor-pointer ${
                    phaseFilter === id
                      ? 'bg-accent text-white'
                      : 'bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Active Drill Board */}
      {currentPuzzle && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,560px)_1fr] lg:items-start">
          <div className="mx-auto w-full min-w-0 max-w-[560px] space-y-2.5">
            <div className="flex items-center justify-between rounded-xl border border-border-subtle bg-surface-panel px-4 py-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                <span className="truncate font-semibold text-ink-primary">
                  {currentPuzzle.gameLabel}
                </span>
              </div>
              <span className="shrink-0 font-mono text-ink-muted tabular-nums">
                {puzzleIdx + 1} / {visiblePuzzles.length}
              </span>
            </div>

            <ChessBoard
              fen={currentPuzzle.fenBefore}
              orientation={currentPuzzle.color === 'w' ? 'white' : 'black'}
              turnColor={currentPuzzle.color === 'w' ? 'white' : 'black'}
              movableColor={
                checkingMove || revealedSolution
                  ? undefined
                  : currentPuzzle.color === 'w'
                    ? 'white'
                    : 'black'
              }
              lastMove={currentPuzzle.oppLastMove}
              autoShapes={hintShapes}
              boardSyncKey={boardSyncKey}
              onMove={(uci) => void handlePuzzleMove(uci)}
            />
          </div>

          <div className="min-w-0 space-y-4 rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5">
            <div className="flex items-center justify-between border-b border-border-subtle pb-3">
              <div>
                <p className="text-xs font-medium text-ink-muted">
                  Move {currentPuzzle.moveNumber} (
                  {currentPuzzle.color === 'w' ? 'White' : 'Black'})
                </p>
                <p className="text-sm font-bold text-ink-primary">
                  You played{' '}
                  <span className="text-red-400">{currentPuzzle.playedSan}</span>{' '}
                  <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-[11px] capitalize text-red-400">
                    {currentPuzzle.classification}
                  </span>
                </p>
                {currentPuzzle.refutationLine && (
                  <p className="mt-1 text-xs text-ink-muted">
                    Why bad: opponent responds{' '}
                    <span className="font-mono text-ink-secondary">
                      {currentPuzzle.refutationLine}
                    </span>
                  </p>
                )}
              </div>
              <span className="rounded-lg bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent tabular-nums">
                Solved {solvedIds.size}/{puzzles.length}
              </span>
            </div>

            {feedback && (
              <div
                className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs ${
                  feedback.ok
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-red-500/30 bg-red-500/10 text-red-400'
                }`}
              >
                {feedback.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <span>{feedback.text}</span>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setShowHint((v) => !v)}
                className="inline-flex flex-1 min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
              >
                <HelpCircle className="h-3.5 w-3.5 text-accent" />
                {showHint ? 'Hide Hint' : 'Hint'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setRevealedSolution(true);
                  setBoardSyncKey((k) => k + 1);
                  setFeedback({
                    ok: true,
                    text: `Best move was ${currentPuzzle.bestSan}.`,
                  });
                }}
                className="inline-flex flex-1 min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
              >
                Show Solution
              </button>
              <button
                type="button"
                onClick={() => selectPuzzle(puzzleIdx)}
                className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                title="Retry this position"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={puzzleIdx === 0}
                onClick={() => selectPuzzle(puzzleIdx - 1)}
                className="inline-flex flex-1 min-h-[38px] items-center justify-center gap-1 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="h-4 w-4" />
                Previous
              </button>
              <button
                type="button"
                disabled={puzzleIdx >= visiblePuzzles.length - 1}
                onClick={() => selectPuzzle(puzzleIdx + 1)}
                className="inline-flex flex-1 min-h-[38px] items-center justify-center gap-1 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-40 cursor-pointer"
              >
                Next Mistake
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <p className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                Mistakes Found ({visiblePuzzles.length})
              </p>
              <div className="max-h-52 overflow-y-auto space-y-1 pr-1">
                {visiblePuzzles.map((p, i) => {
                  const isCurrent = i === puzzleIdx;
                  const isSolved = solvedIds.has(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => selectPuzzle(i)}
                      className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs cursor-pointer ${
                        isCurrent
                          ? 'border-accent bg-accent-soft text-ink-primary'
                          : 'border-border-subtle bg-surface-bg text-ink-secondary hover:bg-surface-hover'
                      }`}
                    >
                      <span className="truncate">
                        #{i + 1} · Move {p.moveNumber} ({p.playedSan})
                      </span>
                      <span className="ml-2 shrink-0 text-[11px]">
                        {isSolved ? (
                          <span className="text-emerald-400 font-semibold">
                            Solved
                          </span>
                        ) : (
                          <span className="capitalize text-red-400">
                            {p.classification}
                          </span>
                        )}
                      </span>
                    </button>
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
