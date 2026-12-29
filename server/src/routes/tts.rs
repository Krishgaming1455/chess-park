use crate::{
    auth::session::require_session_user, middleware::client_ip::ClientIp, models::AppError,
    AppState,
};
use axum::{
    extract::{Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use axum_extra::extract::cookie::CookieJar;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    net::IpAddr,
    path::Path,
    process::Stdio,
    sync::OnceLock,
    time::{Duration, Instant, SystemTime},
};
use tokio::{
    fs,
    process::Command,
    sync::{Mutex, Semaphore},
};
use uuid::Uuid;

const TTS_RATE_WINDOW: Duration = Duration::from_secs(60);
const TTS_RATE_MAX: u32 = 25;
const TTS_MAX_CACHE_FILES: usize = 200;
const TTS_MAX_CACHE_BYTES: u64 = 30 * 1024 * 1024;

static TTS_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();
static TTS_RATE_LIMITS: OnceLock<Mutex<HashMap<IpAddr, (Instant, u32)>>> = OnceLock::new();

fn tts_semaphore() -> &'static Semaphore {
    TTS_SEMAPHORE.get_or_init(|| Semaphore::new(2))
}

async fn check_tts_rate_limit(ip: IpAddr) -> Result<(), AppError> {
    let lock = TTS_RATE_LIMITS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = lock.lock().await;
    let now = Instant::now();
    if map.len() > 1024 {
        map.retain(|_, (started, _)| now.duration_since(*started) < TTS_RATE_WINDOW);
    }
    let entry = map.entry(ip).or_insert((now, 0));
    if now.duration_since(entry.0) >= TTS_RATE_WINDOW {
        *entry = (now, 1);
        return Ok(());
    }
    if entry.1 >= TTS_RATE_MAX {
        return Err(AppError::too_many_requests(
            "RATE_LIMITED",
            "Too many voice requests; please wait a minute",
        ));
    }
    entry.1 += 1;
    Ok(())
}

async fn prune_tts_cache(cache_dir: &Path) {
    let Ok(mut rd) = fs::read_dir(cache_dir).await else {
        return;
    };
    let mut entries: Vec<(std::path::PathBuf, u64, SystemTime)> = Vec::new();
    let mut total_bytes = 0u64;
    while let Ok(Some(entry)) = rd.next_entry().await {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("mp3") {
            continue;
        }
        if let Ok(meta) = entry.metadata().await {
            if meta.is_file() {
                let len = meta.len();
                let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                total_bytes = total_bytes.saturating_add(len);
                entries.push((path, len, modified));
            }
        }
    }
    if entries.len() <= TTS_MAX_CACHE_FILES && total_bytes <= TTS_MAX_CACHE_BYTES {
        return;
    }
    entries.sort_by_key(|(_, _, m)| *m);
    let mut count = entries.len();
    for (path, len, _) in entries {
        if count <= TTS_MAX_CACHE_FILES && total_bytes <= TTS_MAX_CACHE_BYTES {
            break;
        }
        if fs::remove_file(&path).await.is_ok() {
            count = count.saturating_sub(1);
            total_bytes = total_bytes.saturating_sub(len);
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NeuralVoiceInfo {
    pub id: &'static str,
    pub label: &'static str,
}

const CURATED_VOICES: &[NeuralVoiceInfo] = &[
    NeuralVoiceInfo {
        id: "en-US-AndrewNeural",
        label: "Andrew — Warm Coach",
    },
    NeuralVoiceInfo {
        id: "en-US-AriaNeural",
        label: "Aria — Clear Tutor",
    },
    NeuralVoiceInfo {
        id: "en-GB-RyanNeural",
        label: "Ryan — British Master",
    },
    NeuralVoiceInfo {
        id: "en-GB-SoniaNeural",
        label: "Sonia — British Coach",
    },
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsVoicesResponse {
    pub neural_available: bool,
    pub voices: &'static [NeuralVoiceInfo],
}

#[derive(Debug, Deserialize)]
pub struct TtsQuery {
    pub text: String,
    pub voice: Option<String>,
    pub rate: Option<f64>,
}

pub async fn get_voices(State(state): State<AppState>) -> Json<TtsVoicesResponse> {
    let available = state
        .config
        .edge_tts_bin
        .as_deref()
        .map(|p| Path::new(p).is_file())
        .unwrap_or(false);
    Json(TtsVoicesResponse {
        neural_available: available,
        voices: CURATED_VOICES,
    })
}

pub async fn synthesize(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    jar: CookieJar,
    Query(q): Query<TtsQuery>,
) -> Result<Response, AppError> {
    let _ = require_session_user(&state, &jar).await?;
    check_tts_rate_limit(ip).await?;

    let bin_path = state
        .config
        .edge_tts_bin
        .as_deref()
        .filter(|p| Path::new(p).is_file())
        .ok_or_else(|| {
            AppError::not_found(
                "TTS_UNAVAILABLE",
                "Neural TTS binary is not installed on this server",
            )
        })?
        .to_string();

    let text = q.text.trim();
    if text.is_empty() || text.len() > 320 {
        return Err(AppError::bad_request(
            "INVALID_TEXT",
            "Text must be 1 to 320 characters",
        ));
    }

    let requested_voice = q.voice.as_deref().unwrap_or("en-US-AndrewNeural").trim();
    let voice_id = CURATED_VOICES
        .iter()
        .find(|v| v.id == requested_voice)
        .map(|v| v.id)
        .unwrap_or("en-US-AndrewNeural");

    let rate = q.rate.unwrap_or(1.0).clamp(0.75, 1.35);
    let pct = ((rate - 1.0) * 100.0).round() as i64;
    let rate_arg = if pct >= 0 {
        format!("+{pct}%")
    } else {
        format!("{pct}%")
    };

    let mut hasher = Sha256::new();
    hasher.update(voice_id.as_bytes());
    hasher.update(b"|");
    hasher.update(rate_arg.as_bytes());
    hasher.update(b"|");
    hasher.update(text.as_bytes());
    let key_hex = hex::encode(hasher.finalize());

    let cache_dir = Path::new(&state.config.tts_cache_dir);
    let _ = fs::create_dir_all(cache_dir).await;
    let cache_path = cache_dir.join(format!("{key_hex}.mp3"));

    if let Ok(bytes) = fs::read(&cache_path).await {
        if !bytes.is_empty() {
            return Ok(mp3_response(bytes));
        }
    }

    let _permit = tts_semaphore().acquire().await.map_err(|_| {
        AppError::Internal("TTS semaphore closed".to_string())
    })?;

    // Double check cache after acquiring permit
    if let Ok(bytes) = fs::read(&cache_path).await {
        if !bytes.is_empty() {
            return Ok(mp3_response(bytes));
        }
    }

    let tmp_path = cache_dir.join(format!("{key_hex}.{}.tmp.mp3", Uuid::new_v4()));
    let mut cmd = Command::new(&bin_path);
    cmd.arg("--voice")
        .arg(voice_id)
        .arg(format!("--rate={rate_arg}"))
        .arg("--text")
        .arg(text)
        .arg("--write-media")
        .arg(&tmp_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let output = tokio::time::timeout(Duration::from_secs(8), cmd.output())
        .await
        .map_err(|_| {
            let tmp_cleanup = tmp_path.clone();
            tokio::spawn(async move {
                let _ = fs::remove_file(tmp_cleanup).await;
            });
            AppError::Internal("Neural TTS timed out".to_string())
        })?
        .map_err(|e| AppError::Internal(format!("Failed to run edge-tts: {e}")))?;

    if !output.status.success() {
        let _ = fs::remove_file(&tmp_path).await;
        let err_msg = String::from_utf8_lossy(&output.stderr);
        return Err(AppError::Internal(format!(
            "edge-tts failed: {}",
            err_msg.trim()
        )));
    }

    let bytes = fs::read(&tmp_path).await.map_err(|e| {
        AppError::Internal(format!("Failed to read synthesized audio: {e}"))
    })?;
    if bytes.is_empty() {
        let _ = fs::remove_file(&tmp_path).await;
        return Err(AppError::Internal(
            "Synthesized audio file was empty".to_string(),
        ));
    }

    let _ = fs::rename(&tmp_path, &cache_path).await;
    prune_tts_cache(cache_dir).await;
    Ok(mp3_response(bytes))
}

fn mp3_response(bytes: Vec<u8>) -> Response {
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "audio/mpeg"),
            (header::CACHE_CONTROL, "public, max-age=86400"),
        ],
        bytes,
    )
        .into_response()
}
