const BASE_TITLE = 'Chess Park';

export type BrowserNotificationPermission = NotificationPermission | 'unsupported';

class NotificationService {
  private enabled = true;
  private titleTimer: number | null = null;
  private listenersAttached = false;

  constructor() {
    if (typeof window !== 'undefined' && typeof document !== 'undefined' && !this.listenersAttached) {
      this.listenersAttached = true;
      const clear = () => {
        if (!document.hidden) {
          this.stopTitleFlash();
        }
      };
      document.addEventListener('visibilitychange', clear);
      window.addEventListener('focus', () => this.stopTitleFlash());
    }
  }

  public isSupported(): boolean {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  public getPermission(): BrowserNotificationPermission {
    if (!this.isSupported()) return 'unsupported';
    return Notification.permission;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public async requestPermission(): Promise<BrowserNotificationPermission> {
    if (!this.isSupported()) return 'unsupported';
    try {
      const res = await Notification.requestPermission();
      return res;
    } catch {
      return Notification.permission;
    }
  }

  public flashTitle(alertText: string): void {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (!document.hidden) return;
    this.stopTitleFlash();

    let showAlert = true;
    document.title = `${alertText} — ${BASE_TITLE}`;
    this.titleTimer = window.setInterval(() => {
      if (!document.hidden) {
        this.stopTitleFlash();
        return;
      }
      showAlert = !showAlert;
      document.title = showAlert ? `${alertText} — ${BASE_TITLE}` : BASE_TITLE;
    }, 1200);
  }

  public stopTitleFlash(): void {
    if (this.titleTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.titleTimer);
      this.titleTimer = null;
    }
    if (typeof document !== 'undefined' && document.title !== BASE_TITLE) {
      document.title = BASE_TITLE;
    }
  }

  public notify(opts: {
    title: string;
    body: string;
    tag?: string;
    tabAlert?: string;
    onlyWhenHidden?: boolean;
    onClick?: () => void;
  }): void {
    const onlyHidden = opts.onlyWhenHidden ?? true;
    if (typeof document !== 'undefined' && document.hidden) {
      this.flashTitle(opts.tabAlert ?? opts.title);
    }

    if (!this.enabled || !this.isSupported()) return;
    if (Notification.permission !== 'granted') return;
    if (onlyHidden && typeof document !== 'undefined' && !document.hidden) return;

    try {
      const n = new Notification(opts.title, {
        body: opts.body,
        tag: opts.tag,
        icon: '/favicon.svg',
        badge: '/favicon.svg',
      });
      n.onclick = () => {
        try {
          window.focus();
          opts.onClick?.();
        } finally {
          n.close();
        }
      };
      window.setTimeout(() => n.close(), 12_000);
    } catch {
      // Ignore browser notification errors (e.g. strict mobile WebView)
    }
  }
}

export const notificationService = new NotificationService();
