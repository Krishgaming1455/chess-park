import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Bell, Check, Copy, Loader2, Swords, Trash2 } from 'lucide-react';
import { ApiError, api } from '../services/api';
import { notificationService } from '../services/notifications';
import { wsClient } from '../services/ws';
import { useAuth } from '../store/auth';
import type { ChallengeSummary, ServerWsMessage } from '../types/contracts';

export function ChallengePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [challenge, setChallenge] = useState<ChallengeSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notifPerm, setNotifPerm] = useState(() =>
    notificationService.getPermission(),
  );

  const loadChallenge = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const data = await api.getChallenge(id);
      if (data.status === 'accepted' && data.gameId) {
        navigate(`/game/${data.gameId}`, { replace: true });
        return;
      }
      setChallenge(data);
      setError(null);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Challenge not found or expired.'
      );
    } finally {
      setLoading(false);
    }
  }, [id, navigate]);

  useEffect(() => {
    void loadChallenge();
  }, [loadChallenge]);

  const userId = user?.id;

  useEffect(() => {
    if (!id || !userId) return;
    wsClient.connect();
    const unsubStatus = wsClient.onStatusChange((status) => {
      if (status === 'connected') {
        wsClient.send({ type: 'lobby:subscribe' });
      }
    });
    const unsubMsg = wsClient.subscribe((msg: ServerWsMessage) => {
      if (msg.type === 'lobby:challenge_accepted' && msg.challengeId === id) {
        navigate(`/game/${msg.gameId}`, { replace: true });
      } else if (
        msg.type === 'lobby:challenge_removed' &&
        msg.challengeId === id
      ) {
        setChallenge((prev) =>
          prev ? { ...prev, status: 'cancelled' } : prev
        );
      }
    });
    return () => {
      wsClient.send({ type: 'lobby:unsubscribe' });
      unsubMsg();
      unsubStatus();
    };
  }, [id, userId, navigate]);

  const handleAccept = async () => {
    if (!id) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.acceptChallenge(id);
      navigate(`/game/${res.gameId}`, { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to accept challenge.'
      );
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!id) return;
    setBusy(true);
    try {
      await api.cancelChallenge(id);
      navigate('/', { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to cancel challenge.'
      );
      setBusy(false);
    }
  };

  const inviteUrl =
    typeof window !== 'undefined' && id
      ? `${window.location.origin}/challenge/${id}`
      : '';

  const handleCopy = async () => {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-border-subtle bg-surface-panel p-8 text-center">
        <Loader2 className="mx-auto h-6 w-6 animate-spin text-accent" />
        <p className="mt-3 text-sm text-ink-secondary">Loading challenge...</p>
      </div>
    );
  }

  if (error || !challenge) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-border-subtle bg-surface-panel p-8 text-center space-y-4">
        <h1 className="text-lg font-bold text-ink-primary">
          Challenge Unavailable
        </h1>
        <p className="text-sm text-ink-secondary">
          {error ?? 'This challenge does not exist or has expired.'}
        </p>
        <Link
          to="/"
          className="inline-flex rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover"
        >
          Back to Lobby
        </Link>
      </div>
    );
  }

  const isCreator = user?.id === challenge.creator.id;
  const isOpen = challenge.status === 'open';

  return (
    <div className="mx-auto max-w-lg rounded-xl border border-border-subtle bg-surface-panel p-6 sm:p-8 space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <Swords className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-ink-primary">Game Invite</h1>
          <p className="text-xs text-ink-secondary">
            From <strong>{challenge.creator.username}</strong>
            {challenge.creator.rating !== null
              ? ` (${challenge.creator.rating})`
              : ''}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3 rounded-xl border border-border-subtle bg-surface-elevated p-4 text-center">
        <div>
          <p className="text-[11px] text-ink-muted">Time</p>
          <p className="text-sm font-bold text-ink-primary tabular-nums">
            {challenge.timeControl}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-ink-muted">Mode</p>
          <p className="text-sm font-bold text-ink-primary">
            {challenge.rated ? 'Rated' : 'Casual'}
          </p>
        </div>
        <div>
          <p className="text-[11px] text-ink-muted">Creator Color</p>
          <p className="text-sm font-bold text-ink-primary capitalize">
            {challenge.colorPref}
          </p>
        </div>
      </div>

      {(challenge.oddsLabel ||
        challenge.initialFen ||
        challenge.whiteTimeMs ||
        challenge.blackTimeMs) && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-center text-xs font-medium text-amber-300">
          Custom Odds: {challenge.oddsLabel ?? 'Handicap Match'}
        </div>
      )}

      {!isOpen ? (
        <div className="space-y-4 text-center">
          <p className="text-sm text-ink-secondary">
            This challenge is {challenge.status}.
          </p>
          <Link
            to="/"
            className="inline-flex rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover"
          >
            Back to Lobby
          </Link>
        </div>
      ) : isCreator ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-accent" />
              <span>Waiting for your opponent to accept this invite...</span>
            </div>
            {notifPerm === 'default' && (
              <button
                type="button"
                onClick={async () => {
                  const p = await notificationService.requestPermission();
                  setNotifPerm(p);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-accent/20 cursor-pointer"
              >
                <Bell className="h-3 w-3" />
                Notify me on accept
              </button>
            )}
          </div>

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

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCancel()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-border-subtle bg-surface-elevated px-4 py-2.5 text-sm font-medium text-ink-secondary hover:bg-surface-hover hover:text-red-400 disabled:opacity-50 cursor-pointer"
          >
            <Trash2 className="h-4 w-4" />
            Cancel Challenge
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleAccept()}
            className="w-full rounded-lg bg-accent px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'Joining game...' : 'Accept & Play'}
          </button>
          <Link
            to="/"
            className="text-center text-xs text-ink-muted hover:text-ink-primary"
          >
            Return to Lobby
          </Link>
        </div>
      )}
    </div>
  );
}
