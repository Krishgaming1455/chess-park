import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { Key } from 'chessground/types';
import {
  Bot,
  Check,
  Clock,
  Eye,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Share2,
  SkipForward,
  Swords,
  Trash2,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { ChessBoard } from '../components/ChessBoard';
import { apiFetch } from '../services/api';
import { wsClient } from '../services/ws';
import { useAuth } from '../store/auth';
import type {
  BotMatchLiveState,
  ServerWsMessage,
  TimeControl,
} from '../types/contracts';

interface TournamentSummary {
  id: string;
  name: string;
  creatorId: string;
  creatorUsername: string;
  timeControl: TimeControl;
  category: string;
  rated: boolean;
  botLevel: number;
  status: 'open' | 'active' | 'completed';
  currentRound: number;
  totalRounds: number;
  participantCount: number;
  createdAt: string;
  startedAt?: string | null;
  endedAt?: string | null;
}

interface TournamentParticipant {
  userId: string;
  username: string;
  score: number;
  gamesPlayed: number;
  joinedAt: string;
}

interface TournamentMatch {
  id: string;
  roundNumber: number;
  whiteId?: string | null;
  blackId?: string | null;
  whiteUsername?: string | null;
  blackUsername?: string | null;
  isBotMatch: boolean;
  botLevel?: number | null;
  gameId?: string | null;
  status: 'pending' | 'active' | 'completed';
  result?: string | null;
}

interface TournamentDetail {
  tournament: TournamentSummary;
  participants: TournamentParticipant[];
  matches: TournamentMatch[];
}

const TIME_CONTROLS: TimeControl[] = ['1+0', '3+0', '5+0', '10+0', '15+10', 'unlimited'];

export function TournamentsPage() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [tournaments, setTournaments] = useState<TournamentSummary[]>([]);
  const [detail, setDetail] = useState<TournamentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Create form
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [timeControl, setTimeControl] = useState<TimeControl>('5+0');
  const [rated, setRated] = useState(false);
  const [botLevel, setBotLevel] = useState(0);
  const [watchingBotMatch, setWatchingBotMatch] = useState<TournamentMatch | null>(null);
  const [liveBotState, setLiveBotState] = useState<BotMatchLiveState | null>(null);
  const [watchFlip, setWatchFlip] = useState(false);
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmSkipId, setConfirmSkipId] = useState<string | null>(null);
  const [inviteNotice, setInviteNotice] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const detailReqRef = useRef(0);
  const autoJoinedInviteRef = useRef<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const copyInviteLink = useCallback((tid: string) => {
    const url = `${window.location.origin}/tournaments/${encodeURIComponent(tid)}?join=1`;
    void navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedInviteId(tid);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedInviteId((cur) => (cur === tid ? null : cur));
    }, 2200);
  }, []);

  const loadList = useCallback(async () => {
    try {
      const list = await apiFetch<TournamentSummary[]>('/tournaments');
      setTournaments(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load tournaments');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (tid: string) => {
    const reqId = ++detailReqRef.current;
    try {
      const d = await apiFetch<TournamentDetail>(
        `/tournaments/${encodeURIComponent(tid)}`
      );
      if (reqId !== detailReqRef.current) return;
      setDetail(d);
      setError(null);
    } catch (err) {
      if (reqId !== detailReqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load tournament');
    } finally {
      if (reqId === detailReqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    setDetail(null);
    setError(null);
    setInviteNotice(null);
    setConfirmDelete(false);
    setConfirmSkipId(null);
    setWatchingBotMatch(null);
    autoJoinedInviteRef.current = null;
    if (id) {
      void loadDetail(id);
    } else {
      detailReqRef.current++;
      void loadList();
    }
  }, [id, loadDetail, loadList]);

  useEffect(() => {
    if (!id) {
      const timer = window.setInterval(() => {
        void loadList();
      }, 5000);
      const onVisible = () => {
        if (document.visibilityState === 'visible') void loadList();
      };
      document.addEventListener('visibilitychange', onVisible);
      window.addEventListener('focus', onVisible);
      return () => {
        window.clearInterval(timer);
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('focus', onVisible);
      };
    }
    const status = detail?.tournament.status;
    if (status !== 'open' && status !== 'active') return;
    const timer = window.setInterval(() => {
      void loadDetail(id);
    }, 3000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void loadDetail(id);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [id, detail?.tournament.status, loadDetail, loadList]);

  useEffect(() => {
    if (!detail || detail.tournament.status !== 'active' || !user) return;
    const t = detail.tournament;
    const myActive = detail.matches.find(
      (m) =>
        m.roundNumber === t.currentRound &&
        m.status === 'active' &&
        (m.whiteId === user.id || m.blackId === user.id)
    );
    if (!myActive) return;
    const targetUrl = myActive.isBotMatch
      ? `/bot?level=${myActive.botLevel ?? t.botLevel}&tc=${encodeURIComponent(t.timeControl)}&tournamentId=${encodeURIComponent(t.id)}&matchId=${encodeURIComponent(myActive.id)}&color=${myActive.whiteId === user.id ? 'white' : 'black'}`
      : myActive.gameId
        ? `/game/${myActive.gameId}`
        : null;
    if (!targetUrl) return;
    try {
      const raw = sessionStorage.getItem('cp_joined_t_matches');
      const seen: string[] = raw ? (JSON.parse(raw) as string[]) : [];
      if (seen.includes(myActive.id)) return;
      seen.push(myActive.id);
      sessionStorage.setItem(
        'cp_joined_t_matches',
        JSON.stringify(seen.slice(-50))
      );
    } catch {
      // Ignore storage errors
    }
    navigate(targetUrl, { replace: true });
  }, [detail, user, navigate]);

  useEffect(() => {
    if (!id || !watchingBotMatch) {
      setLiveBotState(null);
      return;
    }
    let cancelled = false;
    const matchId = watchingBotMatch.id;
    const fetchBotState = () => {
      apiFetch<BotMatchLiveState>(
        `/tournaments/${encodeURIComponent(id)}/matches/${encodeURIComponent(matchId)}/bot-state`
      )
        .then((s) => {
          if (!cancelled) setLiveBotState(s);
        })
        .catch(() => {
          if (!cancelled) {
            setLiveBotState((prev) => (prev?.matchId === matchId ? prev : null));
          }
        });
    };

    fetchBotState();
    if (!user?.id) {
      return () => {
        cancelled = true;
      };
    }
    wsClient.connect();
    wsClient.send({ type: 'lobby:subscribe' });
    const unsubStatus = wsClient.onStatusChange((status) => {
      if (status === 'connected') {
        wsClient.send({ type: 'lobby:subscribe' });
        fetchBotState();
      }
    });
    const unsub = wsClient.subscribe((msg: ServerWsMessage) => {
      if (
        msg.type === 'tournament:bot_state' &&
        msg.state.matchId === matchId
      ) {
        setLiveBotState(msg.state);
      }
    });
    return () => {
      cancelled = true;
      unsubStatus();
      unsub();
    };
  }, [id, watchingBotMatch, user?.id]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const created = await apiFetch<TournamentSummary>('/tournaments', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          timeControl,
          rated: timeControl === 'unlimited' ? false : rated,
          botLevel,
        }),
      });
      setName('');
      setShowCreate(false);
      navigate(`/tournaments/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create tournament');
    } finally {
      setBusy(false);
    }
  };

  const handleAction = async (path: string) => {
    if (!id) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await apiFetch<TournamentDetail>(path, { method: 'POST' });
      setDetail(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  // Auto-join when opening a direct ?join=1 tournament invite link
  useEffect(() => {
    if (!id || !detail || detail.tournament.id !== id || !user) return;
    if (searchParams.get('join') !== '1') return;
    if (autoJoinedInviteRef.current === id) return;
    autoJoinedInviteRef.current = id;
    const next = new URLSearchParams(searchParams);
    next.delete('join');
    setSearchParams(next, { replace: true });
    const alreadyJoined = detail.participants.some((p) => p.userId === user.id);
    if (alreadyJoined) return;
    if (detail.tournament.status !== 'open') {
      setInviteNotice(
        'This tournament has already started and is no longer accepting new players.'
      );
      return;
    }
    void (async () => {
      setBusy(true);
      setError(null);
      try {
        const updated = await apiFetch<TournamentDetail>(
          `/tournaments/${encodeURIComponent(id)}/join`,
          { method: 'POST' }
        );
        setDetail(updated);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not join tournament');
      } finally {
        setBusy(false);
      }
    })();
  }, [id, detail, user, searchParams, setSearchParams]);

  if (loading && (id ? !detail : tournaments.length === 0)) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-ink-secondary">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading tournaments...
      </div>
    );
  }

  if (id && detail) {
    const t = detail.tournament;
    const isJoined = !!user && detail.participants.some((p) => p.userId === user.id);
    const isCreator = !!user && user.id === t.creatorId;
    const rounds = Array.from(
      new Set(detail.matches.map((m) => m.roundNumber))
    ).sort((a, b) => a - b);

    const myActiveMatch =
      t.status === 'active' && user
        ? detail.matches.find(
            (m) =>
              m.roundNumber === t.currentRound &&
              m.status === 'active' &&
              (m.whiteId === user.id || m.blackId === user.id)
          )
        : undefined;
    const activeRoundRemaining = detail.matches.filter(
      (m) => m.roundNumber === t.currentRound && m.status === 'active'
    ).length;
    const myActiveTargetUrl = myActiveMatch
      ? myActiveMatch.isBotMatch
        ? `/bot?level=${myActiveMatch.botLevel ?? t.botLevel}&tc=${encodeURIComponent(t.timeControl)}&tournamentId=${encodeURIComponent(t.id)}&matchId=${encodeURIComponent(myActiveMatch.id)}&color=${myActiveMatch.whiteId === user?.id ? 'white' : 'black'}`
        : myActiveMatch.gameId
          ? `/game/${myActiveMatch.gameId}`
          : null
      : null;
    const myActiveOpponent = myActiveMatch
      ? myActiveMatch.whiteId === user?.id
        ? (myActiveMatch.blackUsername ??
          `Stockfish Lv.${myActiveMatch.botLevel ?? t.botLevel}`)
        : (myActiveMatch.whiteUsername ??
          `Stockfish Lv.${myActiveMatch.botLevel ?? t.botLevel}`)
      : null;

    return (
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link
              to="/tournaments"
              className="text-xs text-ink-muted hover:text-ink-primary"
            >
              ← All Tournaments
            </Link>
            <h1 className="mt-1 flex items-center gap-2 text-2xl font-bold text-ink-primary">
              <Trophy className="h-6 w-6 text-accent" />
              {t.name}
            </h1>
            <p className="mt-1 text-xs text-ink-secondary">
              Hosted by <strong>{t.creatorUsername}</strong> • {t.timeControl} •{' '}
              {t.rated ? 'Rated' : 'Unrated'} •{' '}
              {t.botLevel === 0
                ? 'Odd-player: Free Bye'
                : `Odd-player Bot: Lv.${t.botLevel}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => copyInviteLink(t.id)}
              title="Copy direct invite link (auto-joins when opened)"
              className="inline-flex min-h-[40px] sm:min-h-[36px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
            >
              {copiedInviteId === t.id ? (
                <>
                  <Check className="h-3.5 w-3.5 text-accent" />
                  Link Copied
                </>
              ) : (
                <>
                  <Share2 className="h-3.5 w-3.5 text-accent" />
                  Copy Invite Link
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => void loadDetail(t.id)}
              className="inline-flex min-h-[40px] sm:min-h-[36px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>

            {t.status === 'open' && !isJoined && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAction(`/tournaments/${t.id}/join`)}
                className="inline-flex min-h-[40px] sm:min-h-[36px] items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
              >
                Join Tournament
              </button>
            )}

            {t.status === 'open' && isJoined && !isCreator && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAction(`/tournaments/${t.id}/leave`)}
                className="inline-flex min-h-[40px] sm:min-h-[36px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-secondary hover:text-ink-primary disabled:opacity-50 cursor-pointer"
              >
                Leave
              </button>
            )}

            {t.status === 'open' && isCreator && (
              <button
                type="button"
                disabled={busy || detail.participants.length < 2}
                onClick={() => void handleAction(`/tournaments/${t.id}/start`)}
                className="inline-flex min-h-[40px] sm:min-h-[36px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                Start ({detail.participants.length} players)
              </button>
            )}

            {isCreator && (
              confirmDelete ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError(null);
                      try {
                        await apiFetch(`/tournaments/${t.id}`, {
                          method: 'DELETE',
                        });
                        navigate('/tournaments');
                      } catch (err) {
                        setError(
                          err instanceof Error
                            ? err.message
                            : 'Could not delete tournament'
                        );
                      } finally {
                        setBusy(false);
                        setConfirmDelete(false);
                      }
                    }}
                    className="inline-flex min-h-[40px] sm:min-h-[36px] items-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmDelete(false)}
                    className="inline-flex min-h-[40px] sm:min-h-[36px] items-center rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-2 text-xs font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                  title="Delete this tournament"
                  className="inline-flex min-h-[40px] sm:min-h-[36px] items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-400 hover:bg-red-500/20 disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete
                </button>
              )
            )}
          </div>
        </div>

        {!user && searchParams.get('join') === '1' && t.status === 'open' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent-soft px-4 py-2.5 text-xs text-ink-primary">
            <span>
              You opened a tournament invite link. Sign in to join{' '}
              <strong>{t.name}</strong> automatically.
            </span>
            <Link
              to="/login"
              className="rounded-md bg-accent px-3 py-1 font-semibold text-white hover:bg-accent-hover"
            >
              Sign In
            </Link>
          </div>
        )}

        {inviteNotice && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-300">
            <span>{inviteNotice}</span>
            <button
              type="button"
              onClick={() => setInviteNotice(null)}
              className="shrink-0 font-semibold hover:text-amber-200 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-400">
            {error}
          </div>
        )}

        {t.status === 'active' && (myActiveMatch && myActiveTargetUrl ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 shadow-sm">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400">
                {myActiveMatch.isBotMatch ? (
                  <Bot className="h-5 w-5" />
                ) : (
                  <Swords className="h-5 w-5" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                    Your Active Match · Round {t.currentRound}
                  </span>
                </div>
                <p className="truncate text-sm font-semibold text-ink-primary">
                  vs {myActiveOpponent}{' '}
                  <span className="text-xs font-normal text-ink-secondary">
                    · Playing as{' '}
                    {myActiveMatch.whiteId === user?.id ? 'White' : 'Black'}
                  </span>
                </p>
              </div>
            </div>
            <Link
              to={myActiveTargetUrl}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-md shadow-emerald-600/20 hover:bg-emerald-500"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              {myActiveMatch.isBotMatch ? 'Play Bot Match' : 'Play Match'}
            </Link>
          </div>
        ) : isJoined ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface-panel px-4 py-3">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                <Clock className="h-4 w-4 animate-pulse" />
              </div>
              <div>
                <p className="text-xs font-semibold text-ink-primary">
                  Waiting for other matches in Round {t.currentRound} to finish
                </p>
                <p className="text-[11px] text-ink-secondary">
                  {activeRoundRemaining}{' '}
                  {activeRoundRemaining === 1 ? 'match' : 'matches'} still in
                  progress
                </p>
              </div>
            </div>
            <span className="rounded-full bg-surface-elevated px-2.5 py-1 text-[11px] font-medium text-ink-muted tabular-nums">
              Round {t.currentRound}/{t.totalRounds}
            </span>
          </div>
        ) : null)}

        <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
          {/* Standings */}
          <section className="rounded-xl border border-border-subtle bg-surface-panel p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
                <Users className="h-4 w-4 text-accent" />
                Standings ({detail.participants.length})
              </h2>
              <span className="rounded-full bg-surface-elevated px-2.5 py-0.5 text-[11px] font-medium capitalize text-ink-secondary">
                {t.status}
                {t.status === 'active'
                  ? ` · R${t.currentRound}/${t.totalRounds}`
                  : ''}
              </span>
            </div>

            <div className="space-y-1.5">
              {detail.participants.map((p, idx) => {
                const isMe = !!user && p.userId === user.id;
                const rankBadgeClass =
                  idx === 0
                    ? 'border border-amber-400/40 bg-amber-500/20 text-amber-300 font-bold'
                    : idx === 1
                      ? 'border border-slate-300/30 bg-slate-300/15 text-slate-200 font-bold'
                      : idx === 2
                        ? 'border border-orange-500/35 bg-orange-600/20 text-orange-300 font-bold'
                        : 'text-ink-muted font-medium';
                return (
                  <div
                    key={p.userId}
                    className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs transition-colors ${
                      isMe
                        ? 'border-emerald-500/40 bg-emerald-500/10'
                        : 'border-transparent bg-surface-bg'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`inline-flex h-5 min-w-[26px] items-center justify-center rounded px-1 text-[11px] tabular-nums ${rankBadgeClass}`}
                      >
                        #{idx + 1}
                      </span>
                      <span
                        className={`truncate font-medium ${
                          isMe ? 'text-emerald-300 font-semibold' : 'text-ink-primary'
                        }`}
                      >
                        {p.username}
                      </span>
                      {isMe && (
                        <span className="shrink-0 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-400">
                          You
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 tabular-nums">
                      <span className="text-ink-muted">{p.gamesPlayed}g</span>
                      <span className="rounded bg-surface-elevated px-2 py-0.5 font-semibold text-accent">
                        {p.score}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Rounds & Matches */}
          <section className="space-y-4">
            {rounds.length === 0 ? (
              <div className="rounded-xl border border-border-subtle bg-surface-panel p-8 text-center text-sm text-ink-secondary">
                Waiting for players to join. The creator can start the
                tournament once at least 2 players have joined. If there is an
                odd number of players (like 3), the bye player plays Stockfish
                Lv.{t.botLevel} while the other two play!
              </div>
            ) : (
              rounds.map((r) => {
                const rMatches = detail.matches.filter(
                  (m) => m.roundNumber === r
                );
                return (
                  <div
                    key={r}
                    className="rounded-xl border border-border-subtle bg-surface-panel p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-ink-primary">
                        Round {r}
                      </h3>
                      {r === t.currentRound && t.status === 'active' && (
                        <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-[11px] font-medium text-accent">
                          Current Round
                        </span>
                      )}
                    </div>

                    <div className="space-y-2">
                      {rMatches.map((m) => {
                        const isMyMatch =
                          !!user &&
                          (m.whiteId === user.id || m.blackId === user.id);
                        const botLvl = m.botLevel ?? t.botLevel;
                        const whiteLabel =
                          m.whiteUsername ?? `Stockfish Lv.${botLvl}`;
                        const blackLabel =
                          m.blackUsername ?? `Stockfish Lv.${botLvl}`;

                        return (
                          <div
                            key={m.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-bg px-3 py-2.5 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {m.isBotMatch ? (
                                <Bot className="h-4 w-4 shrink-0 text-amber-400" />
                              ) : (
                                <Swords className="h-4 w-4 shrink-0 text-accent" />
                              )}
                              <span className="font-medium text-ink-primary truncate">
                                {whiteLabel}
                              </span>
                              <span className="text-ink-muted">vs</span>
                              <span className="font-medium text-ink-primary truncate">
                                {blackLabel}
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              {m.status === 'completed' ? (
                                <>
                                  <span className="rounded bg-surface-elevated px-2 py-0.5 font-semibold text-ink-primary tabular-nums">
                                    {m.result ?? 'Done'}
                                  </span>
                                  {m.gameId && (
                                    <Link
                                      to={`/review?gameId=${encodeURIComponent(m.gameId)}`}
                                      className="inline-flex min-h-[38px] sm:min-h-[32px] items-center rounded-md border border-border-subtle px-2.5 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink-primary"
                                    >
                                      Review
                                    </Link>
                                  )}
                                </>
                              ) : m.status === 'active' ? (
                                <>
                                  {m.isBotMatch ? (
                                    isMyMatch ? (
                                      <Link
                                        to={`/bot?level=${botLvl}&tc=${encodeURIComponent(t.timeControl)}&tournamentId=${encodeURIComponent(t.id)}&matchId=${encodeURIComponent(m.id)}&color=${m.whiteId === user?.id ? 'white' : 'black'}`}
                                        className="inline-flex min-h-[38px] sm:min-h-[32px] items-center gap-1 rounded-md bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-500"
                                      >
                                        <Bot className="h-3.5 w-3.5" />
                                        Play Bot Match
                                      </Link>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setWatchFlip(false);
                                          setWatchingBotMatch(m);
                                        }}
                                        className="inline-flex min-h-[38px] sm:min-h-[32px] items-center gap-1 rounded-md border border-border-subtle bg-surface-elevated px-3 py-1.5 font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
                                      >
                                        <Eye className="h-3.5 w-3.5 text-amber-400" />
                                        Spectate
                                      </button>
                                    )
                                  ) : m.gameId ? (
                                    isMyMatch ? (
                                      <Link
                                        to={`/game/${m.gameId}`}
                                        className="inline-flex min-h-[38px] sm:min-h-[32px] items-center gap-1 rounded-md bg-accent px-3 py-1.5 font-semibold text-white hover:bg-accent-hover"
                                      >
                                        <Play className="h-3.5 w-3.5" />
                                        Play Match
                                      </Link>
                                    ) : (
                                      <Link
                                        to={`/game/${m.gameId}`}
                                        className="inline-flex min-h-[38px] sm:min-h-[32px] items-center gap-1 rounded-md border border-border-subtle bg-surface-elevated px-3 py-1.5 font-medium text-ink-primary hover:bg-surface-hover"
                                      >
                                        <Eye className="h-3.5 w-3.5 text-accent" />
                                        Spectate
                                      </Link>
                                    )
                                  ) : null}
                                  {isCreator && (
                                    confirmSkipId === m.id ? (
                                      <div className="inline-flex items-center gap-1">
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={async () => {
                                            setConfirmSkipId(null);
                                            await handleAction(
                                              `/tournaments/${t.id}/matches/${m.id}/skip`
                                            );
                                          }}
                                          className="inline-flex min-h-[38px] sm:min-h-[32px] items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-500 disabled:opacity-50 cursor-pointer"
                                        >
                                          <SkipForward className="h-3.5 w-3.5" />
                                          Confirm Skip
                                        </button>
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() => setConfirmSkipId(null)}
                                          className="inline-flex min-h-[38px] sm:min-h-[32px] items-center rounded-md border border-border-subtle bg-surface-elevated px-2 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => setConfirmSkipId(m.id)}
                                        title="Host: Skip stuck match (mark aborted & advance round)"
                                        className="inline-flex min-h-[38px] sm:min-h-[32px] items-center gap-1 rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-400 hover:bg-red-500/20 disabled:opacity-50 cursor-pointer"
                                      >
                                        <SkipForward className="h-3.5 w-3.5" />
                                        Skip
                                      </button>
                                    )
                                  )}
                                </>
                              ) : (
                                <span className="text-ink-muted">Pending</span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            )}
          </section>
        </div>

        {watchingBotMatch && (() => {
          const watchedMatch =
            detail.matches.find((m) => m.id === watchingBotMatch.id) ??
            watchingBotMatch;
          const isMatchCompleted =
            liveBotState?.status === 'completed' ||
            watchedMatch.status === 'completed';
          return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) setWatchingBotMatch(null);
            }}
          >
            <div className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto rounded-xl border border-border-subtle bg-surface-panel p-4 sm:p-5 shadow-2xl space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {isMatchCompleted ? (
                    <span className="inline-flex items-center rounded bg-surface-elevated px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-ink-secondary">
                      Final
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded bg-red-600/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-red-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-red-400 animate-pulse" />
                      Live
                    </span>
                  )}
                  <h3 className="truncate text-sm font-semibold text-ink-primary">
                    {watchedMatch.whiteUsername ??
                      `Stockfish Lv.${watchedMatch.botLevel ?? t.botLevel}`}{' '}
                    vs{' '}
                    {watchedMatch.blackUsername ??
                      `Stockfish Lv.${watchedMatch.botLevel ?? t.botLevel}`}
                  </h3>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setWatchFlip((f) => !f)}
                    className="inline-flex items-center gap-1 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                    title="Flip Board"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setWatchingBotMatch(null)}
                    className="inline-flex items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated p-1.5 text-ink-secondary hover:text-ink-primary cursor-pointer"
                    aria-label="Close"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {!liveBotState ? (
                watchedMatch.status === 'completed' ? (
                  <div className="rounded-lg border border-border-subtle bg-surface-bg p-8 text-center text-xs text-ink-secondary space-y-3">
                    <p>
                      Match ended (
                      <span className="font-semibold text-ink-primary">
                        {watchedMatch.result ?? 'completed'}
                      </span>
                      ).
                    </p>
                    {watchedMatch.gameId && (
                      <Link
                        to={`/review?gameId=${encodeURIComponent(watchedMatch.gameId)}`}
                        className="inline-flex items-center rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover"
                      >
                        Review Game
                      </Link>
                    )}
                  </div>
                ) : (
                <div className="rounded-lg border border-border-subtle bg-surface-bg p-8 text-center text-xs text-ink-muted">
                  <Loader2 className="mx-auto h-5 w-5 animate-spin text-accent" />
                  <p className="mt-2">
                    Waiting for player&apos;s bot match board to sync...
                  </p>
                </div>
                )
              ) : (
                <div className="grid gap-4 sm:grid-cols-[minmax(0,380px)_1fr] items-start">
                  <div className="space-y-2">
                    {(() => {
                      const topColor = watchFlip ? 'white' : 'black';
                      const botColor = watchFlip ? 'black' : 'white';
                      const fmt = (ms: number) => {
                        if (liveBotState.timeControl === 'unlimited') return '∞';
                        const totalSec = Math.max(0, Math.ceil(ms / 1000));
                        const m = Math.floor(totalSec / 60);
                        const s = totalSec % 60;
                        return `${m}:${s.toString().padStart(2, '0')}`;
                      };
                      const renderWatchBar = (c: 'white' | 'black') => {
                        const name =
                          c === 'white'
                            ? liveBotState.whiteName
                            : liveBotState.blackName;
                        const ms =
                          c === 'white'
                            ? liveBotState.whiteMs
                            : liveBotState.blackMs;
                        const active =
                          liveBotState.status === 'active' &&
                          ((liveBotState.turn === 'w' && c === 'white') ||
                            (liveBotState.turn === 'b' && c === 'black'));
                        return (
                          <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-surface-bg px-3 py-1.5 text-xs">
                            <span className="font-semibold text-ink-primary truncate">
                              {name}
                            </span>
                            <span
                              className={`rounded px-2 py-0.5 font-mono font-bold tabular-nums ${
                                active
                                  ? 'bg-white text-zinc-900'
                                  : 'bg-surface-elevated text-ink-muted'
                              }`}
                            >
                              {fmt(ms)}
                            </span>
                          </div>
                        );
                      };
                      const lastMovePair =
                        liveBotState.lastMove &&
                        liveBotState.lastMove.length >= 4
                          ? ([
                              liveBotState.lastMove.slice(0, 2) as Key,
                              liveBotState.lastMove.slice(2, 4) as Key,
                            ] as [Key, Key])
                          : undefined;
                      return (
                        <>
                          {renderWatchBar(topColor)}
                          <ChessBoard
                            fen={liveBotState.fen}
                            orientation={watchFlip ? 'black' : 'white'}
                            turnColor={
                              liveBotState.turn === 'b' ? 'black' : 'white'
                            }
                            lastMove={lastMovePair}
                            movableColor={undefined}
                          />
                          {renderWatchBar(botColor)}
                        </>
                      );
                    })()}
                  </div>

                  <div className="rounded-lg border border-border-subtle bg-surface-bg p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs text-ink-secondary">
                      <span>Moves ({liveBotState.sanMoves.length} plies)</span>
                      {liveBotState.result && (
                        <span className="rounded bg-accent-soft px-2 py-0.5 font-semibold text-accent">
                          {liveBotState.result}
                        </span>
                      )}
                    </div>
                    <div className="max-h-[260px] overflow-y-auto text-xs font-mono text-ink-primary space-y-1">
                      {liveBotState.sanMoves.length === 0 ? (
                        <p className="text-ink-muted">No moves yet.</p>
                      ) : (
                        Array.from(
                          {
                            length: Math.ceil(
                              liveBotState.sanMoves.length / 2
                            ),
                          },
                          (_, idx) => (
                            <div key={idx} className="grid grid-cols-[28px_1fr_1fr] gap-1">
                              <span className="text-ink-muted">{idx + 1}.</span>
                              <span>{liveBotState.sanMoves[idx * 2] ?? ''}</span>
                              <span>
                                {liveBotState.sanMoves[idx * 2 + 1] ?? ''}
                              </span>
                            </div>
                          )
                        )
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
          );
        })()}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-ink-primary">
            <Trophy className="h-6 w-6 text-accent" />
            Tournaments
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Create round-robin tournaments, spectate ongoing matches, and play
            a bot bye match automatically when there is an odd number of
            players (e.g. 3 players).
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex min-h-[40px] sm:min-h-[36px] items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          Create Tournament
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-400">
          {error}
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="rounded-xl border border-border-subtle bg-surface-panel p-5 space-y-4"
        >
          <h2 className="text-sm font-semibold text-ink-primary">
            New Round-Robin Tournament
          </h2>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-ink-secondary mb-1">
                Tournament Name
              </label>
              <input
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Evening Blitz Cup"
                className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-sm text-ink-primary focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-ink-secondary mb-1">
                Time Control
              </label>
              <select
                value={timeControl}
                onChange={(e) => setTimeControl(e.target.value as TimeControl)}
                className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-sm text-ink-primary focus:border-accent focus:outline-none"
              >
                {TIME_CONTROLS.map((tc) => (
                  <option key={tc} value={tc}>
                    {tc}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-ink-secondary mb-1">
                Odd-Player Bye (Optional Bot)
              </label>
              <select
                value={botLevel}
                onChange={(e) => setBotLevel(Number(e.target.value))}
                className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-sm text-ink-primary focus:border-accent focus:outline-none"
              >
                <option value={0}>No Bot (Free Bye — automatic 1 pt)</option>
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((lvl) => (
                  <option key={lvl} value={lvl}>
                    Stockfish Level {lvl}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-end pb-2">
              <label className="inline-flex min-h-[38px] items-center gap-2.5 text-xs font-medium text-ink-secondary select-none cursor-pointer">
                <input
                  type="checkbox"
                  disabled={timeControl === 'unlimited'}
                  checked={timeControl === 'unlimited' ? false : rated}
                  onChange={(e) => setRated(e.target.checked)}
                  className="h-4 w-4 rounded border-border-strong accent-emerald-500 cursor-pointer disabled:opacity-50"
                />
                <span>Rated human games</span>
              </label>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="min-h-[40px] sm:min-h-[36px] rounded-lg border border-border-subtle px-3 py-2 text-xs font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="min-h-[40px] sm:min-h-[36px] rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
            >
              {busy ? 'Creating...' : 'Create Tournament'}
            </button>
          </div>
        </form>
      )}

      <div className="space-y-3">
        {tournaments.length === 0 ? (
          <div className="rounded-xl border border-border-subtle bg-surface-panel p-8 text-center text-sm text-ink-secondary">
            No tournaments yet. Create one to start playing!
          </div>
        ) : (
          tournaments.map((t) => (
            <Link
              key={t.id}
              to={`/tournaments/${t.id}`}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface-panel p-4 hover:border-accent/50 transition-colors"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-ink-primary">
                    {t.name}
                  </span>
                  <span className="rounded-full bg-surface-elevated px-2 py-0.5 text-[11px] font-medium capitalize text-ink-secondary">
                    {t.status}
                  </span>
                </div>
                <p className="mt-1 text-xs text-ink-secondary">
                  Host: {t.creatorUsername} • {t.timeControl} •{' '}
                  {t.rated ? 'Rated' : 'Unrated'} •{' '}
                  {t.botLevel === 0 ? 'Free Bye' : `Bot Bye Lv.${t.botLevel}`}
                </p>
              </div>
              <div className="flex items-center gap-3 text-xs text-ink-secondary tabular-nums">
                <span className="inline-flex items-center gap-1">
                  <Users className="h-3.5 w-3.5" />
                  {t.participantCount}
                </span>
                {t.status === 'active' && (
                  <span className="text-accent font-medium">
                    Round {t.currentRound}/{t.totalRounds}
                  </span>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    copyInviteLink(t.id);
                  }}
                  title="Copy direct invite link"
                  className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface-elevated px-2 py-1 text-[11px] font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
                >
                  {copiedInviteId === t.id ? (
                    <>
                      <Check className="h-3 w-3 text-accent" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Share2 className="h-3 w-3 text-accent" />
                      Invite
                    </>
                  )}
                </button>
              </div>
            </Link>
          ))
        )}
      </div>
    </div>
  );
}
