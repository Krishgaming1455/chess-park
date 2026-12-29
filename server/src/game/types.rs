use crate::models::{RatingsSummary, UserRow, UserStats};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveRecord {
    pub ply: usize,
    pub uci: String,
    pub san: String,
    pub fen: String,
    pub white_ms: i64,
    pub black_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerSummary {
    pub id: Option<String>,
    pub username: String,
    pub rating: Option<i64>,
    pub is_claimed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_bot: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_level: Option<i64>,
}

impl PlayerSummary {
    pub fn from_user(user: &UserRow, category: &str) -> Self {
        let rating = match category {
            "bullet" => Some(user.rating_bullet),
            "blitz" => Some(user.rating_blitz),
            "rapid" => Some(user.rating_rapid),
            _ => None,
        };
        Self {
            id: Some(user.id.clone()),
            username: user.username.clone(),
            rating,
            is_claimed: user.is_claimed != 0,
            is_bot: None,
            bot_level: None,
        }
    }

    pub fn bot(level: i64) -> Self {
        Self {
            id: None,
            username: format!("Stockfish Lv.{level}"),
            rating: None,
            is_claimed: false,
            is_bot: Some(true),
            bot_level: Some(level),
        }
    }

    pub fn anonymous() -> Self {
        Self {
            id: None,
            username: "Anonymous".to_string(),
            rating: None,
            is_claimed: false,
            is_bot: None,
            bot_level: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub id: i64,
    pub sender_id: String,
    pub sender_username: String,
    pub text: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveGameState {
    pub game_id: String,
    pub seq: usize,
    pub time_control: String,
    pub category: String,
    pub rated: bool,
    pub opponent_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_level: Option<i64>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub termination: Option<String>,
    pub white: PlayerSummary,
    pub black: PlayerSummary,
    pub your_color: String,
    pub initial_fen: String,
    pub fen: String,
    pub turn: String,
    pub in_check: bool,
    pub white_ms: i64,
    pub black_ms: i64,
    pub moves: Vec<MoveRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub draw_offer_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub takeback_offer_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rematch_offer_by: Option<String>,
    pub white_connected: bool,
    pub black_connected: bool,
    pub spectator_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chat: Option<Vec<ChatMessage>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlinePlayerSummary {
    pub id: String,
    pub username: String,
    pub is_guest: bool,
    pub bullet_rating: i64,
    pub blitz_rating: i64,
    pub rapid_rating: i64,
    pub games_played: i64,
    pub online: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live_game_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChallengeSummary {
    pub id: String,
    pub creator: PlayerSummary,
    pub time_control: String,
    pub category: String,
    pub rated: bool,
    pub color_pref: String,
    pub is_public: bool,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub game_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub initial_fen: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub white_time_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub black_time_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub odds_label: Option<String>,
    pub created_at: String,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveGameSummary {
    pub game_id: String,
    pub time_control: String,
    pub category: String,
    pub rated: bool,
    pub white: PlayerSummary,
    pub black: PlayerSummary,
    pub move_count: usize,
    pub spectator_count: usize,
    pub started_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletedGameSummary {
    pub game_id: String,
    pub time_control: String,
    pub category: String,
    pub rated: bool,
    pub opponent_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_level: Option<i64>,
    pub status: String,
    pub result: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub termination: Option<String>,
    pub white: PlayerSummary,
    pub black: PlayerSummary,
    pub move_count: usize,
    pub is_shared: bool,
    pub started_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbySnapshot {
    pub online_count: usize,
    pub open_challenges: Vec<ChallengeSummary>,
    pub active_games: Vec<ActiveGameSummary>,
    pub recent_games: Vec<CompletedGameSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDetail {
    pub game_id: String,
    pub time_control: String,
    pub category: String,
    pub rated: bool,
    pub opponent_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_level: Option<i64>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub termination: Option<String>,
    pub white: PlayerSummary,
    pub black: PlayerSummary,
    pub initial_fen: String,
    pub final_fen: String,
    pub pgn: String,
    pub moves: Vec<MoveRecord>,
    pub white_ms: i64,
    pub black_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opening_eco: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opening_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub white_rating_before: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub black_rating_before: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub white_rating_after: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub black_rating_after: Option<i64>,
    pub is_shared: bool,
    pub started_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
}

impl CompletedGameSummary {
    /// Hide the human player's identity in an unshared bot game so non-participants
    /// cannot tell which user played it until the game is shared/made public.
    pub fn anonymize_bot_player(&mut self) {
        if self.opponent_type != "bot" || self.is_shared {
            return;
        }
        if !self.white.is_bot.unwrap_or(false) {
            self.white = PlayerSummary::anonymous();
        }
        if !self.black.is_bot.unwrap_or(false) {
            self.black = PlayerSummary::anonymous();
        }
    }
}

impl GameDetail {
    /// Hide the human player's identity, ratings, and PGN player headers in an
    /// unshared bot game when viewed by non-participants.
    pub fn anonymize_bot_player(&mut self) {
        if self.opponent_type != "bot" || self.is_shared {
            return;
        }
        let anon_white = !self.white.is_bot.unwrap_or(false);
        let anon_black = !self.black.is_bot.unwrap_or(false);
        if anon_white {
            self.white = PlayerSummary::anonymous();
            self.white_rating_before = None;
            self.white_rating_after = None;
        }
        if anon_black {
            self.black = PlayerSummary::anonymous();
            self.black_rating_before = None;
            self.black_rating_after = None;
        }
        self.pgn = crate::game::chess_logic::anonymize_pgn_headers(
            &self.pgn,
            anon_white,
            anon_black,
        );
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareGameRequest {
    pub shared: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareGameResponse {
    pub game_id: String,
    pub is_shared: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RatingHistoryPoint {
    pub game_id: String,
    pub category: String,
    pub rating_before: i64,
    pub rating_after: i64,
    pub recorded_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopOpponent {
    pub username: String,
    pub games_played: i64,
    pub wins: i64,
    pub losses: i64,
    pub draws: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicProfile {
    pub id: String,
    pub username: String,
    pub is_claimed: bool,
    pub ratings: RatingsSummary,
    pub peaks: RatingsSummary,
    pub stats: UserStats,
    pub created_at: String,
    pub recent_games: Vec<CompletedGameSummary>,
    pub rating_history: Vec<RatingHistoryPoint>,
    pub top_opponents: Vec<TopOpponent>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateChallengeRequest {
    pub time_control: String,
    #[serde(default = "default_true")]
    pub rated: bool,
    #[serde(default = "default_color_pref")]
    pub color_pref: String,
    #[serde(default = "default_true")]
    pub is_public: bool,
    #[serde(default)]
    pub target_username: Option<String>,
    #[serde(default)]
    pub initial_fen: Option<String>,
    #[serde(default)]
    pub white_time_ms: Option<i64>,
    #[serde(default)]
    pub black_time_ms: Option<i64>,
    #[serde(default)]
    pub odds_label: Option<String>,
}

fn default_true() -> bool {
    true
}

fn default_color_pref() -> String {
    "random".to_string()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptChallengeResponse {
    pub game_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBotGameRequest {
    pub player_color: String,
    pub bot_level: i64,
    pub time_control: String,
    pub result: String,
    pub termination: String,
    pub moves: Vec<String>,
    #[serde(default)]
    pub initial_fen: Option<String>,
    #[serde(default)]
    pub opening_eco: Option<String>,
    #[serde(default)]
    pub opening_name: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBotGameResponse {
    pub game_id: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum WsErrorCode {
    InvalidPayload,
    RateLimited,
    NotFound,
    Unauthorized,
    IllegalMove,
    StaleMove,
    NotYourTurn,
    GameAlreadyEnded,
    CapacityReached,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type")]
pub enum ClientWsMessage {
    #[serde(rename = "ping")]
    Ping,
    #[serde(rename = "lobby:subscribe")]
    LobbySubscribe,
    #[serde(rename = "lobby:unsubscribe")]
    LobbyUnsubscribe,
    #[serde(rename = "game:join", rename_all = "camelCase")]
    GameJoin { game_id: String },
    #[serde(rename = "game:leave", rename_all = "camelCase")]
    GameLeave { game_id: String },
    #[serde(rename = "game:move", rename_all = "camelCase")]
    GameMove {
        game_id: String,
        uci: String,
        seq: usize,
    },
    #[serde(rename = "game:resign", rename_all = "camelCase")]
    GameResign { game_id: String },
    #[serde(rename = "game:draw_offer", rename_all = "camelCase")]
    GameDrawOffer { game_id: String },
    #[serde(rename = "game:draw_accept", rename_all = "camelCase")]
    GameDrawAccept { game_id: String },
    #[serde(rename = "game:draw_decline", rename_all = "camelCase")]
    GameDrawDecline { game_id: String },
    #[serde(rename = "game:takeback_offer", rename_all = "camelCase")]
    GameTakebackOffer { game_id: String },
    #[serde(rename = "game:takeback_accept", rename_all = "camelCase")]
    GameTakebackAccept { game_id: String },
    #[serde(rename = "game:takeback_decline", rename_all = "camelCase")]
    GameTakebackDecline { game_id: String },
    #[serde(rename = "game:takeback_cancel", rename_all = "camelCase")]
    GameTakebackCancel { game_id: String },
    #[serde(rename = "game:rematch_offer", rename_all = "camelCase")]
    GameRematchOffer { game_id: String },
    #[serde(rename = "game:rematch_accept", rename_all = "camelCase")]
    GameRematchAccept { game_id: String },
    #[serde(rename = "game:chat", rename_all = "camelCase")]
    GameChat { game_id: String, text: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type")]
pub enum ServerWsMessage {
    #[serde(rename = "pong")]
    Pong,
    #[serde(rename = "error", rename_all = "camelCase")]
    Error {
        code: WsErrorCode,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        game_id: Option<String>,
    },
    #[serde(rename = "lobby:snapshot", rename_all = "camelCase")]
    LobbySnapshot {
        online_count: usize,
        open_challenges: Vec<ChallengeSummary>,
        active_games: Vec<ActiveGameSummary>,
        recent_games: Vec<CompletedGameSummary>,
    },
    #[serde(rename = "lobby:challenge_created", rename_all = "camelCase")]
    LobbyChallengeCreated { challenge: ChallengeSummary },
    #[serde(rename = "lobby:direct_challenge", rename_all = "camelCase")]
    LobbyDirectChallenge { challenge: ChallengeSummary },
    #[serde(rename = "lobby:challenge_removed", rename_all = "camelCase")]
    LobbyChallengeRemoved { challenge_id: String },
    #[serde(rename = "lobby:challenge_accepted", rename_all = "camelCase")]
    LobbyChallengeAccepted {
        challenge_id: String,
        game_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        creator_id: Option<String>,
    },
    #[serde(rename = "lobby:online_count", rename_all = "camelCase")]
    LobbyOnlineCount { online_count: usize },
    #[serde(rename = "game:state", rename_all = "camelCase")]
    GameState { state: LiveGameState },
    #[serde(rename = "game:move_accepted", rename_all = "camelCase")]
    GameMoveAccepted {
        game_id: String,
        seq: usize,
        #[serde(rename = "move")]
        mv: MoveRecord,
        fen: String,
        white_ms: i64,
        black_ms: i64,
        turn: String,
        in_check: bool,
    },
    #[serde(rename = "game:move_rejected", rename_all = "camelCase")]
    GameMoveRejected {
        game_id: String,
        seq: usize,
        reason: String,
    },
    #[serde(rename = "game:ended", rename_all = "camelCase")]
    GameEnded {
        game_id: String,
        result: String,
        termination: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        white_rating_after: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        black_rating_after: Option<i64>,
    },
    #[serde(rename = "game:draw_offered", rename_all = "camelCase")]
    GameDrawOffered { game_id: String, by: String },
    #[serde(rename = "game:draw_declined", rename_all = "camelCase")]
    GameDrawDeclined { game_id: String },
    #[serde(rename = "game:takeback_offered", rename_all = "camelCase")]
    GameTakebackOffered { game_id: String, by: String },
    #[serde(rename = "game:takeback_declined", rename_all = "camelCase")]
    GameTakebackDeclined { game_id: String },
    #[serde(rename = "game:takeback_accepted", rename_all = "camelCase")]
    GameTakebackAccepted {
        game_id: String,
        seq: usize,
        fen: String,
        turn: String,
        in_check: bool,
        white_ms: i64,
        black_ms: i64,
        moves: Vec<MoveRecord>,
    },
    #[serde(rename = "game:rematch_offered", rename_all = "camelCase")]
    GameRematchOffered { game_id: String, by: String },
    #[serde(rename = "game:rematch_created", rename_all = "camelCase")]
    GameRematchCreated { game_id: String, new_game_id: String },
    #[serde(rename = "game:opponent_status", rename_all = "camelCase")]
    GameOpponentStatus {
        game_id: String,
        connected: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        grace_seconds_remaining: Option<u64>,
    },
    #[serde(rename = "game:chat_message", rename_all = "camelCase")]
    GameChatMessage {
        game_id: String,
        message: ChatMessage,
    },
    #[serde(rename = "tournament:match_ready", rename_all = "camelCase")]
    TournamentMatchReady {
        tournament_id: String,
        tournament_name: String,
        round_number: i64,
        match_id: String,
        is_bot_match: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        game_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        bot_level: Option<i64>,
        time_control: String,
        player_color: String,
        opponent_name: String,
    },
    #[serde(rename = "tournament:bot_state", rename_all = "camelCase")]
    TournamentBotState {
        state: BotMatchLiveState,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotMatchLiveState {
    pub tournament_id: String,
    pub match_id: String,
    pub white_name: String,
    pub black_name: String,
    pub time_control: String,
    pub bot_level: i64,
    pub fen: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_move: Option<String>,
    pub san_moves: Vec<String>,
    pub white_ms: i64,
    pub black_ms: i64,
    pub turn: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    pub updated_at_ms: i64,
}
