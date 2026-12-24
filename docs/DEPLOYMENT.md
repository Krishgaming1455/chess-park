# Chess Park — Production Deployment Guide

This guide covers deploying **Chess Park** on an always-on Ubuntu machine behind a permanent HTTPS URL, with systemd supervision, daily SQLite backups, and power-management guidance.

> [!IMPORTANT]
> Do not modify `/etc/`, `/var/lib/`, or system power settings blindly. Review every command below and run `deploy/install.sh` only when you are ready to deploy on your Ubuntu host.

---

## 1. Prerequisites

- Ubuntu 22.04+ / 24.04+
- Rust toolchain (`cargo`, `rustc`)
- Node.js 22+ and `npm`
- `sqlite3`, `curl`, `systemd`

---

## 2. Automated Installation (`deploy/install.sh`)

Run the idempotent install script from the repository root:

```bash
sudo ./deploy/install.sh
```

What `deploy/install.sh` does (11 steps):
1. Checks required dependencies (`cargo`, `rustc`, `node`, `npm`, `sqlite3`, `systemctl`, `curl`).
2. Builds the frontend (`web/dist`) via `npm ci && npm run build`.
3. Builds the Rust release binary (`server/target/release/chess-park-server`).
4. Creates a dedicated non-root system user/group `chess-park`.
5. Creates `/opt/chess-park`, `/var/lib/chess-park`, `/var/lib/chess-park/backups`, and `/etc/chess-park`.
6. Installs the binary, `web/dist`, and `backup.sh` to `/opt/chess-park` with least-privilege permissions.
7. Installs `chess-park.service`, `chess-park-backup.service`, and `chess-park-backup.timer` into `/etc/systemd/system/`.
8. Creates `/etc/chess-park/.env` from `.env.example` **only if it does not already exist** (never overwrites an existing `.env`).
9. Preserves any existing SQLite database at `/var/lib/chess-park/chess-park.db` (embedded SQLx migrations run automatically on server boot).
10. Enables and starts `chess-park.service` and `chess-park-backup.timer`.
11. Verifies `http://127.0.0.1:8080/api/v1/health` responds `200 OK`.

After the first install, edit `/etc/chess-park/.env` and set `PUBLIC_HOSTNAME` to your permanent public HTTPS URL (e.g. `https://chess.example.com` or `https://my-host.tail1234.ts.net`), then restart:

```bash
sudo systemctl restart chess-park
```

> [!WARNING]
> `PUBLIC_HOSTNAME` must match the exact `Origin` users visit in their browser. Otherwise state-changing REST requests (`POST`/`PUT`/`PATCH`/`DELETE`) and WebSocket upgrades (`/ws`) will be rejected with `403 ORIGIN_MISMATCH`.

---

## 3. Permanent Public Access Options

Chess Park binds to `127.0.0.1:8080` and expects TLS termination and public routing via a tunnel (no router port forwarding required, works behind CGNAT). Choose **one** of the two options below.

### Option A: Cloudflare Named Tunnel (User-Owned Domain)

1. **Named Tunnel vs. Permanent DNS Hostname vs. Temporary `trycloudflare.com`:**
   - **Temporary Quick Tunnel (`cloudflared tunnel --url http://127.0.0.1:8080`)**: Generates a random `*.trycloudflare.com` URL that changes every time `cloudflared` restarts. **Do not use in production** (breaks bookmarks, cookies, and `PUBLIC_HOSTNAME` Origin checks).
   - **Named Tunnel (`cloudflared tunnel create <name>`)**: Creates a persistent tunnel identity (UUID + credentials JSON) on Cloudflare.
   - **Permanent DNS Hostname (`cloudflared tunnel route dns <name> chess.example.com`)**: Binds a stable subdomain on a domain you own and manage in Cloudflare DNS to your named tunnel.

2. **Setup steps (requires your own domain in Cloudflare):**
   ```bash
   # 1. Install cloudflared (see Cloudflare's official apt repo)
   # 2. Authenticate with your Cloudflare account
   cloudflared tunnel login

   # 3. Create a named tunnel
   cloudflared tunnel create chess-park

   # 4. Route your permanent DNS hostname to the tunnel
   cloudflared tunnel route dns chess-park chess.example.com

   # 5. Copy deploy/cloudflare/config.yml.example to /etc/cloudflared/config.yml
   #    and replace <TUNNEL-UUID> and chess.example.com with your real values.

   # 6. Install and start cloudflared as a systemd service
   sudo cloudflared service install
   sudo systemctl enable --now cloudflared
   ```

3. Update `/etc/chess-park/.env`:
   ```env
   APP_ENV=production
   PUBLIC_HOSTNAME=https://chess.example.com
   TRUST_PROXY_LOOPBACK=true
   COOKIE_SECURE=true
   ```

### Option B: Tailscale Funnel (Free, No Custom Domain Required)

If you do not own a custom domain, **Tailscale Funnel** provides a free, permanent `https://<machine>.<tailnet>.ts.net` URL with automatic TLS:

```bash
# 1. Install Tailscale and sign in
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up

# 2. Enable Funnel for port 8080 in the background
sudo tailscale funnel --bg 8080

# 3. Check your permanent public URL
tailscale funnel status
```

Update `/etc/chess-park/.env` with your `*.ts.net` URL:
```env
APP_ENV=production
PUBLIC_HOSTNAME=https://your-machine.your-tailnet.ts.net
TRUST_PROXY_LOOPBACK=true
TRUSTED_PROXY_HEADER=x-forwarded-for
COOKIE_SECURE=true
MAX_WS_CONNECTIONS_PER_IP=10
MAX_RATED_GAMES_SAME_IP_PER_DAY=20
```

#### Visitor IP & Rate Limiting Behind Tailscale Funnel
- `tailscaled` terminates TLS and proxies HTTP/WebSocket traffic to `http://127.0.0.1:8080` over loopback TCP, injecting `X-Forwarded-For` with the visitor's real IP.
- With `TRUST_PROXY_LOOPBACK=true` and `TRUSTED_PROXY_HEADER=x-forwarded-for`, `ClientIp` honors `X-Forwarded-For` **only** when the TCP peer is loopback (`127.0.0.1` / `::1`) and reads the **rightmost** valid IP appended by `tailscaled` (preventing client header spoofing).
- If `TRUSTED_PROXY_HEADER=none` (or `TRUST_PROXY_LOOPBACK=false`), `ClientIp` falls back to `127.0.0.1` and rate limiting relies on per-connection WebSocket limits (`RATE_LIMIT_RPS=20`), per-user limits (`MAX_ACTIVE_GAMES_PER_USER=2`, `MAX_OPEN_CHALLENGES_PER_USER=3`, `MAX_RATED_GAMES_SAME_PAIR_PER_DAY=5`), and global caps (`MAX_WS_CONNECTIONS_TOTAL=200`, `MAX_ACTIVE_GAMES_TOTAL=100`, `MAX_SPECTATORS_PER_GAME=50`, `MAX_CONCURRENT_HASHES=2`).

---

## 4. Backups (`deploy/backups/`)

- **Schedule:** `chess-park-backup.timer` runs daily at `03:30` (with up to 15m randomized delay and `Persistent=true`).
- **Mechanism:** `deploy/backups/backup.sh` uses `sqlite3 ... ".backup ..."` for a consistent online snapshot without stopping `chess-park.service`, runs `PRAGMA integrity_check;`, and prunes snapshots older than `BACKUP_RETENTION_DAYS` (default `14`).
- **Location:** `/var/lib/chess-park/backups/chess-park-YYYYMMDD-HHMMSS.db`.

Manual backup & verification:
```bash
sudo systemctl start chess-park-backup.service
sudo journalctl -u chess-park-backup -n 30
```

---

## 5. Ubuntu PC Uptime & Power Management

Availability depends on your Ubuntu computer, home router, ISP connection, and Cloudflare/Tailscale staying online.

To prevent Ubuntu from suspending on idle or lid close, you may apply the following commands manually (they are **not** run by `install.sh`):

```bash
# Disable sleep, suspend, hibernate, and hybrid-sleep targets
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

If running on a laptop and you want to close the lid without suspending, edit `/etc/systemd/logind.conf`:
```ini
HandleLidSwitch=ignore
HandleLidSwitchExternalPower=ignore
```
Then apply:
```bash
sudo systemctl restart systemd-logind
```

**Consequences:**
- The machine will stay powered on continuously (higher electricity usage and fan/thermal wear if ventilation is blocked on a laptop with the lid closed).
- To reverse sleep masking later: `sudo systemctl unmask sleep.target suspend.target hibernate.target hybrid-sleep.target`.

---

## 6. Expected Resource Usage (i5-7200U, 2C/4T)

| Resource | Typical Usage | Configured Cap |
|---|---|---|
| Server RAM (RSS) | ~20–60 MB | `MemoryMax=1500M` (systemd) |
| Server CPU | < 2% idle; brief spikes on Argon2id | `MAX_CONCURRENT_HASHES=2` |
| Stockfish WASM | **0% server CPU** (runs in browser Web Workers) | Client-side only |
| WebSockets | ~1–2 KB/conn | `MAX_WS_CONNECTIONS_TOTAL=200`, `MAX_WS_CONNECTIONS_PER_IP=10` |
| Active Games | Minimal (in-memory + SQLite WAL) | `MAX_ACTIVE_GAMES_TOTAL=100`, `MAX_ACTIVE_GAMES_PER_USER=2` |

---

## 7. Troubleshooting Guide

### Service fails to start
```bash
sudo systemctl status chess-park
sudo journalctl -u chess-park -n 100 --no-pager
```
- **Missing or invalid `.env`:** Ensure `/etc/chess-park/.env` exists, is readable by group `chess-park` (`chmod 640`, `chown root:chess-park`), and has valid `PUBLIC_HOSTNAME` (`http://...` or `https://...`).
- **Missing `web/dist`:** Ensure `STATIC_DIR=/opt/chess-park/web/dist` is set and `/opt/chess-park/web/dist/index.html` exists.

### `403 ORIGIN_MISMATCH` on login, claim, or WebSocket `/ws`
- Verify `PUBLIC_HOSTNAME` in `/etc/chess-park/.env` matches the exact scheme + host + port in the browser's address bar (no trailing slash).
- Restart `chess-park` after editing `.env`.

### All users share the same rate limit
- Ensure `TRUST_PROXY_LOOPBACK=true` in `/etc/chess-park/.env` when running behind `cloudflared` on `127.0.0.1` so `ClientIp` reads `CF-Connecting-IP` from loopback peers.

### WebSocket rejected with `401` or `503`
- `401`: Visitor has no `cp_session` cookie yet (frontend should call `GET /api/v1/me` on boot first) or cookies are blocked.
- `503`: `MAX_WS_CONNECTIONS_TOTAL` or `MAX_WS_CONNECTIONS_PER_IP` reached.

### Discord mobile in-app browser
- Discord's in-app browser isolates cookies from Safari/Chrome. Guest identity works inside the in-app browser, and the UI displays a notice encouraging users to claim a username + password so they can log in from their main browser.

### Backup job fails
```bash
sudo journalctl -u chess-park-backup -n 50 --no-pager
```
- Verify `sqlite3` is installed and `/var/lib/chess-park` is owned by `chess-park:chess-park`.
