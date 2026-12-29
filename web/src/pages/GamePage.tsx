import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import {
  AlertTriangle,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Eye,
  Flag,
  Handshake,
  Loader2,
  MessageSquare,
  Microscope,
  MonitorSmartphone,
  Radio,
  RotateCcw,
  RotateCw,
  SearchCheck,
  Send,
  Trophy,
  Undo2,
  WifiOff,
  X,
} from 'lucide-react';
import {
  ReviewEngine,
  StockfishAbortedError,
  formatEvalScore,
  type PositionEval,
} from '../chess/reviewEngine';
import { CapturedMaterial } from '../components/CapturedMaterial';
import { ChessBoard } from '../components/ChessBoard';
import { PgnExportMenu } from '../components/PgnExportMenu';
import { PostGameSummaryCard } from '../components/PostGameSummaryCard';
import { buildPgn } from '../services/pgnExport';
import { notificationService } from '../services/notifications';
import { soundService } from '../services/sound';
import { wsClient } from '../services/ws';
import { useAuth } from '../store/auth';
import type {
  GameResult,
  LiveGameState,
  PlayerSummary,
  ServerWsMessage,
  TerminationReason,
} from '../types/contracts';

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

function formatTermination(reason?: TerminationReason): string {
  if (!reason) return 'Game Over';
  return reason
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function formatResultTitle(
  result: GameResult | undefined,
  yourColor: 'white' | 'black' | 'spectator'
): string {
  if (!result || result === '*') return 'Game Aborted';
  if (result === '1/2-1/2') return 'Draw';
  if (yourColor === 'spectator') {
    return result === '1-0' ? 'White Won' : 'Black Won';
  }
  const youWon =
    (result === '1-0' && yourColor === 'white') ||
    (result === '0-1' && yourColor === 'black');
  return youWon ? 'You Won!' : 'You Lost';
}

export function GamePage() {
  const { id: gameId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, openSwitchDevice } = useAuth();

  const [game, setGame] = useState<LiveGameState | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [displayWhiteMs, setDisplayWhiteMs] = useState(0);
  const [displayBlackMs, setDisplayBlackMs] = useState(0);
  const [confirmResign, setConfirmResign] = useState(false);
  const [graceSeconds, setGraceSeconds] = useState<number | null>(null);
  const [wsError, setWsError] = useState<string | null>(null);
  const [showResultModal, setShowResultModal] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [unreadChat, setUnreadChat] = useState(0);
  const [inspectPly, setInspectPly] = useState<number | null>(null);
  const [inspectEngineOn, setInspectEngineOn] = useState(false);
  const [inspectEval, setInspectEval] = useState<PositionEval | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [boardSyncKey, setBoardSyncKey] = useState(0);

  const inspectEngineRef = useRef<ReviewEngine | null>(null);
  const gameStartPlayedRef = useRef(false);
  const lowTimePlayedRef = useRef(false);
  const yourColorRef = useRef<LiveGameState['yourColor']>('spectator');
  const lastLocalMoveSeqRef = useRef<number | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  const lastSyncRef = useRef<{
    whiteMs: number;
    blackMs: number;
    syncedAt: number;
  }>({ whiteMs: 0, blackMs: 0, syncedAt: Date.now() });

  const movesEndRef = useRef<HTMLDivElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const chatOpenRef = useRef(chatOpen);
  chatOpenRef.current = chatOpen;

  const userId = user?.id;

  useEffect(() => {
    if (!gameId || !userId) return;
    setGame(null);
    setFlipped(false);
    setWsError(null);
    setConfirmResign(false);
    setGraceSeconds(null);
    setShowResultModal(false);
    setUnreadChat(0);
    setChatInput('');
    setInspectPly(null);
    setInspectEngineOn(false);
    setInspectEval(null);
    setBoardSyncKey(0);
    yourColorRef.current = 'spectator';
    lastLocalMoveSeqRef.current = null;
    gameStartPlayedRef.current = false;
    lowTimePlayedRef.current = false;

    wsClient.connect();

    const join = () => {
      wsClient.send({ type: 'game:join', gameId });
    };

    const unsubStatus = wsClient.onStatusChange((status) => {
      if (status === 'connected') {
        join();
      }
    });

    const unsubMsg = wsClient.subscribe((msg: ServerWsMessage) => {
      if (msg.type === 'game:state' && msg.state.gameId === gameId) {
        const st = msg.state;
        yourColorRef.current = st.yourColor;
        setGame(st);
        if (
          !gameStartPlayedRef.current &&
          st.status === 'active' &&
          st.moves.length === 0 &&
          (st.yourColor === 'white' || st.yourColor === 'black')
        ) {
          gameStartPlayedRef.current = true;
          soundService.play('gameStart');
          notificationService.notify({
            title: 'Match Started — Chess Park',
            body: `${st.white.username} vs ${st.black.username} (${st.timeControl})`,
            tabAlert: '♟ Match Started!',
            tag: `game-start-${gameId}`,
          });
        }
        setDisplayWhiteMs(st.whiteMs);
        setDisplayBlackMs(st.blackMs);
        lastSyncRef.current = {
          whiteMs: st.whiteMs,
          blackMs: st.blackMs,
          syncedAt: Date.now(),
        };
        setBoardSyncKey((k) => k + 1);
        setWsError(null);
        if (st.status !== 'active') {
          setShowResultModal(true);
        }
        return;
      }

      if (msg.type === 'game:move_accepted' && msg.gameId === gameId) {
        if (msg.inCheck) {
          soundService.play('check');
        } else if (msg.move.uci.length > 4) {
          soundService.play('promote');
        } else if (msg.move.san.startsWith('O-O')) {
          soundService.play('castle');
        } else if (msg.move.san.includes('x')) {
          soundService.play('capture');
        } else {
          soundService.play('move');
        }
        const myTurnCode =
          yourColorRef.current === 'white'
            ? 'w'
            : yourColorRef.current === 'black'
              ? 'b'
              : null;
        if (myTurnCode && msg.turn === myTurnCode && document.hidden) {
          notificationService.notify({
            title: 'Your Turn — Chess Park',
            body: `Opponent played ${msg.move.san}`,
            tabAlert: `♟ Your turn (${msg.move.san})`,
            tag: `game-turn-${gameId}`,
          });
        }
        // If our own move was played from another synced device (PC <-> Phone),
        // cancel any stale queued premove/drag state on this device.
        if (myTurnCode && msg.turn !== myTurnCode) {
          const playedSeq = msg.seq - 1;
          if (lastLocalMoveSeqRef.current !== playedSeq) {
            setBoardSyncKey((k) => k + 1);
          } else {
            lastLocalMoveSeqRef.current = null;
          }
        }
        setGame((prev) => {
          if (!prev) return prev;
          const exists = prev.moves.some((m) => m.ply === msg.move.ply);
          const nextMoves = exists ? prev.moves : [...prev.moves, msg.move];
          return {
            ...prev,
            seq: msg.seq,
            fen: msg.fen,
            turn: msg.turn,
            inCheck: msg.inCheck,
            whiteMs: msg.whiteMs,
            blackMs: msg.blackMs,
            moves: nextMoves,
            drawOfferBy: null,
            takebackOfferBy: null,
          };
        });
        setDisplayWhiteMs(msg.whiteMs);
        setDisplayBlackMs(msg.blackMs);
        lastSyncRef.current = {
          whiteMs: msg.whiteMs,
          blackMs: msg.blackMs,
          syncedAt: Date.now(),
        };
        setConfirmResign(false);
        setWsError(null);
        return;
      }

      if (msg.type === 'game:move_rejected' && msg.gameId === gameId) {
        setWsError(msg.reason);
        setBoardSyncKey((k) => k + 1);
        setGame((prev) => (prev ? { ...prev } : prev));
        return;
      }

      if (msg.type === 'game:ended' && msg.gameId === gameId) {
        soundService.play('gameEnd');
        setGame((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            status: msg.termination === 'aborted' ? 'aborted' : 'completed',
            result: msg.result,
            termination: msg.termination,
            drawOfferBy: null,
            takebackOfferBy: null,
            white:
              msg.whiteRatingAfter !== undefined
                ? { ...prev.white, rating: msg.whiteRatingAfter }
                : prev.white,
            black:
              msg.blackRatingAfter !== undefined
                ? { ...prev.black, rating: msg.blackRatingAfter }
                : prev.black,
          };
        });
        setConfirmResign(false);
        setShowResultModal(true);
        return;
      }

      if (msg.type === 'game:draw_offered' && msg.gameId === gameId) {
        if (msg.by !== yourColorRef.current) {
          soundService.play('offer');
        }
        setGame((prev) => (prev ? { ...prev, drawOfferBy: msg.by } : prev));
        return;
      }

      if (msg.type === 'game:draw_declined' && msg.gameId === gameId) {
        setGame((prev) => (prev ? { ...prev, drawOfferBy: null } : prev));
        return;
      }

      if (msg.type === 'game:takeback_offered' && msg.gameId === gameId) {
        if (msg.by !== yourColorRef.current) {
          soundService.play('offer');
        }
        setGame((prev) => (prev ? { ...prev, takebackOfferBy: msg.by } : prev));
        return;
      }

      if (msg.type === 'game:takeback_declined' && msg.gameId === gameId) {
        setGame((prev) => (prev ? { ...prev, takebackOfferBy: null } : prev));
        return;
      }

      if (msg.type === 'game:takeback_accepted' && msg.gameId === gameId) {
        soundService.play('move');
        setGame((prev) =>
          prev
            ? {
                ...prev,
                seq: msg.seq,
                fen: msg.fen,
                turn: msg.turn,
                inCheck: msg.inCheck,
                whiteMs: msg.whiteMs,
                blackMs: msg.blackMs,
                moves: msg.moves,
                takebackOfferBy: null,
                drawOfferBy: null,
              }
            : prev
        );
        setDisplayWhiteMs(msg.whiteMs);
        setDisplayBlackMs(msg.blackMs);
        lastSyncRef.current = {
          whiteMs: msg.whiteMs,
          blackMs: msg.blackMs,
          syncedAt: Date.now(),
        };
        setConfirmResign(false);
        setWsError(null);
        setInspectPly(null);
        setInspectEval(null);
        setBoardSyncKey((k) => k + 1);
        return;
      }

      if (msg.type === 'game:rematch_offered' && msg.gameId === gameId) {
        setGame((prev) =>
          prev ? { ...prev, rematchOfferBy: msg.by } : prev
        );
        return;
      }

      if (msg.type === 'game:rematch_created' && msg.gameId === gameId) {
        if (
          yourColorRef.current === 'white' ||
          yourColorRef.current === 'black'
        ) {
          navigate(`/game/${msg.newGameId}`);
        }
        return;
      }

      if (msg.type === 'game:opponent_status' && msg.gameId === gameId) {
        setGraceSeconds(
          msg.connected ? null : (msg.graceSecondsRemaining ?? 45)
        );
        setGame((prev) => {
          if (!prev) return prev;
          if (prev.yourColor === 'white') {
            return { ...prev, blackConnected: msg.connected };
          }
          if (prev.yourColor === 'black') {
            return { ...prev, whiteConnected: msg.connected };
          }
          return prev;
        });
        return;
      }

      if (msg.type === 'game:chat_message' && msg.gameId === gameId) {
        setGame((prev) => {
          if (!prev) return prev;
          const existing = prev.chat ?? [];
          if (existing.some((c) => c.id === msg.message.id)) return prev;
          return { ...prev, chat: [...existing, msg.message] };
        });
        if (!chatOpenRef.current) {
          setUnreadChat((c) => c + 1);
        }
        return;
      }

      if (msg.type === 'error' && (!msg.gameId || msg.gameId === gameId)) {
        setWsError(msg.message);
        setBoardSyncKey((k) => k + 1);
      }
    });

    return () => {
      wsClient.send({ type: 'game:leave', gameId });
      unsubMsg();
      unsubStatus();
    };
  }, [gameId, userId, navigate]);

  // Smooth client-side clock countdown synced to server timestamps
  const gameStatus = game?.status;
  const gameTimeControl = game?.timeControl;
  const gameMovesLen = game?.moves.length ?? 0;
  const gameTurn = game?.turn;
  useEffect(() => {
    if (
      gameStatus !== 'active' ||
      gameTimeControl === 'unlimited' ||
      gameMovesLen < 2
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      const elapsed = Date.now() - lastSyncRef.current.syncedAt;
      if (gameTurn === 'w') {
        setDisplayWhiteMs(Math.max(0, lastSyncRef.current.whiteMs - elapsed));
        setDisplayBlackMs(lastSyncRef.current.blackMs);
      } else {
        setDisplayWhiteMs(lastSyncRef.current.whiteMs);
        setDisplayBlackMs(Math.max(0, lastSyncRef.current.blackMs - elapsed));
      }
    }, 100);

    return () => window.clearInterval(timer);
  }, [gameStatus, gameTimeControl, gameMovesLen, gameTurn]);

  useEffect(() => {
    if (
      !game ||
      game.status !== 'active' ||
      game.timeControl === 'unlimited' ||
      (game.yourColor !== 'white' && game.yourColor !== 'black')
    ) {
      return;
    }
    const myMs = game.yourColor === 'white' ? displayWhiteMs : displayBlackMs;
    if (myMs > 0 && myMs < 15_000) {
      if (!lowTimePlayedRef.current) {
        lowTimePlayedRef.current = true;
        soundService.play('lowTime');
      }
    } else if (myMs >= 15_000) {
      lowTimePlayedRef.current = false;
    }
  }, [displayWhiteMs, displayBlackMs, game]);

  // Auto-scroll inside move list container only when following live (never yank inspecting spectators)
  useEffect(() => {
    if (inspectPly !== null) return;
    const el = movesEndRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [game?.moves.length, inspectPly]);

  // Auto-scroll chat container when open and new messages arrive
  useEffect(() => {
    if (!chatOpen) return;
    const el = chatScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [game?.chat?.length, chatOpen]);

  const inspectTargetFen = useMemo(() => {
    if (!game) return null;
    const total = game.moves.length;
    const ply =
      inspectPly === null ? total : Math.max(0, Math.min(inspectPly, total));
    const viewingLive = inspectPly === null || inspectPly >= total;
    return viewingLive
      ? game.fen
      : ply === 0
        ? (game.initialFen || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')
        : game.moves[ply - 1]?.fen ?? game.fen;
  }, [game, inspectPly]);

  const canEngineInspect =
    !game ||
    (game.yourColor !== 'white' && game.yourColor !== 'black') ||
    game.status !== 'active';

  // Spectator / post-game local Stockfish live inspection
  useEffect(() => {
    setInspectEval(null);
    if (!inspectTargetFen || !canEngineInspect || !inspectEngineOn) {
      setInspectLoading(false);
      return;
    }

    const controller = new AbortController();
    if (!inspectEngineRef.current || inspectEngineRef.current.isTerminated()) {
      inspectEngineRef.current = new ReviewEngine();
    }
    setInspectLoading(true);
    void inspectEngineRef.current
      .evaluatePosition(inspectTargetFen, 12, 450, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setInspectEval(res);
          setInspectLoading(false);
        }
      })
      .catch((err) => {
        if (!(err instanceof StockfishAbortedError) && !controller.signal.aborted) {
          setInspectLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [inspectTargetFen, canEngineInspect, inspectEngineOn]);

  useEffect(() => {
    return () => {
      inspectEngineRef.current?.terminate();
      inspectEngineRef.current = null;
    };
  }, []);

  const movePairs = useMemo(() => {
    if (!game) return [];
    const pairs: { moveNumber: number; white?: string; black?: string }[] = [];
    for (let i = 0; i < game.moves.length; i += 2) {
      pairs.push({
        moveNumber: Math.floor(i / 2) + 1,
        white: game.moves[i]?.san,
        black: game.moves[i + 1]?.san,
      });
    }
    return pairs;
  }, [game]);

  const inspectAutoShapes: DrawShape[] = useMemo(() => {
    if (!canEngineInspect || !inspectEngineOn || !inspectEval?.bestMoveUci) {
      return [];
    }
    const uci = inspectEval.bestMoveUci;
    if (uci.length < 4) return [];
    return [
      {
        orig: uci.slice(0, 2) as Key,
        dest: uci.slice(2, 4) as Key,
        brush: 'green',
      },
    ];
  }, [canEngineInspect, inspectEngineOn, inspectEval]);

  const postGamePgn = useMemo(() => {
    if (!game || game.status === 'active' || game.moves.length < 4) return '';
    return buildPgn({
      white: game.white.username,
      black: game.black.username,
      result: game.result ?? '*',
      initialFen: game.initialFen ?? undefined,
      movesSan: game.moves.map((m) => m.san),
    });
  }, [game]);

  if (!game) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-border-subtle bg-surface-panel p-8 text-center">
        {wsError ? (
          <div className="space-y-4">
            <p className="text-sm text-red-400">{wsError}</p>
            <Link
              to="/"
              className="inline-flex rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover"
            >
              Back to Lobby
            </Link>
          </div>
        ) : (
          <>
            <Loader2 className="mx-auto h-6 w-6 animate-spin text-accent" />
            <p className="mt-3 text-sm text-ink-secondary">
              Connecting to game...
            </p>
          </>
        )}
      </div>
    );
  }

  const baseOrientation: 'white' | 'black' =
    game.yourColor === 'black' ? 'black' : 'white';
  const orientation: 'white' | 'black' = flipped
    ? baseOrientation === 'white'
      ? 'black'
      : 'white'
    : baseOrientation;

  const isPlayer = game.yourColor === 'white' || game.yourColor === 'black';
  const isActive = game.status === 'active';
  const isUnlimited = game.timeControl === 'unlimited';
  const turnColor: 'white' | 'black' = game.turn === 'w' ? 'white' : 'black';
  const movableColor: 'white' | 'black' | undefined =
    isActive && (game.yourColor === 'white' || game.yourColor === 'black')
      ? game.yourColor
      : undefined;

  const topColor: 'white' | 'black' =
    orientation === 'white' ? 'black' : 'white';
  const bottomColor: 'white' | 'black' = orientation;

  const topPlayer = topColor === 'white' ? game.white : game.black;
  const bottomPlayer = bottomColor === 'white' ? game.white : game.black;
  const topMs = topColor === 'white' ? displayWhiteMs : displayBlackMs;
  const bottomMs = bottomColor === 'white' ? displayWhiteMs : displayBlackMs;
  const topConnected =
    topColor === 'white' ? game.whiteConnected : game.blackConnected;
  const bottomConnected =
    bottomColor === 'white' ? game.whiteConnected : game.blackConnected;

  const opponentColor = game.yourColor === 'white' ? 'black' : 'white';
  const opponentConnected =
    game.yourColor === 'white' ? game.blackConnected : game.whiteConnected;

  const totalPlies = game.moves.length;
  const activePly =
    inspectPly === null ? totalPlies : Math.max(0, Math.min(inspectPly, totalPlies));
  const isViewingLive = inspectPly === null || inspectPly >= totalPlies;
  const INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const boardFen = isViewingLive
    ? game.fen
    : activePly === 0
      ? (game.initialFen ?? INITIAL_FEN)
      : game.moves[activePly - 1]?.fen ?? game.fen;
  const startsBlack = (game.initialFen?.split(' ')[1] ?? 'w') === 'b';
  const boardTurnColor: 'white' | 'black' = isViewingLive
    ? turnColor
    : (activePly % 2 === 0) !== startsBlack
      ? 'white'
      : 'black';
  const boardLastMoveUci =
    activePly > 0 ? game.moves[activePly - 1]?.uci : undefined;
  const boardLastMove: [Key, Key] | undefined =
    boardLastMoveUci && boardLastMoveUci.length >= 4
      ? [boardLastMoveUci.slice(0, 2) as Key, boardLastMoveUci.slice(2, 4) as Key]
      : undefined;
  const boardInCheck = isViewingLive
    ? game.inCheck
    : activePly > 0
      ? Boolean(
          game.moves[activePly - 1]?.san.includes('+') ||
            game.moves[activePly - 1]?.san.includes('#')
        )
      : false;
  const effectiveMovableColor = isViewingLive ? movableColor : undefined;

  const handleMove = (uci: string) => {
    if (!gameId || game.status !== 'active') return;
    lastLocalMoveSeqRef.current = game.seq;
    setWsError(null);
    wsClient.send({
      type: 'game:move',
      gameId,
      uci,
      seq: game.seq,
    });
  };

  const handleResign = () => {
    if (!gameId) return;
    if (!confirmResign) {
      setConfirmResign(true);
      return;
    }
    setConfirmResign(false);
    wsClient.send({ type: 'game:resign', gameId });
  };

  const renderPlayerBar = (
    player: PlayerSummary,
    ms: number,
    color: 'white' | 'black',
    connected: boolean
  ) => {
    const activeTurn = isActive && turnColor === color;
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
            <div className="flex items-center gap-1.5">
              <Link
                to={`/profile/${encodeURIComponent(player.username)}`}
                className="truncate text-sm font-semibold text-ink-primary hover:text-accent"
              >
                {player.username}
              </Link>
              {player.rating !== null && (
                <span className="text-xs text-ink-muted tabular-nums">
                  ({player.rating})
                </span>
              )}
              {!connected && isActive && (
                <WifiOff
                  className="h-3.5 w-3.5 shrink-0 text-amber-400"
                  aria-label="Disconnected"
                />
              )}
            </div>
            <CapturedMaterial fen={boardFen} color={color} />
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
      {/* Status banners */}
      {game.yourColor === 'spectator' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-panel px-4 py-2 text-xs text-ink-secondary">
          <div className="flex items-center gap-2">
            <Eye className="h-4 w-4 text-accent" />
            <span>
              You are spectating this game ({game.timeControl},{' '}
              {game.rated ? 'Rated' : 'Casual'}).
            </span>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setInspectEngineOn((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                inspectEngineOn
                  ? 'border-accent bg-accent text-white'
                  : 'border-border-subtle bg-surface-elevated text-ink-primary hover:border-accent/50'
              }`}
            >
              <Microscope className="h-3.5 w-3.5" />
              {inspectEngineOn ? 'Inspecting' : 'Inspect'}
            </button>
            <span className="tabular-nums text-ink-muted">
              {game.spectatorCount} watching
            </span>
          </div>
        </div>
      )}

      {isPlayer && isActive && !opponentConnected && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            Opponent disconnected — waiting for reconnection
            {graceSeconds !== null ? ` (${graceSeconds}s grace)` : ''}.
          </span>
        </div>
      )}

      {wsError && (
        <div
          role="alert"
          className="flex items-center justify-between rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-400"
        >
          <span>{wsError}</span>
          <button
            type="button"
            onClick={() => setWsError(null)}
            className="p-1 hover:text-red-300 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-[minmax(0,560px)_1fr] lg:items-start">
        {/* Board Column */}
        <div className="mx-auto w-full min-w-0 max-w-[560px] space-y-2 sm:space-y-2.5">
          {renderPlayerBar(topPlayer, topMs, topColor, topConnected)}

          <ChessBoard
            fen={boardFen}
            orientation={orientation}
            turnColor={boardTurnColor}
            movableColor={effectiveMovableColor}
            lastMove={boardLastMove}
            inCheck={boardInCheck}
            autoShapes={inspectAutoShapes}
            plyCount={totalPlies}
            boardSyncKey={boardSyncKey}
            onMove={handleMove}
          />

          {renderPlayerBar(bottomPlayer, bottomMs, bottomColor, bottomConnected)}
        </div>

        {/* Side Panel: Controls & Move List */}
        <div className="min-w-0 flex flex-col gap-4 rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5">
          <div className="order-1 flex items-center justify-between border-b border-border-subtle pb-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-ink-muted">
                {game.timeControl} • {game.rated ? 'Rated' : 'Casual'}
              </p>
              <p className="truncate text-sm font-semibold text-ink-primary">
                {isActive
                  ? `${turnColor === 'white' ? 'White' : 'Black'} to move`
                  : formatResultTitle(game.result, game.yourColor)}
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {isPlayer && gameId && (
                <button
                  type="button"
                  onClick={() =>
                    openSwitchDevice({
                      redirectPath: `/game/${gameId}`,
                      tab: 'send',
                    })
                  }
                  title="Switch to Phone or PC"
                  aria-label="Switch Device"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 text-xs font-medium text-ink-secondary hover:border-accent/50 hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
                >
                  <MonitorSmartphone className="h-4 w-4 text-accent" />
                  <span className="hidden sm:inline">Switch Device</span>
                </button>
              )}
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

          {/* Takeback request prompt */}
          {isPlayer && isActive && game.takebackOfferBy === opponentColor && (
            <div className="order-1 rounded-lg border border-accent/40 bg-accent-soft p-3 text-xs">
              <p className="font-medium text-ink-primary">
                Opponent requested a takeback.
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() =>
                    gameId &&
                    wsClient.send({ type: 'game:takeback_accept', gameId })
                  }
                  className="flex-1 rounded-md bg-accent py-1.5 font-semibold text-white hover:bg-accent-hover cursor-pointer"
                >
                  Accept
                </button>
                <button
                  type="button"
                  onClick={() =>
                    gameId &&
                    wsClient.send({ type: 'game:takeback_decline', gameId })
                  }
                  className="flex-1 rounded-md border border-border-subtle bg-surface-panel py-1.5 font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                >
                  Decline
                </button>
              </div>
            </div>
          )}

          {/* Draw offer prompt */}
          {isPlayer && isActive && game.drawOfferBy === opponentColor && (
            <div className="order-1 rounded-lg border border-accent/40 bg-accent-soft p-3 text-xs">
              <p className="font-medium text-ink-primary">
                Opponent offered a draw.
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() =>
                    gameId && wsClient.send({ type: 'game:draw_accept', gameId })
                  }
                  className="flex-1 rounded-md bg-accent py-1.5 font-semibold text-white hover:bg-accent-hover cursor-pointer"
                >
                  Accept
                </button>
                <button
                  type="button"
                  onClick={() =>
                    gameId &&
                    wsClient.send({ type: 'game:draw_decline', gameId })
                  }
                  className="flex-1 rounded-md border border-border-subtle bg-surface-panel py-1.5 font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                >
                  Decline
                </button>
              </div>
            </div>
          )}

          {/* Move List */}
          <div
            ref={movesEndRef}
            className="order-4 lg:order-2 h-48 sm:h-72 overflow-y-auto rounded-lg border border-border-subtle bg-surface-bg p-2 text-xs tabular-nums"
          >
            {movePairs.length === 0 ? (
              <p className="py-8 text-center text-ink-muted">
                No moves played yet.
              </p>
            ) : (
              <div className="space-y-0.5">
                {movePairs.map((pair) => {
                  const whitePly = pair.moveNumber * 2 - 1;
                  const blackPly = pair.moveNumber * 2;
                  return (
                    <div
                      key={pair.moveNumber}
                      className="grid grid-cols-[36px_1fr_1fr] items-center rounded px-1 py-0.5"
                    >
                      <span className="px-1 text-ink-muted">
                        {pair.moveNumber}.
                      </span>
                      {pair.white ? (
                        <button
                          type="button"
                          onClick={() =>
                            setInspectPly(whitePly >= totalPlies ? null : whitePly)
                          }
                          className={`rounded px-1.5 py-0.5 text-left font-medium cursor-pointer ${
                            activePly === whitePly
                              ? 'bg-accent text-white'
                              : 'text-ink-primary hover:bg-surface-elevated'
                          }`}
                        >
                          {pair.white}
                        </button>
                      ) : (
                        <span />
                      )}
                      {pair.black ? (
                        <button
                          type="button"
                          onClick={() =>
                            setInspectPly(blackPly >= totalPlies ? null : blackPly)
                          }
                          className={`rounded px-1.5 py-0.5 text-left font-medium cursor-pointer ${
                            activePly === blackPly
                              ? 'bg-accent text-white'
                              : 'text-ink-primary hover:bg-surface-elevated'
                          }`}
                        >
                          {pair.black}
                        </button>
                      ) : (
                        <span />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Live Move Navigation & Spectator Inspect Controls */}
          <div className="order-2 lg:order-3 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={activePly === 0}
              onClick={() => setInspectPly(0)}
              aria-label="First position"
              className="inline-flex h-8 flex-1 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
            >
              <ChevronFirst className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={activePly === 0}
              onClick={() => setInspectPly(Math.max(0, activePly - 1))}
              aria-label="Previous move"
              className="inline-flex h-8 flex-1 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={isViewingLive}
              onClick={() => {
                const next = activePly + 1;
                setInspectPly(next >= totalPlies ? null : next);
              }}
              aria-label="Next move"
              className="inline-flex h-8 flex-1 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={isViewingLive}
              onClick={() => setInspectPly(null)}
              aria-label="Jump to live"
              className={`inline-flex h-8 items-center justify-center gap-1 rounded-lg border px-2.5 text-xs font-semibold cursor-pointer ${
                isViewingLive
                  ? 'border-border-subtle bg-surface-elevated text-ink-muted opacity-40'
                  : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
              }`}
            >
              <ChevronLast className="h-4 w-4" />
              {!isViewingLive && (
                <>
                  <Radio className="h-3 w-3" />
                  Live
                </>
              )}
            </button>
            {canEngineInspect && (
              <button
                type="button"
                onClick={() => setInspectEngineOn((v) => !v)}
                className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold cursor-pointer ${
                  inspectEngineOn
                    ? 'border-accent bg-accent text-white'
                    : 'border-border-subtle bg-surface-elevated text-ink-primary hover:border-accent/50'
                }`}
              >
                <Microscope className="h-3.5 w-3.5" />
                Inspect
              </button>
            )}
          </div>

          {canEngineInspect && inspectEngineOn && (
            <div className="order-3 lg:order-4 rounded-lg border border-border-subtle bg-surface-bg p-3 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ink-primary flex items-center gap-1.5">
                  <Microscope className="h-3.5 w-3.5 text-accent" />
                  Live Engine Inspect
                </span>
                {inspectLoading ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Thinking...
                  </span>
                ) : inspectEval ? (
                  <span className="rounded bg-surface-elevated px-2 py-0.5 font-bold text-accent tabular-nums">
                    {formatEvalScore(inspectEval.evalCp, inspectEval.evalMate)}
                  </span>
                ) : null}
              </div>
              {inspectEval && inspectEval.topLines.length > 0 && (
                <div className="space-y-1 text-[11px] tabular-nums">
                  {inspectEval.topLines.map((line, idx) => (
                    <div key={idx} className="flex items-baseline gap-2 truncate">
                      <span className="w-12 shrink-0 font-bold text-accent">
                        {formatEvalScore(line.evalCp, line.evalMate)}
                      </span>
                      <span className="truncate text-ink-secondary">
                        {line.movesSan.slice(0, 6).join(' ')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Game Actions */}
          {isPlayer && isActive ? (
            <div className="order-3 lg:order-5 grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={
                  game.moves.length <
                    (game.turn === (game.yourColor === 'white' ? 'w' : 'b')
                      ? 2
                      : 1) ||
                  game.takebackOfferBy === opponentColor
                }
                onClick={() => {
                  if (!gameId) return;
                  if (game.takebackOfferBy === game.yourColor) {
                    wsClient.send({ type: 'game:takeback_cancel', gameId });
                  } else {
                    wsClient.send({ type: 'game:takeback_offer', gameId });
                  }
                }}
                title={
                  game.takebackOfferBy === game.yourColor
                    ? 'Click to cancel takeback request'
                    : 'Request a takeback'
                }
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
              >
                <Undo2 className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  {game.takebackOfferBy === game.yourColor
                    ? 'Cancel'
                    : 'Takeback'}
                </span>
              </button>

              <button
                type="button"
                disabled={game.drawOfferBy === game.yourColor}
                onClick={() =>
                  gameId &&
                  wsClient.send({
                    type:
                      game.drawOfferBy === opponentColor
                        ? 'game:draw_accept'
                        : 'game:draw_offer',
                    gameId,
                  })
                }
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-50 cursor-pointer"
              >
                <Handshake className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  {game.drawOfferBy === opponentColor
                    ? 'Accept Draw'
                    : game.drawOfferBy === game.yourColor
                      ? 'Draw Sent'
                      : 'Draw'}
                </span>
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
            <div className="order-3 lg:order-5 flex flex-wrap gap-2">
              {isPlayer && gameId && (
                <button
                  type="button"
                  disabled={game.rematchOfferBy === game.yourColor}
                  onClick={() =>
                    wsClient.send({
                      type:
                        game.rematchOfferBy === opponentColor
                          ? 'game:rematch_accept'
                          : 'game:rematch_offer',
                      gameId,
                    })
                  }
                  className="inline-flex flex-1 min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
                >
                  <RotateCcw className="h-4 w-4" />
                  {game.rematchOfferBy === opponentColor
                    ? 'Accept Rematch'
                    : game.rematchOfferBy === game.yourColor
                      ? 'Rematch Sent'
                      : 'Rematch'}
                </button>
              )}
              <Link
                to={`/review?gameId=${encodeURIComponent(game.gameId)}`}
                className="inline-flex flex-1 min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover"
              >
                <SearchCheck className="h-4 w-4 text-accent" />
                Review
              </Link>
              <PgnExportMenu
                label="PGN"
                disabled={game.moves.length === 0}
                filename={`chess-park-${game.gameId.slice(0, 8)}.pgn`}
                getPgn={() =>
                  buildPgn({
                    event: `Chess Park ${game.timeControl}`,
                    white: game.white.username,
                    black: game.black.username,
                    result: game.result ?? '*',
                    movesSan: game.moves.map((m) => m.san),
                  })
                }
              />
            </div>
          )}

          {/* Collapsible In-Game Chat (players only) */}
          {isPlayer && (
          <div className="order-5 lg:order-6 border-t border-border-subtle pt-3">
            <button
              type="button"
              onClick={() => {
                setChatOpen((o) => {
                  const next = !o;
                  if (next) setUnreadChat(0);
                  return next;
                });
              }}
              className="flex w-full items-center justify-between rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                <MessageSquare className="h-3.5 w-3.5 text-accent" />
                Game Chat
                {unreadChat > 0 && !chatOpen && (
                  <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
                    {unreadChat}
                  </span>
                )}
              </span>
              <span className="text-[11px] text-ink-muted">
                {chatOpen ? 'Hide' : 'Show'}
              </span>
            </button>

            {chatOpen && (
              <div className="mt-2 flex flex-col gap-2">
                <div
                  ref={chatScrollRef}
                  className="h-36 overflow-y-auto rounded-lg border border-border-subtle bg-surface-bg p-2.5 text-xs space-y-1.5"
                >
                  {(game.chat ?? []).length === 0 ? (
                    <p className="py-6 text-center text-ink-muted">
                      No messages yet. Say hello!
                    </p>
                  ) : (
                    (game.chat ?? []).map((m) => {
                      const isMe = user?.id === m.senderId;
                      return (
                        <div key={m.id} className="break-words">
                          <span
                            className={`font-semibold ${
                              isMe ? 'text-accent' : 'text-ink-primary'
                            }`}
                          >
                            {m.senderUsername}:
                          </span>{' '}
                          <span className="text-ink-secondary">{m.text}</span>
                        </div>
                      );
                    })
                  )}
                  <div ref={chatEndRef} />
                </div>

                {isPlayer && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const trimmed = chatInput.trim();
                      if (!trimmed || !gameId) return;
                      wsClient.send({
                        type: 'game:chat',
                        gameId,
                        text: trimmed.slice(0, 280),
                      });
                      setChatInput('');
                    }}
                    className="flex gap-1.5"
                  >
                    <input
                      type="text"
                      maxLength={280}
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      placeholder="Message (max 280 chars)..."
                      className="min-w-0 flex-1 rounded-lg border border-border-subtle bg-surface-bg px-3 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!chatInput.trim()}
                      aria-label="Send chat message"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-white hover:bg-accent-hover disabled:opacity-40 cursor-pointer"
                    >
                      <Send className="h-3.5 w-3.5" />
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
          )}
        </div>
      </div>

      {/* Post-game Result Modal */}
      {showResultModal && !isActive && (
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
                {formatResultTitle(game.result, game.yourColor)}
              </h2>
              <p className="mt-1 text-xs text-ink-secondary">
                {game.result} • {formatTermination(game.termination)}
              </p>
            </div>

            {postGamePgn && (
              <PostGameSummaryCard
                pgnOrMoves={postGamePgn}
                focusColor={game.yourColor === 'black' ? 'b' : 'w'}
                reviewTo={`/review?gameId=${encodeURIComponent(game.gameId)}`}
              />
            )}

            <div className="flex flex-col gap-2 pt-1">
              {isPlayer && gameId && (
                <button
                  type="button"
                  disabled={game.rematchOfferBy === game.yourColor}
                  onClick={() =>
                    wsClient.send({
                      type:
                        game.rematchOfferBy === opponentColor
                          ? 'game:rematch_accept'
                          : 'game:rematch_offer',
                      gameId,
                    })
                  }
                  className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
                >
                  {game.rematchOfferBy === opponentColor
                    ? 'Accept Rematch'
                    : game.rematchOfferBy === game.yourColor
                      ? 'Rematch Requested...'
                      : 'Rematch'}
                </button>
              )}
              {!postGamePgn && (
                <Link
                  to={`/review?gameId=${encodeURIComponent(game.gameId)}`}
                  className="w-full rounded-lg border border-border-subtle bg-surface-elevated px-4 py-2.5 text-sm font-medium text-ink-primary hover:bg-surface-hover"
                >
                  Review Game
                </Link>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowResultModal(false)}
                  className="flex-1 rounded-lg border border-border-subtle px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-hover cursor-pointer"
                >
                  Inspect Board
                </button>
                <Link
                  to="/"
                  className="flex-1 rounded-lg border border-border-subtle px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-hover"
                >
                  Back to Lobby
                </Link>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
