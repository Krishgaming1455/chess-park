import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, KeyRound, Loader2, MonitorSmartphone } from 'lucide-react';
import { ApiError } from '../services/api';
import { useAuth } from '../store/auth';

export function HandoffPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { redeemHandoff } = useAuth();

  const token = searchParams.get('token')?.trim() ?? '';
  const [status, setStatus] = useState<'idle' | 'redeeming' | 'error'>(
    token ? 'redeeming' : 'idle'
  );
  const [error, setError] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const attemptedTokenRef = useRef<string | null>(null);

  useEffect(() => {
    if (!token || attemptedTokenRef.current === token) return;
    attemptedTokenRef.current = token;
    setStatus('redeeming');
    setError(null);
    void redeemHandoff({ token })
      .then((res) => {
        navigate(res.redirectPath || '/', { replace: true });
      })
      .catch((err) => {
        setStatus('error');
        setError(
          err instanceof ApiError
            ? err.message
            : 'Transfer link is invalid, expired, or already used.'
        );
      });
  }, [token, redeemHandoff, navigate]);

  const handleCodeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!codeInput.trim()) {
      setError('Enter the 8-character transfer code from your other device.');
      return;
    }
    setStatus('redeeming');
    setError(null);
    try {
      const res = await redeemHandoff({ code: codeInput.trim() });
      navigate(res.redirectPath || '/', { replace: true });
    } catch (err) {
      setStatus('error');
      setError(
        err instanceof ApiError
          ? err.message
          : 'Transfer code is invalid, expired, or already used.'
      );
    }
  };

  return (
    <div className="mx-auto max-w-md py-8">
      <div className="rounded-2xl border border-border-subtle bg-surface-panel p-6 shadow-xl space-y-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <MonitorSmartphone className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-ink-primary">
              Switch Device
            </h1>
            <p className="text-xs text-ink-secondary">
              Move your active session & live game to this device
            </p>
          </div>
        </div>

        {status === 'redeeming' ? (
          <div className="flex flex-col items-center justify-center py-8 gap-3 text-sm text-ink-secondary">
            <Loader2 className="h-7 w-7 animate-spin text-accent" />
            <span>Switching your live game to this device...</span>
          </div>
        ) : (
          <form onSubmit={handleCodeSubmit} className="space-y-4">
            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-xs text-red-400"
              >
                {error}
              </div>
            )}

            <div>
              <label
                htmlFor="handoff-page-code"
                className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ink-secondary"
              >
                <KeyRound className="h-3.5 w-3.5 text-accent" />
                Enter 8-Character Transfer Code
              </label>
              <input
                id="handoff-page-code"
                type="text"
                autoComplete="off"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                placeholder="ABCD-EFGH"
                maxLength={12}
                className="w-full rounded-lg border border-border-subtle bg-surface-bg px-3 py-2.5 text-center font-mono text-lg font-bold tracking-widest text-ink-primary uppercase placeholder:text-ink-muted/60 focus:border-accent focus:outline-none"
              />
            </div>

            <button
              type="submit"
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-hover cursor-pointer"
            >
              <span>Continue on This Device</span>
              <ArrowRight className="h-4 w-4" />
            </button>

            <div className="text-center">
              <Link
                to="/"
                className="text-xs text-ink-muted hover:text-ink-primary"
              >
                Back to Lobby
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
