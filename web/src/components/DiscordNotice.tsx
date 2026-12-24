import { useState } from 'react';
import { Info, X } from 'lucide-react';
import { useAuth } from '../store/auth';

const DISMISS_KEY = 'cp_discord_notice_dismissed';

function isDiscordInAppBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  if (new URLSearchParams(window.location.search).has('discord')) {
    return true;
  }
  return /\bDiscord\b/i.test(navigator.userAgent);
}

export function DiscordNotice() {
  const { user, openAuthModal } = useAuth();
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(DISMISS_KEY) === '1';
    } catch {
      return false;
    }
  });

  if (dismissed || !isDiscordInAppBrowser() || user?.isClaimed) {
    return null;
  }

  const handleDismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // Ignore sessionStorage errors
    }
  };

  return (
    <div
      role="status"
      className="border-b border-border-subtle bg-surface-elevated/90 px-4 py-2 text-xs text-ink-secondary"
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Info className="h-4 w-4 shrink-0 text-accent" />
          <p className="truncate sm:whitespace-normal">
            Opened in Discord&apos;s browser — your guest identity stays in this
            browser only.{' '}
            <button
              type="button"
              onClick={() => openAuthModal('claim')}
              className="font-medium text-accent underline underline-offset-2 hover:text-accent-hover cursor-pointer"
            >
              Claim a username
            </button>{' '}
            to sign in from anywhere.
          </p>
        </div>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss Discord browser notice"
          className="shrink-0 rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-ink-primary cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
