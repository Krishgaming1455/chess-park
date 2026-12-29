export type ExternalSource = 'lichess' | 'chesscom';

export interface ExternalGameItem {
  id: string;
  source: ExternalSource;
  white: string;
  black: string;
  result: string;
  timeClass: string;
  pgn: string;
  playedAt: string;
}

export async function fetchLichessGames(
  username: string,
  max = 100
): Promise<ExternalGameItem[]> {
  const clean = username.trim();
  if (!clean) throw new Error('Enter a Lichess username.');
  const cap = Math.max(1, Math.min(500, Math.floor(max)));

  const res = await fetch(
    `https://lichess.org/api/games/user/${encodeURIComponent(clean)}?max=${cap}&pgnInJson=true`,
    { headers: { Accept: 'application/x-ndjson' } }
  );
  if (!res.ok) {
    throw new Error(
      res.status === 404
        ? `Lichess user "${clean}" not found.`
        : `Lichess API error (${res.status}).`
    );
  }

  const text = await res.text();
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const items: ExternalGameItem[] = [];
  for (const line of lines) {
    try {
      const g = JSON.parse(line) as {
        id: string;
        speed?: string;
        pgn?: string;
        createdAt?: number;
        winner?: 'white' | 'black';
        players?: {
          white?: { user?: { name?: string } };
          black?: { user?: { name?: string } };
        };
      };
      if (!g.pgn) continue;
      items.push({
        id: g.id,
        source: 'lichess',
        white: g.players?.white?.user?.name ?? 'White',
        black: g.players?.black?.user?.name ?? 'Black',
        result:
          g.winner === 'white'
            ? '1-0'
            : g.winner === 'black'
              ? '0-1'
              : '1/2-1/2',
        timeClass: g.speed ?? 'chess',
        pgn: g.pgn,
        playedAt: g.createdAt
          ? new Date(g.createdAt).toLocaleDateString()
          : '',
      });
    } catch {
      // Skip malformed ndjson line
    }
  }
  return items;
}

export async function fetchChessComGames(
  username: string,
  max = 100
): Promise<ExternalGameItem[]> {
  const clean = username.trim().toLowerCase();
  if (!clean) throw new Error('Enter a Chess.com username.');
  const cap = Math.max(1, Math.min(500, Math.floor(max)));

  const archRes = await fetch(
    `https://api.chess.com/pub/player/${encodeURIComponent(clean)}/games/archives`
  );
  if (!archRes.ok) {
    throw new Error(
      archRes.status === 404
        ? `Chess.com user "${clean}" not found.`
        : `Chess.com API error (${archRes.status}).`
    );
  }
  const archData = (await archRes.json()) as { archives?: string[] };
  const archives = archData.archives ?? [];
  if (archives.length === 0) return [];

  const collected: ExternalGameItem[] = [];
  for (let archIdx = archives.length - 1; archIdx >= 0 && collected.length < cap; archIdx--) {
    const archiveUrl = archives[archIdx];
    const gamesRes = await fetch(archiveUrl);
    if (!gamesRes.ok) {
      if (collected.length > 0) break;
      throw new Error(`Chess.com archive error (${gamesRes.status}).`);
    }
    const gamesData = (await gamesRes.json()) as {
      games?: Array<{
        url: string;
        time_class?: string;
        pgn?: string;
        end_time?: number;
        white?: { username?: string; result?: string };
        black?: { username?: string; result?: string };
      }>;
    };

    const rawGames = (gamesData.games ?? []).filter((g) => Boolean(g.pgn));
    for (let i = rawGames.length - 1; i >= 0 && collected.length < cap; i--) {
      const g = rawGames[i];
      collected.push({
        id: g.url || `chesscom-${archIdx}-${i}`,
        source: 'chesscom' as const,
        white: g.white?.username ?? 'White',
        black: g.black?.username ?? 'Black',
        result:
          g.white?.result === 'win'
            ? '1-0'
            : g.black?.result === 'win'
              ? '0-1'
              : '1/2-1/2',
        timeClass: g.time_class ?? 'chess',
        pgn: g.pgn ?? '',
        playedAt: g.end_time
          ? new Date(g.end_time * 1000).toLocaleDateString()
          : '',
      });
    }
  }
  return collected;
}
