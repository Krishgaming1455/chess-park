import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  LogOut,
  MonitorSmartphone,
  ShieldCheck,
  X,
} from 'lucide-react';
import { ApiError } from '../services/api';
import { useAuth, type AuthModalTab } from '../store/auth';

const USERNAME_RE = /^[a-zA-Z0-9._-]{3,20}$/;

export function AuthModal() {
  const {
    user,
    authModalOpen,
    authModalTab,
    closeAuthModal,
    openSwitchDevice,
    claimUsername,
    login,
    logout,
  } = useAuth();

  const [tab, setTab] = useState<AuthModalTab>(authModalTab);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (authModalOpen) {
      setTab(user?.isClaimed ? 'login' : authModalTab);
      setUsername(
        !user?.isClaimed && authModalTab === 'claim' && user?.username
          ? user.username
          : ''
      );
      setPassword('');
      setFormError(null);
    }
  }, [authModalOpen, authModalTab, user?.isClaimed, user?.username]);

  useEffect(() => {
    if (!authModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeAuthModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authModalOpen, closeAuthModal]);

  if (!authModalOpen) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmed = username.trim();
    if (!USERNAME_RE.test(trimmed) || trimmed.includes('..')) {
      setFormError(
        'Username must be 3–20 characters (letters, numbers, ., _ or -).'
      );
      return;
    }

    if (tab === 'claim' && password.length > 0 && password.length < 8) {
      setFormError('Password must be at least 8 characters (or leave blank).');
      return;
    }

    if (tab === 'login' && password.length === 0) {
      setFormError('Password is required to log in.');
      return;
    }

    setSubmitting(true);
    try {
      if (tab === 'claim') {
        await claimUsername({ username: trimmed, password: password || undefined });
      } else {
        await login({ username: trimmed, password });
      }
      closeAuthModal();
    } catch (err) {
      if (err instanceof ApiError) {
        setFormError(err.message);
      } else {
        setFormError('Network error. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    setSubmitting(true);
    setFormError(null);
    try {
      await logout();
      closeAuthModal();
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : 'Failed to sign out.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeAuthModal();
      }}
    >
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl border border-border-subtle bg-surface-panel shadow-2xl">
        <div className="flex items-center justify-between border-b border-border-subtle px-5 py-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-accent" />
            <h2
              id="auth-modal-title"
              className="text-base font-semibold text-ink-primary"
            >
              {user?.isClaimed ? 'Account' : 'Save Your Identity'}
            </h2>
          </div>
          <button
            type="button"
            onClick={closeAuthModal}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5">
          {user?.isClaimed && (
            <div className="mb-4 flex items-center justify-between rounded-lg border border-border-subtle bg-surface-elevated px-3.5 py-2.5 text-sm">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-accent" />
                <span className="text-ink-secondary">
                  Signed in as{' '}
                  <strong className="text-ink-primary">{user.username}</strong>
                </span>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink-primary disabled:opacity-50 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </button>
            </div>
          )}

          {!user?.isClaimed && (
            <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg bg-surface-elevated p-1">
              <button
                type="button"
                onClick={() => {
                  setTab('claim');
                  setFormError(null);
                  setUsername(user?.username ?? '');
                }}
                className={`rounded-md py-2 text-sm font-medium transition-colors cursor-pointer ${
                  tab === 'claim'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                Claim Username
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('login');
                  setFormError(null);
                  setUsername('');
                }}
                className={`rounded-md py-2 text-sm font-medium transition-colors cursor-pointer ${
                  tab === 'login'
                    ? 'bg-surface-panel text-ink-primary shadow-xs'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                Log In
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <p className="text-xs leading-relaxed text-ink-secondary">
              {tab === 'claim'
                ? 'Keep your current rating and game history by claiming a permanent username. No email required.'
                : 'Sign in to an existing claimed account with your username and password.'}
            </p>

            <div>
              <label
                htmlFor="auth-username"
                className="mb-1.5 block text-xs font-medium text-ink-secondary"
              >
                Username
              </label>
              <input
                id="auth-username"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="e.g. TacticalRook"
                className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none"
                required
              />
            </div>

            <div>
              <label
                htmlFor="auth-password"
                className="mb-1.5 block text-xs font-medium text-ink-secondary"
              >
                {tab === 'claim' ? 'Password (optional, min 8 chars)' : 'Password'}
              </label>
              <input
                id="auth-password"
                type="password"
                autoComplete={tab === 'claim' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={
                  tab === 'claim'
                    ? 'Optional — needed to log in on other devices'
                    : 'Enter your password'
                }
                className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none"
                required={tab === 'login'}
              />
            </div>

            {formError && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400"
              >
                {formError}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-accent-hover disabled:opacity-50 cursor-pointer"
            >
              {submitting
                ? 'Please wait...'
                : tab === 'claim'
                  ? 'Claim Username'
                  : 'Log In'}
            </button>
          </form>

          <div className="mt-4 border-t border-border-subtle pt-3 text-center">
            <button
              type="button"
              onClick={() => {
                closeAuthModal();
                openSwitchDevice({ tab: 'receive' });
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:underline cursor-pointer"
            >
              <MonitorSmartphone className="h-3.5 w-3.5" />
              <span>Playing on another device? Switch Device with a code</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
