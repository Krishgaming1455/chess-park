import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Chess } from 'chess.js';
import type { Key } from 'chessground/types';
import {
  BookOpen,
  Check,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  GraduationCap,
  Loader2,
  RotateCw,
  Search,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ChessBoard } from '../components/ChessBoard';
import { coachVoice, sanToSpoken } from '../services/coachVoice';
import { usePreferences } from '../store/preferences';
import {
  exportOpeningPgn,
  getBookContinuations,
  getOpeningFens,
  getStarterOpenings,
  identifyOpening,
  importPgn,
  loadEcoDataset,
  searchOpenings,
  type EcoDataset,
  type EcoOpening,
} from '../openings/ecoDataset';

const ECO_PREFIXES = ['', 'A', 'B', 'C', 'D', 'E'] as const;

export function OpeningsPage() {
  const { prefs, setTutorVoiceEnabled } = usePreferences();
  const [dataset, setDataset] = useState<EcoDataset | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [ecoPrefix, setEcoPrefix] = useState<string>('');
  const [selectedOpening, setSelectedOpening] = useState<EcoOpening | null>(
    null
  );
  const [customMoves, setCustomMoves] = useState<string[] | null>(null);
  const [ply, setPly] = useState(0);
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');

  const [showPgnImport, setShowPgnImport] = useState(false);
  const [pgnText, setPgnText] = useState('');
  const [pgnError, setPgnError] = useState<string | null>(null);
  const [copiedPgn, setCopiedPgn] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadEcoDataset()
      .then((ds) => {
        if (cancelled) return;
        setDataset(ds);
        const starters = getStarterOpenings(ds);
        if (starters.length > 0) {
          setSelectedOpening(starters[0].opening);
          setPly(starters[0].opening.moves.length);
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
  }, []);

  const starters = useMemo(
    () => (dataset ? getStarterOpenings(dataset) : []),
    [dataset]
  );

  const searchResults = useMemo(() => {
    if (!dataset) return [];
    return searchOpenings(dataset, query, {
      ecoPrefix: ecoPrefix || undefined,
      limit: 50,
    });
  }, [dataset, query, ecoPrefix]);

  const activeMoves = useMemo(
    () => customMoves ?? selectedOpening?.moves ?? [],
    [customMoves, selectedOpening]
  );

  const fens = useMemo(() => getOpeningFens(activeMoves), [activeMoves]);
  const clampedPly = Math.min(ply, activeMoves.length);
  const currentFen =
    fens[clampedPly] ??
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const turnColor: 'white' | 'black' =
    currentFen.split(' ')[1] === 'b' ? 'black' : 'white';

  const currentMovesPrefix = useMemo(
    () => activeMoves.slice(0, clampedPly),
    [activeMoves, clampedPly]
  );

  const identified = useMemo(
    () => (dataset ? identifyOpening(dataset, currentMovesPrefix) : null),
    [dataset, currentMovesPrefix]
  );

  const continuations = useMemo(
    () => (dataset ? getBookContinuations(dataset, currentMovesPrefix) : []),
    [dataset, currentMovesPrefix]
  );

  const lastMove: [Key, Key] | undefined = useMemo(() => {
    if (clampedPly === 0) return undefined;
    try {
      const chess = new Chess();
      let last: { from: string; to: string } | null = null;
      for (let i = 0; i < clampedPly; i++) {
        const m = chess.move(activeMoves[i]);
        if (m) last = m;
      }
      return last ? [last.from as Key, last.to as Key] : undefined;
    } catch {
      return undefined;
    }
  }, [activeMoves, clampedPly]);

  useEffect(() => {
    coachVoice.setEnabled(prefs.tutorVoiceEnabled);
  }, [prefs.tutorVoiceEnabled]);

  useEffect(() => {
    return () => {
      coachVoice.stop();
    };
  }, []);

  const speakOpeningMove = (
    san: string | undefined,
    opening?: EcoOpening | null,
    nextContinuations?: { move: string }[]
  ) => {
    if (!prefs.tutorVoiceEnabled) return;
    const parts: string[] = [];
    if (san) {
      parts.push(sanToSpoken(san));
    } else if (opening) {
      parts.push(`${opening.name}.`);
    }
    if (nextContinuations && nextContinuations.length > 0) {
      const top = nextContinuations
        .slice(0, 2)
        .map((c) => sanToSpoken(c.move))
        .join(' or ');
      parts.push(`Book continuations: ${top}.`);
    }
    if (parts.length > 0) {
      coachVoice.speak(parts.join(' '));
    }
  };

  const selectOpening = (
    opening: EcoOpening,
    recommendedSide?: 'w' | 'b'
  ) => {
    setSelectedOpening(opening);
    setCustomMoves(null);
    setPly(opening.moves.length);
    if (recommendedSide) {
      setOrientation(recommendedSide === 'b' ? 'black' : 'white');
    }
    if (prefs.tutorVoiceEnabled && dataset) {
      const conts = getBookContinuations(dataset, opening.moves);
      speakOpeningMove(undefined, opening, conts);
    }
  };

  const handleStepPly = (nextPly: number) => {
    const clamped = Math.max(0, Math.min(activeMoves.length, nextPly));
    setPly(clamped);
    if (prefs.tutorVoiceEnabled && dataset) {
      const san = clamped > 0 ? activeMoves[clamped - 1] : undefined;
      const conts = getBookContinuations(
        dataset,
        activeMoves.slice(0, clamped)
      );
      speakOpeningMove(san, clamped === 0 ? selectedOpening : undefined, conts);
    }
  };

  const handleBranchMove = (san: string) => {
    const nextMoves = [...currentMovesPrefix, san];
    setCustomMoves(nextMoves);
    setPly(nextMoves.length);
    if (prefs.tutorVoiceEnabled && dataset) {
      const conts = getBookContinuations(dataset, nextMoves);
      speakOpeningMove(san, undefined, conts);
    }
  };

  const handleImportPgn = () => {
    if (!dataset) return;
    setPgnError(null);
    try {
      const res = importPgn(pgnText, dataset);
      if (!res.ok) {
        setPgnError(res.error);
        return;
      }
      if (res.moves.length === 0) {
        setPgnError('No valid moves found in PGN.');
        return;
      }
      setCustomMoves(res.moves);
      if (res.opening) {
        setSelectedOpening(res.opening);
      }
      setPly(res.moves.length);
      setShowPgnImport(false);
    } catch (err) {
      setPgnError(err instanceof Error ? err.message : 'Invalid PGN.');
    }
  };

  const handleCopyPgn = async () => {
    if (!selectedOpening) return;
    const pgn = exportOpeningPgn(
      identified ?? selectedOpening,
      customMoves ?? undefined
    );
    try {
      await navigator.clipboard.writeText(pgn);
      setCopiedPgn(true);
      window.setTimeout(() => setCopiedPgn(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-border-subtle bg-surface-panel p-8 text-center">
        <Loader2 className="mx-auto h-6 w-6 animate-spin text-accent" />
        <p className="mt-3 text-sm text-ink-secondary">
          Loading ECO opening book...
        </p>
      </div>
    );
  }

  if (error || !dataset) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-border-subtle bg-surface-panel p-8 text-center text-sm text-red-400">
        {error ?? 'Failed to load opening dataset.'}
      </div>
    );
  }

  const displayOpening = identified ?? selectedOpening;

  return (
    <div className="space-y-6">
      {/* Header + Starter Openings */}
      <section className="rounded-xl border border-border-subtle bg-surface-panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <BookOpen className="h-5 w-5 text-accent" />
            <div>
              <h1 className="text-lg font-bold text-ink-primary">
                Opening Explorer
              </h1>
              <p className="text-xs text-ink-secondary">
                {dataset.openings.length.toLocaleString()} ECO lines (CC0-1.0)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                const next = !prefs.tutorVoiceEnabled;
                setTutorVoiceEnabled(next);
                coachVoice.setEnabled(next);
                if (next) {
                  coachVoice.prime();
                  if (displayOpening) {
                    coachVoice.speak(
                      `Tutor voice enabled. ${displayOpening.name}.`,
                      true
                    );
                  }
                } else {
                  coachVoice.stop();
                }
              }}
              disabled={!coachVoice.isSupported()}
              aria-label="Toggle Tutor Voice"
              title="Toggle Tutor Voice"
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 ${
                prefs.tutorVoiceEnabled
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
              }`}
            >
              {prefs.tutorVoiceEnabled ? (
                <Volume2 className="h-3.5 w-3.5" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" />
              )}
              <span>Voice</span>
            </button>
            <button
              type="button"
              onClick={() => setShowPgnImport((v) => !v)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5" />
              Import PGN
            </button>
            {displayOpening && (
              <>
                <button
                  type="button"
                  onClick={() => void handleCopyPgn()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
                >
                  {copiedPgn ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-accent" />
                      Copied PGN
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Export PGN
                    </>
                  )}
                </button>
                <Link
                  to={`/trainer?eco=${encodeURIComponent(displayOpening.eco)}&id=${encodeURIComponent(displayOpening.id)}`}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover"
                >
                  <GraduationCap className="h-4 w-4" />
                  Practice in Trainer
                </Link>
              </>
            )}
          </div>
        </div>

        {showPgnImport && (
          <div className="space-y-2 rounded-lg border border-border-subtle bg-surface-elevated p-3">
            <textarea
              rows={2}
              value={pgnText}
              onChange={(e) => setPgnText(e.target.value)}
              placeholder="Paste PGN moves (e.g. 1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6)"
              className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-xs text-ink-primary focus:border-accent focus:outline-none"
            />
            {pgnError && <p className="text-xs text-red-400">{pgnError}</p>}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowPgnImport(false)}
                className="rounded-md px-3 py-1.5 text-xs text-ink-secondary hover:text-ink-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleImportPgn}
                className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer"
              >
                Load Line
              </button>
            </div>
          </div>
        )}

        <div>
          <p className="mb-2 text-xs font-medium text-ink-muted">
            Starter Openings
          </p>
          <div className="flex flex-wrap gap-2">
            {starters.map((s) => {
              const active = selectedOpening?.id === s.opening.id && !customMoves;
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => selectOpening(s.opening, s.recommendedSide)}
                  className={`inline-flex min-h-[38px] items-center rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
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
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,520px)_1fr] lg:items-start">
        {/* Board + Line Controls */}
        <div className="mx-auto w-full min-w-0 max-w-[520px] space-y-3">
          <ChessBoard
            fen={currentFen}
            orientation={orientation}
            turnColor={turnColor}
            lastMove={lastMove}
          />

          <div className="rounded-xl border border-border-subtle bg-surface-panel p-4 space-y-3 min-w-0">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <span className="mr-2 rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-bold text-accent">
                  {displayOpening?.eco ?? '—'}
                </span>
                <span className="text-sm font-semibold text-ink-primary break-words">
                  {displayOpening?.name ?? 'Starting Position'}
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  setOrientation((o) => (o === 'white' ? 'black' : 'white'))
                }
                aria-label="Flip board"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary cursor-pointer"
              >
                <RotateCw className="h-4 w-4" />
              </button>
            </div>

            {/* Ply Navigation */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleStepPly(0)}
                disabled={clampedPly === 0}
                aria-label="First move"
                className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-primary disabled:opacity-40 cursor-pointer"
              >
                <ChevronFirst className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => handleStepPly(clampedPly - 1)}
                disabled={clampedPly === 0}
                aria-label="Previous move"
                className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-primary disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => handleStepPly(clampedPly + 1)}
                disabled={clampedPly >= activeMoves.length}
                aria-label="Next move"
                className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-primary disabled:opacity-40 cursor-pointer"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => handleStepPly(activeMoves.length)}
                disabled={clampedPly >= activeMoves.length}
                aria-label="Last move"
                className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-primary disabled:opacity-40 cursor-pointer"
              >
                <ChevronLast className="h-4 w-4" />
              </button>
            </div>

            {/* Moves Pills */}
            <div className="flex flex-wrap gap-1.5 text-xs tabular-nums">
              {activeMoves.map((san, idx) => {
                const movePly = idx + 1;
                const active = clampedPly === movePly;
                return (
                  <button
                    key={`${idx}-${san}`}
                    type="button"
                    onClick={() => handleStepPly(movePly)}
                    className={`min-h-[34px] rounded px-2.5 py-1 cursor-pointer ${
                      active
                        ? 'bg-accent text-white font-semibold'
                        : 'bg-surface-elevated text-ink-primary hover:bg-surface-hover'
                    }`}
                  >
                    {idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ` : ''}
                    {san}
                  </button>
                );
              })}
            </div>

            {/* Book Continuations */}
            {continuations.length > 0 && (
              <div className="border-t border-border-subtle pt-3">
                <p className="mb-1.5 text-[11px] font-medium text-ink-muted">
                  Book Continuations
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {continuations.slice(0, 8).map((c) => (
                    <button
                      key={c.move}
                      type="button"
                      onClick={() => handleBranchMove(c.move)}
                      className="min-h-[36px] rounded-md border border-border-subtle bg-surface-elevated px-2.5 py-1 text-xs font-medium text-ink-primary hover:border-accent hover:text-accent cursor-pointer"
                    >
                      {c.move}{' '}
                      <span className="text-[10px] text-ink-muted">
                        ({c.openings.length})
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Search & Directory */}
        <div className="min-w-0 rounded-xl border border-border-subtle bg-surface-panel">
          <div className="space-y-3 border-b border-border-subtle p-4">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by ECO (e.g. C50), name (Sicilian), or moves (1. e4 c5)..."
                className="w-full rounded-lg border border-border-subtle bg-surface-bg py-2 pl-9 pr-3 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ECO_PREFIXES.map((prefix) => (
                <button
                  key={prefix || 'all'}
                  type="button"
                  onClick={() => setEcoPrefix(prefix)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                    ecoPrefix === prefix
                      ? 'bg-accent text-white'
                      : 'bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {prefix ? `ECO ${prefix}` : 'All'}
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-[480px] divide-y divide-border-subtle overflow-y-auto">
            {searchResults.length === 0 ? (
              <div className="p-6 text-center text-xs text-ink-muted">
                No matching openings found.
              </div>
            ) : (
              searchResults.map((op) => {
                const active = selectedOpening?.id === op.id && !customMoves;
                return (
                  <button
                    key={op.id}
                    type="button"
                    onClick={() => selectOpening(op)}
                    className={`w-full px-4 py-3 text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-accent-soft'
                        : 'hover:bg-surface-elevated/70'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="rounded border border-border-subtle bg-surface-elevated px-1.5 py-0.5 text-[11px] font-bold text-accent">
                        {op.eco}
                      </span>
                      <span className="truncate text-sm font-medium text-ink-primary">
                        {op.name}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-xs text-ink-muted">
                      {op.pgn}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
