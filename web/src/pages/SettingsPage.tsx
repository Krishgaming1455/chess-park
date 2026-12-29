import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Bell,
  BellOff,
  Headphones,
  Moon,
  Play,
  Settings as SettingsIcon,
  Sun,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { ChessBoard } from '../components/ChessBoard';
import { api, ApiError } from '../services/api';
import { useAuth } from '../store/auth';
import {
  NEURAL_VOICES,
  coachVoice,
  type NeuralVoiceId,
} from '../services/coachVoice';
import {
  notificationService,
  type BrowserNotificationPermission,
} from '../services/notifications';
import { soundService, type SoundThemePreference } from '../services/sound';
import {
  usePreferences,
  type BoardTheme,
  type PieceSet,
} from '../store/preferences';

const PREVIEW_FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';

const BOARD_THEMES: { id: BoardTheme; label: string; light: string; dark: string }[] = [
  { id: 'brown', label: 'Brown', light: '#f0d9b5', dark: '#b58863' },
  { id: 'emerald', label: 'Emerald', light: '#eeeed2', dark: '#769656' },
  { id: 'slate', label: 'Slate', light: '#dee3e6', dark: '#6d8299' },
];

const PIECE_SETS: { id: PieceSet; label: string; previewSrc?: string }[] = [
  { id: 'neo', label: 'Neo', previewSrc: '/pieces/neo/wN.svg' },
  { id: 'cburnett', label: 'CBurnett' },
  { id: 'merida', label: 'Merida', previewSrc: '/pieces/merida/wN.svg' },
  { id: 'alpha', label: 'Alpha', previewSrc: '/pieces/alpha/wN.svg' },
];

const SOUND_THEMES: { id: SoundThemePreference; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'wood', label: 'Wood' },
  { id: 'glass', label: 'Glass' },
  { id: 'tournament', label: 'Tournament' },
];

export function SettingsPage() {
  const navigate = useNavigate();
  const {
    prefs,
    setTheme,
    setBoardTheme,
    setPieceSet,
    setCustomBoardColors,
    setCustomPiece,
    setSoundEnabled,
    setSoundTheme,
    setSoundVolume,
    setPremoveEnabled,
    setNotificationsEnabled,
    setTutorVoiceEnabled,
    setTutorVoiceRate,
    setTutorVoiceId,
  } = usePreferences();
  const [notifPerm, setNotifPerm] = useState<BrowserNotificationPermission>(() =>
    notificationService.getPermission(),
  );
  const { user, refreshMe } = useAuth();
  const [ccUser, setCcUser] = useState(user?.chesscomUsername ?? '');
  const [liUser, setLiUser] = useState(user?.lichessUsername ?? '');
  const [linkSaving, setLinkSaving] = useState(false);
  const [linkMsg, setLinkMsg] = useState<string | null>(null);

  useEffect(() => {
    setCcUser(user?.chesscomUsername ?? '');
    setLiUser(user?.lichessUsername ?? '');
  }, [user?.chesscomUsername, user?.lichessUsername]);

  const handleSaveLinks = async () => {
    setLinkSaving(true);
    setLinkMsg(null);
    try {
      await api.updateLinkedProfiles({
        chesscomUsername: ccUser.trim() || null,
        lichessUsername: liUser.trim() || null,
      });
      await refreshMe();
      setLinkMsg('Saved! Your Chess.com & Lichess profiles sync across devices.');
    } catch (err) {
      setLinkMsg(err instanceof ApiError ? err.message : 'Failed to save linked profiles.');
    } finally {
      setLinkSaving(false);
    }
  };

  const handleClose = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/');
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (window.history.length > 1) {
          navigate(-1);
        } else {
          navigate('/');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate]);

  const voiceSupported = coachVoice.isSupported();

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <SettingsIcon className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-ink-primary">Settings</h1>
            <p className="text-xs text-ink-secondary">
              Preferences are saved locally in this browser.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleClose}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </button>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close settings"
            title="Close (Esc)"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border-subtle bg-surface-elevated text-ink-secondary hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Live Mini Board Preview */}
      <section className="rounded-xl border border-border-subtle bg-surface-panel p-5">
        <div className="flex flex-col sm:flex-row items-center gap-5">
          <div className="w-52 sm:w-56 shrink-0">
            <ChessBoard
              fen={PREVIEW_FEN}
              orientation="white"
              turnColor="black"
              onMove={() => {}}
            />
          </div>
          <div className="space-y-1.5 text-center sm:text-left">
            <h2 className="text-sm font-semibold text-ink-primary">Live Board Preview</h2>
            <p className="text-xs text-ink-secondary">
              Board theme, piece set, and custom color/filter adjustments update in real time.
            </p>
            <div className="pt-1 flex flex-wrap justify-center sm:justify-start gap-2 text-[11px] text-ink-muted">
              <span className="rounded bg-surface-elevated px-2 py-0.5 border border-border-subtle">
                Board: {prefs.boardTheme}
              </span>
              <span className="rounded bg-surface-elevated px-2 py-0.5 border border-border-subtle">
                Pieces: {prefs.pieceSet}
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-5 rounded-xl border border-border-subtle bg-surface-panel p-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-ink-primary">Appearance</h2>
            <p className="text-xs text-ink-secondary">
              Dark theme is enabled by default.
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-border-subtle bg-surface-elevated p-1">
            <button
              type="button"
              onClick={() => setTheme('dark')}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ${
                prefs.theme === 'dark'
                  ? 'bg-surface-panel text-ink-primary shadow-xs'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <Moon className="h-3.5 w-3.5" />
              Dark
            </button>
            <button
              type="button"
              onClick={() => setTheme('light')}
              className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer ${
                prefs.theme === 'light'
                  ? 'bg-surface-panel text-ink-primary shadow-xs'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <Sun className="h-3.5 w-3.5" />
              Light
            </button>
          </div>
        </div>

        <div className="border-t border-border-subtle pt-5">
          <h2 className="text-sm font-semibold text-ink-primary">Board Theme</h2>
          <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-3">
            {BOARD_THEMES.map((item) => {
              const active = prefs.boardTheme === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setBoardTheme(item.id);
                    soundService.setSoundThemePreference(prefs.soundTheme, item.id);
                    soundService.play('move');
                  }}
                  className={`flex min-h-[40px] flex-col items-center gap-2 rounded-lg border p-3 text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  <div className="grid h-8 w-8 grid-cols-2 overflow-hidden rounded">
                    <span style={{ backgroundColor: item.light }} />
                    <span style={{ backgroundColor: item.dark }} />
                    <span style={{ backgroundColor: item.dark }} />
                    <span style={{ backgroundColor: item.light }} />
                  </div>
                  <span>{item.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => {
                setBoardTheme('custom');
                soundService.setSoundThemePreference(prefs.soundTheme, 'custom');
                soundService.play('move');
              }}
              className={`flex min-h-[40px] flex-col items-center gap-2 rounded-lg border p-3 text-xs font-medium transition-colors cursor-pointer ${
                prefs.boardTheme === 'custom'
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <div className="grid h-8 w-8 grid-cols-2 overflow-hidden rounded">
                <span style={{ backgroundColor: prefs.customBoardLight }} />
                <span style={{ backgroundColor: prefs.customBoardDark }} />
                <span style={{ backgroundColor: prefs.customBoardDark }} />
                <span style={{ backgroundColor: prefs.customBoardLight }} />
              </div>
              <span>Custom</span>
            </button>
          </div>
          {prefs.boardTheme === 'custom' && (
            <div className="mt-3 flex flex-wrap items-center gap-4 rounded-lg border border-border-subtle bg-surface-elevated p-3 text-xs">
              <label className="flex items-center gap-2 text-ink-secondary">
                <span>Light squares</span>
                <input
                  type="color"
                  value={prefs.customBoardLight}
                  onChange={(e) =>
                    setCustomBoardColors(e.target.value, prefs.customBoardDark)
                  }
                  className="h-8 w-10 cursor-pointer rounded border border-border-subtle bg-transparent"
                />
              </label>
              <label className="flex items-center gap-2 text-ink-secondary">
                <span>Dark squares</span>
                <input
                  type="color"
                  value={prefs.customBoardDark}
                  onChange={(e) =>
                    setCustomBoardColors(prefs.customBoardLight, e.target.value)
                  }
                  className="h-8 w-10 cursor-pointer rounded border border-border-subtle bg-transparent"
                />
              </label>
            </div>
          )}
        </div>

        <div className="border-t border-border-subtle pt-5">
          <h2 className="text-sm font-semibold text-ink-primary">Piece Set</h2>
          <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-3">
            {PIECE_SETS.map((item) => {
              const active = prefs.pieceSet === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setPieceSet(item.id)}
                  className={`flex min-h-[40px] items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  {item.previewSrc ? (
                    <img
                      src={item.previewSrc}
                      alt={`${item.label} knight`}
                      className="h-6 w-6 shrink-0"
                    />
                  ) : (
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded bg-surface-panel text-sm">
                      ♞
                    </span>
                  )}
                  <span>{item.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setPieceSet('custom')}
              className={`flex min-h-[40px] items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                prefs.pieceSet === 'custom'
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-elevated text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <img
                src="/pieces/merida/wN.svg"
                alt="Custom tinted knight"
                className="h-6 w-6 shrink-0"
                style={{
                  filter:
                    prefs.customPiece.hue !== 0
                      ? `sepia(0.55) hue-rotate(${prefs.customPiece.hue}deg) saturate(${prefs.customPiece.saturation}%) contrast(${prefs.customPiece.contrast}%)`
                      : `saturate(${prefs.customPiece.saturation}%) contrast(${prefs.customPiece.contrast}%)`,
                }}
              />
              <span>Custom</span>
            </button>
          </div>
          {prefs.pieceSet === 'custom' && (
            <div className="mt-3 space-y-2.5 rounded-lg border border-border-subtle bg-surface-elevated p-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="text-ink-secondary w-28 shrink-0">
                  Hue ({prefs.customPiece.hue}°)
                </span>
                <input
                  type="range"
                  min={0}
                  max={360}
                  value={prefs.customPiece.hue}
                  onChange={(e) => setCustomPiece({ hue: Number(e.target.value) })}
                  className="flex-1 accent-accent cursor-pointer"
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-ink-secondary w-28 shrink-0">
                  Saturation ({prefs.customPiece.saturation}%)
                </span>
                <input
                  type="range"
                  min={50}
                  max={200}
                  value={prefs.customPiece.saturation}
                  onChange={(e) =>
                    setCustomPiece({ saturation: Number(e.target.value) })
                  }
                  className="flex-1 accent-accent cursor-pointer"
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-ink-secondary w-28 shrink-0">
                  Contrast ({prefs.customPiece.contrast}%)
                </span>
                <input
                  type="range"
                  min={80}
                  max={150}
                  value={prefs.customPiece.contrast}
                  onChange={(e) =>
                    setCustomPiece({ contrast: Number(e.target.value) })
                  }
                  className="flex-1 accent-accent cursor-pointer"
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  setCustomPiece({ hue: 0, saturation: 100, contrast: 100 })
                }
                className="min-h-[32px] text-[11px] text-accent hover:underline cursor-pointer"
              >
                Reset custom piece style
              </button>
            </div>
          )}
        </div>

        {/* Sound Settings */}
        <div className="space-y-4 border-t border-border-subtle pt-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-ink-primary">Move Sounds</h2>
              <p className="text-xs text-ink-secondary">
                Play subtle audio cues for moves, captures, promotions, and checks.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSoundEnabled(!prefs.soundEnabled)}
              aria-pressed={prefs.soundEnabled}
              className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium cursor-pointer ${
                prefs.soundEnabled
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-elevated text-ink-secondary'
              }`}
            >
              {prefs.soundEnabled ? (
                <>
                  <Volume2 className="h-4 w-4" />
                  <span>On</span>
                </>
              ) : (
                <>
                  <VolumeX className="h-4 w-4" />
                  <span>Off</span>
                </>
              )}
            </button>
          </div>

          <div className="space-y-3 rounded-lg border border-border-subtle bg-surface-elevated p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-ink-secondary font-medium">Sound Theme</span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {SOUND_THEMES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSoundTheme(item.id);
                      soundService.setSoundThemePreference(item.id, prefs.boardTheme);
                      soundService.play('move');
                    }}
                    className={`min-h-[40px] rounded-md border px-2.5 py-1 text-xs font-medium cursor-pointer ${
                      prefs.soundTheme === item.id
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border-subtle bg-surface-panel text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-ink-secondary w-28 shrink-0">
                Volume ({prefs.soundVolume}%)
              </span>
              <input
                type="range"
                min={0}
                max={100}
                value={prefs.soundVolume}
                onChange={(e) => setSoundVolume(Number(e.target.value))}
                className="flex-1 accent-accent cursor-pointer"
              />
              <button
                type="button"
                onClick={() => soundService.play('capture')}
                disabled={!prefs.soundEnabled}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-panel px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                Test Move
              </button>
              <button
                type="button"
                onClick={() => soundService.play('gameStart')}
                disabled={!prefs.soundEnabled}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-panel px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-40 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                Test Start
              </button>
            </div>
          </div>
        </div>

        {/* Browser Notifications */}
        <div className="space-y-3 border-t border-border-subtle pt-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-ink-primary">
                Match &amp; Challenge Alerts
              </h2>
              <p className="text-xs text-ink-secondary">
                Show desktop/phone browser notifications when a match starts or it&apos;s your turn while in another app.
              </p>
            </div>
            <button
              type="button"
              disabled={notifPerm === 'unsupported'}
              onClick={async () => {
                if (!prefs.notificationsEnabled) {
                  if (notifPerm === 'default') {
                    const p = await notificationService.requestPermission();
                    setNotifPerm(p);
                  }
                  setNotificationsEnabled(true);
                } else {
                  setNotificationsEnabled(false);
                }
              }}
              aria-pressed={prefs.notificationsEnabled}
              className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium cursor-pointer disabled:opacity-40 ${
                prefs.notificationsEnabled && notifPerm === 'granted'
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-elevated text-ink-secondary'
              }`}
            >
              {prefs.notificationsEnabled ? (
                <>
                  <Bell className="h-4 w-4" />
                  <span>On</span>
                </>
              ) : (
                <>
                  <BellOff className="h-4 w-4" />
                  <span>Off</span>
                </>
              )}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2.5 text-xs">
            <span className="text-ink-secondary">
              {notifPerm === 'unsupported'
                ? 'Browser notifications are not supported in this browser.'
                : notifPerm === 'granted'
                  ? 'Permission granted. Note: device Do Not Disturb (DND) automatically mutes system notifications.'
                  : notifPerm === 'denied'
                    ? 'Blocked in browser settings — allow notifications for this site to receive alerts.'
                    : 'Permission not requested yet — tap Enable to allow alerts.'}
            </span>
            {notifPerm === 'default' && (
              <button
                type="button"
                onClick={async () => {
                  const p = await notificationService.requestPermission();
                  setNotifPerm(p);
                  if (p === 'granted') {
                    setNotificationsEnabled(true);
                    notificationService.notify({
                      title: 'Chess Park Alerts Enabled',
                      body: 'You will be notified when a match starts or a friend challenges you.',
                      onlyWhenHidden: false,
                    });
                  }
                }}
                className="min-h-[36px] rounded-md bg-accent px-3 py-1 font-semibold text-white hover:bg-accent-hover cursor-pointer"
              >
                Enable Alerts
              </button>
            )}
          </div>
        </div>

        {/* Tutor Voice Settings */}
        <div className="space-y-3 border-t border-border-subtle pt-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-ink-primary">Tutor Voice</h2>
              <p className="text-xs text-ink-secondary">
                {voiceSupported
                  ? 'Spoken move announcements and coaching feedback.'
                  : 'Speech synthesis is not supported in this browser.'}
              </p>
            </div>
            <button
              type="button"
              disabled={!voiceSupported}
              onClick={() => {
                const next = !prefs.tutorVoiceEnabled;
                if (next) coachVoice.prime();
                setTutorVoiceEnabled(next);
              }}
              aria-pressed={prefs.tutorVoiceEnabled}
              className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium cursor-pointer disabled:opacity-40 ${
                prefs.tutorVoiceEnabled
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-elevated text-ink-secondary'
              }`}
            >
              <Headphones className="h-4 w-4" />
              <span>{prefs.tutorVoiceEnabled ? 'On' : 'Off'}</span>
            </button>
          </div>

          {voiceSupported && (
            <div className="space-y-3 rounded-lg border border-border-subtle bg-surface-elevated p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-ink-secondary w-28 shrink-0">
                  Coach Voice
                </span>
                <select
                  value={prefs.tutorVoiceId}
                  onChange={(e) => {
                    const nextId = e.target.value as NeuralVoiceId;
                    setTutorVoiceId(nextId);
                    coachVoice.setVoiceId(nextId);
                    coachVoice.prime();
                    coachVoice.speak('Knight to f3, check!', true);
                  }}
                  className="flex-1 min-h-[38px] rounded-lg border border-border-subtle bg-surface-panel px-2.5 py-1.5 text-xs text-ink-primary focus:border-accent focus:outline-none cursor-pointer"
                >
                  {NEURAL_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-ink-secondary w-28 shrink-0">
                  Speed ({prefs.tutorVoiceRate.toFixed(2)}x)
                </span>
                <input
                  type="range"
                  min={0.75}
                  max={1.35}
                  step={0.05}
                  value={prefs.tutorVoiceRate}
                  onChange={(e) => setTutorVoiceRate(Number(e.target.value))}
                  className="flex-1 accent-accent cursor-pointer"
                />
                <button
                  type="button"
                  onClick={() => {
                    coachVoice.prime();
                    coachVoice.speak('Knight to f3, check!', true);
                  }}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-panel px-3 py-1.5 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5" />
                  Test Voice
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border-subtle pt-5">
          <div>
            <h2 className="text-sm font-semibold text-ink-primary">Premove</h2>
            <p className="text-xs text-ink-secondary">
              Queue a move during your opponent&apos;s or bot&apos;s turn.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setPremoveEnabled(!prefs.premoveEnabled)}
            aria-pressed={prefs.premoveEnabled}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium cursor-pointer ${
              prefs.premoveEnabled
                ? 'border-accent bg-accent-soft text-accent'
                : 'border-border-subtle bg-surface-elevated text-ink-secondary'
            }`}
          >
            {prefs.premoveEnabled ? 'On' : 'Off'}
          </button>
        </div>

        <div className="border-t border-border-subtle pt-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-ink-primary">
              Linked Chess Profiles
            </h2>
            <p className="text-xs text-ink-secondary">
              Link your Chess.com and Lichess usernames so Trainer &amp; Review auto-load them on any device.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="text-ink-muted">Chess.com username</span>
              <input
                type="text"
                value={ccUser}
                onChange={(e) => setCcUser(e.target.value)}
                placeholder="e.g. queens_pawnz"
                className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-xs text-ink-primary focus:border-accent focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-ink-muted">Lichess username</span>
              <input
                type="text"
                value={liUser}
                onChange={(e) => setLiUser(e.target.value)}
                placeholder="e.g. DrNykterstein"
                className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2 text-xs text-ink-primary focus:border-accent focus:outline-none"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={linkSaving}
              onClick={() => void handleSaveLinks()}
              className="inline-flex min-h-[38px] items-center rounded-lg bg-accent px-4 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover cursor-pointer disabled:opacity-50"
            >
              {linkSaving ? 'Saving...' : 'Save Linked Profiles'}
            </button>
            {linkMsg && <span className="text-xs text-emerald-300">{linkMsg}</span>}
          </div>
        </div>
      </section>
    </div>
  );
}
