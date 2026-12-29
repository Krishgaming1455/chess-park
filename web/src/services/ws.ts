import type { ClientWsMessage, ServerWsMessage } from '../types/contracts';

export type WsStatus = 'disconnected' | 'connecting' | 'connected';

type MessageListener = (msg: ServerWsMessage) => void;
type StatusListener = (status: WsStatus) => void;

const PING_INTERVAL_MS = 25_000;
const BASE_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 10_000;

class WsClient {
  private socket: WebSocket | null = null;
  private status: WsStatus = 'disconnected';
  private messageListeners = new Set<MessageListener>();
  private statusListeners = new Set<StatusListener>();
  private pendingQueue: ClientWsMessage[] = [];
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private shouldReconnect = false;

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (
          document.visibilityState === 'visible' &&
          this.shouldReconnect &&
          (!this.socket || this.socket.readyState === WebSocket.CLOSED)
        ) {
          this.reconnectAttempts = 0;
          this.openSocket();
        }
      });
    }
  }

  getStatus(): WsStatus {
    return this.status;
  }

  connect(): void {
    this.shouldReconnect = true;
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN ||
        this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.openSocket();
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.clearTimers();
    this.pendingQueue = [];
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
    this.setStatus('disconnected');
  }

  reconnect(): void {
    this.clearTimers();
    this.reconnectAttempts = 0;
    this.pendingQueue = [];
    if (this.socket) {
      const old = this.socket;
      this.socket = null;
      old.close();
    }
    this.setStatus('disconnected');
    this.shouldReconnect = true;
    this.openSocket();
  }

  send(msg: ClientWsMessage): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(msg));
      return;
    }
    if (msg.type === 'game:leave') {
      this.pendingQueue = this.pendingQueue.filter(
        (m) => !(m.type === 'game:join' && m.gameId === msg.gameId)
      );
      return;
    }
    if (msg.type === 'lobby:unsubscribe') {
      this.pendingQueue = this.pendingQueue.filter(
        (m) => m.type !== 'lobby:subscribe'
      );
      return;
    }
    if (msg.type !== 'ping') {
      this.pendingQueue.push(msg);
    }
    if (!this.socket || this.socket.readyState === WebSocket.CLOSED) {
      this.connect();
    }
  }

  subscribe(listener: MessageListener): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  onStatusChange(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private setStatus(next: WsStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const listener of this.statusListeners) {
      listener(next);
    }
  }

  private openSocket(): void {
    if (typeof window === 'undefined') return;
    this.clearReconnectTimer();
    this.setStatus('connecting');

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;
    const ws = new WebSocket(url);
    this.socket = ws;

    ws.addEventListener('open', () => {
      if (this.socket !== ws) return;
      this.reconnectAttempts = 0;

      const queued = this.pendingQueue.splice(0, this.pendingQueue.length);
      for (const msg of queued) {
        ws.send(JSON.stringify(msg));
      }

      this.setStatus('connected');
      this.startPing();
    });

    ws.addEventListener('message', (event) => {
      if (this.socket !== ws || typeof event.data !== 'string') return;
      try {
        const parsed = JSON.parse(event.data) as ServerWsMessage;
        for (const listener of this.messageListeners) {
          listener(parsed);
        }
      } catch {
        // Ignore malformed server frame
      }
    });

    ws.addEventListener('close', () => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.clearPingTimer();
      this.setStatus('disconnected');

      if (this.shouldReconnect) {
        this.scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      // Close event will handle reconnect
    });
  }

  private startPing(): void {
    this.clearPingTimer();
    this.pingTimer = window.setInterval(() => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify({ type: 'ping' }));
      }
    }, PING_INTERVAL_MS);
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = Math.min(
      BASE_RECONNECT_MS * 2 ** this.reconnectAttempts,
      MAX_RECONNECT_MS
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      if (this.shouldReconnect) {
        this.openSocket();
      }
    }, delay);
  }

  private clearPingTimer(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearPingTimer();
    this.clearReconnectTimer();
  }
}

export const wsClient = new WsClient();
