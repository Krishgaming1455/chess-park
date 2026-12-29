use crate::{middleware::client_ip::ClientIp, models::AppError, AppState};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use shakmaty::{fen::Fen, uci::UciMove, CastlingMode, Chess, EnPassantMode, Position};
use std::{
    net::IpAddr,
    path::Path,
    process::Stdio,
    sync::OnceLock,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::Semaphore,
};

const PATRICIA_RATE_WINDOW: Duration = Duration::from_secs(10);
const PATRICIA_RATE_MAX_REQS: u32 = 30;
const PATRICIA_QUEUE_TIMEOUT: Duration = Duration::from_millis(1500);

// Cap concurrent native Patricia searches and guard against host CPU overload
static PATRICIA_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();

fn patricia_semaphore() -> &'static Semaphore {
    PATRICIA_SEMAPHORE.get_or_init(|| Semaphore::new(2))
}

/// Returns true when the host's 1-minute Linux load average indicates the CPU cores
/// are already saturated (e.g. host user is playing games / watching video / heavy apps),
/// letting bot requests fail fast to 503 so clients offload to local WASM Stockfish.
fn is_host_cpu_busy() -> bool {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get() as f64)
        .unwrap_or(2.0);
    let Ok(loadavg) = std::fs::read_to_string("/proc/loadavg") else {
        return false;
    };
    let Some(one_min) = loadavg
        .split_whitespace()
        .next()
        .and_then(|s| s.parse::<f64>().ok())
    else {
        return false;
    };
    // Allow normal desktop usage; back off when 1m load approaches or exceeds core count
    let threshold = (cores * 0.85).max(1.5);
    one_min >= threshold
}

async fn check_patricia_rate_limit(state: &AppState, ip: IpAddr) -> Result<(), AppError> {
    let now = Instant::now();
    let mut map = state.patricia_rate_limits.lock().await;
    if map.len() > 1024 {
        map.retain(|_, (started, _)| now.duration_since(*started) < PATRICIA_RATE_WINDOW);
    }
    let entry = map.entry(ip).or_insert((now, 0));
    if now.duration_since(entry.0) >= PATRICIA_RATE_WINDOW {
        *entry = (now, 1);
        return Ok(());
    }
    if entry.1 >= PATRICIA_RATE_MAX_REQS {
        return Err(AppError::too_many_requests(
            "RATE_LIMITED",
            "Too many engine move requests; please wait a moment",
        ));
    }
    entry.1 += 1;
    Ok(())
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
    ClientIp(client_ip): ClientIp,
    Json(req): Json<PatriciaMoveRequest>,
) -> Result<Json<PatriciaMoveResponse>, AppError> {
    check_patricia_rate_limit(&state, client_ip).await?;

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
        if fen_str.len() > 160 {
            return Err(AppError::bad_request("INVALID_FEN", "FEN string too long"));
        }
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
        if uci_str.len() > 8 {
            return Err(AppError::bad_request("INVALID_MOVE", "Invalid UCI move"));
        }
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

    if is_host_cpu_busy() {
        return Err(AppError::service_unavailable(
            "ENGINE_BUSY",
            "Host CPU is busy; falling back to client engine",
        ));
    }

    let _permit = tokio::time::timeout(PATRICIA_QUEUE_TIMEOUT, patricia_semaphore().acquire())
        .await
        .map_err(|_| {
            AppError::service_unavailable(
                "ENGINE_BUSY",
                "Engine is busy; please try again shortly",
            )
        })?
        .map_err(|_| AppError::Internal("Engine semaphore closed".to_string()))?;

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
    if tokio::time::timeout(Duration::from_millis(300), child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }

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
        let path = std::env::var("PATRICIA_BIN").ok().or_else(|| {
            std::env::var("HOME")
                .ok()
                .map(|h| format!("{h}/Patricia/engine/patricia"))
        });
        let Some(ref path) = path else {
            return;
        };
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
