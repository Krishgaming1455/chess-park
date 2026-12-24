#!/usr/bin/env bash
set -euo pipefail

# Chess Park daily SQLite backup script
# Uses `sqlite3 .backup` for a safe online snapshot, verifies integrity, and prunes old snapshots.

log() {
  printf '[%s] %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"
}

ENV_FILE="/etc/chess-park/.env"
if [[ -r "$ENV_FILE" ]]; then
  # Safely read only BACKUP_RETENTION_DAYS and DATABASE_URL without executing arbitrary code
  while IFS='=' read -r key val; do
    case "$key" in
      BACKUP_RETENTION_DAYS)
        BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-$val}"
        ;;
      DATABASE_URL)
        DATABASE_URL="${DATABASE_URL:-$val}"
        ;;
    esac
  done < <(grep -E '^(BACKUP_RETENTION_DAYS|DATABASE_URL)=' "$ENV_FILE" || true)
fi

RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || [[ "$RETENTION_DAYS" -lt 1 ]]; then
  log "ERROR: Invalid BACKUP_RETENTION_DAYS='$RETENTION_DAYS'; must be a positive integer."
  exit 1
fi

# Resolve DB_PATH from DATABASE_URL (strip sqlite: prefix and ?query params) or use default
DB_PATH="/var/lib/chess-park/chess-park.db"
if [[ -n "${DATABASE_URL:-}" ]]; then
  raw_path="${DATABASE_URL#sqlite:}"
  raw_path="${raw_path%%\?*}"
  if [[ -n "$raw_path" ]]; then
    DB_PATH="$raw_path"
  fi
fi

BACKUP_DIR="${BACKUP_DIR:-/var/lib/chess-park/backups}"
TIMESTAMP="$(date -u +'%Y%m%d-%H%M%S')"
BACKUP_FILE="${BACKUP_DIR}/chess-park-${TIMESTAMP}.db"

if ! command -v sqlite3 >/dev/null 2>&1; then
  log "ERROR: sqlite3 is not installed."
  exit 1
fi

if [[ ! -f "$DB_PATH" ]]; then
  log "ERROR: Database file not found at $DB_PATH"
  exit 1
fi

mkdir -p "$BACKUP_DIR"

log "Starting SQLite online backup from $DB_PATH to $BACKUP_FILE"
sqlite3 "$DB_PATH" ".backup '$BACKUP_FILE'"

log "Verifying backup integrity..."
INTEGRITY_RESULT="$(sqlite3 "$BACKUP_FILE" "PRAGMA integrity_check;" | tr -d '[:space:]')"
if [[ "$INTEGRITY_RESULT" != "ok" ]]; then
  log "ERROR: Backup integrity check failed ('$INTEGRITY_RESULT'). Removing $BACKUP_FILE"
  rm -f "$BACKUP_FILE"
  exit 1
fi

chmod 640 "$BACKUP_FILE"
log "Backup verified successfully: $BACKUP_FILE ($(du -h "$BACKUP_FILE" | cut -f1))"

log "Pruning backups older than $RETENTION_DAYS days in $BACKUP_DIR"
find "$BACKUP_DIR" -maxdepth 1 -name 'chess-park-*.db' -type f -mtime +"$RETENTION_DAYS" -print -delete

log "Backup job completed."
