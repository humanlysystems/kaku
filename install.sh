#!/usr/bin/env sh
# Installs Kaku into your Cloudflare account. Run it from the Kaku folder: ./install.sh
# Pass --dry-run to see each step without changing anything. The steps live in bin/install.mjs,
# shared with install.ps1 on Windows.
set -eu

if ! command -v node >/dev/null 2>&1; then
  echo "Kaku needs Node.js 22.19 or newer: https://nodejs.org" >&2
  exit 1
fi
# The version Wrangler itself needs, as in package.json "engines".
if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)'; then
  echo "Kaku needs Node.js 22.19 or newer; this is $(node -v)." >&2
  exit 1
fi

cd "$(dirname "$0")"
[ -d node_modules ] || npm ci
exec node bin/install.mjs "$@"
