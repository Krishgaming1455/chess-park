import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Chess, validateFen } from 'chess.js';
import { Chessground } from 'chessground';
import type { Api as ChessgroundApi } from 'chessground/api';
import { read as fenRead, write as fenWrite } from 'chessground/fen';
import type { Color as CgColor, Key, Piece as CgPiece, Role } from 'chessground/types';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Eraser,
  MousePointer2,
  RotateCcw,
  RotateCw,
  SearchCheck,
  Shuffle,
  Swords,
  Trash2,
} from 'lucide-react';
import { usePreferences, type PieceSet } from '../store/preferences';

const START_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
const KINGS_ONLY_PLACEMENT = '4k3/8/8/8/8/8/8/4K3';
const EMPTY_PLACEMENT = '8/8/8/8/8/8/8/8';

interface CastlingFlags {
  K: boolean;
  Q: boolean;
  k: boolean;
  q: boolean;
}

type EditorTool =
  | { type: 'move' }
  | { type: 'erase' }
  | { type: 'piece'; color: CgColor; role: Role };

const PALETTE_ROLES: { role: Role; label: string; code: 'K' | 'Q' | 'R' | 'B' | 'N' | 'P' }[] = [
  { role: 'king', label: 'King', code: 'K' },
  { role: 'queen', label: 'Queen', code: 'Q' },
  { role: 'rook', label: 'Rook', code: 'R' },
  { role: 'bishop', label: 'Bishop', code: 'B' },
  { role: 'knight', label: 'Knight', code: 'N' },
  { role: 'pawn', label: 'Pawn', code: 'P' },
];

function getAvailableCastling(placement: string): CastlingFlags {
  const pieces = fenRead(placement);
  const wK = pieces.get('e1');
  const wRh = pieces.get('h1');
  const wRa = pieces.get('a1');
  const bK = pieces.get('e8');
  const bRh = pieces.get('h8');
  const bRa = pieces.get('a8');

  const hasWhiteKing = wK?.color === 'white' && wK?.role === 'king';
  const hasBlackKing = bK?.color === 'black' && bK?.role === 'king';

  return {
    K: hasWhiteKing && wRh?.color === 'white' && wRh?.role === 'rook',
    Q: hasWhiteKing && wRa?.color === 'white' && wRa?.role === 'rook',
    k: hasBlackKing && bRh?.color === 'black' && bRh?.role === 'rook',
    q: hasBlackKing && bRa?.color === 'black' && bRa?.role === 'rook',
  };
}

function sanitizeCastling(flags: CastlingFlags, available: CastlingFlags): CastlingFlags {
  return {
    K: flags.K && available.K,
    Q: flags.Q && available.Q,
    k: flags.k && available.k,
    q: flags.q && available.q,
  };
}

function buildFullFen(
  placement: string,
  turn: 'w' | 'b',
  castling: CastlingFlags,
  ep = '-',
  halfmove = 0,
  fullmove = 1
): string {
  const castlingStr =
    [
      castling.K ? 'K' : '',
      castling.Q ? 'Q' : '',
      castling.k ? 'k' : '',
      castling.q ? 'q' : '',
    ].join('') || '-';
  return `${placement} ${turn} ${castlingStr} ${ep} ${halfmove} ${fullmove}`;
}

function generateChess960Placement(): string {
  const backRank: string[] = Array(8).fill('');
  const emptyIndices = (): number[] =>
    backRank.reduce<number[]>((acc, val, idx) => {
      if (!val) acc.push(idx);
      return acc;
    }, []);

  // 1. Bishops on opposite colored squares
  const lightSquares = [1, 3, 5, 7];
  const darkSquares = [0, 2, 4, 6];
  backRank[lightSquares[Math.floor(Math.random() * 4)]] = 'B';
  backRank[darkSquares[Math.floor(Math.random() * 4)]] = 'B';

  // 2. Queen on one of the remaining 6 squares
  const remAfterB = emptyIndices();
  backRank[remAfterB[Math.floor(Math.random() * remAfterB.length)]] = 'Q';

  // 3. Two Knights on two of the remaining 5 squares
  const remAfterQ = emptyIndices();
  const n1Idx = Math.floor(Math.random() * remAfterQ.length);
  backRank[remAfterQ[n1Idx]] = 'N';
  const remAfterN1 = emptyIndices();
  const n2Idx = Math.floor(Math.random() * remAfterN1.length);
  backRank[remAfterN1[n2Idx]] = 'N';

  // 4. Remaining 3 squares: Rook, King, Rook in order
  const rem3 = emptyIndices();
  backRank[rem3[0]] = 'R';
  backRank[rem3[1]] = 'K';
  backRank[rem3[2]] = 'R';

  const whiteRow = backRank.join('');
  const blackRow = whiteRow.toLowerCase();
  return `${blackRow}/pppppppp/8/8/8/8/PPPPPPPP/${whiteRow}`;
}

function formatFenError(raw?: string): string {
  if (!raw) return 'Invalid FEN position';
  const cleaned = raw.replace(/^Invalid FEN:\s*/i, '');
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function validateEditorFen(fen: string): {
  valid: boolean;
  reason: string;
  isGameOver: boolean;
} {
  const trimmed = fen.trim();
  const check = validateFen(trimmed);
  if (!check.ok) {
    return { valid: false, reason: formatFenError(check.error), isGameOver: false };
  }
  try {
    const chess = new Chess(trimmed);
    const activeColor = chess.turn();
    const oppColor = activeColor === 'w' ? 'b' : 'w';
    const oppKings = chess.findPiece({ type: 'k', color: oppColor });
    if (oppKings.length === 1 && chess.isAttacked(oppKings[0], activeColor)) {
      return {
        valid: false,
        reason: `${oppColor === 'w' ? 'White' : 'Black'} king cannot already be in check`,
        isGameOver: false,
      };
    }
    return {
      valid: true,
      reason: 'Valid Position',
      isGameOver: chess.isGameOver(),
    };
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? formatFenError(err.message) : 'Invalid position',
      isGameOver: false,
    };
  }
}

function isPlacementShapeValid(placement: string): boolean {
  const ranks = placement.split('/');
  if (ranks.length !== 8) return false;
  for (const rank of ranks) {
    if (!rank) return false;
    let count = 0;
    for (const ch of rank) {
      if (ch >= '1' && ch <= '8') {
        count += Number(ch);
      } else if (/^[pnbrqkPNBRQK]$/.test(ch)) {
        count += 1;
      } else {
        return false;
      }
    }
    if (count !== 8) return false;
  }
  return true;
}

function parseFenString(raw: string): {
  placement: string;
  turn: 'w' | 'b';
  castling: CastlingFlags;
  ep: string;
  halfmove: number;
  fullmove: number;
  normalizedFen: string;
} | null {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;
  const parts = trimmed.split(' ');
  const placement = parts[0] ?? '';
  if (!isPlacementShapeValid(placement)) return null;

  const turn: 'w' | 'b' = parts[1] === 'b' ? 'b' : 'w';
  const castleField = parts[2] ?? '-';
  const available = getAvailableCastling(placement);
  const castling = sanitizeCastling(
    {
      K: castleField.includes('K'),
      Q: castleField.includes('Q'),
      k: castleField.includes('k'),
      q: castleField.includes('q'),
    },
    available
  );

  const rawEp = parts[3] ?? '-';
  const ep = /^[a-h][36]$/.test(rawEp) ? rawEp : '-';
  const rawHalf = parts[4] !== undefined ? Number(parts[4]) : 0;
  const halfmove = Number.isInteger(rawHalf) && rawHalf >= 0 ? rawHalf : 0;
  const rawFull = parts[5] !== undefined ? Number(parts[5]) : 1;
  const fullmove = Number.isInteger(rawFull) && rawFull >= 1 ? rawFull : 1;

  const normalizedFen = buildFullFen(
    placement,
    turn,
    castling,
    ep,
    halfmove,
    fullmove
  );

  return { placement, turn, castling, ep, halfmove, fullmove, normalizedFen };
}

function PalettePieceGlyph({
  color,
  role,
  code,
  pieceSet,
}: {
  color: CgColor;
  role: Role;
  code: 'K' | 'Q' | 'R' | 'B' | 'N' | 'P';
  pieceSet: PieceSet;
}) {
  if (pieceSet === 'neo' || pieceSet === 'merida' || pieceSet === 'alpha') {
    const prefix = color === 'white' ? 'w' : 'b';
    return (
      <img
        src={`/pieces/${pieceSet}/${prefix}${code}.svg`}
        alt={`${color} ${role}`}
        draggable={false}
        className="h-8 w-8 sm:h-9 sm:w-9 select-none pointer-events-none"
      />
    );
  }
  return (
    <div
      className={`cg-wrap piece-set-${pieceSet} relative h-8 w-8 sm:h-9 sm:w-9 select-none pointer-events-none`}
      aria-hidden="true"
      dangerouslySetInnerHTML={{
        __html: `<cg-board style="background:transparent;background-image:none;"><piece class="${color} ${role}" style="width:100%;height:100%;top:0;left:0;position:static;display:block;"></piece></cg-board>`,
      }}
    />
  );
}

export function BoardEditorPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { prefs } = usePreferences();

  const initialState = useMemo(() => {
    const paramFen = searchParams.get('fen');
    if (paramFen && paramFen.trim()) {
      const parsed = parseFenString(paramFen);
      if (parsed) {
        return { ...parsed, invalidParam: false };
      }
      const available = getAvailableCastling(START_PLACEMENT);
      const castling = sanitizeCastling(
        { K: true, Q: true, k: true, q: true },
        available
      );
      return {
        placement: START_PLACEMENT,
        turn: 'w' as const,
        castling,
        ep: '-',
        halfmove: 0,
        fullmove: 1,
        normalizedFen: buildFullFen(START_PLACEMENT, 'w', castling),
        invalidParam: true,
      };
    }
    const available = getAvailableCastling(START_PLACEMENT);
    const castling = sanitizeCastling(
      { K: true, Q: true, k: true, q: true },
      available
    );
    return {
      placement: START_PLACEMENT,
      turn: 'w' as const,
      castling,
      ep: '-',
      halfmove: 0,
      fullmove: 1,
      normalizedFen: buildFullFen(START_PLACEMENT, 'w', castling),
      invalidParam: false,
    };
  }, [searchParams]);

  const [boardPlacement, setBoardPlacement] = useState(initialState.placement);
  const [turn, setTurn] = useState<'w' | 'b'>(initialState.turn);
  const [castling, setCastling] = useState<CastlingFlags>(initialState.castling);
  const [epSquare, setEpSquare] = useState<string>(initialState.ep);
  const [halfmoveClock, setHalfmoveClock] = useState<number>(initialState.halfmove);
  const [fullmoveNumber, setFullmoveNumber] = useState<number>(initialState.fullmove);
  const [urlFenError, setUrlFenError] = useState<string | null>(
    initialState.invalidParam
      ? 'Invalid ?fen= URL parameter — loaded the starting position instead.'
      : null
  );
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [tool, setTool] = useState<EditorTool>({ type: 'move' });
  const [fenInput, setFenInput] = useState(initialState.normalizedFen);
  const [isEditingFen, setIsEditingFen] = useState(false);
  const [copied, setCopied] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const cgRef = useRef<ChessgroundApi | null>(null);
  const toolRef = useRef<EditorTool>(tool);
  const placementRef = useRef<string>(boardPlacement);
  const copyTimerRef = useRef<number | null>(null);
  const lastAppliedParamFenRef = useRef<string | null>(searchParams.get('fen'));

  toolRef.current = tool;
  placementRef.current = boardPlacement;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const rawParam = searchParams.get('fen');
    if (rawParam === lastAppliedParamFenRef.current) return;
    lastAppliedParamFenRef.current = rawParam;
    setIsEditingFen(false);
    setBoardPlacement(initialState.placement);
    setTurn(initialState.turn);
    setCastling(initialState.castling);
    setEpSquare(initialState.ep);
    setHalfmoveClock(initialState.halfmove);
    setFullmoveNumber(initialState.fullmove);
    setFenInput(initialState.normalizedFen);
    setUrlFenError(
      initialState.invalidParam
        ? 'Invalid ?fen= URL parameter — loaded the starting position instead.'
        : null
    );
  }, [searchParams, initialState]);

  const availableCastling = useMemo(
    () => getAvailableCastling(boardPlacement),
    [boardPlacement]
  );

  const effectiveCastling = useMemo(
    () => sanitizeCastling(castling, availableCastling),
    [castling, availableCastling]
  );

  const computedFen = useMemo(
    () =>
      buildFullFen(
        boardPlacement,
        turn,
        effectiveCastling,
        epSquare,
        halfmoveClock,
        fullmoveNumber
      ),
    [boardPlacement, turn, effectiveCastling, epSquare, halfmoveClock, fullmoveNumber]
  );

  useEffect(() => {
    if (!isEditingFen) {
      setFenInput(computedFen);
    }
  }, [computedFen, isEditingFen]);

  const activeFenForValidation = isEditingFen ? fenInput : computedFen;
  const validation = useMemo(
    () => validateEditorFen(activeFenForValidation),
    [activeFenForValidation]
  );

  const applyPlacementChange = useCallback((nextPlacement: string) => {
    placementRef.current = nextPlacement;
    setIsEditingFen(false);
    setBoardPlacement(nextPlacement);
    setEpSquare('-');
    setUrlFenError(null);
    const avail = getAvailableCastling(nextPlacement);
    setCastling((prev) => sanitizeCastling(prev, avail));
  }, []);

  const mutateSquare = useCallback(
    (key: Key, piece: CgPiece | null) => {
      const pieces = fenRead(placementRef.current);
      if (piece) {
        pieces.set(key, piece);
      } else {
        pieces.delete(key);
      }
      const nextPlacement = fenWrite(pieces);
      applyPlacementChange(nextPlacement);
    },
    [applyPlacementChange]
  );

  useEffect(() => {
    if (!containerRef.current) return;
    const cg = Chessground(containerRef.current, {
      fen: boardPlacement,
      orientation,
      coordinates: true,
      autoCastle: false,
      blockTouchScroll: true,
      disableContextMenu: true,
      animation: { enabled: false },
      highlight: { lastMove: false, check: false },
      drawable: { enabled: false, visible: false },
      movable: {
        free: true,
        color: tool.type === 'move' ? 'both' : undefined,
        showDests: false,
      },
      draggable: {
        enabled: tool.type === 'move',
        showGhost: true,
        deleteOnDropOff: true,
      },
      selectable: {
        enabled: tool.type === 'move',
      },
      events: {
        change: () => {
          const current = cgRef.current?.getFen();
          if (current !== undefined) {
            applyPlacementChange(current);
          }
        },
        select: (key) => {
          const activeTool = toolRef.current;
          if (activeTool.type === 'erase') {
            mutateSquare(key, null);
            cgRef.current?.selectSquare(null);
          } else if (activeTool.type === 'piece') {
            mutateSquare(key, {
              color: activeTool.color,
              role: activeTool.role,
            });
            cgRef.current?.selectSquare(null);
          }
        },
      },
    });
    cgRef.current = cg;

    let rafId = 0;
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            cancelAnimationFrame(rafId);
            rafId = requestAnimationFrame(() => {
              cgRef.current?.redrawAll();
            });
          })
        : null;
    if (ro && containerRef.current) {
      ro.observe(containerRef.current);
    }

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      cg.destroy();
      cgRef.current = null;
    };
    // Initialize Chessground once; subsequent updates sync via cg.set(...)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const cg = cgRef.current;
    if (!cg) return;
    const currentFen = cg.getFen();
    const isMoveMode = tool.type === 'move';
    cg.set({
      ...(currentFen !== boardPlacement ? { fen: boardPlacement } : {}),
      orientation,
      lastMove: undefined,
      selected: isMoveMode ? cg.state.selected : undefined,
      movable: {
        free: true,
        color: isMoveMode ? 'both' : undefined,
        showDests: false,
      },
      draggable: {
        enabled: isMoveMode,
        showGhost: true,
        deleteOnDropOff: true,
      },
      selectable: {
        enabled: isMoveMode,
      },
    });
  }, [boardPlacement, orientation, tool]);

  const resetPositionClocks = () => {
    setEpSquare('-');
    setHalfmoveClock(0);
    setFullmoveNumber(1);
    setUrlFenError(null);
  };

  const handleStartingPosition = () => {
    setIsEditingFen(false);
    resetPositionClocks();
    setBoardPlacement(START_PLACEMENT);
    setTurn('w');
    setCastling({ K: true, Q: true, k: true, q: true });
  };

  const handleClearBoard = () => {
    setIsEditingFen(false);
    resetPositionClocks();
    setBoardPlacement(EMPTY_PLACEMENT);
    setCastling({ K: false, Q: false, k: false, q: false });
  };

  const handleKingsOnly = () => {
    setIsEditingFen(false);
    resetPositionClocks();
    setBoardPlacement(KINGS_ONLY_PLACEMENT);
    setCastling({ K: false, Q: false, k: false, q: false });
  };

  const handleRandom960 = () => {
    const placement960 = generateChess960Placement();
    const avail = getAvailableCastling(placement960);
    setIsEditingFen(false);
    resetPositionClocks();
    setBoardPlacement(placement960);
    setTurn('w');
    setCastling(avail);
  };

  const handleFenInputChange = (value: string) => {
    setIsEditingFen(true);
    setFenInput(value);
    setUrlFenError(null);
    const parsed = parseFenString(value);
    if (parsed) {
      setBoardPlacement(parsed.placement);
      setTurn(parsed.turn);
      setCastling(parsed.castling);
      setEpSquare(parsed.ep);
      setHalfmoveClock(parsed.halfmove);
      setFullmoveNumber(parsed.fullmove);
    }
  };

  const handleFenInputBlur = () => {
    const parsed = parseFenString(fenInput);
    if (parsed && validateEditorFen(parsed.normalizedFen).valid) {
      setIsEditingFen(false);
      setFenInput(parsed.normalizedFen);
    }
  };

  const handleCopyFen = async () => {
    const targetFen = isEditingFen ? fenInput.trim() : computedFen;
    try {
      await navigator.clipboard.writeText(targetFen);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {
      // Fallback for restricted clipboard contexts
      setCopied(false);
    }
  };

  const exportFen = useMemo(() => {
    if (!validation.valid) return '';
    if (isEditingFen) {
      try {
        return new Chess(fenInput.trim()).fen();
      } catch {
        return computedFen;
      }
    }
    return computedFen;
  }, [validation.valid, isEditingFen, fenInput, computedFen]);

  const renderPaletteRow = (color: CgColor) => (
    <div
      className="grid grid-cols-6 gap-1.5 rounded-xl border border-border-subtle bg-surface-panel p-1.5"
      role="group"
      aria-label={`${color === 'white' ? 'White' : 'Black'} spare pieces`}
    >
      {PALETTE_ROLES.map(({ role, label, code }) => {
        const selected =
          tool.type === 'piece' && tool.color === color && tool.role === role;
        return (
          <button
            key={`${color}-${role}`}
            type="button"
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              cgRef.current?.dragNewPiece({ color, role }, e.nativeEvent, true);
            }}
            onClick={() => setTool({ type: 'piece', color, role })}
            aria-label={`Place ${color} ${label}`}
            aria-pressed={selected}
            title={`Place ${color} ${label} (click to tap-place, or drag onto board)`}
            className={`flex min-h-[44px] items-center justify-center rounded-lg border transition-colors cursor-pointer ${
              selected
                ? 'border-accent bg-accent-soft ring-2 ring-accent/35'
                : 'border-transparent bg-surface-elevated/70 hover:border-border-strong hover:bg-surface-hover'
            }`}
          >
            <PalettePieceGlyph
              color={color}
              role={role}
              code={code}
              pieceSet={prefs.pieceSet}
            />
          </button>
        );
      })}
    </div>
  );

  const topPaletteColor: CgColor = orientation === 'white' ? 'black' : 'white';
  const bottomPaletteColor: CgColor = orientation === 'white' ? 'white' : 'black';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-ink-primary sm:text-2xl">
            Board Editor
          </h1>
          <p className="text-xs sm:text-sm text-ink-secondary">
            Drag pieces freely, tap spare pieces to place, or paste a FEN to
            analyze, play vs bot, or challenge a friend.
          </p>
        </div>

        {/* Active Tool Indicator Pill */}
        <div className="inline-flex items-center gap-2 rounded-lg border border-border-subtle bg-surface-panel px-3 py-1.5 text-xs text-ink-secondary">
          <span className="font-medium text-ink-muted">Tool:</span>
          <span className="font-semibold text-ink-primary capitalize">
            {tool.type === 'move'
              ? 'Move / Drag'
              : tool.type === 'erase'
                ? 'Erase Square'
                : `Place ${tool.color} ${tool.role}`}
          </span>
        </div>
      </div>

      {urlFenError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300"
        >
          <span>{urlFenError}</span>
          <button
            type="button"
            onClick={() => setUrlFenError(null)}
            className="shrink-0 font-semibold hover:text-amber-200 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,520px)_1fr] lg:items-start">
        {/* Left Column: Palette + Interactive Board */}
        <div className="mx-auto w-full min-w-0 max-w-[520px] space-y-2.5">
          {renderPaletteRow(topPaletteColor)}

          {/* Board Container (overflow visible so dragging from palette isn't clipped; rounded-lg applied via cg-board border-radius) */}
          <div
            onContextMenu={(e) => {
              e.preventDefault();
              const key = cgRef.current?.getKeyAtDomPos([e.clientX, e.clientY]);
              if (key) {
                mutateSquare(key, null);
              }
            }}
            className={`relative aspect-square w-full rounded-lg border border-border-subtle shadow-lg board-interactive board-theme-${prefs.boardTheme} piece-set-${prefs.pieceSet} [&_.cg-wrap_cg-board]:rounded-lg`}
          >
            <div ref={containerRef} className="h-full w-full" />
          </div>

          {renderPaletteRow(bottomPaletteColor)}

          {/* Primary Interaction Mode Bar */}
          <div className="grid grid-cols-3 gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => setTool({ type: 'move' })}
              aria-pressed={tool.type === 'move'}
              className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                tool.type === 'move'
                  ? 'border-accent bg-accent text-white shadow-xs'
                  : 'border-border-subtle bg-surface-panel text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
              }`}
            >
              <MousePointer2 className="h-4 w-4 shrink-0" />
              <span>Move / Drag</span>
            </button>

            <button
              type="button"
              onClick={() => setTool({ type: 'erase' })}
              aria-pressed={tool.type === 'erase'}
              className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                tool.type === 'erase'
                  ? 'border-red-500 bg-red-500/15 text-red-400'
                  : 'border-border-subtle bg-surface-panel text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
              }`}
            >
              <Eraser className="h-4 w-4 shrink-0" />
              <span>Erase</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setOrientation((o) => (o === 'white' ? 'black' : 'white'))
              }
              className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-panel px-3 py-2 text-xs font-semibold text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
            >
              <RotateCw className="h-4 w-4 shrink-0" />
              <span>Flip Board</span>
            </button>
          </div>
          <p className="text-[11px] text-ink-muted text-center">
            Tip: Drag any piece off the board or right-click a square to remove it.
          </p>
        </div>

        {/* Right Column: Setup Controls, FEN, Validation & Launch Actions */}
        <div className="min-w-0 space-y-4">
          {/* Position Presets */}
          <section className="rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5 space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
              Board Presets
            </h2>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <button
                type="button"
                onClick={handleStartingPosition}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-2 text-xs font-medium text-ink-primary hover:border-accent hover:text-accent cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                <span>Starting Pos</span>
              </button>
              <button
                type="button"
                onClick={handleClearBoard}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-2 text-xs font-medium text-ink-primary hover:border-red-400/60 hover:text-red-400 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>Clear Board</span>
              </button>
              <button
                type="button"
                onClick={handleKingsOnly}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-2 text-xs font-medium text-ink-primary hover:border-accent hover:text-accent cursor-pointer"
              >
                <Crown className="h-3.5 w-3.5 shrink-0" />
                <span>Kings Only</span>
              </button>
              <button
                type="button"
                onClick={handleRandom960}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-2 text-xs font-medium text-ink-primary hover:border-accent hover:text-accent cursor-pointer"
              >
                <Shuffle className="h-3.5 w-3.5 shrink-0" />
                <span>Chess960</span>
              </button>
            </div>
          </section>

          {/* Side to Move & Castling Rights */}
          <section className="rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5 space-y-4">
            <div className="space-y-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                Side to Move
              </h2>
              <div className="grid grid-cols-2 gap-2 rounded-lg border border-border-subtle bg-surface-elevated p-1">
                <button
                  type="button"
                  onClick={() => {
                    setIsEditingFen(false);
                    setEpSquare('-');
                    setTurn('w');
                  }}
                  aria-pressed={turn === 'w'}
                  className={`flex min-h-[38px] items-center justify-center gap-2 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                    turn === 'w'
                      ? 'bg-surface-panel text-ink-primary shadow-xs ring-1 ring-border-subtle'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  <span className="h-3 w-3 rounded-sm border border-zinc-400 bg-white" />
                  <span>White to Move</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsEditingFen(false);
                    setEpSquare('-');
                    setTurn('b');
                  }}
                  aria-pressed={turn === 'b'}
                  className={`flex min-h-[38px] items-center justify-center gap-2 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                    turn === 'b'
                      ? 'bg-surface-panel text-ink-primary shadow-xs ring-1 ring-border-subtle'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  <span className="h-3 w-3 rounded-sm border border-zinc-600 bg-zinc-900" />
                  <span>Black to Move</span>
                </button>
              </div>
            </div>

            <div className="border-t border-border-subtle pt-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                  Castling Rights
                </h2>
                <span className="text-[11px] text-ink-muted">
                  Auto-verified by King/Rook placement
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(
                  [
                    { key: 'K', label: 'W O-O', title: 'White Kingside (e1 + h1)' },
                    { key: 'Q', label: 'W O-O-O', title: 'White Queenside (e1 + a1)' },
                    { key: 'k', label: 'B O-O', title: 'Black Kingside (e8 + h8)' },
                    { key: 'q', label: 'B O-O-O', title: 'Black Queenside (e8 + a8)' },
                  ] as const
                ).map(({ key, label, title }) => {
                  const enabled = availableCastling[key];
                  const checked = effectiveCastling[key];
                  return (
                    <label
                      key={key}
                      title={title}
                      className={`flex min-h-[40px] items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                        enabled
                          ? 'border-border-subtle bg-surface-elevated text-ink-primary hover:border-border-strong cursor-pointer'
                          : 'border-border-subtle/50 bg-surface-bg text-ink-muted opacity-50 cursor-not-allowed'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!enabled}
                        onChange={(e) => {
                          setIsEditingFen(false);
                          setCastling((prev) => ({
                            ...prev,
                            [key]: e.target.checked,
                          }));
                        }}
                        className="h-4 w-4 rounded border-border-strong accent-[#81b64c] cursor-pointer disabled:cursor-not-allowed"
                      />
                      <span>{label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Live FEN Input + Validation */}
          <section className="rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="board-editor-fen"
                className="text-xs font-semibold uppercase tracking-wider text-ink-muted"
              >
                FEN String
              </label>

              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  validation.valid
                    ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                    : 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                }`}
              >
                {validation.valid ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>{validation.reason}</span>
              </span>
            </div>

            <div className="flex gap-2">
              <input
                id="board-editor-fen"
                type="text"
                value={fenInput}
                onChange={(e) => handleFenInputChange(e.target.value)}
                onBlur={handleFenInputBlur}
                spellCheck={false}
                autoComplete="off"
                placeholder="Paste or edit FEN..."
                className="min-w-0 flex-1 rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 font-mono text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleCopyFen()}
                className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-semibold text-ink-primary hover:bg-surface-hover cursor-pointer"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy FEN</span>
                  </>
                )}
              </button>
            </div>
          </section>

          {/* 1-Click Launch Actions */}
          <section className="rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5 space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
              Continue From Position
            </h2>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <button
                type="button"
                disabled={!validation.valid}
                onClick={() =>
                  navigate(`/review?fen=${encodeURIComponent(exportFen)}`)
                }
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-xs font-bold text-white transition-colors hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <SearchCheck className="h-4 w-4 shrink-0" />
                <span>Analyze Position</span>
              </button>

              <button
                type="button"
                disabled={!validation.valid}
                onClick={() =>
                  navigate(`/bot?fen=${encodeURIComponent(exportFen)}`)
                }
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-border-subtle bg-surface-elevated px-4 py-2.5 text-xs font-bold text-ink-primary transition-colors hover:border-accent hover:text-accent disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <Bot className="h-4 w-4 shrink-0" />
                <span>Play vs Bot from Here</span>
              </button>

              <button
                type="button"
                disabled={!validation.valid || validation.isGameOver}
                title={
                  validation.isGameOver
                    ? 'Challenges cannot start from an already finished position'
                    : undefined
                }
                onClick={() =>
                  navigate(`/?customFen=${encodeURIComponent(exportFen)}`)
                }
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-border-subtle bg-surface-elevated px-4 py-2.5 text-xs font-bold text-ink-primary transition-colors hover:border-accent hover:text-accent disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <Swords className="h-4 w-4 shrink-0" />
                <span>Challenge Friend (Custom Odds)</span>
              </button>
            </div>
            {!validation.valid ? (
              <p className="text-[11px] text-amber-400">
                Fix the position issue above ({validation.reason}) to enable
                analysis, bot play, or friend challenges.
              </p>
            ) : validation.isGameOver ? (
              <p className="text-[11px] text-amber-400">
                Position is already game over (checkmate, stalemate, or
                insufficient material) — analysis is available, but friend
                challenges require an active starting position.
              </p>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
