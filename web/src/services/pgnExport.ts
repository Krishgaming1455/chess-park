export interface PgnBuildOptions {
  event?: string;
  site?: string;
  date?: string;
  white?: string;
  black?: string;
  result?: string;
  initialFen?: string;
  movesSan: string[];
}

const STANDARD_START_FEN =
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export function buildPgn(opts: PgnBuildOptions): string {
  const dateStr = opts.date ?? new Date().toISOString().slice(0, 10).replace(/-/g, '.');
  const headers = [
    `[Event "${opts.event ?? 'Chess Park Game'}"]`,
    `[Site "${opts.site ?? 'Chess Park'}"]`,
    `[Date "${dateStr}"]`,
    `[White "${opts.white ?? 'White'}"]`,
    `[Black "${opts.black ?? 'Black'}"]`,
    `[Result "${opts.result ?? '*'}"]`,
  ];
  if (opts.initialFen && opts.initialFen !== STANDARD_START_FEN) {
    headers.push('[SetUp "1"]');
    headers.push(`[FEN "${opts.initialFen}"]`);
  }

  const bodyTokens: string[] = [];
  for (let i = 0; i < opts.movesSan.length; i += 2) {
    const moveNum = Math.floor(i / 2) + 1;
    const w = opts.movesSan[i];
    const b = opts.movesSan[i + 1];
    if (b) {
      bodyTokens.push(`${moveNum}. ${w} ${b}`);
    } else {
      bodyTokens.push(`${moveNum}. ${w}`);
    }
  }
  if (opts.result) {
    bodyTokens.push(opts.result);
  }

  return `${headers.join('\n')}\n\n${bodyTokens.join(' ')}\n`;
}

export function downloadPgn(pgn: string, filename = 'chess-park-game.pgn'): void {
  const blob = new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function copyPgn(pgn: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(pgn);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = pgn;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
