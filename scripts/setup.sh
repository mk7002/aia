#!/usr/bin/env bash
# FRIDAY setup: verifies prerequisites, installs dependencies, and checks the build.
set -euo pipefail
cd "$(dirname "$0")/.."

red() { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }

[[ "$(uname)" == "Darwin" ]] || { red "FRIDAY targets macOS."; exit 1; }
command -v node >/dev/null || { red "Node.js is required (>= 20.19): https://nodejs.org"; exit 1; }
NODE_VERSION=$(node -p 'process.versions.node')
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>20||(a===20&&b>=19)?0:1)' || { red "Node $NODE_VERSION found; FRIDAY needs >= 20.19."; exit 1; }
command -v npm >/dev/null || { red "npm is required."; exit 1; }
xcode-select -p >/dev/null 2>&1 || echo "Note: Xcode Command Line Tools not found (xcode-select --install). Needed only if native modules must compile from source."

green "Node $NODE_VERSION, npm $(npm -v)"
unset ELECTRON_RUN_AS_NODE
npm install
npm run typecheck
green "Setup complete."
echo "Run FRIDAY:        npm run dev"
echo "Run tests:         npm test && npm run test:e2e"
echo "Build app bundle:  npm run dist:mac   (unsigned)"
echo "Then add your Anthropic API key in Settings → AI."
