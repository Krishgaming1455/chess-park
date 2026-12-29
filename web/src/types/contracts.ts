export type TimeControl = '1+0' | '3+0' | '5+0' | '10+0' | '15+10' | 'unlimited';
export type TimeCategory = 'bullet' | 'blitz' | 'rapid' | 'unlimited';
export type ColorPref = 'white' | 'black' | 'random';
export type OpponentType = 'human' | 'bot';
export type GameResult = '1-0' | '0-1' | '1/2-1/2' | '*';

export type TerminationReason =
  | 'checkmate'
  | 'resignation'
  | 'timeout'
  | 'stalemate'
  | 'insufficient_material'
  | 'threefold_repetition'
  | 'fifty_move_rule'
  | 'draw_agreement'
  | 'abandoned'
  | 'aborted';

export type WsErrorCode =
  | 'INVALID_PAYLOAD'
  | 'RATE_LIMITED'
  | 'NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'ILLEGAL_MOVE'
  | 'STALE_MOVE'
  | 'NOT_YOUR_TURN'
  | 'GAME_ALREADY_ENDED'
  | 'CAPACITY_REACHED';

export interface MoveRecord {
  ply: number;
  uci: string;
  san: string;
  fen: string;
  whiteMs: number;
  blackMs: number;
}

export interface PlayerSummary {
  id: string | null;
  username: string;
  rating: number | null;
  isClaimed: boolean;
  isBot?: boolean;
  botLevel?: number;
}

export interface ChatMessage {
  id: number;
  senderId: string;
  senderUsername: string;
  text: string;
  createdAt: string;
}

export interface LiveGameState {
  gameId: string;
  seq: number;
  timeControl: TimeControl;
  category: TimeCategory;
  rated: boolean;
  opponentType: OpponentType;
  botLevel?: number | null;
  status: 'active' | 'completed' | 'aborted';
  result?: GameResult;
  termination?: TerminationReason;
  white: PlayerSummary;
  black: PlayerSummary;
  yourColor: 'white' | 'black' | 'spectator';
  initialFen?: string;
  fen: string;
  turn: 'w' | 'b';
  inCheck: boolean;
  whiteMs: number;
  blackMs: number;
  moves: MoveRecord[];
  drawOfferBy?: 'white' | 'black' | null;
  takebackOfferBy?: 'white' | 'black' | null;
  rematchOfferBy?: 'white' | 'black' | null;
  whiteConnected: boolean;
  blackConnected: boolean;
  spectatorCount: number;
  chat?: ChatMessage[];
}

export interface ChallengeSummary {
  id: string;
  creator: PlayerSummary;
  timeControl: TimeControl;
  category: TimeCategory;
  rated: boolean;
  colorPref: ColorPref;
  isPublic: boolean;
  status: 'open' | 'accepted' | 'cancelled' | 'expired';
  gameId?: string | null;
  targetUsername?: string | null;
  initialFen?: string | null;
  whiteTimeMs?: number | null;
  blackTimeMs?: number | null;
  oddsLabel?: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface ActiveGameSummary {
  gameId: string;
  timeControl: TimeControl;
  category: TimeCategory;
  rated: boolean;
  white: PlayerSummary;
  black: PlayerSummary;
  moveCount: number;
  spectatorCount: number;
  startedAt: string;
}

export interface CompletedGameSummary {
  gameId: string;
  timeControl: TimeControl;
  category: TimeCategory;
  rated: boolean;
  opponentType: OpponentType;
  botLevel?: number | null;
  white: PlayerSummary;
  black: PlayerSummary;
  result: GameResult;
  termination?: TerminationReason | null;
  openingEco?: string | null;
  openingName?: string | null;
  isShared?: boolean;
  startedAt: string;
  endedAt?: string | null;
}

export interface LobbySnapshot {
  onlineCount: number;
  openChallenges: ChallengeSummary[];
  activeGames: ActiveGameSummary[];
  recentGames: CompletedGameSummary[];
}

export interface BotMatchLiveState {
  tournamentId: string;
  matchId: string;
  whiteName: string;
  blackName: string;
  timeControl: TimeControl;
  botLevel: number;
  fen: string;
  lastMove?: string | null;
  sanMoves: string[];
  whiteMs: number;
  blackMs: number;
  turn: 'w' | 'b';
  status: 'active' | 'completed';
  result?: string | null;
  updatedAtMs: number;
}

export interface GameDetail {
  gameId: string;
  timeControl: TimeControl;
  category: TimeCategory;
  rated: boolean;
  opponentType: OpponentType;
  botLevel?: number | null;
  status: 'active' | 'completed' | 'aborted';
  result?: GameResult | null;
  termination?: TerminationReason | null;
  white: PlayerSummary;
  black: PlayerSummary;
  initialFen: string;
  finalFen: string;
  pgn: string;
  moves: MoveRecord[];
  whiteMs: number;
  blackMs: number;
  openingEco?: string | null;
  openingName?: string | null;
  whiteRatingBefore?: number | null;
  blackRatingBefore?: number | null;
  whiteRatingAfter?: number | null;
  blackRatingAfter?: number | null;
  isShared?: boolean;
  startedAt: string;
  endedAt?: string | null;
}

export type ClientWsMessage =
  | { type: 'ping' }
  | { type: 'lobby:subscribe' }
  | { type: 'lobby:unsubscribe' }
  | { type: 'game:join'; gameId: string }
  | { type: 'game:leave'; gameId: string }
  | { type: 'game:move'; gameId: string; uci: string; seq: number }
  | { type: 'game:resign'; gameId: string }
  | { type: 'game:draw_offer'; gameId: string }
  | { type: 'game:draw_accept'; gameId: string }
  | { type: 'game:draw_decline'; gameId: string }
  | { type: 'game:takeback_offer'; gameId: string }
  | { type: 'game:takeback_accept'; gameId: string }
  | { type: 'game:takeback_decline'; gameId: string }
  | { type: 'game:takeback_cancel'; gameId: string }
  | { type: 'game:rematch_offer'; gameId: string }
  | { type: 'game:rematch_accept'; gameId: string }
  | { type: 'game:chat'; gameId: string; text: string };

export type ServerWsMessage =
  | { type: 'pong' }
  | { type: 'error'; code: WsErrorCode; message: string; gameId?: string }
  | {
      type: 'lobby:snapshot';
      onlineCount: number;
      openChallenges: ChallengeSummary[];
      activeGames: ActiveGameSummary[];
      recentGames: CompletedGameSummary[];
    }
  | { type: 'lobby:challenge_created'; challenge: ChallengeSummary }
  | { type: 'lobby:direct_challenge'; challenge: ChallengeSummary }
  | { type: 'lobby:challenge_removed'; challengeId: string }
  | {
      type: 'lobby:challenge_accepted';
      challengeId: string;
      gameId: string;
      creatorId?: string;
    }
  | {
      type: 'tournament:match_ready';
      tournamentId: string;
      tournamentName: string;
      roundNumber: number;
      matchId: string;
      isBotMatch: boolean;
      gameId?: string;
      botLevel?: number;
      timeControl: TimeControl;
      playerColor: 'white' | 'black';
      opponentName: string;
    }
  | {
      type: 'tournament:bot_state';
      state: BotMatchLiveState;
    }
  | { type: 'lobby:online_count'; onlineCount: number }
  | { type: 'game:state'; state: LiveGameState }
  | {
      type: 'game:move_accepted';
      gameId: string;
      seq: number;
      move: MoveRecord;
      fen: string;
      whiteMs: number;
      blackMs: number;
      turn: 'w' | 'b';
      inCheck: boolean;
    }
  | { type: 'game:move_rejected'; gameId: string; seq: number; reason: string }
  | {
      type: 'game:ended';
      gameId: string;
      result: GameResult;
      termination: TerminationReason;
      whiteRatingAfter?: number;
      blackRatingAfter?: number;
    }
  | { type: 'game:draw_offered'; gameId: string; by: 'white' | 'black' }
  | { type: 'game:draw_declined'; gameId: string }
  | { type: 'game:takeback_offered'; gameId: string; by: 'white' | 'black' }
  | { type: 'game:takeback_declined'; gameId: string }
  | {
      type: 'game:takeback_accepted';
      gameId: string;
      seq: number;
      fen: string;
      turn: 'w' | 'b';
      inCheck: boolean;
      whiteMs: number;
      blackMs: number;
      moves: MoveRecord[];
    }
  | { type: 'game:rematch_offered'; gameId: string; by: 'white' | 'black' }
  | { type: 'game:rematch_created'; gameId: string; newGameId: string }
  | {
      type: 'game:opponent_status';
      gameId: string;
      connected: boolean;
      graceSecondsRemaining?: number;
    }
  | { type: 'game:chat_message'; gameId: string; message: ChatMessage };

export interface UserRatings {
  bullet: number;
  blitz: number;
  rapid: number;
}

export interface UserStats {
  gamesPlayed: number;
  wins: number;
  losses: number;
  draws: number;
}

export interface UserProfile {
  id: string;
  username: string;
  isClaimed: boolean;
  ratings: UserRatings;
  peaks: UserRatings;
  stats: UserStats;
  createdAt: string;
  chesscomUsername?: string | null;
  lichessUsername?: string | null;
}

export interface HealthResponse {
  status: string;
  db: string;
  version: string;
  uptimeSeconds: number;
}

export interface ClaimRequest {
  username: string;
  password?: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface CreateChallengeRequest {
  timeControl: TimeControl;
  rated: boolean;
  colorPref: ColorPref;
  isPublic: boolean;
  targetUsername?: string;
  initialFen?: string;
  whiteTimeMs?: number;
  blackTimeMs?: number;
  oddsLabel?: string;
}

export interface SaveBotGameRequest {
  playerColor: 'white' | 'black';
  botLevel: number;
  timeControl: TimeControl;
  result: GameResult;
  termination: TerminationReason;
  initialFen?: string;
  moves: string[];
}

export interface RatingHistoryPoint {
  gameId: string;
  category: string;
  ratingBefore: number;
  ratingAfter: number;
  recordedAt: string;
}

export interface TopOpponent {
  username: string;
  gamesPlayed: number;
  wins: number;
  losses: number;
  draws: number;
}

export interface FriendSummary {
  id: string;
  userId: string;
  username: string;
  isClaimed: boolean;
  ratings: UserRatings;
  lastSeenAt: string;
}

export interface FriendRequestSummary {
  id: string;
  userId: string;
  username: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface FriendsListResponse {
  friends: FriendSummary[];
  incoming: FriendRequestSummary[];
  outgoing: FriendRequestSummary[];
}

export interface PublicProfile {
  id: string;
  username: string;
  isClaimed: boolean;
  ratings: UserRatings;
  peaks: UserRatings;
  stats: UserStats;
  createdAt: string;
  recentGames: CompletedGameSummary[];
  ratingHistory: RatingHistoryPoint[];
  topOpponents: TopOpponent[];
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

export type FeedbackCategory = 'bug' | 'feature' | 'analysis' | 'other';

export interface FeedbackItem {
  id: string;
  userId: string;
  username: string;
  category: FeedbackCategory;
  message: string;
  pageUrl: string | null;
  hasImage: boolean;
  imageUrl: string | null;
  status: 'open' | 'resolved';
  resolutionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface CreatedHandoff {
  token: string;
  code: string;
  redirectPath: string;
  expiresAt: string;
  ttlSeconds: number;
}

export interface RedeemHandoffResponse {
  user: UserProfile;
  redirectPath: string;
}
