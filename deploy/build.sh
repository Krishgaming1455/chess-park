#!/usr/bin/env bash
set -euo pipefail

# Chess Park build script — run WITHOUT sudo as your normal user:
#   ./deploy/build.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

# Load nvm if present
if [[ -s "${HOME}/.nvm/nvm.sh" ]]; then
  export NVM_DIR="${HOME}/.nvm"
  # shellcheck disable=SC1090
  . "${NVM_DIR}/nvm.sh"
fi

for cmd in cargo rustc node npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: Required build tool '$cmd' not found in PATH." >&2
    exit 1
  fi
done

echo "==> 1/2 Building frontend (web/dist)..."
pushd "${REPO_ROOT}/web" >/dev/null
if [[ -f package-lock.json ]]; then
  npm ci
else
  npm install
fi
npm run build
popd >/dev/null

echo "==> 2/2 Building Rust release binary..."
cargo build --release --manifest-path "${REPO_ROOT}/server/Cargo.toml"

echo ""
echo "Build complete:"
echo "  Frontend: ${REPO_ROOT}/web/dist"
echo "  Binary:   ${REPO_ROOT}/server/target/release/chess-park-server"
echo "Next, run: sudo ./deploy/install.sh"
