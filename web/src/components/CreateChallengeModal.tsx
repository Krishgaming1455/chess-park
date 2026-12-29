import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, ExternalLink, Shuffle, Swords, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Chess, validateFen } from 'chess.js';
import { generateChess960Fen } from '../chess/chess960';
import { ApiError, api } from '../services/api';
import type {
  ChallengeSummary,
  ColorPref,
  TimeControl,
} from '../types/contracts';

const TIME_CONTROLS: { value: TimeControl; label: string; category: string }[] = [
  { value: '1+0', label: '1+0', category: 'Bullet' },
  { value: '3+0', label: '3+0', category: 'Blitz' },
  { value: '5+0', label: '5+0', category: 'Blitz' },
  { value: '10+0', label: '10+0', category: 'Rapid' },
  { value: '15+10', label: '15+10', category: 'Rapid' },
  { value: 'unlimited', label: 'Unlimited', category: 'Casual' },
];

const COLOR_PREFS: { value: ColorPref; label: string }[] = [
  { value: 'random', label: 'Random' },
  { value: 'white', label: 'White' },
  { value: 'black', label: 'Black' },
];

const PIECE_ODDS_PRESETS: {
  id: string;
  label: string;
  shortLabel: string;
  fen: string;
}[] = [
  { id: 'none', label: 'Standard (Equal Pieces)', shortLabel: '', fen: '' },
  {
    id: 'w_pawn',
    label: 'White gives Pawn odds (no f2)',
    shortLabel: 'W -Pawn',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPP1PP/RNBQKBNR w KQkq - 0 1',
  },
  {
    id: 'b_pawn',
    label: 'Black gives Pawn odds (no f7)',
    shortLabel: 'B -Pawn',
    fen: 'rnbqkbnr/ppppp1pp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  },
  {
    id: 'w_knight',
    label: 'White gives Knight odds (no Nb1)',
    shortLabel: 'W -Knight',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/R1BQKBNR w KQkq - 0 1',
  },
  {
    id: 'b_knight',
    label: 'Black gives Knight odds (no Nb8)',
    shortLabel: 'B -Knight',
    fen: 'r1bqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  },
  {
    id: 'w_rook',
    label: 'White gives Rook odds (no Ra1)',
    shortLabel: 'W -Rook',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/1NBQKBNR w Kkq - 0 1',
  },
  {
    id: 'b_rook',
    label: 'Black gives Rook odds (no Ra8)',
    shortLabel: 'B -Rook',
    fen: '1nbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQk - 0 1',
  },
  {
    id: 'w_queen',
    label: 'White gives Queen odds (no Qd1)',
    shortLabel: 'W -Queen',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNB1KBNR w KQkq - 0 1',
  },
  {
    id: 'b_queen',
    label: 'Black gives Queen odds (no Qd8)',
    shortLabel: 'B -Queen',
    fen: 'rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  },
  { id: 'chess960', label: 'Chess960 (Fischer Random)', shortLabel: 'Chess960', fen: '' },
  { id: 'custom', label: 'Custom FEN Position...', shortLabel: 'Custom FEN', fen: '' },
];

const TIME_ODDS_OPTIONS: { label: string; ms: number | null }[] = [
  { label: 'Default', ms: null },
  { label: '1 min', ms: 60_000 },
  { label: '2 min', ms: 120_000 },
  { label: '3 min', ms: 180_000 },
  { label: '5 min', ms: 300_000 },
  { label: '10 min', ms: 600_000 },
  { label: '15 min', ms: 900_000 },
  { label: '20 min', ms: 1_200_000 },
];

function validateChallengeCustomFen(raw: string): {
  valid: boolean;
  normalizedFen: string;
  error: string | null;
} {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) {
    return {
      valid: false,
      normalizedFen: '',
      error: 'Enter a valid FEN string or choose another preset.',
    };
  }
  const candidate = trimmed.split(' ').length === 4 ? `${trimmed} 0 1` : trimmed;
  const check = validateFen(candidate);
  if (!check.ok) {
    return {
      valid: false,
      normalizedFen: '',
      error: check.error?.replace(/^Invalid FEN:\s*/i, '') || 'Invalid FEN string.',
    };
  }
  try {
    const chess = new Chess(candidate);
    const activeColor = chess.turn();
    const oppColor = activeColor === 'w' ? 'b' : 'w';
    const oppKings = chess.findPiece({ type: 'k', color: oppColor });
    if (oppKings.length === 1 && chess.isAttacked(oppKings[0], activeColor)) {
      return {
        valid: false,
        normalizedFen: '',
        error: `${oppColor === 'w' ? 'White' : 'Black'} king cannot already be in check.`,
      };
    }
    if (chess.isGameOver()) {
      return {
        valid: false,
        normalizedFen: '',
        error: 'Starting position is already game over.',
      };
    }
    return { valid: true, normalizedFen: chess.fen(), error: null };
  } catch {
    return { valid: false, normalizedFen: '', error: 'Invalid chess position.' };
  }
}

interface CreateChallengeModalProps {
  open: boolean;
  onClose: () => void;
  onCreated?: (challenge: ChallengeSummary) => void;
  initialTargetUsername?: string | null;
  initialCustomFen?: string | null;
}

export function CreateChallengeModal({
  open,
  onClose,
  onCreated,
  initialTargetUsername,
  initialCustomFen,
}: CreateChallengeModalProps) {
  const navigate = useNavigate();
  const [timeControl, setTimeControl] = useState<TimeControl>('5+0');
  const [rated, setRated] = useState(true);
  const [colorPref, setColorPref] = useState<ColorPref>('random');
  const [isPublic, setIsPublic] = useState(true);
  const [targetUsername, setTargetUsername] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [privateChallenge, setPrivateChallenge] =
    useState<ChallengeSummary | null>(null);
  const [copied, setCopied] = useState(false);
  const [showOdds, setShowOdds] = useState(false);
  const [pieceOddsId, setPieceOddsId] = useState('none');
  const [customFen, setCustomFen] = useState('');
  const [chess960Info, setChess960Info] = useState<{ index: number; fen: string }>(() =>
    generateChess960Fen()
  );
  const [whiteTimeMs, setWhiteTimeMs] = useState<number | null>(null);
  const [blackTimeMs, setBlackTimeMs] = useState<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (open) {
      const target = (initialTargetUsername ?? '').trim();
      setTargetUsername(target);
      setIsPublic(!target);
      setError(null);
      const prefillFen = (initialCustomFen ?? '').trim();
      if (prefillFen) {
        setShowOdds(true);
        setPieceOddsId('custom');
        setCustomFen(prefillFen);
      }
    } else {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      setError(null);
      setPrivateChallenge(null);
      setCopied(false);
    }
  }, [open, initialTargetUsername, initialCustomFen]);

  if (!open) return null;

  const trimmedTarget = targetUsername.trim();
  const effectiveIsPublic = trimmedTarget ? false : isPublic;
  const isUnlimited = timeControl === 'unlimited';
  const selectedPreset = PIECE_ODDS_PRESETS.find((p) => p.id === pieceOddsId);
  const customFenCheck =
    pieceOddsId === 'custom'
      ? validateChallengeCustomFen(customFen)
      : { valid: true, normalizedFen: '', error: null };
  const resolvedFen =
    pieceOddsId === 'custom'
      ? customFenCheck.normalizedFen
      : pieceOddsId === 'chess960'
        ? chess960Info.fen
        : (selectedPreset?.fen ?? '');
  const hasTimeOdds =
    !isUnlimited && (whiteTimeMs !== null || blackTimeMs !== null);
  const hasAnyOdds = Boolean(resolvedFen) || pieceOddsId === 'custom' || hasTimeOdds;
  const effectiveRated = isUnlimited || hasAnyOdds ? false : rated;

  const selectChess960Preset = () => {
    const next = generateChess960Fen();
    setChess960Info(next);
    setPieceOddsId('chess960');
  };

  const buildOddsLabel = () => {
    const parts: string[] = [];
    if (pieceOddsId === 'chess960' && resolvedFen) {
      parts.push(`Chess960 #${chess960Info.index}`);
    } else if (selectedPreset?.shortLabel && resolvedFen) {
      parts.push(selectedPreset.shortLabel);
    }
    if (hasTimeOdds) {
      const wLabel = whiteTimeMs ? `${Math.round(whiteTimeMs / 60_000)}m` : timeControl;
      const bLabel = blackTimeMs ? `${Math.round(blackTimeMs / 60_000)}m` : timeControl;
      parts.push(`W ${wLabel} / B ${bLabel}`);
    }
    return parts.join(' · ') || undefined;
  };

  const resetAndClose = () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setError(null);
    setPrivateChallenge(null);
    setTargetUsername('');
    setCopied(false);
    setShowOdds(false);
    setPieceOddsId('none');
    setCustomFen('');
    setWhiteTimeMs(null);
    setBlackTimeMs(null);
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (pieceOddsId === 'custom' && !customFenCheck.valid) {
      setShowOdds(true);
      setError(customFenCheck.error ?? 'Invalid custom FEN.');
      return;
    }
    setSubmitting(true);
    try {
      const oddsLabel = buildOddsLabel();
      const challenge = await api.createChallenge({
        timeControl,
        rated: effectiveRated,
        colorPref,
        isPublic: effectiveIsPublic,
        ...(trimmedTarget ? { targetUsername: trimmedTarget } : {}),
        ...(resolvedFen ? { initialFen: resolvedFen } : {}),
        ...(hasTimeOdds && whiteTimeMs ? { whiteTimeMs } : {}),
        ...(hasTimeOdds && blackTimeMs ? { blackTimeMs } : {}),
        ...(oddsLabel ? { oddsLabel } : {}),
      });
      onCreated?.(challenge);
      if (effectiveIsPublic) {
        resetAndClose();
      } else {
        setPrivateChallenge(challenge);
      }
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Failed to create challenge.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const inviteUrl = privateChallenge
    ? `${window.location.origin}/challenge/${privateChallenge.id}`
    : '';

  const handleCopy = async () => {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 2000);
    } catch {
      // Fallback ignored
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-challenge-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) resetAndClose();
      }}
    >
      <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-xl border border-border-subtle bg-surface-panel shadow-2xl">
        <div className="flex items-center justify-between border-b border-border-subtle px-5 py-4">
          <div className="flex items-center gap-2">
            <Swords className="h-5 w-5 text-accent" />
            <h2
              id="create-challenge-title"
              className="text-base font-semibold text-ink-primary"
            >
              Create a Game
            </h2>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {privateChallenge ? (
          <div className="space-y-4 p-5">
            <p className="text-sm text-ink-secondary">
              {privateChallenge.targetUsername ? (
                <>
                  Direct challenge sent to{' '}
                  <strong className="text-ink-primary">
                    {privateChallenge.targetUsername}
                  </strong>
                  ! They got a live notification and popup, or you can share
                  this invite link:
                </>
              ) : (
                'Share this private invite link with your opponent. Once they accept, the game begins automatically.'
              )}
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={inviteUrl}
                className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-xs text-ink-primary"
              />
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-accent" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </>
                )}
              </button>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={resetAndClose}
                className="rounded-lg border border-border-subtle px-4 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-hover cursor-pointer"
              >
                Done
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = privateChallenge.id;
                  resetAndClose();
                  navigate(`/challenge/${id}`);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer"
              >
                <span>Wait on Invite Page</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5 p-5">
            <div>
              <label className="mb-2 block text-xs font-medium text-ink-secondary">
                Time Control
              </label>
              <div className="grid grid-cols-3 gap-2">
                {TIME_CONTROLS.map((tc) => {
                  const active = timeControl === tc.value;
                  return (
                    <button
                      key={tc.value}
                      type="button"
                      onClick={() => setTimeControl(tc.value)}
                      className={`rounded-lg border px-3 py-2 text-center transition-colors cursor-pointer ${
                        active
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-border-subtle bg-surface-elevated text-ink-primary hover:bg-surface-hover'
                      }`}
                    >
                      <div className="text-sm font-semibold">{tc.label}</div>
                      <div className="text-[10px] text-ink-muted">
                        {tc.category}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="mb-2 block text-xs font-medium text-ink-secondary">
                  Mode
                </label>
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-surface-elevated p-1">
                  <button
                    type="button"
                    disabled={isUnlimited || hasAnyOdds}
                    onClick={() => setRated(true)}
                    className={`rounded-md py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                      effectiveRated
                        ? 'bg-surface-panel text-ink-primary shadow-xs'
                        : 'text-ink-secondary'
                    }`}
                  >
                    Rated
                  </button>
                  <button
                    type="button"
                    onClick={() => setRated(false)}
                    className={`rounded-md py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      !effectiveRated
                        ? 'bg-surface-panel text-ink-primary shadow-xs'
                        : 'text-ink-secondary'
                    }`}
                  >
                    Casual
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-2 block text-xs font-medium text-ink-secondary">
                  Visibility
                </label>
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-surface-elevated p-1">
                  <button
                    type="button"
                    disabled={Boolean(trimmedTarget)}
                    onClick={() => setIsPublic(true)}
                    className={`rounded-md py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                      effectiveIsPublic
                        ? 'bg-surface-panel text-ink-primary shadow-xs'
                        : 'text-ink-secondary'
                    }`}
                  >
                    Public
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(trimmedTarget)}
                    onClick={() => setIsPublic(false)}
                    className={`rounded-md py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                      !effectiveIsPublic
                        ? 'bg-surface-panel text-ink-primary shadow-xs'
                        : 'text-ink-secondary'
                    }`}
                  >
                    {trimmedTarget ? 'Direct' : 'Private'}
                  </button>
                </div>
              </div>
            </div>

            <div>
              <label className="mb-2 block text-xs font-medium text-ink-secondary">
                Play As
              </label>
              <div className="grid grid-cols-3 gap-2">
                {COLOR_PREFS.map((c) => {
                  const active = colorPref === c.value;
                  return (
                    <button
                      key={c.value}
                      type="button"
                      onClick={() => setColorPref(c.value)}
                      className={`rounded-lg border py-2 text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                      }`}
                    >
                      {c.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rounded-lg border border-border-subtle bg-surface-bg/60 p-3">
              <button
                type="button"
                onClick={() => setShowOdds((v) => !v)}
                className="flex w-full items-center justify-between text-xs font-medium text-ink-primary cursor-pointer"
              >
                <span>Custom Odds / Handicap (e.g. 2300 vs 600)</span>
                <span className="text-[11px] text-accent">
                  {showOdds ? 'Hide' : hasAnyOdds ? 'Active' : 'Configure'}
                </span>
              </button>

              {showOdds && (
                <div className="mt-3 space-y-3 border-t border-border-subtle pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={selectChess960Preset}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        pieceOddsId === 'chess960'
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-border-subtle bg-surface-panel text-ink-primary hover:bg-surface-hover'
                      }`}
                    >
                      <Shuffle className="h-3.5 w-3.5" />
                      <span>Chess960 (Fischer Random)</span>
                    </button>
                    {pieceOddsId === 'chess960' && (
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-mono font-semibold text-ink-secondary">
                          #{chess960Info.index}
                        </span>
                        <button
                          type="button"
                          onClick={selectChess960Preset}
                          className="rounded-md border border-border-subtle bg-surface-panel px-2 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                        >
                          Randomize (#)
                        </button>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-ink-secondary">
                      Piece Handicap / Variant (Casual / Unrated)
                    </label>
                    <select
                      value={pieceOddsId}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === 'chess960') {
                          selectChess960Preset();
                        } else {
                          setPieceOddsId(val);
                        }
                      }}
                      className="w-full rounded-lg border border-border-subtle bg-surface-panel px-2.5 py-1.5 text-xs text-ink-primary focus:border-accent focus:outline-none"
                    >
                      {PIECE_ODDS_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {pieceOddsId === 'custom' && (
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-ink-secondary">
                        Custom Starting FEN
                      </label>
                      <input
                        type="text"
                        value={customFen}
                        onChange={(e) => {
                          setCustomFen(e.target.value);
                          setError(null);
                        }}
                        placeholder="rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
                        className="w-full rounded-lg border border-border-subtle bg-surface-panel px-2.5 py-1.5 text-xs font-mono text-ink-primary focus:border-accent focus:outline-none"
                      />
                      {!customFenCheck.valid && customFenCheck.error && (
                        <p className="mt-1 text-[11px] text-amber-400">
                          {customFenCheck.error}
                        </p>
                      )}
                    </div>
                  )}

                  {!isUnlimited && (
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-ink-secondary">
                          White Clock
                        </label>
                        <select
                          value={whiteTimeMs ?? ''}
                          onChange={(e) =>
                            setWhiteTimeMs(
                              e.target.value ? Number(e.target.value) : null
                            )
                          }
                          className="w-full rounded-lg border border-border-subtle bg-surface-panel px-2 py-1.5 text-xs text-ink-primary focus:border-accent focus:outline-none"
                        >
                          {TIME_ODDS_OPTIONS.map((opt) => (
                            <option
                              key={opt.label}
                              value={opt.ms ?? ''}
                            >
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-ink-secondary">
                          Black Clock
                        </label>
                        <select
                          value={blackTimeMs ?? ''}
                          onChange={(e) =>
                            setBlackTimeMs(
                              e.target.value ? Number(e.target.value) : null
                            )
                          }
                          className="w-full rounded-lg border border-border-subtle bg-surface-panel px-2 py-1.5 text-xs text-ink-primary focus:border-accent focus:outline-none"
                        >
                          {TIME_ODDS_OPTIONS.map((opt) => (
                            <option
                              key={opt.label}
                              value={opt.ms ?? ''}
                            >
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-ink-secondary">
                Direct Challenge Player (optional)
              </label>
              <input
                type="text"
                value={targetUsername}
                onChange={(e) => setTargetUsername(e.target.value)}
                placeholder="Username (leave blank for public/link)"
                className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
            >
              {submitting
                ? 'Creating...'
                : trimmedTarget
                  ? `Send Challenge to ${trimmedTarget}`
                  : isPublic
                    ? 'Post Public Challenge'
                    : 'Create Private Invite Link'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
