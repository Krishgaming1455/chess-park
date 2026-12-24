use crate::game::types::MoveRecord;
use shakmaty::{
    fen::Fen, san::SanPlus, uci::UciMove, Chess, Color, EnPassantMode, Position,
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
    date_utc: &str,
    time_control: &str,
    result: &str,
    moves: &[MoveRecord],
) -> String {
    let date_tag = date_utc.get(0..10).unwrap_or("????.??.??").replace('-', ".");
    let mut out = format!(
        "[Event \"Chess Park Game\"]\n\
         [Site \"Chess Park\"]\n\
         [Date \"{date_tag}\"]\n\
         [White \"{white_name}\"]\n\
         [Black \"{black_name}\"]\n\
         [Result \"{result}\"]\n\
         [TimeControl \"{time_control}\"]\n\n"
    );

    let mut movetext = String::new();
    for (idx, mv) in moves.iter().enumerate() {
        if idx % 2 == 0 {
            if !movetext.is_empty() {
                movetext.push(' ');
            }
            movetext.push_str(&format!("{}. {}", idx / 2 + 1, mv.san));
        } else {
            movetext.push(' ');
            movetext.push_str(&mv.san);
        }
    }
    if !movetext.is_empty() {
        movetext.push(' ');
    }
    movetext.push_str(result);
    out.push_str(&movetext);
    out
}

pub fn validate_bot_moves(
    uci_moves: &[String],
    base_ms: i64,
) -> Result<(Vec<MoveRecord>, String), String> {
    let mut gp = GamePosition::new();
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
    Ok((records, gp.fen()))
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
}
