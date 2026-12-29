use crate::models::AppError;
use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Algorithm, Argon2, Params, Version,
};
use std::sync::Arc;
use tokio::sync::Semaphore;

const M_COST_KIB: u32 = 19_456;
const T_COST: u32 = 2;
const P_COST: u32 = 1;

fn build_argon2() -> Result<Argon2<'static>, AppError> {
    let params = Params::new(M_COST_KIB, T_COST, P_COST, None)
        .map_err(|e| AppError::Internal(format!("invalid argon2 params: {e}")))?;
    Ok(Argon2::new(Algorithm::Argon2id, Version::V0x13, params))
}

pub async fn hash_password(
    semaphore: &Arc<Semaphore>,
    password: String,
) -> Result<String, AppError> {
    let permit = semaphore
        .clone()
        .acquire_owned()
        .await
        .map_err(|e| AppError::Internal(format!("hash semaphore closed: {e}")))?;

    tokio::task::spawn_blocking(move || {
        // Hold permit until blocking Argon2 work finishes even if caller cancels the HTTP request
        let _permit = permit;
        let argon2 = build_argon2()?;
        let salt = SaltString::generate(&mut OsRng);
        argon2
            .hash_password(password.as_bytes(), &salt)
            .map(|h| h.to_string())
            .map_err(|e| AppError::Internal(format!("argon2 hash failed: {e}")))
    })
    .await
    .map_err(|e| AppError::Internal(format!("hash task panicked: {e}")))?
}

pub async fn verify_password(
    semaphore: &Arc<Semaphore>,
    password: String,
    password_hash: String,
) -> Result<bool, AppError> {
    let permit = semaphore
        .clone()
        .acquire_owned()
        .await
        .map_err(|e| AppError::Internal(format!("hash semaphore closed: {e}")))?;

    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let parsed = PasswordHash::new(&password_hash)
            .map_err(|e| AppError::Internal(format!("invalid stored password hash: {e}")))?;
        let argon2 = build_argon2()?;
        Ok(argon2.verify_password(password.as_bytes(), &parsed).is_ok())
    })
    .await
    .map_err(|e| AppError::Internal(format!("verify task panicked: {e}")))?
}
