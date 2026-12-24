use crate::{models::AppError, AppState};
use axum::{
    extract::{Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, process::Stdio, sync::OnceLock, time::Duration};
use tokio::{fs, process::Command, sync::Semaphore};
use uuid::Uuid;

static TTS_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();

fn tts_semaphore() -> &'static Semaphore {
    TTS_SEMAPHORE.get_or_init(|| Semaphore::new(2))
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
    Query(q): Query<TtsQuery>,
) -> Result<Response, AppError> {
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
