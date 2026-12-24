#!/usr/bin/env bash
set -euo pipefail

# Chess Park idempotent production install/upgrade script for Ubuntu.
# Build first WITHOUT sudo: ./deploy/build.sh
# Then run this script with sudo: sudo ./deploy/install.sh
# Never overwrites an existing /etc/chess-park/.env or SQLite database.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

APP_USER="chess-park"
APP_GROUP="chess-park"
APP_DIR="/opt/chess-park"
DATA_DIR="/var/lib/chess-park"
BACKUP_DIR="/var/lib/chess-park/backups"
ETC_DIR="/etc/chess-park"
ENV_FILE="${ETC_DIR}/.env"
SYSTEMD_DIR="/etc/systemd/system"

CHANGES=()

log() {
  printf '\n==> %s\n' "$*"
}

if [[ "$EUID" -ne 0 ]]; then
  echo "ERROR: Please run this script with sudo or as root: sudo $0" >&2
  exit 1
fi

# Step 1: Check runtime dependencies (no cargo/npm as root)
log "1/9 Checking runtime dependencies..."
for cmd in sqlite3 systemctl curl ss; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required command '$cmd' not found in PATH." >&2
    if [[ "$cmd" == "sqlite3" ]]; then
      echo "Install it with: sudo apt-get update && sudo apt-get install -y sqlite3" >&2
    fi
    exit 1
  fi
done

# Step 2: Verify pre-built artifacts exist
log "2/9 Checking pre-built artifacts..."
if [[ ! -f "${REPO_ROOT}/web/dist/index.html" ]]; then
  echo "ERROR: ${REPO_ROOT}/web/dist/index.html not found. Run ./deploy/build.sh (without sudo) first." >&2
  exit 1
fi
if [[ ! -x "${REPO_ROOT}/server/target/release/chess-park-server" ]]; then
  echo "ERROR: ${REPO_ROOT}/server/target/release/chess-park-server not found. Run ./deploy/build.sh (without sudo) first." >&2
  exit 1
fi

# Step 3: Refuse to run if target port is already in use by another process
PORT_VAL="8080"
if [[ -r "$ENV_FILE" ]]; then
  PARSED_PORT="$(grep -E '^PORT=' "$ENV_FILE" | head -n1 | cut -d= -f2 || true)"
  if [[ "$PARSED_PORT" =~ ^[0-9]+$ ]]; then
    PORT_VAL="$PARSED_PORT"
  fi
fi

log "3/9 Checking whether port ${PORT_VAL} is in use..."
PORT_LISTENERS="$(ss -tlnp "sport = :${PORT_VAL}" | tail -n +2 || true)"
if [[ -n "$PORT_LISTENERS" ]]; then
  SERVICE_ACTIVE=false
  MAIN_PID="0"
  if systemctl is-active --quiet chess-park.service; then
    SERVICE_ACTIVE=true
    MAIN_PID="$(systemctl show -p MainPID --value chess-park.service 2>/dev/null || echo 0)"
  fi

  if [[ "$SERVICE_ACTIVE" != "true" ]] || [[ "$MAIN_PID" == "0" ]] || ! echo "$PORT_LISTENERS" | grep -q "pid=${MAIN_PID},"; then
    echo "ERROR: Port ${PORT_VAL} is already in use by another process (not systemd chess-park.service):" >&2
    echo "$PORT_LISTENERS" >&2
    echo "Stop that process first, then re-run sudo $0." >&2
    exit 1
  fi
fi

# Step 4: Create dedicated non-root service user
log "4/9 Ensuring service user '${APP_USER}' exists..."
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin --user-group "$APP_USER"
  CHANGES+=("Created system user and group '${APP_USER}'")
fi

# Step 5: Create directories
log "5/9 Creating application, data, backup, and config directories..."
mkdir -p "$APP_DIR/web" "$DATA_DIR" "$BACKUP_DIR" "$ETC_DIR"
CHANGES+=("Ensured directories: $APP_DIR/web, $DATA_DIR, $BACKUP_DIR, $ETC_DIR")

# Step 6: Copy artifacts and set permissions
log "6/9 Installing binary, static assets, backup script, and setting permissions..."
install -m 0750 -o root -g "$APP_GROUP" \
  "${REPO_ROOT}/server/target/release/chess-park-server" \
  "${APP_DIR}/chess-park-server"
CHANGES+=("Installed ${APP_DIR}/chess-park-server")

rm -rf "${APP_DIR}/web/dist"
cp -a "${REPO_ROOT}/web/dist" "${APP_DIR}/web/dist"
chown -R root:"$APP_GROUP" "${APP_DIR}/web"
chmod -R a-w,g+rX,o-rwx "${APP_DIR}/web"
CHANGES+=("Installed ${APP_DIR}/web/dist")

install -m 0750 -o root -g "$APP_GROUP" \
  "${REPO_ROOT}/deploy/backups/backup.sh" \
  "${APP_DIR}/backup.sh"
CHANGES+=("Installed ${APP_DIR}/backup.sh")

PATRICIA_SRC="${HOME}/Patricia/engine/patricia"
if [[ -n "${SUDO_USER:-}" ]]; then
  SUDO_HOME="$(getent passwd "$SUDO_USER" | cut -d: -f6 || true)"
  if [[ -n "$SUDO_HOME" && -f "${SUDO_HOME}/Patricia/engine/patricia" ]]; then
    PATRICIA_SRC="${SUDO_HOME}/Patricia/engine/patricia"
  fi
fi
if [[ -f "$PATRICIA_SRC" ]]; then
  mkdir -p "${APP_DIR}/engines"
  install -m 0750 -o root -g "$APP_GROUP" \
    "$PATRICIA_SRC" \
    "${APP_DIR}/engines/patricia"
  CHANGES+=("Installed Patricia 5.0 engine to ${APP_DIR}/engines/patricia")
fi

mkdir -p "${DATA_DIR}/tts-cache"
chown -R "${APP_USER}:${APP_GROUP}" "${DATA_DIR}/tts-cache"
chmod 0750 "${DATA_DIR}/tts-cache"

if [[ ! -x "${APP_DIR}/tts-venv/bin/edge-tts" ]] && command -v python3 >/dev/null 2>&1; then
  log "Setting up neural TTS (edge-tts) venv in ${APP_DIR}/tts-venv..."
  if python3 -m venv "${APP_DIR}/tts-venv" && "${APP_DIR}/tts-venv/bin/pip" install --quiet edge-tts; then
    chown -R root:"$APP_GROUP" "${APP_DIR}/tts-venv"
    chmod -R g+rX,o-rwx "${APP_DIR}/tts-venv"
    CHANGES+=("Installed edge-tts neural voice environment in ${APP_DIR}/tts-venv")
  else
    rm -rf "${APP_DIR}/tts-venv"
    echo "WARNING: Could not install edge-tts into ${APP_DIR}/tts-venv (browser speech fallback will be used)." >&2
  fi
fi

chown -R "${APP_USER}:${APP_GROUP}" "$DATA_DIR"
chmod 0750 "$DATA_DIR" "$BACKUP_DIR"
chown root:"$APP_GROUP" "$ETC_DIR"
chmod 0750 "$ETC_DIR"

# Step 7: Install systemd units
log "7/9 Installing systemd service and backup timer units..."
install -m 0644 "${REPO_ROOT}/deploy/systemd/chess-park.service" "${SYSTEMD_DIR}/chess-park.service"
install -m 0644 "${REPO_ROOT}/deploy/backups/chess-park-backup.service" "${SYSTEMD_DIR}/chess-park-backup.service"
install -m 0644 "${REPO_ROOT}/deploy/backups/chess-park-backup.timer" "${SYSTEMD_DIR}/chess-park-backup.timer"
systemctl daemon-reload
CHANGES+=("Installed systemd units: chess-park.service, chess-park-backup.service, chess-park-backup.timer")

# Step 8: Configure environment (never overwrite existing .env)
log "8/9 Configuring environment..."
if [[ ! -f "$ENV_FILE" ]]; then
  cp "${REPO_ROOT}/.env.example" "$ENV_FILE"
  sed -i \
    -e 's|^APP_ENV=.*|APP_ENV=production|' \
    -e 's|^HOST=.*|HOST=127.0.0.1|' \
    -e 's|^PORT=.*|PORT=8080|' \
    -e 's|^PUBLIC_HOSTNAME=.*|PUBLIC_HOSTNAME=https://chess.tail320564.ts.net|' \
    -e 's|^DATABASE_URL=.*|DATABASE_URL=sqlite:/var/lib/chess-park/chess-park.db?mode=rwc|' \
    -e 's|^TRUST_PROXY_LOOPBACK=.*|TRUST_PROXY_LOOPBACK=true|' \
    -e 's|^TRUSTED_PROXY_HEADER=.*|TRUSTED_PROXY_HEADER=x-forwarded-for|' \
    -e 's|^MAX_WS_CONNECTIONS_PER_IP=.*|MAX_WS_CONNECTIONS_PER_IP=10|' \
    -e 's|^MAX_RATED_GAMES_SAME_IP_PER_DAY=.*|MAX_RATED_GAMES_SAME_IP_PER_DAY=20|' \
    -e 's|^COOKIE_SECURE=.*|COOKIE_SECURE=true|' \
    -e 's|^STATIC_DIR=.*|STATIC_DIR=/opt/chess-park/web/dist|' \
    -e 's|^RUST_LOG=.*|RUST_LOG=info,chess_park_server=info|' \
    "$ENV_FILE"
  chown root:"$APP_GROUP" "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
  CHANGES+=("Created $ENV_FILE with production Tailscale Funnel settings")
else
  CHANGES+=("Preserved existing $ENV_FILE (not overwritten)")
fi

if [[ -f "${DATA_DIR}/chess-park.db" ]]; then
  CHANGES+=("Preserved existing database ${DATA_DIR}/chess-park.db")
fi

# Step 9: Enable, start, and verify health
log "9/9 Enabling and starting chess-park.service and chess-park-backup.timer..."
systemctl enable chess-park.service chess-park-backup.timer
systemctl restart chess-park.service
systemctl start chess-park-backup.timer
CHANGES+=("Enabled and started chess-park.service and chess-park-backup.timer")

HEALTH_URL="http://127.0.0.1:${PORT_VAL}/api/v1/health"
for attempt in 1 2 3 4 5; do
  if curl -fsS "$HEALTH_URL"; then
    printf '\n\n==> Summary of changes:\n'
    for item in "${CHANGES[@]}"; do
      printf '  - %s\n' "$item"
    done
    printf '\nChess Park is healthy at %s\n' "$HEALTH_URL"
    exit 0
  fi
  sleep 1
done

echo "ERROR: Health check failed at $HEALTH_URL. Check logs with: journalctl -u chess-park -n 50" >&2
exit 1
