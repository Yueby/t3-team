#!/usr/bin/env bash
set -euo pipefail

SKIP_INSTALL=0
for arg in "$@"; do
  case "$arg" in
    --skip-install) SKIP_INSTALL=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_ROOT="$HOME/.agents/t3-team"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
export PATH="$HOME/.local/bin:$PATH"
INSTALL_FAILURES=()

find_tool() {
  local cmd="$1"
  shift
  if command -v "$cmd" >/dev/null 2>&1; then
    command -v "$cmd"
    return 0
  fi
  for p in "$@"; do
    if [ -x "$p" ]; then
      echo "$p"
      return 0
    fi
  done
  return 1
}

ensure_tool() {
  local label="$1"
  local cmd="$2"
  local fallback="$3"
  local install_cmd="$4"

  local found=""
  if found="$(find_tool "$cmd" ${fallback:+"$fallback"})"; then
    echo "OK      $label ($found)"
    return 0
  fi

  echo "MISSING $label -> installing..."
  if bash -c "$install_cmd"; then
    if found="$(find_tool "$cmd" ${fallback:+"$fallback"})"; then
      echo "INST    $label ($found)"
    else
      echo "WARN    $label installed, but '$cmd' not yet on PATH (open a new shell to verify)." >&2
    fi
  else
    echo "FAILED  $label" >&2
    INSTALL_FAILURES+=("$label")
  fi
}

if [ "$SKIP_INSTALL" -eq 0 ]; then
  echo "=== Step 1: Checking Node.js & required agents ==="
  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    echo "ERROR: Node.js (>= 22.19.0) and npm are required first." >&2
    exit 1
  fi
  NODE_VER="$(node -v | sed 's/^v//')"
  echo "OK      node v$NODE_VER ($(command -v node))"

  ensure_tool "Claude Code (claude)" "claude" "$HOME/.local/bin/claude" \
    "curl -fsSL https://claude.ai/install.sh | bash"
  ensure_tool "Codex (@openai/codex)" "codex" "" \
    "npm install -g @openai/codex"
  ensure_tool "Antigravity CLI (agy)" "agy" "$HOME/.local/bin/agy" \
    "curl -fsSL https://antigravity.google/cli/install.sh | bash"
  ensure_tool "DeepSeek Harness (@deepseek-ai/dsh)" "dsh" "" \
    "npm install -g @deepseek-ai/dsh"
  ensure_tool "DeepSeek ACP (deepseek-acp)" "deepseek-acp" "" \
    "npm install -g deepseek-acp"
  echo ""
fi

echo "=== Step 2: Syncing t3-team rules & skills ==="
if [ "$SCRIPT_DIR" != "$TARGET_ROOT" ]; then
  echo "Installing package into $TARGET_ROOT ..."
  mkdir -p "$TARGET_ROOT"
  for item in GLOBAL_RULES.md SKILL.md README.md SETUP_WITH_AI.md deepseek-acp-mcp-proxy.mjs deepseek-mcp-servers.json install.ps1 install.sh roles; do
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
      echo "OK      (already linked) $link_path"
      return
    fi
    if ! cmp -s "$link_path" "$target_path"; then
      local backup="${link_path}.bak.${TIMESTAMP}"
      cp "$link_path" "$backup"
      echo "BACKUP  $link_path -> $backup"
    fi
    rm -f "$link_path"
  fi
  ln "$target_path" "$link_path"
  echo "LINK    $link_path -> $target_path"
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
echo "2. In T3 Code -> DeepSeek Harness provider settings:"
echo "   commandPath : $NODE_PATH"
echo "   commandArgs : [$TARGET_ROOT/deepseek-acp-mcp-proxy.mjs]"

if [ "${#INSTALL_FAILURES[@]}" -gt 0 ]; then
  echo "WARN: Some installers failed: ${INSTALL_FAILURES[*]}" >&2
  exit 1
fi
