import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Bot,
  Check,
  Clock,
  Download,
  Loader2,
  Lock,
  SearchCheck,
  Share2,
  ShieldCheck,
  TrendingUp,
  User,
  UserPlus,
  Users,
} from 'lucide-react';
import { ApiError, api } from '../services/api';
import { useAuth } from '../store/auth';
import type { PublicProfile, RatingHistoryPoint } from '../types/contracts';

type RatingFilter = 'all' | 'bullet' | 'blitz' | 'rapid';

function RatingChart({ points }: { points: RatingHistoryPoint[] }) {
  if (points.length === 0) {
    return (
      <div className="rounded-lg border border-border-subtle bg-surface-bg p-6 text-center text-xs text-ink-muted">
        Play rated games to see your rating progression.
      </div>
    );
  }

  const width = 460;
  const height = 140;
  const padX = 12;
  const padY = 16;

  const ratings = points.map((p) => p.ratingAfter);
  const minR = Math.min(...ratings, points[0].ratingBefore) - 20;
  const maxR = Math.max(...ratings, points[0].ratingBefore) + 20;
  const range = Math.max(40, maxR - minR);

  const getX = (idx: number) =>
    points.length === 1
      ? width / 2
      : padX + (idx / (points.length - 1)) * (width - padX * 2);
  const getY = (r: number) =>
    padY + (1 - (r - minR) / range) * (height - padY * 2);

  const path = points
    .map(
      (pt, idx) =>
        `${idx === 0 ? 'M' : 'L'} ${getX(idx).toFixed(1)} ${getY(pt.ratingAfter).toFixed(1)}`
    )
    .join(' ');

  return (
    <div className="rounded-lg border border-border-subtle bg-surface-bg p-3">
      <svg viewBox={`0 0 ${width} ${height}`} className="h-36 w-full">
        <line
          x1={padX}
          y1={height / 2}
          x2={width - padX}
          y2={height / 2}
          stroke="rgba(148,163,184,0.2)"
          strokeDasharray="4 4"
        />
        <path
          d={path}
          fill="none"
          stroke="#10b981"
          strokeWidth={2}
          strokeLinejoin="round"
        />
        {points.map((pt, idx) => (
          <circle
            key={`${pt.gameId}-${idx}`}
            cx={getX(idx)}
            cy={getY(pt.ratingAfter)}
            r={3}
            fill="#10b981"
          >
            <title>
              {pt.category}: {pt.ratingAfter}
            </title>
          </circle>
        ))}
      </svg>
    </div>
  );
}

export function ProfilePage() {
  const { username } = useParams<{ username: string }>();
  const { user, openAuthModal } = useAuth();

  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>('all');
  const [friendStatus, setFriendStatus] = useState<string | null>(null);
  const [addingFriend, setAddingFriend] = useState(false);
  const [sharingGameId, setSharingGameId] = useState<string | null>(null);
  const [copiedGameId, setCopiedGameId] = useState<string | null>(null);

  useEffect(() => {
    if (!username) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setFriendStatus(null);
    setRatingFilter('all');

    api
      .getUserProfile(username)
      .then((data) => {
        if (!cancelled) setProfile(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof ApiError ? err.message : 'Unable to load profile.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [username]);

  const filteredHistory = useMemo(() => {
    if (!profile) return [];
    if (ratingFilter === 'all') return profile.ratingHistory;
    return profile.ratingHistory.filter((p) => p.category === ratingFilter);
  }, [profile, ratingFilter]);

  if (loading) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-border-subtle bg-surface-panel p-8 text-center">
        <Loader2 className="mx-auto h-6 w-6 animate-spin text-accent" />
        <p className="mt-3 text-sm text-ink-secondary">Loading profile...</p>
      </div>
    );
  }

  if (error || !profile) {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-border-subtle bg-surface-panel p-8 text-center space-y-3">
        <h1 className="text-lg font-bold text-ink-primary">
          Profile Not Found
        </h1>
        <p className="text-sm text-ink-secondary">
          {error ?? 'No player found with that username.'}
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

  const isOwnProfile =
    user && user.username.toLowerCase() === profile.username.toLowerCase();
  const winPct =
    profile.stats.gamesPlayed > 0
      ? ((profile.stats.wins / profile.stats.gamesPlayed) * 100).toFixed(1)
      : '0.0';

  const handleToggleShare = async (gameId: string, currentlyShared: boolean) => {
    setSharingGameId(gameId);
    try {
      const nextShared = !currentlyShared;
      const res = await api.shareGame(gameId, nextShared);
      setProfile((prev) =>
        prev
          ? {
              ...prev,
              recentGames: prev.recentGames.map((g) =>
                g.gameId === gameId ? { ...g, isShared: res.isShared } : g
              ),
            }
          : prev
      );
      if (res.isShared) {
        const shareUrl = `${window.location.origin}/review?gameId=${encodeURIComponent(gameId)}`;
        void navigator.clipboard?.writeText(shareUrl).catch(() => {});
        setCopiedGameId(gameId);
        window.setTimeout(() => {
          setCopiedGameId((cur) => (cur === gameId ? null : cur));
        }, 2200);
      }
    } catch {
      // Ignore transient share errors
    } finally {
      setSharingGameId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Ratings */}
      <section className="rounded-xl border border-border-subtle bg-surface-panel p-6 sm:p-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-accent-soft text-accent">
              <User className="h-7 w-7" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-bold text-ink-primary">
                  {profile.username}
                </h1>
                {profile.isClaimed ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-medium text-accent">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Claimed
                  </span>
                ) : (
                  <span className="rounded-full border border-border-subtle bg-surface-elevated px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                    Guest
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-ink-muted">
                Joined {new Date(profile.createdAt).toLocaleDateString()}
              </p>
            </div>
          </div>

          {isOwnProfile && !profile.isClaimed && (
            <button
              type="button"
              onClick={() => openAuthModal('claim')}
              className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover cursor-pointer"
            >
              Claim Username
            </button>
          )}

          {!isOwnProfile && user && (
            <div className="flex items-center gap-2">
              {friendStatus ? (
                <span className="rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-secondary">
                  {friendStatus}
                </span>
              ) : (
                <button
                  type="button"
                  disabled={addingFriend}
                  onClick={async () => {
                    setAddingFriend(true);
                    try {
                      await api.sendFriendRequest(profile.username);
                      setFriendStatus('Friend request sent');
                    } catch (err) {
                      setFriendStatus(
                        err instanceof ApiError
                          ? err.message
                          : 'Could not send request'
                      );
                    } finally {
                      setAddingFriend(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
                >
                  <UserPlus className="h-4 w-4" />
                  {addingFriend ? 'Sending...' : 'Add Friend'}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Ratings + Peaks */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 tabular-nums">
          {(
            [
              {
                key: 'bullet',
                label: 'Bullet',
                cur: profile.ratings.bullet,
                peak: profile.peaks.bullet,
              },
              {
                key: 'blitz',
                label: 'Blitz',
                cur: profile.ratings.blitz,
                peak: profile.peaks.blitz,
              },
              {
                key: 'rapid',
                label: 'Rapid',
                cur: profile.ratings.rapid,
                peak: profile.peaks.rapid,
              },
            ] as const
          ).map((r) => (
            <div
              key={r.key}
              className="rounded-xl border border-border-subtle bg-surface-elevated p-4"
            >
              <p className="text-xs text-ink-muted">{r.label}</p>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-2xl font-bold text-ink-primary">
                  {r.cur}
                </span>
                <span className="text-xs text-ink-muted">Peak {r.peak}</span>
              </div>
            </div>
          ))}
        </div>

        {/* W/L/D Stats */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 tabular-nums">
          <div className="rounded-lg border border-border-subtle bg-surface-bg p-3 text-center">
            <p className="text-[11px] text-ink-muted">Games</p>
            <p className="text-base font-bold text-ink-primary">
              {profile.stats.gamesPlayed}
            </p>
          </div>
          <div className="rounded-lg border border-border-subtle bg-surface-bg p-3 text-center">
            <p className="text-[11px] text-ink-muted">Wins</p>
            <p className="text-base font-bold text-emerald-400">
              {profile.stats.wins}
            </p>
          </div>
          <div className="rounded-lg border border-border-subtle bg-surface-bg p-3 text-center">
            <p className="text-[11px] text-ink-muted">Losses</p>
            <p className="text-base font-bold text-red-400">
              {profile.stats.losses}
            </p>
          </div>
          <div className="rounded-lg border border-border-subtle bg-surface-bg p-3 text-center">
            <p className="text-[11px] text-ink-muted">Draws</p>
            <p className="text-base font-bold text-ink-secondary">
              {profile.stats.draws}
            </p>
          </div>
          <div className="col-span-2 sm:col-span-1 rounded-lg border border-border-subtle bg-surface-bg p-3 text-center">
            <p className="text-[11px] text-ink-muted">Win %</p>
            <p className="text-base font-bold text-ink-primary">{winPct}%</p>
          </div>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Rating History + Recent Games */}
        <div className="lg:col-span-2 space-y-6">
          <section className="rounded-xl border border-border-subtle bg-surface-panel p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-accent" />
                <h2 className="text-sm font-semibold text-ink-primary">
                  Rating History
                </h2>
              </div>
              <div className="inline-flex rounded-lg bg-surface-elevated p-1 text-xs">
                {(['all', 'bullet', 'blitz', 'rapid'] as RatingFilter[]).map(
                  (cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setRatingFilter(cat)}
                      className={`rounded-md px-2.5 py-1 capitalize cursor-pointer ${
                        ratingFilter === cat
                          ? 'bg-surface-panel text-ink-primary font-medium'
                          : 'text-ink-secondary hover:text-ink-primary'
                      }`}
                    >
                      {cat}
                    </button>
                  )
                )}
              </div>
            </div>
            <RatingChart points={filteredHistory} />
          </section>

          <section className="rounded-xl border border-border-subtle bg-surface-panel">
            <div className="flex items-center gap-2 border-b border-border-subtle px-5 py-3.5">
              <Clock className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold text-ink-primary">
                Recent Games
              </h2>
            </div>
            {profile.recentGames.length === 0 ? (
              <div className="p-6 text-center text-xs text-ink-muted">
                No completed games yet.
              </div>
            ) : (
              <div className="divide-y divide-border-subtle">
                {profile.recentGames.map((g) => (
                  <div
                    key={g.gameId}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-sm font-medium text-ink-primary">
                        {g.opponentType === 'bot' && (
                          <Bot className="h-3.5 w-3.5 shrink-0 text-accent" />
                        )}
                        <span className="truncate">
                          {g.white.username} vs {g.black.username}
                        </span>
                        {g.opponentType === 'bot' && isOwnProfile && (
                          <span
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              g.isShared
                                ? 'bg-accent-soft text-accent'
                                : 'bg-surface-elevated text-ink-muted'
                            }`}
                          >
                            {g.isShared ? (
                              <>
                                <Share2 className="h-2.5 w-2.5" />
                                Public
                              </>
                            ) : (
                              <>
                                <Lock className="h-2.5 w-2.5" />
                                Name Hidden
                              </>
                            )}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-ink-muted tabular-nums">
                        {g.result} • {(g.termination ?? 'completed').replace(/_/g, ' ')} •{' '}
                        {g.timeControl}
                        {g.openingName ? ` • ${g.openingName}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {g.opponentType === 'bot' && isOwnProfile && (
                        <button
                          type="button"
                          disabled={sharingGameId === g.gameId}
                          onClick={() =>
                            void handleToggleShare(g.gameId, Boolean(g.isShared))
                          }
                          title={
                            g.isShared
                              ? 'Hide your username on this bot game again'
                              : 'Show your username publicly on this game & copy link'
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink-primary cursor-pointer disabled:opacity-50"
                        >
                          {copiedGameId === g.gameId ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-accent" />
                              Link Copied
                            </>
                          ) : g.isShared ? (
                            <>
                              <Lock className="h-3.5 w-3.5" />
                              Hide Name
                            </>
                          ) : (
                            <>
                              <Share2 className="h-3.5 w-3.5" />
                              Make Public
                            </>
                          )}
                        </button>
                      )}
                      <a
                        href={`/api/v1/games/${encodeURIComponent(g.gameId)}/pgn`}
                        download={`chess-park-${g.gameId}.pgn`}
                        className="inline-flex items-center gap-1 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink-primary"
                      >
                        <Download className="h-3.5 w-3.5" />
                        PGN
                      </a>
                      <Link
                        to={`/review?gameId=${encodeURIComponent(g.gameId)}`}
                        className="inline-flex items-center gap-1 rounded-lg bg-accent-soft px-2.5 py-1.5 text-xs font-medium text-accent hover:bg-accent hover:text-white transition-colors"
                      >
                        <SearchCheck className="h-3.5 w-3.5" />
                        Review
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Top Opponents */}
        <section className="h-fit rounded-xl border border-border-subtle bg-surface-panel">
          <div className="flex items-center gap-2 border-b border-border-subtle px-5 py-3.5">
            <Users className="h-4 w-4 text-accent" />
            <h2 className="text-sm font-semibold text-ink-primary">
              Previous Opponents
            </h2>
          </div>
          {profile.topOpponents.length === 0 ? (
            <div className="p-6 text-center text-xs text-ink-muted">
              No human opponents recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-border-subtle">
              {profile.topOpponents.map((op) => (
                <Link
                  key={op.username}
                  to={`/profile/${encodeURIComponent(op.username)}`}
                  className="flex items-center justify-between gap-2 px-5 py-3 hover:bg-surface-elevated/60 transition-colors"
                >
                  <span className="truncate text-sm font-medium text-ink-primary">
                    {op.username}
                  </span>
                  <span className="shrink-0 text-xs text-ink-muted tabular-nums">
                    {op.gamesPlayed}g ({op.wins}W-{op.losses}L-{op.draws}D)
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
