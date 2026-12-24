import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  Loader2,
  ShieldCheck,
  Swords,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { CreateChallengeModal } from '../components/CreateChallengeModal';
import { ApiError, api } from '../services/api';
import type {
  FriendRequestSummary,
  FriendSummary,
} from '../types/contracts';

export function FriendsPage() {
  const [friends, setFriends] = useState<FriendSummary[]>([]);
  const [incoming, setIncoming] = useState<FriendRequestSummary[]>([]);
  const [outgoing, setOutgoing] = useState<FriendRequestSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [usernameInput, setUsernameInput] = useState('');
  const [sending, setSending] = useState(false);
  const [actionMsg, setActionMsg] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [challengeTarget, setChallengeTarget] = useState<string | null>(null);

  const loadFriends = useCallback(async () => {
    try {
      const data = await api.getFriends();
      setFriends(data.friends);
      setIncoming(data.incoming);
      setOutgoing(data.outgoing);
      setError(null);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Failed to load friends.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFriends();
  }, [loadFriends]);

  const handleSendRequest = async (e: FormEvent) => {
    e.preventDefault();
    const clean = usernameInput.trim();
    if (!clean) return;
    setSending(true);
    setActionMsg(null);
    try {
      await api.sendFriendRequest(clean);
      setUsernameInput('');
      setActionMsg({ ok: true, text: `Friend request sent to ${clean}.` });
      await loadFriends();
    } catch (err) {
      setActionMsg({
        ok: false,
        text:
          err instanceof ApiError
            ? err.message
            : 'Could not send friend request.',
      });
    } finally {
      setSending(false);
    }
  };

  const handleAccept = async (id: string) => {
    setBusyId(id);
    setActionMsg(null);
    try {
      await api.acceptFriendRequest(id);
      await loadFriends();
    } catch (err) {
      setActionMsg({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Failed to accept.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDecline = async (id: string) => {
    setBusyId(id);
    setActionMsg(null);
    try {
      await api.declineFriendRequest(id);
      await loadFriends();
    } catch (err) {
      setActionMsg({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Failed to decline.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (id: string) => {
    setBusyId(id);
    setActionMsg(null);
    try {
      await api.removeFriend(id);
      await loadFriends();
    } catch (err) {
      setActionMsg({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Failed to remove.',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      {/* Add Friend */}
      <section className="rounded-xl border border-border-subtle bg-surface-panel p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <Users className="h-5 w-5 text-accent" />
          <div>
            <h1 className="text-xl font-bold text-ink-primary">Friends</h1>
            <p className="text-xs text-ink-secondary">
              Add friends by username to track ratings and challenge each other.
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleSendRequest(e)}
          className="flex flex-col gap-2 sm:flex-row"
        >
          <input
            type="text"
            value={usernameInput}
            onChange={(e) => setUsernameInput(e.target.value)}
            placeholder="Enter username (e.g. SwiftKnight42)"
            className="flex-1 rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none"
            required
          />
          <button
            type="submit"
            disabled={sending || !usernameInput.trim()}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
          >
            <UserPlus className="h-4 w-4" />
            {sending ? 'Sending...' : 'Add Friend'}
          </button>
        </form>

        {actionMsg && (
          <div
            role="status"
            className={`rounded-lg border px-3 py-2 text-xs ${
              actionMsg.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                : 'border-red-500/30 bg-red-500/10 text-red-400'
            }`}
          >
            {actionMsg.text}
          </div>
        )}
      </section>

      {loading ? (
        <div className="rounded-xl border border-border-subtle bg-surface-panel p-8 text-center">
          <Loader2 className="mx-auto h-6 w-6 animate-spin text-accent" />
        </div>
      ) : error ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-400">
          {error}
        </div>
      ) : (
        <>
          {/* Incoming Requests */}
          {incoming.length > 0 && (
            <section className="rounded-xl border border-border-subtle bg-surface-panel">
              <div className="border-b border-border-subtle px-5 py-3">
                <h2 className="text-sm font-semibold text-ink-primary">
                  Incoming Requests ({incoming.length})
                </h2>
              </div>
              <div className="divide-y divide-border-subtle">
                {incoming.map((req) => (
                  <div
                    key={req.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"
                  >
                    <Link
                      to={`/profile/${encodeURIComponent(req.username)}`}
                      className="text-sm font-medium text-ink-primary hover:text-accent"
                    >
                      {req.username}
                    </Link>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId === req.id}
                        onClick={() => void handleAccept(req.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Accept
                      </button>
                      <button
                        type="button"
                        disabled={busyId === req.id}
                        onClick={() => void handleDecline(req.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-red-400 disabled:opacity-50 cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                        Decline
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Outgoing Requests */}
          {outgoing.length > 0 && (
            <section className="rounded-xl border border-border-subtle bg-surface-panel">
              <div className="border-b border-border-subtle px-5 py-3">
                <h2 className="text-sm font-semibold text-ink-primary">
                  Sent Requests ({outgoing.length})
                </h2>
              </div>
              <div className="divide-y divide-border-subtle">
                {outgoing.map((req) => (
                  <div
                    key={req.id}
                    className="flex items-center justify-between gap-3 px-5 py-3"
                  >
                    <Link
                      to={`/profile/${encodeURIComponent(req.username)}`}
                      className="text-sm font-medium text-ink-primary hover:text-accent"
                    >
                      {req.username}
                    </Link>
                    <button
                      type="button"
                      disabled={busyId === req.id}
                      onClick={() => void handleRemove(req.id)}
                      className="rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-red-400 disabled:opacity-50 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Friends List */}
          <section className="rounded-xl border border-border-subtle bg-surface-panel">
            <div className="border-b border-border-subtle px-5 py-3">
              <h2 className="text-sm font-semibold text-ink-primary">
                Your Friends ({friends.length})
              </h2>
            </div>
            {friends.length === 0 ? (
              <div className="p-8 text-center text-xs text-ink-muted">
                No friends added yet. Send a friend request above!
              </div>
            ) : (
              <div className="divide-y divide-border-subtle">
                {friends.map((f) => (
                  <div
                    key={f.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <Link
                          to={`/profile/${encodeURIComponent(f.username)}`}
                          className="truncate text-sm font-semibold text-ink-primary hover:text-accent"
                        >
                          {f.username}
                        </Link>
                        {f.isClaimed && (
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-accent" />
                        )}
                      </div>
                      <p className="text-xs text-ink-muted tabular-nums">
                        Bullet {f.ratings.bullet} • Blitz {f.ratings.blitz} •
                        Rapid {f.ratings.rapid}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setChallengeTarget(f.username)}
                        className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer"
                      >
                        <Swords className="h-3.5 w-3.5" />
                        Challenge
                      </button>
                      <button
                        type="button"
                        disabled={busyId === f.id}
                        onClick={() => void handleRemove(f.id)}
                        className="rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-red-400 disabled:opacity-50 cursor-pointer"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      <CreateChallengeModal
        open={challengeTarget !== null}
        initialTargetUsername={challengeTarget}
        onClose={() => setChallengeTarget(null)}
      />
    </div>
  );
}
