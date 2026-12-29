import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Bot,
  Clock,
  Eye,
  Flame,
  Plus,
  Radio,
  Search,
  ShieldCheck,
  Sparkles,
  Swords,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { CreateChallengeModal } from '../components/CreateChallengeModal';
import { ApiError, api, apiFetch } from '../services/api';
import { wsClient } from '../services/ws';
import { useAuth } from '../store/auth';
import type {
  ActiveGameSummary,
  ChallengeSummary,
  CompletedGameSummary,
  ServerWsMessage,
  TimeControl,
} from '../types/contracts';

interface OnlinePlayerItem {
  id: string;
  username: string;
  isGuest: boolean;
  bulletRating: number;
  blitzRating: number;
  rapidRating: number;
  gamesPlayed: number;
  online: boolean;
  liveGameId?: string | null;
}

const QUICK_PLAY_PRESETS: { tc: TimeControl; label: string; sub: string }[] = [
  { tc: '1+0', label: '1+0', sub: 'Bullet' },
  { tc: '3+0', label: '3+0', sub: 'Blitz' },
  { tc: '5+0', label: '5+0', sub: 'Blitz' },
  { tc: '10+0', label: '10+0', sub: 'Rapid' },
];

export function HomePage() {
  const navigate = useNavigate();
  const { user, openAuthModal } = useAuth();

  const [onlineCount, setOnlineCount] = useState<number>(0);
  const [openChallenges, setOpenChallenges] = useState<ChallengeSummary[]>([]);
  const myCreatedChallengeIdsRef = useRef<Set<string>>(new Set());
  const [activeGames, setActiveGames] = useState<ActiveGameSummary[]>([]);
  const [recentGames, setRecentGames] = useState<CompletedGameSummary[]>([]);
  const [lobbyLoading, setLobbyLoading] = useState(true);
  const [lobbyError, setLobbyError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [challengeTarget, setChallengeTarget] = useState<string | null>(null);
  const [showOnlinePanel, setShowOnlinePanel] = useState(false);
  const [playerQuery, setPlayerQuery] = useState('');
  const [onlinePlayers, setOnlinePlayers] = useState<OnlinePlayerItem[]>([]);
  const [playersLoading, setPlayersLoading] = useState(false);

  const loadPlayers = useCallback(async (q: string) => {
    setPlayersLoading(true);
    try {
      const trimmed = q.trim();
      const path = trimmed
        ? `/players/search?q=${encodeURIComponent(trimmed)}`
        : '/players/online';
      const list = await apiFetch<OnlinePlayerItem[]>(path);
      setOnlinePlayers(list);
    } catch {
      // Non-fatal
    } finally {
      setPlayersLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!showOnlinePanel) return;
    const timer = window.setTimeout(() => {
      void loadPlayers(playerQuery);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [showOnlinePanel, playerQuery, loadPlayers]);
  const [searchParams, setSearchParams] = useSearchParams();
  const [createOpen, setCreateOpen] = useState(false);
  const [initialCustomFen, setInitialCustomFen] = useState<string | null>(null);

  useEffect(() => {
    const fenParam = searchParams.get('customFen');
    if (fenParam && fenParam.trim()) {
      setInitialCustomFen(fenParam.trim());
      setCreateOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('customFen');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const loadLobby = useCallback(async () => {
    try {
      const snap = await api.getLobby();
      setOnlineCount(snap.onlineCount);
      setOpenChallenges(snap.openChallenges);
      setActiveGames(snap.activeGames);
      setRecentGames(snap.recentGames);
      setLobbyError(null);
    } catch (err) {
      setLobbyError(
        err instanceof ApiError ? err.message : 'Unable to load lobby.'
      );
    } finally {
      setLobbyLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLobby();
  }, [loadLobby]);

  const userId = user?.id;

  useEffect(() => {
    if (!userId) return;
    wsClient.connect();
    const sendSub = () => wsClient.send({ type: 'lobby:subscribe' });

    const unsubStatus = wsClient.onStatusChange((status) => {
      if (status === 'connected') {
        sendSub();
      }
    });

    const unsubMsg = wsClient.subscribe((msg: ServerWsMessage) => {
      switch (msg.type) {
        case 'lobby:snapshot':
          setOnlineCount(msg.onlineCount);
          setOpenChallenges(msg.openChallenges);
          setActiveGames(msg.activeGames);
          setRecentGames(msg.recentGames);
          setLobbyLoading(false);
          break;
        case 'lobby:online_count':
          setOnlineCount(msg.onlineCount);
          break;
        case 'lobby:challenge_created':
          setOpenChallenges((prev) => {
            if (prev.some((c) => c.id === msg.challenge.id)) return prev;
            return [msg.challenge, ...prev];
          });
          break;
        case 'lobby:challenge_removed':
          setOpenChallenges((prev) =>
            prev.filter((c) => c.id !== msg.challengeId)
          );
          break;
        case 'lobby:challenge_accepted': {
          myCreatedChallengeIdsRef.current.delete(msg.challengeId);
          setOpenChallenges((prev) =>
            prev.filter((c) => c.id !== msg.challengeId)
          );
          break;
        }
      }
    });

    return () => {
      wsClient.send({ type: 'lobby:unsubscribe' });
      unsubMsg();
      unsubStatus();
    };
  }, [userId]);

  const handleQuickPlay = async (tc: TimeControl) => {
    setActionError(null);
    setBusyId(`qp-${tc}`);
    try {
      const match = openChallenges.find(
        (c) =>
          c.isPublic &&
          c.status === 'open' &&
          c.timeControl === tc &&
          c.creator.id !== user?.id
      );
      if (match) {
        const res = await api.acceptChallenge(match.id);
        navigate(`/game/${res.gameId}`);
      } else {
        const created = await api.createChallenge({
          timeControl: tc,
          rated: tc !== 'unlimited',
          colorPref: 'random',
          isPublic: true,
        });
        myCreatedChallengeIdsRef.current.add(created.id);
      }
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Quick play failed.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleAccept = async (challengeId: string) => {
    setActionError(null);
    setBusyId(challengeId);
    try {
      const res = await api.acceptChallenge(challengeId);
      navigate(`/game/${res.gameId}`);
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Could not join challenge.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (challengeId: string) => {
    setActionError(null);
    setBusyId(challengeId);
    try {
      await api.cancelChallenge(challengeId);
      setOpenChallenges((prev) => prev.filter((c) => c.id !== challengeId));
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Could not cancel challenge.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const greeting = (() => {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  })();

  const [dailyStreak] = useState<number>(() => {
    try {
      const key = 'chesspark_daily_streak_v1';
      const today = new Date().toISOString().slice(0, 10);
      const raw = window.localStorage.getItem(key);
      const prev = raw ? (JSON.parse(raw) as { date?: string; count?: number }) : {};
      if (prev.date === today && typeof prev.count === 'number') return prev.count;
      const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      const count = prev.date === yesterday ? (prev.count ?? 0) + 1 : 1;
      window.localStorage.setItem(key, JSON.stringify({ date: today, count }));
      return count;
    } catch {
      return 1;
    }
  });

  return (
    <div className="space-y-6">
      {/* Greeting + Daily Streak */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold tracking-tight text-ink-primary sm:text-2xl">
          {greeting}{user?.username ? `, ${user.username}` : ''}
        </h1>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-surface-panel px-3 py-1 text-xs font-semibold text-amber-300 tabular-nums">
          <Flame className="h-3.5 w-3.5 text-amber-400" />
          {dailyStreak} day streak
        </span>
      </div>

      {/* Lumichess-style Hero Trainer Banner */}
      <section className="flex flex-col gap-4 rounded-2xl border border-amber-500/30 bg-gradient-to-r from-surface-panel via-surface-panel to-amber-500/10 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div className="space-y-1.5">
          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-400">
            Chess Park Trainer · Free Stockfish WASM
          </span>
          <h2 className="text-xl font-extrabold tracking-tight text-ink-primary sm:text-2xl">
            We read <span className="text-amber-400">every game</span> you have played.
          </h2>
          <p className="text-xs sm:text-sm text-ink-secondary">
            Import Chess.com or Lichess games, unlock your 6-axis Skill Profile, and drill Woodpecker cycles or Puzzle Storm.
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-stretch sm:items-center gap-1.5">
          <Link
            to="/trainer"
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-amber-400 px-5 py-2.5 text-sm font-bold text-zinc-950 hover:bg-amber-300 transition-colors"
          >
            <Sparkles className="h-4 w-4" />
            Open Trainer
          </Link>
          <span className="text-[10px] text-ink-muted text-center">
            100% free · runs in your browser
          </span>
        </div>
      </section>

      {/* Top Action Bar & Quick Play */}
      <section className="rounded-xl border border-border-subtle bg-surface-panel p-5 sm:p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-lg font-bold tracking-tight text-ink-primary sm:text-xl">
                Play Chess
              </h2>
              <button
                type="button"
                onClick={() => setShowOnlinePanel((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                  showOnlinePanel
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:border-accent/50 hover:text-ink-primary'
                }`}
                title="Show all online players & find players"
              >
                <Radio className="h-3 w-3 text-accent" />
                {onlineCount} online · {showOnlinePanel ? 'Hide' : 'Show all'}
              </button>
            </div>
            <p className="text-xs sm:text-sm text-ink-secondary">
              Pick a time control for instant matchmaking, post a custom
              challenge, or invite a friend with a private link.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-accent-hover cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Create Game
            </button>
            <Link
              to="/bot"
              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg border border-border-subtle bg-surface-elevated px-4 py-2 text-sm font-medium text-ink-primary transition-colors hover:bg-surface-hover"
            >
              <Bot className="h-4 w-4 text-accent" />
              Play Bot
            </Link>
          </div>
        </div>

        {/* Quick Play Grid */}
        <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {QUICK_PLAY_PRESETS.map((preset) => {
            const isBusy = busyId === `qp-${preset.tc}`;
            return (
              <button
                key={preset.tc}
                type="button"
                disabled={isBusy}
                onClick={() => void handleQuickPlay(preset.tc)}
                className="group flex flex-col items-center justify-center rounded-xl border border-border-subtle bg-surface-elevated px-3 py-3 text-center transition-colors hover:border-accent hover:bg-accent-soft disabled:opacity-50 cursor-pointer"
              >
                <div className="flex items-center gap-1.5 text-base font-bold text-ink-primary group-hover:text-accent tabular-nums">
                  <Zap className="h-4 w-4 text-accent" />
                  <span>{preset.label}</span>
                </div>
                <span className="text-[11px] font-medium text-ink-muted">
                  {isBusy ? 'Matching...' : preset.sub}
                </span>
              </button>
            );
          })}
        </div>

        {actionError && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400"
          >
            {actionError}
          </div>
        )}
      </section>

      {/* Online Players & Player Lookup */}
      {showOnlinePanel && (
        <section className="rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
              <Users className="h-4 w-4 text-accent" />
              {playerQuery.trim() ? 'Player Search Results' : `Online Players (${onlinePlayers.length})`}
            </h2>
            <div className="flex w-full sm:w-auto flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:flex-initial">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
                <input
                  type="text"
                  value={playerQuery}
                  onChange={(e) => setPlayerQuery(e.target.value)}
                  placeholder="Find player..."
                  className="w-full sm:w-56 min-h-[36px] sm:min-h-[32px] rounded-lg border border-border-subtle bg-surface-bg pl-8 pr-3 py-1.5 text-xs text-ink-primary focus:border-accent focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadPlayers(playerQuery)}
                className="inline-flex min-h-[36px] sm:min-h-[32px] items-center rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
              >
                Refresh
              </button>
              <button
                type="button"
                onClick={() => setShowOnlinePanel(false)}
                aria-label="Close online players"
                className="inline-flex min-h-[36px] min-w-[36px] sm:min-h-[32px] sm:min-w-[32px] items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated p-1.5 text-ink-muted hover:text-ink-primary cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {playersLoading && onlinePlayers.length === 0 ? (
            <p className="py-4 text-center text-xs text-ink-muted">
              Loading players...
            </p>
          ) : onlinePlayers.length === 0 ? (
            <p className="py-4 text-center text-xs text-ink-muted">
              No matching players found.
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {onlinePlayers.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-bg px-3 py-2.5 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          p.online ? 'bg-emerald-400' : 'bg-ink-muted/40'
                        }`}
                        title={p.online ? 'Online' : 'Offline'}
                      />
                      <Link
                        to={`/profile/${encodeURIComponent(p.username)}`}
                        className="truncate font-semibold text-ink-primary hover:text-accent"
                      >
                        {p.username}
                      </Link>
                      {p.isGuest && (
                        <span className="rounded bg-surface-elevated px-1.5 py-0.5 text-[10px] text-ink-muted">
                          Guest
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-ink-secondary tabular-nums">
                      Blitz {p.blitzRating} · Rapid {p.rapidRating} · {p.gamesPlayed} games
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {user?.id !== p.id && !p.liveGameId && (
                      <button
                        type="button"
                        onClick={() => {
                          setChallengeTarget(p.username);
                          setCreateOpen(true);
                        }}
                        className="inline-flex min-h-[36px] sm:min-h-[28px] items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-accent-hover cursor-pointer"
                      >
                        <Swords className="h-3 w-3" />
                        Challenge
                      </button>
                    )}
                    {p.liveGameId ? (
                      <Link
                        to={`/game/${p.liveGameId}`}
                        className="inline-flex min-h-[36px] sm:min-h-[28px] items-center gap-1 rounded-md bg-emerald-600/20 border border-emerald-500/40 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-600/30"
                      >
                        <Eye className="h-3 w-3" />
                        Live
                      </Link>
                    ) : (
                      <Link
                        to={`/profile/${encodeURIComponent(p.username)}`}
                        className="inline-flex min-h-[36px] sm:min-h-[28px] items-center rounded-md border border-border-subtle px-2.5 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink-primary"
                      >
                        Profile
                      </Link>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Open Challenges */}
        <section className="lg:col-span-2 rounded-xl border border-border-subtle bg-surface-panel">
          <div className="flex items-center justify-between border-b border-border-subtle px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Swords className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold text-ink-primary">
                Open Challenges
              </h2>
            </div>
            <span className="text-xs text-ink-muted tabular-nums">
              {openChallenges.length} open
            </span>
          </div>

          {lobbyLoading ? (
            <div className="space-y-3 p-5">
              <div className="h-10 animate-pulse rounded-lg bg-surface-elevated" />
              <div className="h-10 animate-pulse rounded-lg bg-surface-elevated" />
            </div>
          ) : lobbyError ? (
            <div className="p-5 text-xs text-red-400">{lobbyError}</div>
          ) : openChallenges.length === 0 ? (
            <div className="p-8 text-center text-sm text-ink-muted">
              No open challenges right now. Create one or click a Quick Play
              preset above.
            </div>
          ) : (
            <div className="divide-y divide-border-subtle">
              {openChallenges.map((c) => {
                const isMine = user?.id === c.creator.id;
                const isBusy = busyId === c.id;
                return (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 hover:bg-surface-elevated/60 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="inline-flex min-w-[54px] items-center justify-center rounded-md border border-border-subtle bg-surface-elevated px-2 py-1 text-xs font-bold text-ink-primary tabular-nums">
                        {c.timeControl}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-sm font-medium text-ink-primary">
                          <span className="truncate">{c.creator.username}</span>
                          {c.creator.rating !== null && (
                            <span className="text-xs text-ink-muted tabular-nums">
                              ({c.creator.rating})
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
                          <span>{c.rated ? 'Rated' : 'Casual'}</span>
                          <span>•</span>
                          <span className="capitalize">{c.colorPref}</span>
                          {c.oddsLabel && (
                            <>
                              <span>•</span>
                              <span className="font-medium text-amber-400">
                                {c.oddsLabel}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    {isMine ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleCancel(c.id)}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-hover hover:text-red-400 disabled:opacity-50 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Cancel
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleAccept(c.id)}
                        className="inline-flex min-h-[36px] items-center rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
                      >
                        {isBusy ? 'Joining...' : 'Accept'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>


        {/* Sidebar: Player Card + Active Games */}
        <div className="space-y-6">
          {user && (
            <section className="rounded-xl border border-border-subtle bg-surface-panel p-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-ink-muted">Your Rating</p>
                  <p className="text-base font-bold text-ink-primary">
                    {user.username}
                  </p>
                </div>
                {user.isClaimed ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-medium text-accent">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Claimed
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => openAuthModal('claim')}
                    className="rounded-lg bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer"
                  >
                    Claim
                  </button>
                )}
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2 border-t border-border-subtle pt-3 text-center tabular-nums">
                <div>
                  <p className="text-[11px] text-ink-muted">Bullet</p>
                  <p className="text-sm font-semibold text-ink-primary">
                    {user.ratings.bullet}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-ink-muted">Blitz</p>
                  <p className="text-sm font-semibold text-ink-primary">
                    {user.ratings.blitz}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-ink-muted">Rapid</p>
                  <p className="text-sm font-semibold text-ink-primary">
                    {user.ratings.rapid}
                  </p>
                </div>
              </div>
            </section>

          )}

          <section className="rounded-xl border border-border-subtle bg-surface-panel">
            <div className="flex items-center justify-between border-b border-border-subtle px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-accent" />
                <h2 className="text-sm font-semibold text-ink-primary">
                  Active Games
                </h2>
              </div>
              <span className="text-xs text-ink-muted tabular-nums">
                {activeGames.length}
              </span>
            </div>

            {activeGames.length === 0 ? (
              <div className="p-5 text-center text-xs text-ink-muted">
                No live games in progress.
              </div>
            ) : (
              <div className="divide-y divide-border-subtle">
                {activeGames.map((g) => (
                  <Link
                    key={g.gameId}
                    to={`/game/${g.gameId}`}
                    className="flex items-center justify-between gap-2 px-5 py-3 hover:bg-surface-elevated/60 transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-ink-primary">
                        {g.white.username} vs {g.black.username}
                      </p>
                      <p className="text-[11px] text-ink-muted tabular-nums">
                        {g.timeControl} • {g.moveCount} moves
                      </p>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-subtle bg-surface-elevated px-2 py-1 text-[11px] font-medium text-ink-secondary">
                      <Eye className="h-3 w-3" />
                      Watch
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </section>

        </div>
      </div>

      {/* Recent Completed Games */}
      <section className="rounded-xl border border-border-subtle bg-surface-panel">
        <div className="flex items-center justify-between border-b border-border-subtle px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-accent" />
            <h2 className="text-sm font-semibold text-ink-primary">
              Recent Games
            </h2>
          </div>
        </div>
        {recentGames.length === 0 ? (
          <div className="p-6 text-center text-xs text-ink-muted">
            Completed games will appear here.
          </div>
        ) : (
          <div className="divide-y divide-border-subtle">
            {recentGames.map((g) => (
              <div
                key={g.gameId}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink-primary">
                    {g.white.username} vs {g.black.username}
                  </p>
                  <p className="text-xs text-ink-muted tabular-nums">
                    {g.result} • {(g.termination ?? 'completed').replace(/_/g, ' ')} •{' '}
                    {g.timeControl}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Link
                    to={`/game/${g.gameId}`}
                    className="inline-flex min-h-[36px] sm:min-h-[32px] items-center rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink-primary"
                  >
                    View
                  </Link>
                  <Link
                    to={`/review?gameId=${encodeURIComponent(g.gameId)}`}
                    className="inline-flex min-h-[36px] sm:min-h-[32px] items-center rounded-lg bg-accent-soft px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent hover:text-white transition-colors"
                  >
                    Review
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>


      <CreateChallengeModal
        open={createOpen}
        initialTargetUsername={challengeTarget}
        initialCustomFen={initialCustomFen}
        onClose={() => {
          setCreateOpen(false);
          setChallengeTarget(null);
          setInitialCustomFen(null);
        }}
        onCreated={(ch) => {
          myCreatedChallengeIdsRef.current.add(ch.id);
          if (ch.isPublic) {
            setOpenChallenges((prev) =>
              prev.some((c) => c.id === ch.id) ? prev : [ch, ...prev]
            );
          }
        }}
      />
    </div>
  );
}
