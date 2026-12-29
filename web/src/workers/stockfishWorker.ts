export interface StockfishPvLine {
  multipv: number;
  depth: number;
  scoreCp: number | null;
  scoreMate: number | null;
  pv: string[];
}

export interface StockfishSearchOptions {
  /** Starting FEN. If omitted, uses standard starting position. */
  fen?: string;
  /** UCI moves played from the starting position or FEN. */
  moves?: string[];
  /** Search depth limit. */
  depth?: number;
  /** Search time limit in milliseconds. */
  movetimeMs?: number;
  /** Number of principal variations to compute (defaults to 1). */
  multiPv?: number;
  /** Optional AbortSignal to cancel the search. */
  signal?: AbortSignal;
}

export interface StockfishSearchResult {
  bestMove: string;
  ponder: string | null;
  lines: StockfishPvLine[];
}

export class StockfishAbortedError extends Error {
  constructor(message = 'Stockfish search aborted') {
    super(message);
    this.name = 'StockfishAbortedError';
  }
}

const ENGINE_WORKER_URL = '/engine/stockfish-19-lite-single.js';

/**
 * Parse a UCI `info` line into a StockfishPvLine if it contains a score and pv.
 */
function parseInfoLine(line: string): StockfishPvLine | null {
  if (!line.startsWith('info ') || !line.includes(' pv ')) {
    return null;
  }
  // Ignore Stockfish fail-high/fail-low aspiration bounds so scores match exact PV bounds
  if (line.includes(' lowerbound ') || line.includes(' upperbound ')) {
    return null;
  }

  const tokens = line.split(/\s+/);
  let multipv = 1;
  let depth = 0;
  let scoreCp: number | null = null;
  let scoreMate: number | null = null;
  let pv: string[] = [];

  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === 'multipv' && i + 1 < tokens.length) {
      multipv = Number.parseInt(tokens[++i], 10) || 1;
    } else if (token === 'depth' && i + 1 < tokens.length) {
      depth = Number.parseInt(tokens[++i], 10) || 0;
    } else if (token === 'score' && i + 2 < tokens.length) {
      const kind = tokens[++i];
      const val = Number.parseInt(tokens[++i], 10);
      if (!Number.isNaN(val)) {
        if (kind === 'cp') {
          scoreCp = val;
          scoreMate = null;
        } else if (kind === 'mate') {
          scoreMate = val;
          scoreCp = null;
        }
      }
    } else if (token === 'pv') {
      pv = tokens.slice(i + 1).filter(Boolean);
      break;
    }
  }

  if (pv.length === 0) {
    return null;
  }

  return { multipv, depth, scoreCp, scoreMate, pv };
}

/**
 * Low-level UCI controller wrapping the single-threaded Stockfish 19 lite WASM Web Worker.
 * Lazy-loads the worker on init() and frees all WASM memory on terminate().
 */
export class StockfishWorker {
  private worker: Worker | null = null;
  private initialized = false;
  private terminated = false;
  private initPromise: Promise<void> | null = null;
  private commandChain: Promise<unknown> = Promise.resolve();
  private listeners = new Set<(line: string) => void>();
  private currentMultiPv = 1;
  private debugUci = false;

  public setDebugUci(enabled: boolean): void {
    this.debugUci = enabled;
  }

  private isDebugEnabled(): boolean {
    if (this.debugUci) return true;
    try {
      return typeof window !== 'undefined' && window.localStorage?.getItem('chesspark_debug_uci') === '1';
    } catch {
      return false;
    }
  }

  public isTerminated(): boolean {
    return this.terminated;
  }

  public async init(): Promise<void> {
    if (this.terminated) {
      throw new Error('StockfishWorker has been terminated');
    }
    if (this.initialized) {
      return;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = this.startWorker();
    try {
      await this.initPromise;
      this.initialized = true;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  private async startWorker(): Promise<void> {
    if (typeof Worker === 'undefined') {
      throw new Error('Web Workers are not supported in this environment');
    }

    const worker = new Worker(ENGINE_WORKER_URL);
    this.worker = worker;

    worker.onmessage = (ev: MessageEvent<unknown>) => {
      if (typeof ev.data !== 'string') return;
      const line = ev.data.trim();
      if (!line) return;
      for (const listener of this.listeners) {
        listener(line);
      }
    };

    worker.onerror = (ev: ErrorEvent) => {
      const msg = ev.message || 'Stockfish worker error';
      for (const listener of this.listeners) {
        listener(`__worker_error__ ${msg}`);
      }
    };

    await this.waitForLine('uciok', () => this.post('uci'), 15000);
    await this.waitForLine('readyok', () => this.post('isready'), 15000);
  }

  private post(cmd: string): void {
    if (!this.worker || this.terminated) {
      throw new Error('StockfishWorker is not running');
    }
    if (this.isDebugEnabled()) {
      console.debug('[Stockfish UCI >>]', cmd);
    }
    this.worker.postMessage(cmd);
  }

  private waitForLine(
    prefix: string,
    send: () => void,
    timeoutMs = 15000,
    signal?: AbortSignal,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.terminated) {
        reject(new StockfishAbortedError('Worker terminated'));
        return;
      }
      if (signal?.aborted) {
        reject(new StockfishAbortedError());
        return;
      }

      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        this.listeners.delete(onLine);
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        signal?.removeEventListener('abort', onAbort);
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new StockfishAbortedError());
      };

      const onLine = (line: string) => {
        if (settled) return;
        if (line.startsWith('__worker_error__ ')) {
          settled = true;
          cleanup();
          reject(new Error(line.slice('__worker_error__ '.length)));
          return;
        }
        if (line === prefix || line.startsWith(`${prefix} `)) {
          settled = true;
          cleanup();
          resolve(line);
        }
      };

      this.listeners.add(onLine);
      signal?.addEventListener('abort', onAbort, { once: true });

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error(`Stockfish timed out waiting for "${prefix}"`));
        }, timeoutMs);
      }

      try {
        send();
      } catch (err) {
        if (!settled) {
          settled = true;
          cleanup();
          reject(err);
        }
      }
    });
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.commandChain.then(fn, fn);
    this.commandChain = next.catch(() => undefined);
    return next;
  }

  public async setOption(name: string, value: string | number | boolean): Promise<void> {
    await this.init();
    await this.enqueue(async () => {
      if (this.terminated) return;
      this.post(`setoption name ${name} value ${String(value)}`);
    });
  }

  public async setOptions(options: Record<string, string | number | boolean>): Promise<void> {
    await this.init();
    await this.enqueue(async () => {
      if (this.terminated) return;
      for (const [name, value] of Object.entries(options)) {
        this.post(`setoption name ${name} value ${String(value)}`);
      }
      await this.waitForLine('readyok', () => this.post('isready'), 10000);
    });
  }

  public async newGame(): Promise<void> {
    await this.init();
    await this.enqueue(async () => {
      if (this.terminated) return;
      this.post('setoption name Threads value 1');
      this.post('setoption name Hash value 16');
      this.post('setoption name Clear Hash');
      this.post('ucinewgame');
      await this.waitForLine('readyok', () => this.post('isready'), 10000);
    });
  }

  public async search(options: StockfishSearchOptions): Promise<StockfishSearchResult> {
    await this.init();

    return this.enqueue(async () => {
      if (this.terminated) {
        throw new StockfishAbortedError('Worker terminated');
      }
      if (options.signal?.aborted) {
        throw new StockfishAbortedError();
      }

      const multiPv = Math.max(1, options.multiPv ?? 1);
      if (multiPv !== this.currentMultiPv) {
        this.post(`setoption name MultiPV value ${multiPv}`);
        this.currentMultiPv = multiPv;
        await this.waitForLine('readyok', () => this.post('isready'), 10000, options.signal);
      }

      const posBase = options.fen ? `position fen ${options.fen}` : 'position startpos';
      const movesPart =
        options.moves && options.moves.length > 0 ? ` moves ${options.moves.join(' ')}` : '';
      this.post(`${posBase}${movesPart}`);

      const goParts = ['go'];
      if (options.depth !== undefined) {
        goParts.push('depth', String(Math.max(1, Math.floor(options.depth))));
      }
      if (options.movetimeMs !== undefined) {
        goParts.push('movetime', String(Math.max(20, Math.floor(options.movetimeMs))));
      }
      if (options.depth === undefined && options.movetimeMs === undefined) {
        goParts.push('depth', '10');
      }

      const pvByDepth = new Map<number, Map<number, StockfishPvLine>>();
      const latestPvMap = new Map<number, StockfishPvLine>();
      const onInfo = (line: string) => {
        const parsed = parseInfoLine(line);
        if (parsed) {
          latestPvMap.set(parsed.multipv, parsed);
          if (parsed.depth > 0) {
            let depthMap = pvByDepth.get(parsed.depth);
            if (!depthMap) {
              depthMap = new Map<number, StockfishPvLine>();
              pvByDepth.set(parsed.depth, depthMap);
            }
            depthMap.set(parsed.multipv, parsed);
          }
        }
      };

      const onAbort = () => {
        if (!this.terminated && this.worker) {
          this.worker.postMessage('stop');
        }
      };

      this.listeners.add(onInfo);
      options.signal?.addEventListener('abort', onAbort, { once: true });

      try {
        const timeoutMs = Math.max(20000, (options.movetimeMs ?? 10000) + 10000);
        const bestMoveLine = await this.waitForLine(
          'bestmove',
          () => this.post(goParts.join(' ')),
          timeoutMs,
          options.signal,
        );

        const match = /^bestmove\s+(\S+)(?:\s+ponder\s+(\S+))?/.exec(bestMoveLine);
        const bestMove = match?.[1] ?? '(none)';
        const ponder = match?.[2] ?? null;

        // Pick the deepest iteration that has a complete MultiPV set so topGap compares equal depths
        let chosenMap = latestPvMap;
        const depthsDesc = Array.from(pvByDepth.keys()).sort((a, b) => b - a);
        for (const d of depthsDesc) {
          const dm = pvByDepth.get(d);
          if (dm && dm.size >= Math.min(multiPv, latestPvMap.size || 1)) {
            chosenMap = dm;
            break;
          }
        }

        const lines = Array.from(chosenMap.values()).sort((a, b) => a.multipv - b.multipv);
        return { bestMove, ponder, lines };
      } finally {
        this.listeners.delete(onInfo);
        options.signal?.removeEventListener('abort', onAbort);
      }
    });
  }

  public stop(): void {
    if (this.worker && !this.terminated) {
      this.worker.postMessage('stop');
    }
  }

  public terminate(): void {
    if (this.terminated) return;
    this.terminated = true;
    this.initialized = false;

    if (this.worker) {
      try {
        this.worker.postMessage('quit');
      } catch {
        // Ignore post errors during teardown
      }
      this.worker.terminate();
      this.worker = null;
    }

    for (const listener of this.listeners) {
      listener('__worker_error__ Worker terminated');
    }
    this.listeners.clear();
  }
}
