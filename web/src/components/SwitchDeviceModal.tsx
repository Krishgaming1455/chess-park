import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  ArrowRight,
  Check,
  Copy,
  KeyRound,
  Loader2,
  MonitorSmartphone,
  QrCode,
  RefreshCw,
  X,
} from 'lucide-react';
import { ApiError, api } from '../services/api';
import { useAuth } from '../store/auth';
import type { CreatedHandoff } from '../types/contracts';

function formatRemaining(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatCodeInput(raw: string): string {
  const cleaned = raw
    .toUpperCase()
    .replace(/[^23456789ABCDEFGHJKLMNPQRSTUVWXYZ]/g, '')
    .slice(0, 8);
  if (cleaned.length > 4) {
    return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
  }
  return cleaned;
}

function extractHandoffTokenFromUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.includes('token=')) return null;
  try {
    const parsed = new URL(trimmed, window.location.origin);
    const tok = parsed.searchParams.get('token')?.trim();
    return tok && tok.length >= 16 ? tok : null;
  } catch {
    const m = trimmed.match(/[?&]token=([a-zA-Z0-9_-]+)/);
    return m ? m[1] : null;
  }
}

export function SwitchDeviceModal() {
  const {
    user,
    switchDeviceOpen,
    switchRedirectPath,
    switchInitialTab,
    closeSwitchDevice,
    redeemHandoff,
  } = useAuth();
  const navigate = useNavigate();

  const [tab, setTab] = useState<'send' | 'receive'>(switchInitialTab);
  const [handoff, setHandoff] = useState<CreatedHandoff | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [copiedKind, setCopiedKind] = useState<'code' | 'link' | null>(null);

  const [codeInput, setCodeInput] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemError, setRedeemError] = useState<string | null>(null);

  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!switchDeviceOpen) {
      setHandoff(null);
      setQrDataUrl('');
      setCreateError(null);
      setRedeemError(null);
      setCodeInput('');
      setCopiedKind(null);
      return;
    }
    setTab(switchInitialTab);
  }, [switchDeviceOpen, switchInitialTab]);

  const generateCode = async () => {
    setCreating(true);
    setCreateError(null);
    try {
      let targetPath = switchRedirectPath || '/';
      if (!targetPath.startsWith('/game/')) {
        try {
          const active = await api.getMyActiveGames();
          if (active.length > 0) {
            targetPath = `/game/${active[0].gameId}`;
          }
        } catch {
          // Non-fatal: fall back to provided path
        }
      }
      const created = await api.createHandoff(targetPath);
      setHandoff(created);
      setSecondsLeft(created.ttlSeconds);
      const url = `${window.location.origin}/handoff?token=${encodeURIComponent(created.token)}`;
      const dataUrl = await QRCode.toDataURL(url, {
        width: 220,
        margin: 1,
        color: {
          dark: '#0f172a',
          light: '#ffffff',
        },
      });
      setQrDataUrl(dataUrl);
    } catch (err) {
      setCreateError(
        err instanceof ApiError
          ? err.message
          : 'Could not generate transfer code.'
      );
    } finally {
      setCreating(false);
    }
  };

  useEffect(() => {
    if (switchDeviceOpen && tab === 'send' && !handoff && !creating && !createError) {
      void generateCode();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [switchDeviceOpen, tab]);

  useEffect(() => {
    if (!switchDeviceOpen || !handoff) return;
    const tick = () => {
      const expiresMs = Date.parse(handoff.expiresAt);
      const remaining = Math.max(0, Math.floor((expiresMs - Date.now()) / 1000));
      setSecondsLeft(remaining);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [switchDeviceOpen, handoff]);

  if (!switchDeviceOpen) return null;

  const transferUrl = handoff
    ? `${window.location.origin}/handoff?token=${encodeURIComponent(handoff.token)}`
    : '';

  const copyText = (kind: 'code' | 'link', value: string) => {
    if (!value) return;
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKind(kind);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedKind(null);
    }, 2000);
  };

  const handleRedeem = async (e: FormEvent) => {
    e.preventDefault();
    const raw = codeInput.trim();
    if (!raw) {
      setRedeemError('Enter the 8-character code shown on your other device.');
      return;
    }
    const extractedToken = extractHandoffTokenFromUrl(raw);
    setRedeeming(true);
    setRedeemError(null);
    try {
      const res = extractedToken
        ? await redeemHandoff({ token: extractedToken })
        : await redeemHandoff({ code: raw });
      closeSwitchDevice();
      navigate(res.redirectPath || '/', { replace: true });
    } catch (err) {
      setRedeemError(
        err instanceof ApiError
          ? err.message
          : 'Failed to transfer session. Check the code and try again.'
      );
    } finally {
      setRedeeming(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="switch-device-title"
    >
      <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl border border-border-subtle bg-surface-panel shadow-2xl">
        <div className="flex items-center justify-between border-b border-border-subtle px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-accent">
              <MonitorSmartphone className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="switch-device-title"
                className="text-base font-bold text-ink-primary"
              >
                Switch Device (PC ↔ Phone)
              </h2>
              <p className="text-[11px] text-ink-muted">
                Continue your live game seamlessly on another device
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeSwitchDevice}
            aria-label="Close"
            className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-5 pt-4">
          <div className="grid grid-cols-2 rounded-lg bg-surface-elevated p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => setTab('send')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 transition-colors cursor-pointer ${
                tab === 'send'
                  ? 'bg-surface-panel text-ink-primary shadow-xs'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <QrCode className="h-3.5 w-3.5" />
              <span>Send from Here</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('receive')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 transition-colors cursor-pointer ${
                tab === 'receive'
                  ? 'bg-surface-panel text-ink-primary shadow-xs'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>Enter Code Here</span>
            </button>
          </div>
        </div>

        {tab === 'send' ? (
          <div className="space-y-4 p-5 text-center">
            <p className="text-xs text-ink-secondary">
              Scan the QR code on your phone, or type the one-time code on your PC to continue as{' '}
              <strong className="text-ink-primary">
                {user?.username ?? 'this player'}
              </strong>
              . Both devices stay synced until you close one.
            </p>

            {creating ? (
              <div className="flex flex-col items-center justify-center py-10 gap-2 text-xs text-ink-muted">
                <Loader2 className="h-6 w-6 animate-spin text-accent" />
                <span>Generating one-time transfer code...</span>
              </div>
            ) : createError ? (
              <div className="space-y-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-400">
                <p>{createError}</p>
                <button
                  type="button"
                  onClick={() => void generateCode()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 font-semibold text-white hover:bg-accent-hover cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Try Again
                </button>
              </div>
            ) : handoff ? (
              <>
                {qrDataUrl && (
                  <div className="mx-auto inline-block rounded-xl bg-white p-3 shadow-md">
                    <img
                      src={qrDataUrl}
                      alt="Scan to continue game on phone"
                      className="h-44 w-44"
                    />
                  </div>
                )}

                <div className="rounded-xl border border-border-subtle bg-surface-bg p-3 space-y-2">
                  <p className="text-[11px] uppercase tracking-wider text-ink-muted">
                    One-Time Transfer Code
                  </p>
                  <div className="flex items-center justify-center gap-2">
                    <span className="font-mono text-2xl font-bold tracking-widest text-accent select-all">
                      {handoff.code}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyText('code', handoff.code)}
                      title="Copy code"
                      className="rounded-lg border border-border-subtle bg-surface-elevated p-2 text-ink-secondary hover:text-ink-primary cursor-pointer"
                    >
                      {copiedKind === 'code' ? (
                        <Check className="h-4 w-4 text-accent" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                  <p className="text-[11px] text-ink-muted tabular-nums">
                    {secondsLeft > 0 ? (
                      <>
                        Single-use • Expires in{' '}
                        <span className="font-semibold text-ink-primary">
                          {formatRemaining(secondsLeft)}
                        </span>
                      </>
                    ) : (
                      <span className="text-amber-400">
                        Code expired — generate a new one.
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => copyText('link', transferUrl)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-primary hover:bg-surface-hover cursor-pointer"
                  >
                    {copiedKind === 'link' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-accent" />
                        Link Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Copy Magic Link
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void generateCode()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-elevated px-3 py-2 text-xs font-medium text-ink-secondary hover:text-ink-primary cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    New Code
                  </button>
                </div>
              </>
            ) : null}
          </div>
        ) : (
          <form onSubmit={handleRedeem} className="space-y-4 p-5">
            <p className="text-xs text-ink-secondary">
              Open <strong className="text-ink-primary">Switch Device</strong> on your other phone or PC and enter the 8-character code shown there to move your session & live game here.
            </p>

            <div>
              <label
                htmlFor="handoff-code-input"
                className="mb-1.5 block text-xs font-medium text-ink-secondary"
              >
                8-Character Code or Magic Link
              </label>
              <input
                id="handoff-code-input"
                type="text"
                autoFocus
                autoComplete="off"
                value={codeInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setRedeemError(null);
                  if (val.includes('://') || val.includes('token=')) {
                    setCodeInput(val.trim());
                  } else {
                    setCodeInput(formatCodeInput(val));
                  }
                }}
                placeholder="ABCD-EFGH"
                maxLength={256}
                className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2.5 text-center font-mono text-lg font-bold tracking-widest text-ink-primary placeholder:text-ink-muted/60 focus:border-accent focus:outline-none"
              />
            </div>

            {redeemError && (
              <p
                role="alert"
                className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400"
              >
                {redeemError}
              </p>
            )}

            <button
              type="submit"
              disabled={redeeming}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
            >
              {redeeming ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Connecting...
                </>
              ) : (
                <>
                  <span>Continue on This Device</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
