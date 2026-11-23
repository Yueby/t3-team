#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_ROOT="$HOME/.agents/t3-team"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"

if [ "$SCRIPT_DIR" != "$TARGET_ROOT" ]; then
  echo "Installing package into $TARGET_ROOT ..."
  mkdir -p "$TARGET_ROOT"
  for item in GLOBAL_RULES.md SKILL.md README.md deepseek-acp-mcp-proxy.mjs deepseek-mcp-servers.json install.ps1 install.sh roles; do
    if [ -e "$SCRIPT_DIR/$item" ]; then
      rm -rf "$TARGET_ROOT/$item"
      cp -R "$SCRIPT_DIR/$item" "$TARGET_ROOT/$item"
    fi
  done
fi

safe_hardlink() {
  local link_path="$1"
  local target_path="$2"
  mkdir -p "$(dirname "$link_path")"
  if [ -e "$link_path" ]; then
    if [ "$link_path" -ef "$target_path" ]; then
      echo "OK   (already linked) $link_path"
      return
    fi
    if ! cmp -s "$link_path" "$target_path"; then
      local backup="${link_path}.bak.${TIMESTAMP}"
      cp "$link_path" "$backup"
      echo "BACKED UP existing file -> $backup"
    fi
    rm -f "$link_path"
  fi
  ln "$target_path" "$link_path"
  echo "LINK $link_path -> $target_path"
}

for p in \
  "$HOME/.claude/CLAUDE.md" \
  "$HOME/.codex/AGENTS.md" \
  "$HOME/.agents/AGENTS.md" \
  "$HOME/.gemini/GEMINI.md"; do
  safe_hardlink "$p" "$TARGET_ROOT/GLOBAL_RULES.md"
done

for p in \
  "$HOME/.claude/skills/t3-team/SKILL.md" \
  "$HOME/.codex/skills/t3-team/SKILL.md" \
  "$HOME/.agents/skills/t3-team/SKILL.md" \
  "$HOME/.gemini/config/skills/t3-team/SKILL.md"; do
  safe_hardlink "$p" "$TARGET_ROOT/SKILL.md"
done

NODE_PATH="$(command -v node || echo node)"
echo ""
echo "=== Done! Next steps in T3 Code ==="
echo "1. Sign in / enable providers: Claude, Codex, Antigravity, DeepSeek Harness."
echo "2. Ensure deepseek-acp is installed globally: npm i -g deepseek-acp"
echo "3. In T3 Code -> DeepSeek Harness provider settings:"
echo "   commandPath : $NODE_PATH"
echo "   commandArgs : [$TARGET_ROOT/deepseek-acp-mcp-proxy.mjs]"
