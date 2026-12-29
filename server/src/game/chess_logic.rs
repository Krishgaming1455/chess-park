use crate::game::types::MoveRecord;
use shakmaty::{
    fen::Fen, san::SanPlus, uci::UciMove, CastlingMode, Chess, Color, EnPassantMode, Position,
};
use std::collections::HashMap;

pub const INITIAL_FEN: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

#[derive(Debug, Clone)]
pub struct GamePosition {
    pub pos: Chess,
    pub position_counts: HashMap<String, u8>,
}

#[derive(Debug, Clone)]
pub struct AppliedMove {
    pub san: String,
    pub uci: String,
    pub fen: String,
    pub turn_after: String,
    pub in_check_after: bool,
    pub game_end: Option<(&'static str, &'static str)>, // (result, termination)
}

impl Default for GamePosition {
    fn default() -> Self {
        Self::new()
    }
}

impl GamePosition {
    pub fn new() -> Self {
        let pos = Chess::default();
        let mut position_counts = HashMap::new();
        position_counts.insert(repetition_key(&pos), 1);
        Self {
            pos,
            position_counts,
        }
    }

    pub fn from_fen(fen_str: &str) -> Result<Self, String> {
        let parsed: Fen = Fen::from_ascii(fen_str.trim().as_bytes())
            .map_err(|_| "Invalid FEN string".to_string())?;
        let pos: Chess = parsed
            .into_position(CastlingMode::Standard)
            .map_err(|_| "Illegal chess position in FEN".to_string())?;
        if pos.is_game_over() {
            return Err("Starting position is already game over".to_string());
        }
        let mut position_counts = HashMap::new();
        position_counts.insert(repetition_key(&pos), 1);
        Ok(Self {
            pos,
            position_counts,
        })
    }

    pub fn from_fen_and_moves(fen_str: &str, moves: &[MoveRecord]) -> Result<Self, String> {
        let mut gp = if fen_str.trim().is_empty() || fen_str.trim() == INITIAL_FEN {
            Self::new()
        } else {
            Self::from_fen(fen_str)?
        };
        for mv in moves {
            gp.apply_uci(&mv.uci)?;
        }
        Ok(gp)
    }

    pub fn from_moves(moves: &[MoveRecord]) -> Result<Self, String> {
        let mut gp = Self::new();
        for mv in moves {
            gp.apply_uci(&mv.uci)?;
        }
        Ok(gp)
    }

    pub fn turn(&self) -> Color {
        self.pos.turn()
    }

    pub fn turn_str(&self) -> String {
        match self.pos.turn() {
            Color::White => "w".to_string(),
            Color::Black => "b".to_string(),
        }
    }

    pub fn fen(&self) -> String {
        Fen::from_position(&self.pos, EnPassantMode::Legal).to_string()
    }

    pub fn in_check(&self) -> bool {
        self.pos.is_check()
    }

    pub fn is_checkmate(&self) -> bool {
        self.pos.is_checkmate()
    }

    pub fn is_stalemate(&self) -> bool {
        self.pos.is_stalemate()
    }

    /// Returns true if `color` cannot deliver checkmate (lone king, king+knight, or king+bishop).
    pub fn has_insufficient_material_for(&self, color: Color) -> bool {
        let board = self.pos.board();
        let pieces = board.by_color(color);
        if pieces.count() <= 1 {
            return true;
        }
        let pawns_or_majors =
            (board.pawns() | board.rooks() | board.queens()) & pieces;
        if pawns_or_majors.any() {
            return false;
        }
        // Only minor pieces remain; 1 minor piece (B or N) is insufficient to win on timeout
        pieces.count() <= 2
    }

    pub fn apply_uci(&mut self, uci_str: &str) -> Result<AppliedMove, String> {
        let uci = UciMove::from_ascii(uci_str.trim().as_bytes())
            .map_err(|_| format!("Invalid UCI move: {uci_str}"))?;
        let mv = uci
            .to_move(&self.pos)
            .map_err(|_| format!("Illegal move: {uci_str}"))?;

        let canonical_uci = mv.to_uci(shakmaty::CastlingMode::Standard).to_string();
        let san = SanPlus::from_move_and_play_unchecked(&mut self.pos, mv).to_string();
        let fen = Fen::from_position(&self.pos, EnPassantMode::Legal).to_string();
        let turn_after = self.turn_str();
        let in_check_after = self.pos.is_check();

        let key = repetition_key(&self.pos);
        let rep_count = self.position_counts.entry(key).or_insert(0);
        *rep_count += 1;

        let game_end = if self.pos.is_checkmate() {
            let winner = match self.pos.turn() {
                Color::White => "0-1",
                Color::Black => "1-0",
            };
            Some((winner, "checkmate"))
        } else if self.pos.is_stalemate() {
            Some(("1/2-1/2", "stalemate"))
        } else if self.pos.is_insufficient_material() {
            Some(("1/2-1/2", "insufficient_material"))
        } else if *rep_count >= 3 {
            Some(("1/2-1/2", "threefold_repetition"))
        } else if self.pos.halfmoves() >= 100 {
            Some(("1/2-1/2", "fifty_move_rule"))
        } else {
            None
        };

        Ok(AppliedMove {
            san,
            uci: canonical_uci,
            fen,
            turn_after,
            in_check_after,
            game_end,
        })
    }
}

fn repetition_key(pos: &Chess) -> String {
    let fen = Fen::from_position(pos, EnPassantMode::Legal).to_string();
    fen.split(' ').take(4).collect::<Vec<_>>().join(" ")
}

pub fn build_pgn(
    white_name: &str,
    black_name: &str,
    started_at: &str,
    time_control: &str,
    result: &str,
    moves: &[MoveRecord],
) -> String {
    build_pgn_with_fen(
        white_name,
        black_name,
        started_at,
        time_control,
        result,
        INITIAL_FEN,
        moves,
    )
}

fn sanitize_pgn_tag(val: &str) -> String {
    let mut out = String::with_capacity(val.len());
    for ch in val.chars() {
        if ch.is_control() {
            continue;
        }
        if ch == '\\' || ch == '"' {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

pub fn build_pgn_with_fen(
    white_name: &str,
    black_name: &str,
    started_at: &str,
    time_control: &str,
    result: &str,
    initial_fen: &str,
    moves: &[MoveRecord],
) -> String {
    let date_tag = sanitize_pgn_tag(
        &started_at
            .get(0..10)
            .map(|s| s.replace('-', "."))
            .unwrap_or_else(|| "????.??.??".to_string()),
    );
    let white_tag = sanitize_pgn_tag(white_name);
    let black_tag = sanitize_pgn_tag(black_name);
    let result_tag = sanitize_pgn_tag(result);
    let tc_tag = sanitize_pgn_tag(time_control);

    let trimmed_fen = initial_fen.trim();
    let fen_tags = if !trimmed_fen.is_empty() && trimmed_fen != INITIAL_FEN {
        format!("[SetUp \"1\"]\n[FEN \"{}\"]\n", sanitize_pgn_tag(trimmed_fen))
    } else {
        String::new()
    };

    let mut out = format!(
        "[Event \"Chess Park Game\"]\n\
         [Site \"Chess Park\"]\n\
         [Date \"{date_tag}\"]\n\
         [White \"{white_tag}\"]\n\
         [Black \"{black_tag}\"]\n\
         [Result \"{result_tag}\"]\n\
         [TimeControl \"{tc_tag}\"]\n\
         {fen_tags}\n"
    );

    let mut fen_parts = trimmed_fen.split_whitespace();
    let _board = fen_parts.next();
    let starts_black = fen_parts.next() == Some("b");
    let start_move_num: usize = fen_parts
        .nth(3)
        .and_then(|s| s.parse::<usize>().ok())
        .filter(|&n| n >= 1)
        .unwrap_or(1);

    let mut movetext = String::new();
    for (idx, mv) in moves.iter().enumerate() {
        let is_white_ply = if starts_black { idx % 2 == 1 } else { idx % 2 == 0 };
        let move_num = if starts_black {
            start_move_num + (idx + 1) / 2
        } else {
            start_move_num + idx / 2
        };

        if !movetext.is_empty() {
            movetext.push(' ');
        }
        if idx == 0 && starts_black {
            movetext.push_str(&format!("{move_num}... {}", mv.san));
        } else if is_white_ply {
            movetext.push_str(&format!("{move_num}. {}", mv.san));
        } else {
            movetext.push_str(&mv.san);
        }
    }
    if !movetext.is_empty() {
        movetext.push(' ');
    }
    movetext.push_str(&result_tag);
    out.push_str(&movetext);
    out
}

/// Replace White/Black player PGN header tags with `"Anonymous"` (and strip any
/// corresponding Elo tags) when viewing an unshared bot game as a non-participant.
pub fn anonymize_pgn_headers(pgn: &str, anon_white: bool, anon_black: bool) -> String {
    if !anon_white && !anon_black {
        return pgn.to_string();
    }
    let mut lines = Vec::new();
    let mut in_headers = true;
    for line in pgn.lines() {
        if in_headers {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                in_headers = false;
                lines.push(line.to_string());
                continue;
            }
            if anon_white && trimmed.starts_with("[White \"") {
                lines.push("[White \"Anonymous\"]".to_string());
                continue;
            }
            if anon_black && trimmed.starts_with("[Black \"") {
                lines.push("[Black \"Anonymous\"]".to_string());
                continue;
            }
            if (anon_white && (trimmed.starts_with("[WhiteElo \"") || trimmed.starts_with("[WhiteTitle \"")))
                || (anon_black && (trimmed.starts_with("[BlackElo \"") || trimmed.starts_with("[BlackTitle \"")))
            {
                continue;
            }
        }
        lines.push(line.to_string());
    }
    let mut joined = lines.join("\n");
    if pgn.ends_with('\n') && !joined.ends_with('\n') {
        joined.push('\n');
    }
    joined
}

pub fn validate_bot_moves_with_fen(
    initial_fen: Option<&str>,
    uci_moves: &[String],
    base_ms: i64,
) -> Result<(String, Vec<MoveRecord>, String), String> {
    let mut gp = match initial_fen
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != INITIAL_FEN)
    {
        Some(fen) => GamePosition::from_fen(fen)?,
        None => GamePosition::new(),
    };
    let canonical_initial_fen = gp.fen();
    let mut records = Vec::with_capacity(uci_moves.len());
    for (idx, uci) in uci_moves.iter().enumerate() {
        let applied = gp.apply_uci(uci)?;
        records.push(MoveRecord {
            ply: idx + 1,
            uci: applied.uci,
            san: applied.san,
            fen: applied.fen,
            white_ms: base_ms,
            black_ms: base_ms,
        });
    }
    Ok((canonical_initial_fen, records, gp.fen()))
}

pub fn validate_bot_moves(
    uci_moves: &[String],
    base_ms: i64,
) -> Result<(Vec<MoveRecord>, String), String> {
    let (_initial_fen, records, final_fen) =
        validate_bot_moves_with_fen(None, uci_moves, base_ms)?;
    Ok((records, final_fen))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fools_mate_detected_as_checkmate() {
        let mut gp = GamePosition::new();
        assert!(gp.apply_uci("f2f3").unwrap().game_end.is_none());
        assert!(gp.apply_uci("e7e5").unwrap().game_end.is_none());
        assert!(gp.apply_uci("g2g4").unwrap().game_end.is_none());
        let mate = gp.apply_uci("d8h4").unwrap();
        assert_eq!(mate.san, "Qh4#");
        assert_eq!(mate.game_end, Some(("0-1", "checkmate")));
    }

    #[test]
    fn illegal_move_is_rejected() {
        let mut gp = GamePosition::new();
        assert!(gp.apply_uci("e2e5").is_err());
    }

    #[test]
    fn threefold_repetition_detected() {
        let mut gp = GamePosition::new();
        let seq = [
            "g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8",
        ];
        for (i, mv) in seq.iter().enumerate() {
            let res = gp.apply_uci(mv).unwrap();
            if i < seq.len() - 1 {
                assert!(res.game_end.is_none());
            } else {
                assert_eq!(res.game_end, Some(("1/2-1/2", "threefold_repetition")));
            }
        }
    }

    #[test]
    fn validate_bot_moves_with_custom_fen() {
        let custom = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        let (init, recs, final_fen) =
            validate_bot_moves_with_fen(Some(custom), &["e7e5".to_string()], 60_000).unwrap();
        assert_eq!(init, custom);
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].san, "e5");
        assert!(final_fen.starts_with("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w "));
    }

    #[test]
    fn build_pgn_sanitizes_headers_and_formats_black_to_move() {
        let custom = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        let (_, recs, _) = validate_bot_moves_with_fen(
            Some(custom),
            &["e7e5".to_string(), "g1f3".to_string()],
            60_000,
        )
        .unwrap();
        let pgn = build_pgn_with_fen(
            "Alice\"Evil\n[Event \"Hacked\"]",
            "Bob\\Test",
            "2026-12-25T00:00:00Z",
            "5+0",
            "*",
            &format!("{custom}\"\n[Injected \"1\"]"),
            &recs,
        );
        assert!(!pgn.contains("\n[Injected"));
        assert!(!pgn.contains("\n[Event \"Hacked\"]"));
        assert!(pgn.contains("[White \"Alice\\\"Evil[Event \\\"Hacked\\\"]\"]"));
        assert!(pgn.contains("[Black \"Bob\\\\Test\"]"));
        assert!(pgn.ends_with("\n\n1... e5 2. Nf3 *"));
    }

    #[test]
    fn anonymize_pgn_headers_hides_human_player_only() {
        let pgn = "[Event \"Chess Park Game\"]\n[White \"userx\"]\n[WhiteElo \"1500\"]\n[Black \"Stockfish Lv.3\"]\n\n1. e4 e5 1-0";
        let anon = anonymize_pgn_headers(pgn, true, false);
        assert!(anon.contains("[White \"Anonymous\"]"));
        assert!(!anon.contains("userx"));
        assert!(!anon.contains("WhiteElo"));
        assert!(anon.contains("[Black \"Stockfish Lv.3\"]"));
        assert!(anon.ends_with("\n\n1. e4 e5 1-0"));
    }
}
