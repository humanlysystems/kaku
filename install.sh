#!/usr/bin/env sh
# Installs Kaku into your Cloudflare account. Run it from the Kaku folder: ./install.sh
# Pass --dry-run to see each step without changing anything. The steps live in bin/install.mjs,
# shared with install.ps1 on Windows.
set -eu

if ! command -v node >/dev/null 2>&1; then
  echo "Kaku needs Node.js 20 or newer: https://nodejs.org" >&2
  exit 1
fi
major=$(node -p 'process.versions.node.split(".")[0]')
if [ "$major" -lt 20 ]; then
  echo "Kaku needs Node.js 20 or newer; this is $(node -v)." >&2
  exit 1
fi

cd "$(dirname "$0")"
[ -d node_modules ] || npm ci
exec node bin/install.mjs "$@"
