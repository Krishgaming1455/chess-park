import { Chess } from 'chess.js';

export interface EcoMeta {
  source: string;
  commit: string;
  license: string;
  count: number;
}

export interface EcoOpening {
  id: string;
  eco: string;
  name: string;
  pgn: string;
  moves: string[];
  plyCount: number;
}

export interface EcoDataset {
  meta: EcoMeta;
  openings: EcoOpening[];
}

export interface StarterOpening {
  key: string;
  label: string;
  recommendedSide: 'w' | 'b';
  opening: EcoOpening;
}

export interface BookContinuation {
  move: string;
  openings: EcoOpening[];
}

export type PgnImportResult =
  | {
      ok: true;
      moves: string[];
      headers: Record<string, string>;
      fen: string;
      opening: EcoOpening | null;
    }
  | {
      ok: false;
      error: string;
    };

interface RawEcoJson {
  meta: EcoMeta;
  entries: Array<{ eco: string; name: string; pgn: string }>;
}

interface TrieNode {
  children: Map<string, TrieNode>;
  opening: EcoOpening | null;
  subtreeOpenings: EcoOpening[];
}

const trieCache = new WeakMap<EcoDataset, TrieNode>();
const loadCache = new Map<string, Promise<EcoDataset>>();

function buildTrie(openings: EcoOpening[]): TrieNode {
  const root: TrieNode = {
    children: new Map(),
    opening: null,
    subtreeOpenings: [],
  };

  for (const opening of openings) {
    let node = root;
    for (const san of opening.moves) {
      let child = node.children.get(san);
      if (!child) {
        child = {
          children: new Map(),
          opening: null,
          subtreeOpenings: [],
        };
        node.children.set(san, child);
      }
      child.subtreeOpenings.push(opening);
      node = child;
    }
    if (!node.opening) {
      node.opening = opening;
    }
  }

  return root;
}

function getTrie(dataset: EcoDataset): TrieNode {
  let trie = trieCache.get(dataset);
  if (!trie) {
    trie = buildTrie(dataset.openings);
    trieCache.set(dataset, trie);
  }
  return trie;
}

/**
 * Parse a PGN movetext string (e.g. "1. e4 e5 2. Nf3 Nc6") into SAN move tokens.
 * Strips headers, brace/semicolon comments, recursive variations, NAGs, move numbers, and results.
 */
export function parsePgnMoves(pgn: string): string[] {
  let text = pgn
    .replace(/^\s*\[[^\]]*\]\s*$/gm, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/;[^\n]*/g, ' ');

  // Remove parenthetical variations (handles nested parentheses)
  let prev = '';
  while (prev !== text) {
    prev = text;
    text = text.replace(/\([^()]*\)/g, ' ');
  }

  const tokens = text.trim().split(/\s+/);
  const moves: string[] = [];

  for (const raw of tokens) {
    if (!raw) continue;
    if (/^\d+\.+$/.test(raw)) continue;
    if (/^\$\d+$/.test(raw)) continue;
    if (raw === '1-0' || raw === '0-1' || raw === '1/2-1/2' || raw === '*') continue;
    const cleaned = raw.replace(/^\d+\.+/, '').replace(/[!?]+$/, '');
    if (cleaned) {
      moves.push(cleaned);
    }
  }

  return moves;
}

/**
 * Format an array of SAN moves as standard PGN text, with optional tag pairs.
 */
export function formatMovesAsPgn(
  moves: string[],
  headers?: Record<string, string>,
): string {
  const lines: string[] = [];
  if (headers) {
    for (const [key, value] of Object.entries(headers)) {
      const escaped = value.replace(/"/g, '\\"');
      lines.push(`[${key} "${escaped}"]`);
    }
    if (lines.length > 0) {
      lines.push('');
    }
  }

  const parts: string[] = [];
  for (let i = 0; i < moves.length; i++) {
    if (i % 2 === 0) {
      parts.push(`${Math.floor(i / 2) + 1}. ${moves[i]}`);
    } else {
      parts.push(moves[i]);
    }
  }
  lines.push(parts.join(' '));
  return lines.join('\n').trim();
}

/**
 * Load and index the Lichess ECO dataset from `/openings/eco.json` (memoized).
 */
export async function loadEcoDataset(url = '/openings/eco.json'): Promise<EcoDataset> {
  const existing = loadCache.get(url);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to load ECO dataset (${res.status} ${res.statusText})`);
    }
    const raw = (await res.json()) as RawEcoJson;
    const openings: EcoOpening[] = raw.entries.map((entry, idx) => {
      const moves = parsePgnMoves(entry.pgn);
      return {
        id: `${entry.eco}-${idx}`,
        eco: entry.eco,
        name: entry.name,
        pgn: entry.pgn,
        moves,
        plyCount: moves.length,
      };
    });
    const dataset: EcoDataset = { meta: raw.meta, openings };
    getTrie(dataset);
    return dataset;
  })();

  loadCache.set(url, promise);
  return promise;
}

interface StarterSpec {
  key: string;
  label: string;
  recommendedSide: 'w' | 'b';
  eco: string;
  name: string;
  pgn?: string;
}

const STARTER_SPECS: StarterSpec[] = [
  {
    key: 'italian',
    label: 'Italian Game',
    recommendedSide: 'w',
    eco: 'C50',
    name: 'Italian Game: Giuoco Pianissimo',
    pgn: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. Nc3 Nf6 5. O-O O-O 6. d3',
  },
  {
    key: 'ruy-lopez',
    label: 'Ruy Lopez',
    recommendedSide: 'w',
    eco: 'C80',
    name: 'Ruy Lopez: Open',
    pgn: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Nxe4 6. d4 b5 7. Bb3',
  },
  {
    key: 'sicilian',
    label: 'Sicilian Dragon',
    recommendedSide: 'b',
    eco: 'B70',
    name: 'Sicilian Defense: Dragon Variation, Classical Variation',
    pgn: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 g6 6. Be2',
  },
  {
    key: 'najdorf',
    label: 'Sicilian Najdorf',
    recommendedSide: 'b',
    eco: 'B90',
    name: 'Sicilian Defense: Najdorf Variation, English Attack',
    pgn: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3',
  },
  {
    key: 'queens-gambit',
    label: "Queen's Gambit",
    recommendedSide: 'w',
    eco: 'D30',
    name: "Queen's Gambit Declined: Semmering Variation",
    pgn: '1. d4 d5 2. c4 c6 3. Nf3 Nf6 4. e3 e6 5. Nbd2 Nbd7 6. Bd3 c5',
  },
  {
    key: 'london',
    label: 'London System',
    recommendedSide: 'w',
    eco: 'D02',
    name: "Queen's Pawn Game: London System",
    pgn: '1. d4 d5 2. Nf3 Nf6 3. Bf4 c5 4. e3 Nc6 5. Nbd2 e6 6. c3',
  },
  {
    key: 'kings-indian',
    label: "King's Indian Defense",
    recommendedSide: 'b',
    eco: 'E91',
    name: "King's Indian Defense: Orthodox Variation",
    pgn: '1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 4. e4 d6 5. Nf3 O-O 6. Be2',
  },
  {
    key: 'french',
    label: 'French Defense',
    recommendedSide: 'b',
    eco: 'C02',
    name: 'French Defense: Advance Variation, Main Line',
    pgn: '1. e4 e6 2. d4 d5 3. e5 c5 4. c3 Nc6 5. Nf3 Qb6 6. a3',
  },
  {
    key: 'caro-kann',
    label: 'Caro-Kann Defense',
    recommendedSide: 'b',
    eco: 'B12',
    name: 'Caro-Kann Defense: Advance Variation, Van der Wiel Attack',
    pgn: '1. e4 c6 2. d4 d5 3. e5 Bf5 4. Nc3 e6 5. g4 Bg6 6. Nge2 c5 7. h4',
  },
];

/**
 * Return the 9 curated starter openings from the loaded ECO dataset.
 */
export function getStarterOpenings(dataset: EcoDataset): StarterOpening[] {
  const starters: StarterOpening[] = [];
  for (const spec of STARTER_SPECS) {
    const match = dataset.openings.find(
      (o) =>
        o.eco === spec.eco &&
        o.name === spec.name &&
        (!spec.pgn || o.pgn === spec.pgn),
    );
    if (match) {
      starters.push({
        key: spec.key,
        label: spec.label,
        recommendedSide: spec.recommendedSide,
        opening: match,
      });
    }
  }
  return starters;
}

/**
 * Search openings by ECO code, opening name, or move sequence.
 */
export function searchOpenings(
  dataset: EcoDataset,
  query: string,
  options?: { ecoPrefix?: string; limit?: number },
): EcoOpening[] {
  const limit = options?.limit ?? 100;
  const ecoPrefix = options?.ecoPrefix?.trim().toUpperCase();
  const trimmed = query.trim();

  let pool = dataset.openings;
  if (ecoPrefix) {
    pool = pool.filter((o) => o.eco.toUpperCase().startsWith(ecoPrefix));
  }

  if (!trimmed) {
    return pool.slice(0, limit);
  }

  const lower = trimmed.toLowerCase();
  const queryMoves = parsePgnMoves(trimmed);
  const looksLikeMoves =
    queryMoves.length > 0 &&
    (/^(\d+\.|\s)*([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=[QRBN])?[+#]?|O-O(-O)?)/i.test(
      trimmed,
    ) ||
      /\d+\./.test(trimmed));

  const results: EcoOpening[] = [];
  const terms = lower.split(/\s+/).filter(Boolean);

  for (const opening of pool) {
    if (opening.eco.toLowerCase().startsWith(lower)) {
      results.push(opening);
    } else if (terms.every((t) => opening.name.toLowerCase().includes(t))) {
      results.push(opening);
    } else if (
      looksLikeMoves &&
      queryMoves.length <= opening.moves.length &&
      queryMoves.every(
        (m, idx) => m.toLowerCase() === opening.moves[idx].toLowerCase(),
      )
    ) {
      results.push(opening);
    } else if (opening.pgn.toLowerCase().includes(lower)) {
      results.push(opening);
    }

    if (results.length >= limit) {
      break;
    }
  }

  return results;
}

/**
 * Look up an opening by ECO code (and optionally exact name or id).
 */
export function getOpeningByEco(
  dataset: EcoDataset,
  eco: string,
  nameOrId?: string,
): EcoOpening | null {
  const targetEco = eco.trim().toUpperCase();
  if (nameOrId) {
    const byId = dataset.openings.find((o) => o.id === nameOrId);
    if (byId) return byId;
    const byName = dataset.openings.find(
      (o) => o.eco === targetEco && o.name.toLowerCase() === nameOrId.toLowerCase(),
    );
    if (byName) return byName;
  }
  return dataset.openings.find((o) => o.eco === targetEco) ?? null;
}

/**
 * Identify the deepest matching ECO opening from a sequence of SAN moves.
 */
export function identifyOpening(
  dataset: EcoDataset,
  moves: string[],
): EcoOpening | null {
  const trie = getTrie(dataset);
  let node: TrieNode | undefined = trie;
  let deepest: EcoOpening | null = null;

  for (const san of moves) {
    node = node.children.get(san);
    if (!node) break;
    if (node.opening) {
      deepest = node.opening;
    }
  }

  return deepest;
}

/**
 * Check whether a sequence of SAN moves is a valid prefix of at least one ECO opening.
 */
export function isBookPrefix(dataset: EcoDataset, moves: string[]): boolean {
  const trie = getTrie(dataset);
  let node: TrieNode | undefined = trie;
  for (const san of moves) {
    node = node.children.get(san);
    if (!node) return false;
  }
  return true;
}

/**
 * Return all known ECO book continuations from the given move history.
 */
export function getBookContinuations(
  dataset: EcoDataset,
  moves: string[],
): BookContinuation[] {
  const trie = getTrie(dataset);
  let node: TrieNode | undefined = trie;
  for (const san of moves) {
    node = node.children.get(san);
    if (!node) return [];
  }

  const continuations: BookContinuation[] = [];
  for (const [move, child] of node.children.entries()) {
    continuations.push({
      move,
      openings: child.subtreeOpenings,
    });
  }

  continuations.sort((a, b) => b.openings.length - a.openings.length);
  return continuations;
}

/**
 * Return deeper ECO lines branching from or sharing a prefix with an opening.
 * Prefers strict extensions (> moves.length) first, falling back to deeper
 * sibling variations sharing the opening's early trunk (e.g. first 4-6 plies).
 */
export function getDeepOpeningVariations(
  dataset: EcoDataset,
  opening: EcoOpening,
  limit = 12,
): { extensions: EcoOpening[]; related: EcoOpening[] } {
  const trie = getTrie(dataset);

  // Strict extensions beyond the end of `opening.moves`
  let node: TrieNode | undefined = trie;
  for (const san of opening.moves) {
    node = node.children.get(san);
    if (!node) break;
  }
  const extensions: EcoOpening[] = [];
  if (node) {
    for (const cand of node.subtreeOpenings) {
      if (cand.id !== opening.id && cand.plyCount > opening.plyCount) {
        extensions.push(cand);
      }
    }
  }
  extensions.sort((a, b) => b.plyCount - a.plyCount);

  // Deep sibling lines sharing the same early trunk (first 4..6 moves)
  const trunkDepth = Math.min(opening.moves.length, opening.moves.length >= 6 ? 6 : 4);
  let trunkNode: TrieNode | undefined = trie;
  for (let i = 0; i < trunkDepth; i++) {
    trunkNode = trunkNode.children.get(opening.moves[i]);
    if (!trunkNode) break;
  }
  const seenIds = new Set<string>([opening.id, ...extensions.map((e) => e.id)]);
  const related: EcoOpening[] = [];
  if (trunkNode) {
    for (const cand of trunkNode.subtreeOpenings) {
      if (!seenIds.has(cand.id) && cand.plyCount >= Math.max(8, opening.plyCount - 2)) {
        seenIds.add(cand.id);
        related.push(cand);
      }
    }
  }
  related.sort((a, b) => b.plyCount - a.plyCount);

  return {
    extensions: extensions.slice(0, limit),
    related: related.slice(0, limit),
  };
}

/**
 * Compute the array of FEN strings from the starting position (index 0) through each move.
 */
export function getOpeningFens(moves: string[]): string[] {
  const chess = new Chess();
  const fens: string[] = [chess.fen()];
  for (const san of moves) {
    const res = chess.move(san);
    if (!res) break;
    fens.push(chess.fen());
  }
  return fens;
}

/**
 * Import and validate a PGN string (or plain SAN movetext) using chess.js,
 * returning normalized SAN moves, parsed headers, final FEN, and identified ECO opening.
 */
export function importPgn(
  pgnText: string,
  dataset?: EcoDataset,
): PgnImportResult {
  const trimmed = pgnText.trim();
  if (!trimmed) {
    return { ok: false, error: 'PGN text is empty.' };
  }

  const chess = new Chess();
  try {
    chess.loadPgn(trimmed, { strict: false });
    const moves = chess.history();
    if (moves.length === 0) {
      // Fallback: try parsing plain SAN tokens manually
      const fallbackMoves = parsePgnMoves(trimmed);
      if (fallbackMoves.length === 0) {
        return { ok: false, error: 'No valid chess moves found in PGN.' };
      }
      const manual = new Chess();
      for (const san of fallbackMoves) {
        if (!manual.move(san)) {
          return { ok: false, error: `Illegal or unrecognized move: "${san}".` };
        }
      }
      const normalized = manual.history();
      return {
        ok: true,
        moves: normalized,
        headers: {},
        fen: manual.fen(),
        opening: dataset ? identifyOpening(dataset, normalized) : null,
      };
    }

    const rawHeaders = chess.getHeaders();
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (v !== undefined) headers[k] = v;
    }

    return {
      ok: true,
      moves,
      headers,
      fen: chess.fen(),
      opening: dataset ? identifyOpening(dataset, moves) : null,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to parse PGN.',
    };
  }
}

/**
 * Export an opening (or a custom move list) as a formatted PGN string with ECO headers.
 */
export function exportOpeningPgn(
  opening: EcoOpening,
  customMoves?: string[],
): string {
  const moves = customMoves ?? opening.moves;
  return formatMovesAsPgn(moves, {
    Event: 'Chess Park Opening Explorer',
    ECO: opening.eco,
    Opening: opening.name,
    Result: '*',
  });
}
