import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  BookOpen,
  Bot,
  Clock,
  Crown,
  GraduationCap,
  Info,
  LayoutGrid,
  Menu,
  MonitorSmartphone,
  Moon,
  Play,
  SearchCheck,
  Settings,
  Sun,
  Swords,
  Trophy,
  User,
  Users,
  X,
} from 'lucide-react';
import { ApiError, api } from '../services/api';
import { notificationService } from '../services/notifications';
import { soundService } from '../services/sound';
import { wsClient } from '../services/ws';
import { useAuth } from '../store/auth';
import { usePreferences } from '../store/preferences';
import type {
  ActiveGameSummary,
  ChallengeSummary,
  ServerWsMessage,
} from '../types/contracts';
import { AuthModal } from './AuthModal';
import { DiscordNotice } from './DiscordNotice';
import { SwitchDeviceModal } from './SwitchDeviceModal';

const NAV_ITEMS = [
  { to: '/', label: 'Lobby', icon: Crown, end: true },
  { to: '/bot', label: 'Play Bot', icon: Bot, end: false },
  { to: '/openings', label: 'Openings', icon: BookOpen, end: false },
  { to: '/trainer', label: 'Trainer', icon: GraduationCap, end: false },
  { to: '/review', label: 'Review', icon: SearchCheck, end: false },
  { to: '/editor', label: 'Editor', icon: LayoutGrid, end: false },
  { to: '/tournaments', label: 'Tournaments', icon: Trophy, end: false },
  { to: '/friends', label: 'Friends', icon: Users, end: false },
];

interface PendingTournamentMatch {
  matchId: string;
  tournamentName: string;
  roundNumber: number;
  opponentName: string;
  timeControl: string;
  playerColor: 'white' | 'black';
  isBotMatch: boolean;
  targetUrl: string;
}

const TOURNAMENT_AUTOJOIN_MS = 2500;

export function Layout({ children }: { children: ReactNode }) {
  const { user, loading, openAuthModal, openSwitchDevice } = useAuth();
  const { prefs, toggleTheme } = usePreferences();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [incomingChallenges, setIncomingChallenges] = useState<ChallengeSummary[]>([]);
  const [myActiveGames, setMyActiveGames] = useState<ActiveGameSummary[]>([]);
  const [challengeBusyId, setChallengeBusyId] = useState<string | null>(null);
  const [challengeError, setChallengeError] = useState<string | null>(null);
  const [pendingTournamentMatch, setPendingTournamentMatch] =
    useState<PendingTournamentMatch | null>(null);
  const [matchCountdownPct, setMatchCountdownPct] = useState(100);
  const [updateReady, setUpdateReady] = useState(false);
  const location = useLocation();
  const locationRef = useRef(location);
  locationRef.current = location;
  const isInActivePlayRoute =
    location.pathname.startsWith('/game/') ||
    location.pathname.startsWith('/bot');

  // Auto-refresh on new deploy (checks /version.json on visibility/focus/interval)
  useEffect(() => {
    let cancelled = false;
    const checkVersion = async () => {
      if (cancelled) return;
      try {
        const res = await fetch(`/version.json?t=${Date.now()}`, {
          cache: 'no-store',
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { buildId?: string };
        if (cancelled) return;
        if (
          data.buildId &&
          typeof __APP_BUILD_ID__ === 'string' &&
          data.buildId !== __APP_BUILD_ID__
        ) {
          setUpdateReady(true);
        }
      } catch {
        // Ignore offline/network errors
      }
    };

    const initialTimer = window.setTimeout(() => {
      void checkVersion();
    }, 3000);
    const interval = window.setInterval(() => {
      void checkVersion();
    }, 30_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkVersion();
      }
    };
    const onFocusOrOnline = () => {
      void checkVersion();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocusOrOnline);
    window.addEventListener('online', onFocusOrOnline);
    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocusOrOnline);
      window.removeEventListener('online', onFocusOrOnline);
    };
  }, []);

  useEffect(() => {
    if (!updateReady || isInActivePlayRoute) return;
    window.location.reload();
  }, [updateReady, isInActivePlayRoute]);
  const navigate = useNavigate();
  const isSettingsOpen = location.pathname === '/settings';

  useEffect(() => {
    setIncomingChallenges([]);
    setMyActiveGames([]);
    setChallengeError(null);
    setPendingTournamentMatch(null);
  }, [user?.id]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const refreshActive = async () => {
      try {
        const list = await api.getMyActiveGames();
        if (!cancelled) {
          setMyActiveGames(list);
        }
      } catch {
        // Ignore transient network errors
      }
    };
    void refreshActive();
    const interval = window.setInterval(() => {
      void refreshActive();
    }, 15_000);
    const onFocusOrVisible = () => {
      if (document.visibilityState !== 'hidden') {
        void refreshActive();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [user?.id, location.pathname]);

  useEffect(() => {
    if (!user) return;
    wsClient.connect();
    const unsub = wsClient.subscribe((msg: ServerWsMessage) => {
      if (msg.type === 'lobby:snapshot') {
        const mine = msg.activeGames.filter(
          (g) => g.white.id === user.id || g.black.id === user.id
        );
        setMyActiveGames(mine);
        return;
      }
      if (msg.type === 'game:ended') {
        setMyActiveGames((prev) => prev.filter((g) => g.gameId !== msg.gameId));
        return;
      }
      if (msg.type === 'lobby:direct_challenge') {
        setIncomingChallenges((prev) => {
          if (prev.some((c) => c.id === msg.challenge.id)) return prev;
          return [msg.challenge, ...prev];
        });
        setChallengeError(null);
        soundService.play('challenge');
        notificationService.notify({
          title: 'Direct Challenge — Chess Park',
          body: `${msg.challenge.creator.username} challenged you (${msg.challenge.timeControl} ${msg.challenge.rated ? 'Rated' : 'Casual'})`,
          tabAlert: `⚔ Challenge from ${msg.challenge.creator.username}`,
          tag: `challenge-${msg.challenge.id}`,
          onClick: () => navigate(`/challenge/${msg.challenge.id}`),
        });
        return;
      }
      if (msg.type === 'lobby:challenge_removed') {
        setIncomingChallenges((prev) =>
          prev.filter((c) => c.id !== msg.challengeId)
        );
        return;
      }
      if (msg.type === 'lobby:challenge_accepted') {
        setIncomingChallenges((prev) =>
          prev.filter((c) => c.id !== msg.challengeId)
        );
        if (msg.creatorId && msg.creatorId === user.id) {
          notificationService.notify({
            title: 'Match Started — Chess Park',
            body: 'Your opponent accepted your challenge! Click to jump into the game.',
            tabAlert: '♟ Match Started!',
            tag: `game-start-${msg.gameId}`,
            onClick: () => navigate(`/game/${msg.gameId}`, { replace: true }),
          });
          navigate(`/game/${msg.gameId}`, { replace: true });
        }
        return;
      }
      if (msg.type === 'tournament:match_ready') {
        const targetUrl = msg.isBotMatch
          ? `/bot?level=${msg.botLevel ?? 3}&tc=${encodeURIComponent(msg.timeControl)}&tournamentId=${encodeURIComponent(msg.tournamentId)}&matchId=${encodeURIComponent(msg.matchId)}&color=${msg.playerColor}`
          : msg.gameId
            ? `/game/${msg.gameId}`
            : null;
        if (!targetUrl) return;
        const currentLoc = locationRef.current;
        if (
          msg.isBotMatch
            ? currentLoc.pathname === '/bot' &&
              new URLSearchParams(currentLoc.search).get('matchId') === msg.matchId
            : currentLoc.pathname === targetUrl
        ) {
          return;
        }
        try {
          const raw = sessionStorage.getItem('cp_joined_t_matches');
          const seen: string[] = raw ? (JSON.parse(raw) as string[]) : [];
          if (seen.includes(msg.matchId)) return;
          seen.push(msg.matchId);
          sessionStorage.setItem(
            'cp_joined_t_matches',
            JSON.stringify(seen.slice(-50))
          );
        } catch {
          // Ignore storage errors
        }
        soundService.play('gameStart');
        notificationService.notify({
          title: `Round ${msg.roundNumber} Started — ${msg.tournamentName}`,
          body: msg.isBotMatch
            ? `Your tournament bot match vs ${msg.opponentName} is ready!`
            : `Your Round ${msg.roundNumber} match vs ${msg.opponentName} has started!`,
          tabAlert: `🏆 Round ${msg.roundNumber} Match!`,
          tag: `tournament-match-${msg.matchId}`,
          onClick: () => {
            setPendingTournamentMatch(null);
            navigate(targetUrl, { replace: true });
          },
        });
        setMatchCountdownPct(100);
        setPendingTournamentMatch({
          matchId: msg.matchId,
          tournamentName: msg.tournamentName,
          roundNumber: msg.roundNumber,
          opponentName: msg.opponentName,
          timeControl: msg.timeControl,
          playerColor: msg.playerColor,
          isBotMatch: msg.isBotMatch,
          targetUrl,
        });
      }
    });
    return () => {
      unsub();
    };
  }, [user, navigate]);

  useEffect(() => {
    if (!pendingTournamentMatch) return;
    const start = performance.now();
    const targetUrl = pendingTournamentMatch.targetUrl;
    const interval = window.setInterval(() => {
      const elapsed = performance.now() - start;
      const pct = Math.max(0, 100 - (elapsed / TOURNAMENT_AUTOJOIN_MS) * 100);
      setMatchCountdownPct(pct);
      if (elapsed >= TOURNAMENT_AUTOJOIN_MS) {
        window.clearInterval(interval);
        setPendingTournamentMatch(null);
        navigate(targetUrl, { replace: true });
      }
    }, 30);
    return () => window.clearInterval(interval);
  }, [pendingTournamentMatch, navigate]);

  const handleAcceptIncoming = async (challengeId: string) => {
    setChallengeBusyId(challengeId);
    setChallengeError(null);
    try {
      const res = await api.acceptChallenge(challengeId);
      setIncomingChallenges((prev) => prev.filter((c) => c.id !== challengeId));
      navigate(`/game/${res.gameId}`);
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.status === 404 ||
          err.code === 'CHALLENGE_NOT_OPEN' ||
          err.code === 'CHALLENGE_EXPIRED')
      ) {
        setIncomingChallenges((prev) => prev.filter((c) => c.id !== challengeId));
      } else {
        setChallengeError(
          err instanceof ApiError ? err.message : 'Could not accept challenge.'
        );
      }
    } finally {
      setChallengeBusyId(null);
    }
  };

  const handleDeclineIncoming = async (challengeId: string) => {
    setChallengeBusyId(challengeId);
    try {
      await api.cancelChallenge(challengeId);
    } catch {
      // Ignore if already cancelled
    } finally {
      setIncomingChallenges((prev) => prev.filter((c) => c.id !== challengeId));
      setChallengeBusyId(null);
    }
  };

  return (
    <div className="flex min-h-screen flex-col lg:flex-row bg-surface-bg text-ink-primary">
      {/* Desktop Left Sidebar (Lumichess-style) */}
      <aside className="hidden lg:flex lg:w-56 lg:shrink-0 lg:flex-col lg:justify-between lg:sticky lg:top-0 lg:h-screen border-r border-border-subtle bg-surface-panel px-3 py-4">
        <div className="space-y-5 overflow-y-auto">
          <Link
            to="/"
            className="flex items-center gap-2.5 px-2 text-lg font-extrabold tracking-tight text-ink-primary"
          >
            <img
              src="/favicon.svg"
              alt=""
              className="h-7 w-7 shrink-0 rounded-md"
              width={28}
              height={28}
            />
            <span>Chess Park</span>
          </Link>

          <nav className="flex flex-col gap-1" aria-label="Sidebar Primary">
            {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-accent-soft text-accent'
                      : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>
        </div>

        <div className="space-y-2 border-t border-border-subtle pt-3">
          <button
            type="button"
            onClick={() =>
              openSwitchDevice({
                redirectPath: location.pathname.startsWith('/game/')
                  ? location.pathname
                  : myActiveGames[0]
                    ? `/game/${myActiveGames[0].gameId}`
                    : '/',
                tab: 'send',
              })
            }
            className="flex w-full items-center gap-2.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
          >
            <MonitorSmartphone className="h-4 w-4 text-accent" />
            <span>Switch Device</span>
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={
                prefs.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
              }
              title={prefs.theme === 'dark' ? 'Light Theme' : 'Dark Theme'}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated py-2 text-xs font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
            >
              {prefs.theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span>{prefs.theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/settings')}
              aria-label="Settings"
              title="Settings"
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border cursor-pointer ${
                isSettingsOpen
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
              }`}
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          </div>

          {loading ? (
            <div className="h-9 w-full animate-pulse rounded-lg bg-surface-elevated" />
          ) : user ? (
            <div className="flex items-center gap-1.5">
              <Link
                to={`/profile/${encodeURIComponent(user.username)}`}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-border-subtle bg-surface-elevated px-2.5 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover"
              >
                <User className="h-3.5 w-3.5 shrink-0 text-accent" />
                <span className="truncate">{user.username}</span>
              </Link>
              <button
                type="button"
                onClick={() => openAuthModal(user.isClaimed ? 'login' : 'claim')}
                className="shrink-0 rounded-lg bg-accent px-2.5 py-2 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer"
              >
                {user.isClaimed ? 'Acct' : 'Claim'}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => openAuthModal('login')}
              className="w-full rounded-lg border border-border-subtle bg-surface-elevated py-2 text-xs font-semibold text-ink-primary hover:bg-surface-hover cursor-pointer"
            >
              Log In
            </button>
          )}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
      <header className="sticky top-0 z-40 border-b border-border-subtle bg-surface-panel/95 backdrop-blur-xs lg:hidden">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-2 sm:gap-3 px-3 sm:px-4">
          <div className="flex flex-1 items-center gap-2 lg:gap-3 xl:gap-5 min-w-0">
            <Link
              to="/"
              className="flex shrink-0 items-center gap-2 whitespace-nowrap text-base font-bold tracking-tight text-ink-primary"
            >
              <img
                src="/favicon.svg"
                alt=""
                className="h-7 w-7 shrink-0 rounded-md"
                width={28}
                height={28}
              />
              <span>Chess Park</span>
            </Link>

            <nav
              className="hidden md:flex flex-1 items-center gap-0.5 xl:gap-1 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              aria-label="Primary"
            >
              {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  className={({ isActive }) =>
                    `inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-2 xl:px-2.5 py-1.5 text-xs lg:text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-accent-soft text-accent'
                        : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
                    }`
                  }
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{label}</span>
                </NavLink>
              ))}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={
                prefs.theme === 'dark'
                  ? 'Switch to light theme'
                  : 'Switch to dark theme'
              }
              title={
                prefs.theme === 'dark'
                  ? 'Switch to light theme'
                  : 'Switch to dark theme'
              }
              className="hidden sm:inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
            >
              {prefs.theme === 'dark' ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                if (isSettingsOpen) {
                  if (window.history.length > 1) navigate(-1);
                  else navigate('/');
                } else {
                  navigate('/settings');
                }
              }}
              aria-label={isSettingsOpen ? 'Close settings' : 'Settings'}
              title={isSettingsOpen ? 'Close settings' : 'Settings'}
              className={`hidden sm:inline-flex h-9 w-9 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                isSettingsOpen
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
              }`}
            >
              <Settings className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() =>
                openSwitchDevice({
                  redirectPath: location.pathname.startsWith('/game/')
                    ? location.pathname
                    : myActiveGames[0]
                      ? `/game/${myActiveGames[0].gameId}`
                      : '/',
                  tab: 'send',
                })
              }
              aria-label="Switch Device (PC / Phone)"
              title="Switch Device (PC ↔ Phone)"
              className="hidden sm:inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
            >
              <MonitorSmartphone className="h-4 w-4 text-accent" />
            </button>

            {loading ? (
              <div className="h-10 sm:h-9 w-24 sm:w-28 animate-pulse rounded-lg bg-surface-elevated" />
            ) : user ? (
              <div className="flex items-center gap-1.5">
                <Link
                  to={`/profile/${encodeURIComponent(user.username)}`}
                  className="inline-flex h-10 sm:h-9 items-center gap-1.5 sm:gap-2 rounded-lg border border-border-subtle bg-surface-elevated px-2 sm:px-2.5 text-xs sm:text-sm font-medium text-ink-primary transition-colors hover:bg-surface-hover"
                >
                  <User className="h-3.5 w-3.5 shrink-0 text-accent" />
                  <span className="max-w-[78px] truncate sm:max-w-[150px]">
                    {user.username}
                  </span>
                  {!user.isClaimed && (
                    <span className="hidden sm:inline-block rounded bg-surface-panel px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-muted border border-border-subtle">
                      Guest
                    </span>
                  )}
                </Link>

                <button
                  type="button"
                  onClick={() => openAuthModal(user.isClaimed ? 'login' : 'claim')}
                  className="inline-flex h-10 sm:h-9 items-center rounded-lg bg-accent px-2.5 sm:px-3 text-xs font-semibold text-white transition-colors hover:bg-accent-hover cursor-pointer"
                >
                  {user.isClaimed ? 'Account' : 'Claim'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => openAuthModal('login')}
                className="inline-flex h-10 sm:h-9 items-center rounded-lg border border-border-subtle bg-surface-elevated px-3 text-xs font-semibold text-ink-primary hover:bg-surface-hover cursor-pointer"
              >
                Log In
              </button>
            )}

            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={mobileMenuOpen}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-secondary hover:bg-surface-hover hover:text-ink-primary md:hidden cursor-pointer"
            >
              {mobileMenuOpen ? (
                <X className="h-4 w-4" />
              ) : (
                <Menu className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <nav
            className="max-h-[calc(100dvh-3.5rem)] overflow-y-auto border-t border-border-subtle bg-surface-panel px-4 py-3 md:hidden"
            aria-label="Mobile"
          >
            <div className="flex flex-col gap-1">
              {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  onClick={() => setMobileMenuOpen(false)}
                  className={({ isActive }) =>
                    `flex min-h-[44px] items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-accent-soft text-accent'
                        : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
                    }`
                  }
                >
                  <Icon className="h-4 w-4" />
                  <span>{label}</span>
                </NavLink>
              ))}
              <button
                type="button"
                onClick={() => {
                  toggleTheme();
                }}
                className="flex min-h-[44px] w-full items-center justify-between rounded-lg px-3 text-sm font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
              >
                <span className="flex items-center gap-3">
                  {prefs.theme === 'dark' ? (
                    <Sun className="h-4 w-4" />
                  ) : (
                    <Moon className="h-4 w-4" />
                  )}
                  <span>
                    {prefs.theme === 'dark' ? 'Light Theme' : 'Dark Theme'}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  openSwitchDevice({
                    redirectPath: location.pathname.startsWith('/game/')
                      ? location.pathname
                      : myActiveGames[0]
                        ? `/game/${myActiveGames[0].gameId}`
                        : '/',
                    tab: 'send',
                  });
                }}
                className="flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 text-sm font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
              >
                <MonitorSmartphone className="h-4 w-4 text-accent" />
                <span>Switch Device (PC ↔ Phone)</span>
              </button>
              <NavLink
                to="/settings"
                onClick={() => setMobileMenuOpen(false)}
                className={({ isActive }) =>
                  `flex min-h-[44px] items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-accent-soft text-accent'
                      : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
                  }`
                }
              >
                <Settings className="h-4 w-4" />
                <span>Settings</span>
              </NavLink>
              <NavLink
                to="/about"
                onClick={() => setMobileMenuOpen(false)}
                className={({ isActive }) =>
                  `flex min-h-[44px] items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-accent-soft text-accent'
                      : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
                  }`
                }
              >
                <Info className="h-4 w-4" />
                <span>About</span>
              </NavLink>
            </div>
          </nav>
        )}
      </header>

      <DiscordNotice />

      {(() => {
        const resumable = myActiveGames.find(
          (g) => location.pathname !== `/game/${g.gameId}`
        );
        if (!resumable) return null;
        const opponent =
          resumable.white.id === user?.id
            ? resumable.black.username
            : resumable.white.username;
        return (
          <div className="border-b border-emerald-500/30 bg-emerald-500/10">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <MonitorSmartphone className="h-4 w-4 shrink-0 text-emerald-400" />
                <span className="truncate font-medium text-ink-primary">
                  Live game in progress vs <strong>{opponent}</strong> ({resumable.timeControl})
                </span>
              </div>
              <Link
                to={`/game/${encodeURIComponent(resumable.gameId)}`}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
              >
                <Play className="h-3 w-3" />
                Continue on This Device
              </Link>
            </div>
          </div>
        );
      })()}

      <main className="mx-auto w-full max-w-7xl flex-1 px-3 sm:px-4 py-3 sm:py-6">
        {children}
      </main>

      <footer className="border-t border-border-subtle bg-surface-panel/60 py-4 text-xs text-ink-muted">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4">
          <span>Chess Park — Self-hosted multiplayer chess</span>
          <div className="flex items-center gap-4">
            <Link to="/feedback" className="hover:text-ink-primary">
              Feedback
            </Link>
            <Link to="/settings" className="hover:text-ink-primary">
              Settings
            </Link>
            <Link to="/about" className="hover:text-ink-primary">
              About
            </Link>
          </div>
        </div>
      </footer>
      </div>

      <AuthModal />
      <SwitchDeviceModal />

      {pendingTournamentMatch && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tournament-match-ready-title"
        >
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl border border-emerald-500/40 bg-surface-panel shadow-2xl">
            <div className="flex items-center justify-between border-b border-border-subtle bg-emerald-500/10 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400">
                  <Trophy className="h-4 w-4" />
                </div>
                <div>
                  <span className="inline-block rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                    Round {pendingTournamentMatch.roundNumber}
                  </span>
                  <h2
                    id="tournament-match-ready-title"
                    className="text-sm font-bold text-ink-primary"
                  >
                    Tournament Match Ready
                  </h2>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingTournamentMatch(null)}
                aria-label="Dismiss"
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-elevated hover:text-ink-primary cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div className="text-center space-y-1">
                <p className="text-xs font-medium text-ink-secondary">
                  {pendingTournamentMatch.tournamentName}
                </p>
                <div className="flex items-center justify-center gap-2 text-lg font-bold text-ink-primary">
                  {pendingTournamentMatch.isBotMatch ? (
                    <Bot className="h-5 w-5 text-amber-400 shrink-0" />
                  ) : (
                    <Swords className="h-5 w-5 text-emerald-400 shrink-0" />
                  )}
                  <span className="truncate">
                    vs {pendingTournamentMatch.opponentName}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-border-subtle bg-surface-bg p-3 text-xs">
                <div className="flex items-center justify-center gap-1.5 text-ink-secondary">
                  <Clock className="h-3.5 w-3.5 text-accent" />
                  <span className="font-semibold text-ink-primary">
                    {pendingTournamentMatch.timeControl}
                  </span>
                </div>
                <div className="flex items-center justify-center gap-2 text-ink-secondary border-l border-border-subtle">
                  <span
                    className={`h-3 w-3 rounded-sm border ${
                      pendingTournamentMatch.playerColor === 'white'
                        ? 'border-zinc-400 bg-white'
                        : 'border-zinc-600 bg-zinc-900'
                    }`}
                  />
                  <span className="font-semibold text-ink-primary">
                    Playing as{' '}
                    {pendingTournamentMatch.playerColor === 'white'
                      ? 'White'
                      : 'Black'}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-ink-muted">
                  <span>Starting automatically...</span>
                  <span className="tabular-nums">
                    {Math.max(
                      0,
                      Math.ceil(
                        (matchCountdownPct / 100) * (TOURNAMENT_AUTOJOIN_MS / 1000)
                      )
                    )}
                    s
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
                  <div
                    className="h-full bg-emerald-500 transition-[width] duration-75 ease-linear"
                    style={{ width: `${matchCountdownPct}%` }}
                  />
                </div>
              </div>

              <div className="flex gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setPendingTournamentMatch(null)}
                  className="flex-1 rounded-xl border border-border-subtle bg-surface-elevated py-2.5 text-xs font-semibold text-ink-secondary hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
                >
                  Dismiss
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = pendingTournamentMatch.targetUrl;
                    setPendingTournamentMatch(null);
                    navigate(target, { replace: true });
                  }}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2.5 text-xs font-bold text-white shadow-lg shadow-emerald-600/20 hover:bg-emerald-500 cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  Play Now
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {incomingChallenges.length > 0 && (
        <div className="fixed right-4 bottom-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
          {incomingChallenges.map((c) => (
            <div
              key={c.id}
              role="alert"
              className="rounded-xl border border-accent/50 bg-surface-panel p-4 shadow-xl space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
                  <Swords className="h-4 w-4 shrink-0 text-accent" />
                  <span>
                    <strong>{c.creator.username}</strong> challenged you!
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeclineIncoming(c.id)}
                  aria-label="Dismiss challenge"
                  className="text-ink-muted hover:text-ink-primary cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <p className="text-[11px] text-ink-secondary">
                {c.timeControl} • {c.rated ? 'Rated' : 'Casual'} •{' '}
                {c.colorPref === 'random' ? 'Random color' : `Host plays ${c.colorPref}`}
              </p>
              {challengeError && (
                <p className="text-[11px] text-red-400">{challengeError}</p>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={challengeBusyId === c.id}
                  onClick={() => void handleAcceptIncoming(c.id)}
                  className="flex-1 rounded-lg bg-accent py-1.5 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
                >
                  {challengeBusyId === c.id ? 'Joining...' : 'Accept & Play'}
                </button>
                <button
                  type="button"
                  disabled={challengeBusyId === c.id}
                  onClick={() => void handleDeclineIncoming(c.id)}
                  className="flex-1 rounded-lg border border-border-subtle bg-surface-elevated py-1.5 text-xs font-medium text-ink-secondary hover:text-ink-primary disabled:opacity-50 cursor-pointer"
                >
                  Decline
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
