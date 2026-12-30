import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess, type Square } from 'chess.js';
import { Chessground } from 'chessground';
import type { Api as ChessgroundApi } from 'chessground/api';
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import { usePreferences } from '../store/preferences';

export interface BoardMoveBadge {
  square: Key;
  symbol: string;
  bgColor: string;
}

interface ChessBoardProps {
  fen: string;
  orientation: 'white' | 'black';
  turnColor: 'white' | 'black';
  movableColor?: 'white' | 'black';
  lastMove?: [Key, Key];
  inCheck?: boolean;
  autoShapes?: DrawShape[];
  moveBadge?: BoardMoveBadge | null;
  plyCount?: number;
  boardSyncKey?: number;
  onMove?: (uci: string) => void;
}

const PROMO_PIECES: { role: 'q' | 'r' | 'b' | 'n'; label: string }[] = [
  { role: 'q', label: 'Queen' },
  { role: 'r', label: 'Rook' },
  { role: 'b', label: 'Bishop' },
  { role: 'n', label: 'Knight' },
];

function computeDests(fen: string): Map<Key, Key[]> {
  const dests = new Map<Key, Key[]>();
  try {
    const chess = new Chess(fen);
    const moves = chess.moves({ verbose: true });
    for (const m of moves) {
      const from = m.from as Key;
      const to = m.to as Key;
      const list = dests.get(from);
      if (list) {
        if (!list.includes(to)) list.push(to);
      } else {
        dests.set(from, [to]);
      }
    }
  } catch {
    // Invalid FEN fallback: empty dests
  }
  return dests;
}

function isLegalMoveInFen(fen: string, from: Key, to: Key): boolean {
  try {
    const chess = new Chess(fen);
    const moves = chess.moves({ square: from as Square, verbose: true });
    return moves.some((m) => m.to === to);
  } catch {
    return false;
  }
}

function normalizePremovePair(
  fen: string,
  from: Key,
  to: Key,
  playerColor: 'white' | 'black'
): { from: Key; to: Key } {
  try {
    const chess = new Chess(fen);
    const piece = chess.get(from as Square);
    const colorChar = playerColor === 'white' ? 'w' : 'b';
    if (piece?.type === 'k' && piece.color === colorChar) {
      if (colorChar === 'w' && from === 'e1') {
        const destPiece = chess.get(to as Square);
        if (to === 'h1' && destPiece?.type === 'r' && destPiece.color === 'w') {
          return { from, to: 'g1' };
        }
        if (to === 'a1' && destPiece?.type === 'r' && destPiece.color === 'w') {
          return { from, to: 'c1' };
        }
      } else if (colorChar === 'b' && from === 'e8') {
        const destPiece = chess.get(to as Square);
        if (to === 'h8' && destPiece?.type === 'r' && destPiece.color === 'b') {
          return { from, to: 'g8' };
        }
        if (to === 'a8' && destPiece?.type === 'r' && destPiece.color === 'b') {
          return { from, to: 'c8' };
        }
      }
    }
  } catch {
    // Ignore invalid FEN
  }
  return { from, to };
}

function buildProjectedFen(
  realFen: string,
  queue: { from: Key; to: Key }[],
  playerColor: 'white' | 'black'
): string {
  if (queue.length === 0) return realFen;
  try {
    const chess = new Chess(realFen);
    const colorChar = playerColor === 'white' ? 'w' : 'b';
    for (const rawMove of queue) {
      const { from, to } = normalizePremovePair(
        chess.fen(),
        rawMove.from,
        rawMove.to,
        playerColor
      );
      const piece = chess.get(from as Square);
      if (!piece || piece.color !== colorChar) continue;
      const targetPiece = chess.get(to as Square);
      if (targetPiece?.type === 'k' && targetPiece.color !== colorChar) {
        continue;
      }
      chess.remove(from as Square);
      const isPromo =
        piece.type === 'p' &&
        ((colorChar === 'w' && to[1] === '8') ||
          (colorChar === 'b' && to[1] === '1'));
      chess.put(
        isPromo ? { type: 'q', color: colorChar } : piece,
        to as Square
      );
      if (piece.type === 'k') {
        if (from === 'e1' && to === 'g1') {
          const rook = chess.get('h1');
          if (rook?.type === 'r' && rook.color === 'w') {
            chess.remove('h1');
            chess.put(rook, 'f1');
          }
        } else if (from === 'e1' && to === 'c1') {
          const rook = chess.get('a1');
          if (rook?.type === 'r' && rook.color === 'w') {
            chess.remove('a1');
            chess.put(rook, 'd1');
          }
        } else if (from === 'e8' && to === 'g8') {
          const rook = chess.get('h8');
          if (rook?.type === 'r' && rook.color === 'b') {
            chess.remove('h8');
            chess.put(rook, 'f8');
          }
        } else if (from === 'e8' && to === 'c8') {
          const rook = chess.get('a8');
          if (rook?.type === 'r' && rook.color === 'b') {
            chess.remove('a8');
            chess.put(rook, 'd8');
          }
        }
      }
    }
    return chess.fen();
  } catch {
    return realFen;
  }
}

function isPromotionMove(fen: string, from: Key, to: Key): boolean {
  try {
    const chess = new Chess(fen);
    const moves = chess.moves({ square: from as Square, verbose: true });
    return moves.some((m) => m.to === to && Boolean(m.promotion));
  } catch {
    return false;
  }
}

export function ChessBoard({
  fen,
  orientation,
  turnColor,
  movableColor,
  lastMove,
  inCheck = false,
  autoShapes,
  moveBadge,
  plyCount,
  boardSyncKey,
  onMove,
}: ChessBoardProps) {
  const { prefs } = usePreferences();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cgRef = useRef<ChessgroundApi | null>(null);
  const onMoveRef = useRef(onMove);
  const fenRef = useRef(fen);
  const prevTurnRef = useRef(turnColor);
  const prevPlyRef = useRef<number | undefined>(plyCount);
  const prevSyncKeyRef = useRef<number | undefined>(boardSyncKey);
  const prevHadLastMoveRef = useRef<boolean>(Boolean(lastMove));
  const premoveTimerRef = useRef<number | null>(null);
  const lastUserMoveAtRef = useRef<number>(0);
  const premoveOn = prefs.premoveEnabled;
  const [premoveQueue, setPremoveQueue] = useState<{ from: Key; to: Key }[]>([]);
  const premoveQueueRef = useRef(premoveQueue);
  premoveQueueRef.current = premoveQueue;
  const premoveOnRef = useRef(premoveOn);
  premoveOnRef.current = premoveOn;
  const movableColorRef = useRef(movableColor);
  movableColorRef.current = movableColor;
  const turnColorRef = useRef(turnColor);
  turnColorRef.current = turnColor;
  const displayFenRef = useRef(fen);
  const prevRenderedFenRef = useRef<string>(fen);

  const [pendingPromo, setPendingPromo] = useState<{
    from: Key;
    to: Key;
  } | null>(null);

  onMoveRef.current = onMove;
  fenRef.current = fen;

  const displayFen = useMemo(() => {
    if (!premoveOn || !movableColor || turnColor === movableColor) {
      return fen;
    }
    return buildProjectedFen(fen, premoveQueue, movableColor);
  }, [fen, premoveQueue, premoveOn, movableColor, turnColor]);
  displayFenRef.current = displayFen;

  const combinedAutoShapes = useMemo(() => {
    const premoveShapes: DrawShape[] =
      premoveOn && movableColor && turnColor !== movableColor
        ? premoveQueue.map((q) => ({
            orig: q.from,
            dest: q.to,
            brush: 'yellow',
          }))
        : [];
    return [...(autoShapes ?? []), ...premoveShapes];
  }, [autoShapes, premoveOn, movableColor, turnColor, premoveQueue]);

  useEffect(() => {
    setPendingPromo(null);
  }, [fen, movableColor]);

  const dests = useMemo(() => {
    if (!movableColor || movableColor !== turnColor) {
      return new Map<Key, Key[]>();
    }
    return computeDests(fen);
  }, [fen, movableColor, turnColor]);
  const destsRef = useRef(dests);
  destsRef.current = dests;

  const cancelPendingPremoveTimer = () => {
    if (premoveTimerRef.current !== null) {
      window.clearTimeout(premoveTimerRef.current);
      premoveTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!containerRef.current) return;
    const cg = Chessground(containerRef.current, {
      fen: displayFen,
      orientation,
      turnColor,
      lastMove,
      check: inCheck,
      coordinates: true,
      animation: { enabled: true, duration: 180 },
      movable: {
        free: false,
        color: movableColor,
        dests,
        showDests: true,
        events: {
          after: (orig, dest) => {
            cancelPendingPremoveTimer();
            if (premoveQueueRef.current.length > 0) {
              premoveQueueRef.current = [];
              setPremoveQueue([]);
            }
            if (isPromotionMove(fenRef.current, orig, dest)) {
              setPendingPromo({ from: orig, to: dest });
            } else {
              lastUserMoveAtRef.current = Date.now();
              onMoveRef.current?.(`${orig}${dest}`);
            }
          },
        },
      },
      premovable: {
        enabled: premoveOn,
        showDests: true,
        castle: true,
        events: {
          set: (orig, dest) => {
            if (!premoveOnRef.current || !movableColorRef.current) {
              cgRef.current?.cancelPremove();
              return;
            }
            if (turnColorRef.current === movableColorRef.current) {
              // User moved before server/bot acked and Chessground flipped turnColor early;
              // clear internal premove so no phantom premove stays stuck.
              cgRef.current?.cancelPremove();
              return;
            }
            const norm = normalizePremovePair(
              displayFenRef.current,
              orig,
              dest,
              movableColorRef.current
            );
            setPremoveQueue((prev) => [...prev, norm]);
            // Clear Chessground's single-slot internal premove synchronously so user can chain
            cgRef.current?.cancelPremove();
          },
        },
      },
      drawable: {
        enabled: true,
        visible: true,
        autoShapes: combinedAutoShapes,
      },
      draggable: { enabled: Boolean(movableColor), showGhost: true },
      selectable: { enabled: Boolean(movableColor) },
    });
    cgRef.current = cg;
    const clearBounds = () => {
      cgRef.current?.state.dom.bounds.clear();
    };
    const containerEl = containerRef.current;
    // Always invalidate Chessground's cached DOMRect on layout/viewport shifts and right before
    // any pointer/touch interaction so taps never land on the wrong square (e.g. c2 -> c3).
    containerEl.addEventListener('pointerdown', clearBounds, { capture: true, passive: true });
    containerEl.addEventListener('touchstart', clearBounds, { capture: true, passive: true });
    containerEl.addEventListener('mousedown', clearBounds, { capture: true, passive: true });
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    vv?.addEventListener('resize', clearBounds, { passive: true });
    vv?.addEventListener('scroll', clearBounds, { passive: true });

    let rafId = 0;
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            cancelAnimationFrame(rafId);
            rafId = requestAnimationFrame(() => {
              cgRef.current?.state.dom.bounds.clear();
              cgRef.current?.redrawAll();
            });
          })
        : null;
    if (ro && containerEl) {
      ro.observe(containerEl);
    }
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      containerEl.removeEventListener('pointerdown', clearBounds, true);
      containerEl.removeEventListener('touchstart', clearBounds, true);
      containerEl.removeEventListener('mousedown', clearBounds, true);
      vv?.removeEventListener('resize', clearBounds);
      vv?.removeEventListener('scroll', clearBounds);
      if (premoveTimerRef.current !== null) {
        window.clearTimeout(premoveTimerRef.current);
        premoveTimerRef.current = null;
      }
      cg.destroy();
      cgRef.current = null;
    };
    // Initialize once; subsequent updates use cg.set(...)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!cgRef.current) return;
    const plyChanged =
      plyCount !== undefined &&
      prevPlyRef.current !== undefined &&
      plyCount !== prevPlyRef.current;
    const plyRegressed =
      plyCount !== undefined &&
      prevPlyRef.current !== undefined &&
      plyCount < prevPlyRef.current;
    const syncTriggered =
      boardSyncKey !== undefined &&
      prevSyncKeyRef.current !== undefined &&
      boardSyncKey !== prevSyncKeyRef.current;
    const lastMoveCleared = prevHadLastMoveRef.current && !lastMove;
    const turnChanged = prevTurnRef.current !== turnColor;
    prevPlyRef.current = plyCount;
    prevSyncKeyRef.current = boardSyncKey;
    prevHadLastMoveRef.current = Boolean(lastMove);

    let shouldResetQueue =
      !premoveOn ||
      !movableColor ||
      lastMoveCleared ||
      plyRegressed ||
      syncTriggered;

    // Resolve queued premove before calling cg.set so an illegal premove never
    // flashes or leaves stale state in Chessground.
    let nextAutoPremove: { uci: string } | null = null;
    if (
      !shouldResetQueue &&
      movableColor &&
      turnColor === movableColor &&
      (turnChanged || plyChanged) &&
      premoveQueueRef.current.length > 0
    ) {
      const [rawNext, ...rest] = premoveQueueRef.current;
      const next = normalizePremovePair(fen, rawNext.from, rawNext.to, movableColor);
      if (isLegalMoveInFen(fen, next.from, next.to)) {
        premoveQueueRef.current = rest;
        setPremoveQueue(rest);
        const promoSuffix = isPromotionMove(fen, next.from, next.to) ? 'q' : '';
        nextAutoPremove = { uci: `${next.from}${next.to}${promoSuffix}` };
      } else {
        shouldResetQueue = true;
      }
    }

    if (shouldResetQueue && premoveQueueRef.current.length > 0) {
      cancelPendingPremoveTimer();
      premoveQueueRef.current = [];
      setPremoveQueue([]);
    }

    if (syncTriggered || plyRegressed || lastMoveCleared) {
      cancelPendingPremoveTimer();
      cgRef.current.cancelMove();
    }

    const targetFen = shouldResetQueue ? fen : displayFen;
    const fenChanged = targetFen !== prevRenderedFenRef.current;
    prevRenderedFenRef.current = targetFen;
    const clearUserShapes = syncTriggered || lastMoveCleared;
    const preservedShapes = clearUserShapes
      ? []
      : [...(cgRef.current.state.drawable.shapes ?? [])];

    cgRef.current.set({
      ...(fenChanged || syncTriggered ? { fen: targetFen } : {}),
      orientation,
      turnColor,
      lastMove,
      check: inCheck,
      drawable: {
        enabled: true,
        visible: true,
        eraseOnClick: true,
        shapes: preservedShapes,
        autoShapes: shouldResetQueue ? (autoShapes ?? []) : combinedAutoShapes,
      },
      draggable: { enabled: Boolean(movableColor), showGhost: true },
      selectable: { enabled: Boolean(movableColor) },
      movable: {
        free: false,
        color: movableColor,
        dests,
        showDests: true,
      },
      premovable: {
        enabled: premoveOn,
        showDests: true,
        castle: true,
      },
    });

    cgRef.current.cancelPremove();
    lastUserMoveAtRef.current = 0;

    if (nextAutoPremove) {
      const { uci } = nextAutoPremove;
      cancelPendingPremoveTimer();
      premoveTimerRef.current = window.setTimeout(() => {
        premoveTimerRef.current = null;
        if (
          premoveOnRef.current &&
          movableColorRef.current &&
          turnColorRef.current === movableColorRef.current
        ) {
          lastUserMoveAtRef.current = Date.now();
          onMoveRef.current?.(uci);
        }
      }, 15);
    }
    prevTurnRef.current = turnColor;
  }, [
    displayFen,
    fen,
    orientation,
    turnColor,
    movableColor,
    dests,
    lastMove,
    inCheck,
    autoShapes,
    combinedAutoShapes,
    premoveOn,
    plyCount,
    boardSyncKey,
  ]);

  const handleChoosePromo = (role: 'q' | 'r' | 'b' | 'n') => {
    if (!pendingPromo) return;
    const { from, to } = pendingPromo;
    setPendingPromo(null);
    lastUserMoveAtRef.current = Date.now();
    onMoveRef.current?.(`${from}${to}${role}`);
  };

  const handleCancelPromo = () => {
    setPendingPromo(null);
    lastUserMoveAtRef.current = 0;
    cgRef.current?.cancelMove();
    cgRef.current?.set({
      fen: fenRef.current,
      turnColor: turnColorRef.current,
      movable: {
        free: false,
        color: movableColorRef.current,
        dests: destsRef.current,
        showDests: true,
      },
    });
  };

  const healBoardIfDesynced = (button?: number) => {
    cgRef.current?.state.dom.bounds.clear();
    if (typeof button === 'number' && button !== 0) return;
    const cg = cgRef.current;
    if (!cg || !movableColor || turnColor !== movableColor) return;
    const st = cg.state;
    const isDesynced =
      st.turnColor !== turnColor ||
      st.movable.color !== movableColor ||
      !st.movable.dests;
    if (
      isDesynced &&
      (lastUserMoveAtRef.current === 0 ||
        Date.now() - lastUserMoveAtRef.current > 1200)
    ) {
      const preservedShapes = [...(st.drawable.shapes ?? [])];
      cg.cancelMove();
      cg.set({
        fen: fenRef.current,
        turnColor,
        drawable: {
          enabled: true,
          visible: true,
          eraseOnClick: true,
          shapes: preservedShapes,
        },
        movable: {
          free: false,
          color: movableColor,
          dests: destsRef.current,
          showDests: true,
        },
        premovable: {
          enabled: premoveOn,
          showDests: true,
          castle: true,
        },
      });
    }
  };

  return (
    <div
      onPointerDownCapture={(e) => healBoardIfDesynced(e.button)}
      onTouchStartCapture={() => healBoardIfDesynced()}
      onContextMenu={(e) => {
        if (premoveQueue.length > 0) {
          e.preventDefault();
          setPremoveQueue([]);
        }
      }}
      className={`relative aspect-square w-full overflow-hidden rounded-lg border border-border-subtle shadow-lg board-theme-${prefs.boardTheme} piece-set-${prefs.pieceSet} ${
        movableColor || onMove ? 'board-interactive' : ''
      }`}
    >
      <div ref={containerRef} className="h-full w-full" />

      {premoveOn && premoveQueue.length > 0 && turnColor !== movableColor && (
        <button
          type="button"
          onClick={() => setPremoveQueue([])}
          title="Click or right-click board to cancel queued premoves"
          className="absolute bottom-2 left-1/2 -translate-x-1/2 z-20 rounded-full border border-amber-400/50 bg-zinc-900/90 px-2.5 py-1 text-[11px] font-semibold text-amber-300 shadow hover:bg-zinc-800 cursor-pointer"
        >
          Premoves: {premoveQueue.length} · Cancel
        </button>
      )}

      {moveBadge && (() => {
        const sq = moveBadge.square;
        const fileIdx = sq.charCodeAt(0) - 97;
        const rankIdx = Number(sq[1]) - 1;
        if (fileIdx < 0 || fileIdx > 7 || rankIdx < 0 || rankIdx > 7) return null;
        const col = orientation === 'white' ? fileIdx : 7 - fileIdx;
        const row = orientation === 'white' ? 7 - rankIdx : rankIdx;
        return (
          <div
            className="cp-badge-pop pointer-events-none absolute z-10 flex items-center justify-center rounded-full border-2 border-white font-black text-white shadow-md select-none"
            style={{
              left: `${(col + 1) * 12.5}%`,
              top: `${row * 12.5}%`,
              transform: 'translate(-75%, -15%)',
              width: 'clamp(18px, 4.8%, 26px)',
              height: 'clamp(18px, 4.8%, 26px)',
              fontSize: 'clamp(9px, 2.2%, 12px)',
              backgroundColor: moveBadge.bgColor,
            }}
          >
            {moveBadge.symbol}
          </div>
        );
      })()}

      {pendingPromo && (
        <div
          className="absolute inset-0 z-20 flex items-center justify-center bg-black/55 backdrop-blur-xs"
          onClick={handleCancelPromo}
        >
          <div
            className="rounded-xl border border-border-subtle bg-surface-panel p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="mb-3 text-center text-xs font-semibold text-ink-secondary">
              Promote Pawn
            </p>
            <div className="grid grid-cols-4 gap-2">
              {PROMO_PIECES.map((p) => (
                <button
                  key={p.role}
                  type="button"
                  onClick={() => handleChoosePromo(p.role)}
                  className="flex min-h-[48px] min-w-[56px] flex-col items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated px-2 py-2 text-xs font-semibold text-ink-primary hover:border-accent hover:bg-accent-soft hover:text-accent cursor-pointer"
                >
                  <span className="text-sm uppercase">{p.role}</span>
                  <span className="text-[10px] text-ink-muted">{p.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
