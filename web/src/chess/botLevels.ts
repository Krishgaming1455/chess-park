export type BotLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export type BotEngineId = 'stockfish' | 'human' | 'patricia';

export interface BotEngineInfo {
  id: BotEngineId;
  name: string;
  badge: string;
  description: string;
}

export const BOT_ENGINES: readonly BotEngineInfo[] = [
  {
    id: 'stockfish',
    name: 'Stockfish 19',
    badge: 'Browser WASM',
    description: 'Classic precision engine running locally in your browser.',
  },
  {
    id: 'human',
    name: 'Maia Style (Human-Like)',
    badge: 'Browser WASM',
    description:
      'Plays natural human moves: development, castling, practical recaptures, and human-like mistakes.',
  },
  {
    id: 'patricia',
    name: 'Patricia 5.0',
    badge: 'Aggressive · PC',
    description:
      'Sharp, attacking engine running on your PC with capped CPU/RAM.',
  },
];

export interface BotProfile {
  level: BotLevel;
  name: string;
  approxElo: number;
  description: string;
  eloDisclaimer: string;
}

/**
 * All bot strength parameters live in this single file.
 * - To make a level EASIER: lower skillLevel/depth/movetimeMs, increase inaccuracyChance or randomMoveChance, or increase maxInaccuracyCpLoss.
 * - To make a level HARDER: raise skillLevel/depth/movetimeMs, set uciLimitStrength=true with higher uciElo (min 1320 in Stockfish 19), and lower inaccuracyChance/randomMoveChance toward 0.
 */
export interface LevelConfig {
  /** Whether to enable Stockfish UCI_LimitStrength (minimum ~1320 in Stockfish 19; keep false for levels 1-3). */
  uciLimitStrength: boolean;
  /** Target UCI_Elo when uciLimitStrength is true. */
  uciElo: number;
  /** Stockfish Skill Level (0..20). */
  skillLevel: number;
  /** Maximum search depth in plies. */
  depth: number;
  /** Maximum search time per move in milliseconds. */
  movetimeMs: number;
  /** Number of MultiPV candidate lines to request. */
  multiPv: number;
  /** Probability [0..1] of picking a suboptimal MultiPV line (blunder/inaccuracy sampling). */
  inaccuracyChance: number;
  /** Maximum centipawn loss allowed when picking a suboptimal MultiPV line. */
  maxInaccuracyCpLoss: number;
  /** Probability [0..1] of playing a random legal move (misses tactics / hangs pieces at lowest levels). */
  randomMoveChance: number;
  minDelayMs: number;
  maxDelayMs: number;
  resignCp: number;
  resignConsecutiveTurns: number;
  drawAcceptCp: number;
}

const ELO_DISCLAIMER =
  'Approximate strength tier using Skill Level, depth, movetime, MultiPV blunder sampling, and UCI_Elo (levels 4-7); not a guaranteed exact Elo.';

export const BOT_PROFILES: readonly BotProfile[] = [
  {
    level: 1,
    name: 'Park Beginner',
    approxElo: 400,
    description: 'Casual play that frequently hangs pieces and misses simple tactics.',
    eloDisclaimer: ELO_DISCLAIMER,
  },
  {
    level: 2,
    name: 'Bench Novice',
    approxElo: 700,
    description: 'Spots basic captures, occasionally overlooks tactics and forks.',
    eloDisclaimer: ELO_DISCLAIMER,
  },
  {
    level: 3,
    name: 'Weekend Regular',
    approxElo: 1000,
    description: 'Solid fundamentals with occasional middlegame inaccuracies.',
    eloDisclaimer: ELO_DISCLAIMER,
  },
  {
    level: 4,
    name: 'Club Contender',
    approxElo: 1300,
    description: 'Disciplined tactical play at the lower club level.',
    eloDisclaimer: ELO_DISCLAIMER,
  },
  {
    level: 5,
    name: 'Tactical Veteran',
    approxElo: 1600,
    description: 'Punishes blunders and calculates clean combinations.',
    eloDisclaimer: ELO_DISCLAIMER,
  },
  {
    level: 6,
    name: 'Park Master',
    approxElo: 1900,
    description: 'Strong positional understanding and sharp endgames.',
    eloDisclaimer: ELO_DISCLAIMER,
  },
  {
    level: 7,
    name: 'Candidate GM',
    approxElo: 2300,
    description: 'Deep calculation and relentless defensive resourcefulness.',
    eloDisclaimer: ELO_DISCLAIMER,
  },
  {
    level: 8,
    name: 'Grandmaster',
    approxElo: 2800,
    description: 'Strong Stockfish 19 lite engine with sharp tactical calculation.',
    eloDisclaimer: ELO_DISCLAIMER,
  },
  {
    level: 9,
    name: 'Super GM',
    approxElo: 3100,
    description: 'Deep 22-ply analysis that punishes subtle positional inaccuracies.',
    eloDisclaimer: ELO_DISCLAIMER,
  },
  {
    level: 10,
    name: 'Deep Engine',
    approxElo: 3400,
    description: 'Maximum-depth 26-ply search that spots forced checkmates many moves ahead.',
    eloDisclaimer: ELO_DISCLAIMER,
  },
] as const;

export const LEVEL_CONFIGS: Record<BotLevel, LevelConfig> = {
  1: {
    uciLimitStrength: false,
    uciElo: 1320,
    skillLevel: 0,
    depth: 1,
    movetimeMs: 40,
    multiPv: 6,
    inaccuracyChance: 0.55,
    maxInaccuracyCpLoss: 900,
    randomMoveChance: 0.30,
    minDelayMs: 350,
    maxDelayMs: 850,
    resignCp: -1500,
    resignConsecutiveTurns: 5,
    drawAcceptCp: 100,
  },
  2: {
    uciLimitStrength: false,
    uciElo: 1320,
    skillLevel: 1,
    depth: 1,
    movetimeMs: 60,
    multiPv: 5,
    inaccuracyChance: 0.35,
    maxInaccuracyCpLoss: 450,
    randomMoveChance: 0.08,
    minDelayMs: 400,
    maxDelayMs: 950,
    resignCp: -1000,
    resignConsecutiveTurns: 3,
    drawAcceptCp: 80,
  },
  3: {
    uciLimitStrength: false,
    uciElo: 1320,
    skillLevel: 3,
    depth: 2,
    movetimeMs: 110,
    multiPv: 4,
    inaccuracyChance: 0.22,
    maxInaccuracyCpLoss: 220,
    randomMoveChance: 0,
    minDelayMs: 450,
    maxDelayMs: 1000,
    resignCp: -900,
    resignConsecutiveTurns: 3,
    drawAcceptCp: 60,
  },
  4: {
    uciLimitStrength: true,
    uciElo: 1320,
    skillLevel: 6,
    depth: 5,
    movetimeMs: 240,
    multiPv: 2,
    inaccuracyChance: 0.06,
    maxInaccuracyCpLoss: 80,
    randomMoveChance: 0,
    minDelayMs: 450,
    maxDelayMs: 1100,
    resignCp: -800,
    resignConsecutiveTurns: 3,
    drawAcceptCp: 40,
  },
  5: {
    uciLimitStrength: true,
    uciElo: 1600,
    skillLevel: 10,
    depth: 9,
    movetimeMs: 420,
    multiPv: 1,
    inaccuracyChance: 0,
    maxInaccuracyCpLoss: 0,
    randomMoveChance: 0,
    minDelayMs: 500,
    maxDelayMs: 1200,
    resignCp: -750,
    resignConsecutiveTurns: 3,
    drawAcceptCp: 30,
  },
  6: {
    uciLimitStrength: true,
    uciElo: 1900,
    skillLevel: 14,
    depth: 12,
    movetimeMs: 600,
    multiPv: 1,
    inaccuracyChance: 0,
    maxInaccuracyCpLoss: 0,
    randomMoveChance: 0,
    minDelayMs: 500,
    maxDelayMs: 1300,
    resignCp: -700,
    resignConsecutiveTurns: 3,
    drawAcceptCp: 20,
  },
  7: {
    uciLimitStrength: true,
    uciElo: 2300,
    skillLevel: 18,
    depth: 15,
    movetimeMs: 850,
    multiPv: 1,
    inaccuracyChance: 0,
    maxInaccuracyCpLoss: 0,
    randomMoveChance: 0,
    minDelayMs: 550,
    maxDelayMs: 1400,
    resignCp: -650,
    resignConsecutiveTurns: 3,
    drawAcceptCp: 15,
  },
  8: {
    uciLimitStrength: false,
    uciElo: 2850,
    skillLevel: 20,
    depth: 20,
    movetimeMs: 1600,
    multiPv: 1,
    inaccuracyChance: 0,
    maxInaccuracyCpLoss: 0,
    randomMoveChance: 0,
    minDelayMs: 600,
    maxDelayMs: 1500,
    resignCp: -650,
    resignConsecutiveTurns: 3,
    drawAcceptCp: 0,
  },
  9: {
    uciLimitStrength: false,
    uciElo: 3100,
    skillLevel: 20,
    depth: 22,
    movetimeMs: 2500,
    multiPv: 1,
    inaccuracyChance: 0,
    maxInaccuracyCpLoss: 0,
    randomMoveChance: 0,
    minDelayMs: 650,
    maxDelayMs: 1800,
    resignCp: -750,
    resignConsecutiveTurns: 3,
    drawAcceptCp: -50,
  },
  10: {
    uciLimitStrength: false,
    uciElo: 3400,
    skillLevel: 20,
    depth: 26,
    movetimeMs: 4500,
    multiPv: 1,
    inaccuracyChance: 0,
    maxInaccuracyCpLoss: 0,
    randomMoveChance: 0,
    minDelayMs: 800,
    maxDelayMs: 2400,
    resignCp: -900,
    resignConsecutiveTurns: 4,
    drawAcceptCp: -100,
  },
};
