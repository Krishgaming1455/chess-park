use crate::{models::AppError, AppState};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use shakmaty::{fen::Fen, uci::UciMove, CastlingMode, Chess, EnPassantMode, Position};
use std::{path::Path, process::Stdio, sync::OnceLock, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::Semaphore,
};

// Cap concurrent native Patricia searches to protect 2-core / 1.5 GB budget
static PATRICIA_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();

fn patricia_semaphore() -> &'static Semaphore {
    PATRICIA_SEMAPHORE.get_or_init(|| Semaphore::new(2))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotEnginesResponse {
    pub patricia_available: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatriciaMoveRequest {
    pub fen: Option<String>,
    #[serde(default)]
    pub moves: Vec<String>,
    pub level: u8,
    pub movetime_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatriciaMoveResponse {
    pub uci: String,
    pub eval_cp: Option<i64>,
    pub eval_mate: Option<i64>,
    pub engine: &'static str,
}

fn level_to_skill_and_ms(level: u8) -> (u8, u64) {
    match level.clamp(1, 10) {
        1 => (1, 80),
        2 => (3, 110),
        3 => (6, 150),
        4 => (9, 220),
        5 => (13, 320),
        6 => (16, 450),
        7 => (19, 550),
        8 => (21, 850),
        9 => (21, 1400),
        _ => (21, 2400),
    }
}

pub async fn get_bot_engines(State(state): State<AppState>) -> Json<BotEnginesResponse> {
    let available = state
        .config
        .patricia_bin
        .as_deref()
        .map(|p| Path::new(p).is_file())
        .unwrap_or(false);
    Json(BotEnginesResponse {
        patricia_available: available,
    })
}

pub async fn patricia_move(
    State(state): State<AppState>,
    Json(req): Json<PatriciaMoveRequest>,
) -> Result<Json<PatriciaMoveResponse>, AppError> {
    let bin_path = state
        .config
        .patricia_bin
        .as_deref()
        .filter(|p| Path::new(p).is_file())
        .ok_or_else(|| {
            AppError::not_found(
                "ENGINE_UNAVAILABLE",
                "Patricia engine binary is not installed on this server",
            )
        })?
        .to_string();

    if req.moves.len() > 500 {
        return Err(AppError::bad_request("TOO_MANY_MOVES", "Too many moves"));
    }

    // Validate FEN and move list via Shakmaty before passing anything to UCI
    let mut pos: Chess = if let Some(ref fen_str) = req.fen {
        let parsed: Fen = fen_str
            .parse()
            .map_err(|_| AppError::bad_request("INVALID_FEN", "Invalid FEN string"))?;
        parsed
            .into_position(CastlingMode::Standard)
            .map_err(|_| AppError::bad_request("INVALID_FEN", "Illegal chess position"))?
    } else {
        Chess::default()
    };

    for uci_str in &req.moves {
        let parsed_uci: UciMove = uci_str
            .parse()
            .map_err(|_| AppError::bad_request("INVALID_MOVE", "Invalid UCI move"))?;
        let mv = parsed_uci
            .to_move(&pos)
            .map_err(|_| AppError::bad_request("ILLEGAL_MOVE", "Illegal move in history"))?;
        pos.play_unchecked(mv);
    }

    if pos.is_game_over() {
        return Err(AppError::bad_request(
            "GAME_OVER",
            "Position has no legal moves",
        ));
    }

    let validated_fen = Fen::from_position(&pos, EnPassantMode::Legal).to_string();
    let (skill_level, default_ms) = level_to_skill_and_ms(req.level);
    let movetime_ms = req.movetime_ms.unwrap_or(default_ms).clamp(60, 700);

    let _permit = patricia_semaphore().acquire().await.map_err(|_| {
        AppError::Internal("Engine semaphore closed".to_string())
    })?;

    let (bestmove, eval_cp, eval_mate) =
        run_patricia_uci(&bin_path, &validated_fen, skill_level, movetime_ms).await?;

    Ok(Json(PatriciaMoveResponse {
        uci: bestmove,
        eval_cp,
        eval_mate,
        engine: "patricia",
    }))
}

async fn run_patricia_uci(
    bin_path: &str,
    fen: &str,
    skill_level: u8,
    movetime_ms: u64,
) -> Result<(String, Option<i64>, Option<i64>), AppError> {
    let mut child = Command::new(bin_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| AppError::Internal(format!("Failed to launch Patricia: {e}")))?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| AppError::Internal("Failed to open Patricia stdin".to_string()))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::Internal("Failed to open Patricia stdout".to_string()))?;

    let cmds = format!(
        "uci\nsetoption name Hash value 16\nsetoption name Threads value 1\nsetoption name Skill_Level value {skill_level}\nisready\nposition fen {fen}\ngo movetime {movetime_ms}\n"
    );
    stdin
        .write_all(cmds.as_bytes())
        .await
        .map_err(|e| AppError::Internal(format!("Failed to write to Patricia: {e}")))?;
    stdin
        .flush()
        .await
        .map_err(|e| AppError::Internal(format!("Failed to flush Patricia stdin: {e}")))?;

    let timeout = Duration::from_millis(movetime_ms + 2500);
    let read_fut = async {
        let mut lines = BufReader::new(stdout).lines();
        let mut last_cp: Option<i64> = None;
        let mut last_mate: Option<i64> = None;
        let mut best: Option<String> = None;

        while let Ok(Some(line)) = lines.next_line().await {
            if line.starts_with("info ") {
                if let Some((cp, mate)) = parse_uci_score(&line) {
                    last_cp = cp;
                    last_mate = mate;
                }
            } else if let Some(rest) = line.strip_prefix("bestmove ") {
                let mv = rest.split_whitespace().next().unwrap_or("").trim();
                if !mv.is_empty() && mv != "(none)" && mv != "0000" {
                    best = Some(mv.to_string());
                }
                break;
            }
        }
        (best, last_cp, last_mate)
    };

    let (best, last_cp, last_mate) = tokio::time::timeout(timeout, read_fut)
        .await
        .map_err(|_| AppError::Internal("Patricia engine timed out".to_string()))?;

    let _ = stdin.write_all(b"quit\n").await;
    drop(stdin);
    let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;

    let bestmove = best.ok_or_else(|| {
        AppError::Internal("Patricia did not return a bestmove".to_string())
    })?;
    Ok((bestmove, last_cp, last_mate))
}

fn parse_uci_score(line: &str) -> Option<(Option<i64>, Option<i64>)> {
    let mut parts = line.split_whitespace();
    while let Some(tok) = parts.next() {
        if tok == "score" {
            let kind = parts.next()?;
            let val: i64 = parts.next()?.parse().ok()?;
            return match kind {
                "cp" => Some((Some(val), None)),
                "mate" => Some((Some(if val > 0 { 10_000 } else { -10_000 }), Some(val))),
                _ => None,
            };
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_score_handles_cp_and_mate() {
        assert_eq!(parse_uci_score("info depth 10 score cp 42 pv e2e4"), Some((Some(42), None)));
        assert_eq!(parse_uci_score("info depth 12 score mate -3 pv e7e5"), Some((Some(-10_000), Some(-3))));
    }

    #[tokio::test]
    async fn patricia_binary_returns_legal_move_when_present() {
        let path = "/home/dr_abhishek/Patricia/engine/patricia";
        if !Path::new(path).is_file() {
            return;
        }
        let (mv, _, _) = run_patricia_uci(
            path,
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
            6,
            100,
        )
        .await
        .expect("patricia should return a move");
        assert!(mv.len() >= 4);
    }
}
