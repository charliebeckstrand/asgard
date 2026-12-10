#!/bin/bash
# SessionStart hook for Claude Code on the web. The cloud container ships an
# older Node, so this installs the exact one in .nvmrc and the pnpm in package.json,
# puts them on the session's PATH, and installs dependencies.

set -euo pipefail

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
	exit 0
fi

cd "$CLAUDE_PROJECT_DIR"

# .nvmrc names an exact version, which Renovate keeps in step with the Dockerfile.
node_version=$(tr -d 'v[:space:]' < .nvmrc)

pnpm_version=$(sed -n 's/.*"packageManager": "pnpm@\([^"]*\)".*/\1/p' package.json)

node_dir="$HOME/.cache/node-v$node_version"

if [ ! -x "$node_dir/bin/node" ]; then
	mkdir -p "$node_dir"

	curl -fsSL "https://nodejs.org/dist/v$node_version/node-v$node_version-linux-x64.tar.xz" |
		tar -xJ -C "$node_dir" --strip-components=1
fi

export PATH="$node_dir/bin:$PATH"

echo "export PATH=\"$node_dir/bin:\$PATH\"" >> "$CLAUDE_ENV_FILE"

if [ "$("$node_dir/bin/pnpm" --version 2>/dev/null || true)" != "$pnpm_version" ]; then
	npm install --global --silent "pnpm@$pnpm_version"
fi

pnpm install --frozen-lockfile
