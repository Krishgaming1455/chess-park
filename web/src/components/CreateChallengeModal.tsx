import { useEffect, useState, type FormEvent } from 'react';
import { Check, Copy, ExternalLink, Swords, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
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

interface CreateChallengeModalProps {
  open: boolean;
  onClose: () => void;
  onCreated?: (challenge: ChallengeSummary) => void;
  initialTargetUsername?: string | null;
}

export function CreateChallengeModal({
  open,
  onClose,
  onCreated,
  initialTargetUsername,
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

  useEffect(() => {
    if (open) {
      const target = (initialTargetUsername ?? '').trim();
      setTargetUsername(target);
      setIsPublic(!target);
    }
  }, [open, initialTargetUsername]);

  if (!open) return null;

  const trimmedTarget = targetUsername.trim();
  const effectiveIsPublic = trimmedTarget ? false : isPublic;
  const isUnlimited = timeControl === 'unlimited';
  const effectiveRated = isUnlimited ? false : rated;

  const resetAndClose = () => {
    setError(null);
    setPrivateChallenge(null);
    setTargetUsername('');
    setCopied(false);
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const challenge = await api.createChallenge({
        timeControl,
        rated: effectiveRated,
        colorPref,
        isPublic: effectiveIsPublic,
        ...(trimmedTarget ? { targetUsername: trimmedTarget } : {}),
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
      window.setTimeout(() => setCopied(false), 2000);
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
      <div className="w-full max-w-md rounded-xl border border-border-subtle bg-surface-panel shadow-2xl">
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
                    disabled={isUnlimited}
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
