#!/usr/bin/env bash
set -euo pipefail

SKIP_INSTALL=0
CHECK_ONLY=0
CONFIGURE_T3=0
PI_OPTION=""
for arg in "$@"; do
  case "$arg" in
    --skip-install) SKIP_INSTALL=1 ;;
    --check) CHECK_ONLY=1 ;;
    --configure-t3) CONFIGURE_T3=1 ;;
    --no-pi) PI_OPTION="--no-pi" ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_ROOT="$HOME/.agents/t3-team"
export PATH="$HOME/.local/bin:$PATH"
INSTALL_FAILURES=()

RULE_FILES=(
  "$HOME/.codex/AGENTS.md"
  "$HOME/.agents/AGENTS.md"
  "$HOME/.gemini/GEMINI.md"
)
CLAUDE_RULE_FILE="$HOME/.claude/CLAUDE.md"
PI_AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
PI_RULE_FILE="$PI_AGENT_DIR/AGENTS.md"

SKILL_LINKS=(
  "$HOME/.codex/skills/t3-team/SKILL.md"
  "$HOME/.agents/skills/t3-team/SKILL.md"
  "$HOME/.gemini/config/skills/t3-team/SKILL.md"
)
CLAUDE_SKILL_LINK="$HOME/.claude/skills/t3-team/SKILL.md"

has_claude() {
  find_tool "claude" "$HOME/.local/bin/claude" >/dev/null 2>&1 || [ -d "$HOME/.claude" ]
}

has_pi() {
  [ -z "$PI_OPTION" ] || return 1
  find_tool "pi" >/dev/null 2>&1 || [ -d "$PI_AGENT_DIR" ]
}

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

# --- Managed t3-team block inside each agent's own global rules file ---
# Agent global prompt files (CLAUDE.md / AGENTS.md / GEMINI.md) are the user's own; we only
# own the section between the markers below. Everything else in those files is left untouched.
BLOCK_BEGIN='<!-- t3-team:begin -->'
BLOCK_END='<!-- t3-team:end -->'
LEGACY_HEADING='## Multi-agent orchestration (T3 Code only)'
HOOK_HEADER='#!/usr/bin/env bash
# Auto re-sync t3-team hardlinks after git pull'
HOOK_COMMAND='"$HOME/.agents/t3-team/install.sh" --skip-install'

managed_hook() {
  [ -f "$1" ] && [ ! -L "$1" ] || return 1
  printf '%s\nbash %s\n' "$HOOK_HEADER" "$HOOK_COMMAND" | cmp -s - "$1" ||
    printf '%s\nbash %s --no-pi\n' "$HOOK_HEADER" "$HOOK_COMMAND" | cmp -s - "$1" ||
    printf '%s\n%s\n' "$HOOK_HEADER" "$HOOK_COMMAND" | cmp -s - "$1"
}

# Writes the marker-wrapped block to the given file.
write_block_file() {
  local out="$1"
  {
    printf '%s\n' "$BLOCK_BEGIN"
    awk '{ sub(/\r$/, ""); if ($0 == "") { blanks++; next }
           while (blanks > 0) { print ""; blanks-- } print }' "$TARGET_ROOT/T3_RULES.md"
    printf '%s\n' "$BLOCK_END"
  } > "$out"
}

valid_markers() {
  awk -v begin="$BLOCK_BEGIN" -v end="$BLOCK_END" '
    { sub(/\r$/, "") }
    $0 == begin { if (state != 0) exit 1; state = 1 }
    $0 == end   { if (state != 1) exit 1; state = 2 }
    END { if (state == 1) exit 1 }
  ' "$1"
}

set_managed_rules() {
  local path="$1" block_file="$2" tmp legacy="$LEGACY_HEADING"
  mkdir -p "$(dirname "$path")"
  [ -e "$path" ] || : > "$path"
  if ! valid_markers "$path"; then
    echo "FAIL    invalid t3-team markers, leaving $path unchanged" >&2
    return 1
  fi
  if grep -Fqx -e "$BLOCK_BEGIN" -e "$BLOCK_BEGIN"$'\r' "$path"; then legacy=""; fi
  tmp="$(mktemp "$path.t3tmp.XXXXXX")"
  awk -v begin="$BLOCK_BEGIN" -v end="$BLOCK_END" -v legacy="$legacy" -v blockfile="$block_file" '
    function emit(   line) { while ((getline line < blockfile) > 0) print line; close(blockfile) }
    { sub(/\r$/, "") }
    state == 0 && $0 == begin { emit(); state = 1; done = 1; next }
    state == 1 { if ($0 == end) state = 0; next }
    state == 0 && !done && legacy && $0 == legacy { emit(); state = 2; done = 1; next }
    state == 2 { if ($0 ~ /^##? /) { state = 0; print ""; print $0 }; next }
    { print }
    END { if (!done) { if (NR > 0) print ""; emit() } }
  ' "$path" > "$tmp"
  if cmp -s "$tmp" "$path"; then
    rm -f "$tmp"
    echo "OK      (t3-team block up to date) $path"
  else
    # mv replaces the file with a new inode, which also detaches any legacy hardlink.
    mv -f "$tmp" "$path"
    echo "UPDATE  t3-team block in $path"
  fi
}

check_managed_rules() {
  local path="$1" block_file="$2"
  if [ ! -e "$path" ]; then
    echo "FAIL    missing $path"
    return 1
  fi
  if valid_markers "$path" && tr -d '\r' < "$path" | awk -v bf="$block_file" '
      BEGIN { while ((getline l < bf) > 0) b = b l "\n" }
      { t = t $0 "\n" }
      END { exit (index(t, b) > 0 ? 0 : 1) }'; then
    echo "OK      t3-team block $path"
    return 0
  fi
  echo "FAIL    t3-team block missing or stale $path"
  return 1
}

check_hardlink() {
  local link_path="$1"
  local target_path="$2"
  if [ ! -e "$link_path" ]; then
    echo "FAIL    missing $link_path"
    return 1
  fi
  if [ ! -L "$link_path" ] && [ "$link_path" -ef "$target_path" ]; then
    echo "OK      hardlink $link_path"
    return 0
  fi
  echo "FAIL    not linked or stale $link_path"
  return 1
}

check_node_version() {
  local mode="$1" # check | install
  local ver status
  ver="$(node -v)"
  status="$(node -e '
    const [maj, min, pat] = process.versions.node.split(".").map(Number);
    const ge = (a, b, c) => maj > a || (maj === a && (min > b || (min === b && pat >= c)));
    if (!ge(22, 19, 0)) process.stdout.write("too-old");
    else if ((maj === 24 && ge(24, 22, 3)) || ge(26, 13, 1)) process.stdout.write("ok");
    else process.stdout.write("dsh-warn");
  ')"
  echo "OK      node $ver ($(command -v node))"
  if [ "$status" = "too-old" ]; then
    echo "WARN    node $ver < 22.19.0 (deepseek-acp requires >= 22.19.0; @deepseek-ai/dsh requires ^24.22.3 || >= 26.13.1)" >&2
    [ "$mode" = "check" ] && return 1
  elif [ "$status" = "dsh-warn" ]; then
    echo "NOTE    node $ver (< 24.22.3): deepseek-acp works, but @deepseek-ai/dsh@0.3+ requires ^24.22.3 || >= 26.13.1" >&2
  fi
  return 0
}

if [ "$CHECK_ONLY" -eq 1 ]; then
  CHECK_FAIL=0
  echo "=== Doctor: Node.js & CLIs ==="
  if command -v node >/dev/null 2>&1; then
    check_node_version check || CHECK_FAIL=$((CHECK_FAIL + 1))
  else
    echo "FAIL    node missing"
    CHECK_FAIL=$((CHECK_FAIL + 1))
  fi

  if found="$(find_tool "claude" "$HOME/.local/bin/claude")"; then
    echo "OK      Claude Code (claude) ($found)"
  else
    echo "NOTE    optional Claude Code (claude) not installed"
  fi

  for spec in \
    "Codex (@openai/codex)|codex|" \
    "Antigravity CLI (agy)|agy|$HOME/.local/bin/agy" \
    "Pi (@earendil-works/pi-coding-agent)|pi|" \
    "DeepSeek Harness (@deepseek-ai/dsh)|dsh|" \
    "DeepSeek ACP (deepseek-acp)|deepseek-acp|"; do
    IFS='|' read -r label cmd fallback <<< "$spec"
    if [ "$cmd" = pi ] && [ -n "$PI_OPTION" ]; then continue; fi
    if found="$(find_tool "$cmd" ${fallback:+"$fallback"})"; then
      echo "OK      $label ($found)"
    elif [ "$cmd" = pi ]; then
      echo "NOTE    optional $label not installed"
    else
      echo "FAIL    missing $label"
      CHECK_FAIL=$((CHECK_FAIL + 1))
    fi
  done

  echo ""
  echo "=== Doctor: Rules blocks & Hardlinks ==="
  BLOCK_TMP="$(mktemp)"
  write_block_file "$BLOCK_TMP"
  for p in "${RULE_FILES[@]}"; do
    check_managed_rules "$p" "$BLOCK_TMP" || CHECK_FAIL=$((CHECK_FAIL + 1))
  done
  for p in "${SKILL_LINKS[@]}"; do
    check_hardlink "$p" "$TARGET_ROOT/SKILL.md" || CHECK_FAIL=$((CHECK_FAIL + 1))
  done
  if has_claude; then
    check_managed_rules "$CLAUDE_RULE_FILE" "$BLOCK_TMP" || CHECK_FAIL=$((CHECK_FAIL + 1))
    check_hardlink "$CLAUDE_SKILL_LINK" "$TARGET_ROOT/SKILL.md" || CHECK_FAIL=$((CHECK_FAIL + 1))
  else
    echo "NOTE    skipping optional ~/.claude rules & skill (Claude Code not installed)"
  fi
  if has_pi; then
    check_managed_rules "$PI_RULE_FILE" "$BLOCK_TMP" || CHECK_FAIL=$((CHECK_FAIL + 1))
  else
    echo "NOTE    skipping Pi rules (absent or opted out)"
  fi
  rm -f "$BLOCK_TMP"

  if [ -d "$TARGET_ROOT/.git" ]; then
    if [ -x "$TARGET_ROOT/.git/hooks/post-merge" ] && managed_hook "$TARGET_ROOT/.git/hooks/post-merge"; then
      echo "OK      git post-merge hook ($TARGET_ROOT/.git/hooks/post-merge)"
    else
      echo "WARN    no active t3-team post-merge hook. Run bash \"$TARGET_ROOT/install.sh\" --skip-install after updates."
    fi
  fi

  echo ""
  echo "=== Doctor: deepseek-acp version, T3 settings & search MCPs ==="
  if command -v node >/dev/null 2>&1 && [ -f "$TARGET_ROOT/setup-helper.mjs" ]; then
    node "$TARGET_ROOT/setup-helper.mjs" --check || CHECK_FAIL=$((CHECK_FAIL + 1))
    node "$TARGET_ROOT/setup-helper.mjs" --check-t3 ${PI_OPTION:+"$PI_OPTION"} || CHECK_FAIL=$((CHECK_FAIL + 1))
    node "$TARGET_ROOT/setup-helper.mjs" --check-mcp || CHECK_FAIL=$((CHECK_FAIL + 1))
  else
    echo "FAIL    cannot run $TARGET_ROOT/setup-helper.mjs"
    CHECK_FAIL=$((CHECK_FAIL + 1))
  fi

  echo ""
  if [ "$CHECK_FAIL" -eq 0 ]; then
    echo "=== All checks passed ==="
    exit 0
  else
    echo "=== Found $CHECK_FAIL issue(s) ==="
    exit 1
  fi
fi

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
    echo "ERROR: Node.js (>= 24.22.3 LTS recommended; >= 22.19.0 minimum) and npm are required first." >&2
    exit 1
  fi
  check_node_version install || true

  if found="$(find_tool "claude" "$HOME/.local/bin/claude")"; then
    echo "OK      Claude Code (claude) ($found)"
  else
    echo "NOTE    optional Claude Code (claude) not installed (skipped)"
  fi
  ensure_tool "Codex (@openai/codex)" "codex" "" \
    "npm install -g @openai/codex"
  ensure_tool "Antigravity CLI (agy)" "agy" "$HOME/.local/bin/agy" \
    "curl -fsSL https://antigravity.google/cli/install.sh | bash"
  if [ -z "$PI_OPTION" ]; then
    ensure_tool "Pi (@earendil-works/pi-coding-agent)" "pi" "" \
      "npm install -g @earendil-works/pi-coding-agent"
  fi
  ensure_tool "DeepSeek Harness (@deepseek-ai/dsh)" "dsh" "" \
    "npm install -g @deepseek-ai/dsh@latest"
  ensure_tool "DeepSeek ACP (deepseek-acp)" "deepseek-acp" "" \
    "npm install -g deepseek-acp@latest"
  echo ""
fi

echo "=== Step 2: Syncing t3-team rules & skills ==="
if ! [ "$SCRIPT_DIR" -ef "$TARGET_ROOT" ]; then
  echo "Installing package into $TARGET_ROOT ..."
  mkdir -p "$TARGET_ROOT/roles"
  for src in "$SCRIPT_DIR"/{T3_RULES.md,SKILL.md,README.md,SETUP_WITH_AI.md,deepseek-acp-mcp-proxy.mjs,deepseek-mcp-servers.json,setup-helper.mjs,install.ps1,install.sh,roles/*.md}; do
    [ -f "$src" ] || continue
    dest="$TARGET_ROOT/${src#"$SCRIPT_DIR"/}"
    tmp="$(mktemp "$dest.t3tmp.XXXXXX")"
    cp -p "$src" "$tmp"
    mv -f "$tmp" "$dest"
  done
fi

safe_hardlink() {
  local link_path="$1"
  local target_path="$2"
  mkdir -p "$(dirname "$link_path")"
  if [ -e "$link_path" ]; then
    if [ ! -L "$link_path" ] && [ "$link_path" -ef "$target_path" ]; then
      echo "OK      (already linked) $link_path"
      return
    fi
  fi
  local staging
  staging="$(mktemp -d "$link_path.t3tmp.XXXXXX")"
  ln "$target_path" "$staging/link"
  mv -f "$staging/link" "$link_path"
  rmdir "$staging"
  echo "LINK    $link_path -> $target_path"
}

BLOCK_TMP="$(mktemp)"
trap 'rm -f "$BLOCK_TMP"' EXIT
write_block_file "$BLOCK_TMP"
for p in "${RULE_FILES[@]}"; do
  set_managed_rules "$p" "$BLOCK_TMP"
done
for p in "${SKILL_LINKS[@]}"; do
  safe_hardlink "$p" "$TARGET_ROOT/SKILL.md"
done
if has_claude; then
  set_managed_rules "$CLAUDE_RULE_FILE" "$BLOCK_TMP"
  safe_hardlink "$CLAUDE_SKILL_LINK" "$TARGET_ROOT/SKILL.md"
else
  echo "NOTE    skipping optional ~/.claude rules & skill (Claude Code not installed)"
fi
if has_pi; then
  set_managed_rules "$PI_RULE_FILE" "$BLOCK_TMP"
else
  echo "NOTE    skipping Pi rules (absent or opted out)"
fi
rm -f "$BLOCK_TMP"
trap - EXIT

if [ -d "$TARGET_ROOT/.git" ]; then
  mkdir -p "$TARGET_ROOT/.git/hooks"
  hook="$TARGET_ROOT/.git/hooks/post-merge"
  if { [ -e "$hook" ] || [ -L "$hook" ]; } && ! managed_hook "$hook"; then
    echo "WARN    preserving existing post-merge hook. Run bash \"$TARGET_ROOT/install.sh\" --skip-install after updates."
  else
    tmp="$(mktemp "$hook.t3tmp.XXXXXX")"
    printf '%s\nbash %s%s\n' "$HOOK_HEADER" "$HOOK_COMMAND" "${PI_OPTION:+ $PI_OPTION}" > "$tmp"
    chmod +x "$tmp"
    mv -f "$tmp" "$hook"
    echo "OK      git post-merge hook installed ($hook)"
  fi
fi

if [ -f "$TARGET_ROOT/setup-helper.mjs" ] && command -v node >/dev/null 2>&1; then
  if [ "$SKIP_INSTALL" -eq 0 ]; then
    echo ""
    echo "=== Step 3: Checking deepseek-acp version ==="
    rc=0
    node "$TARGET_ROOT/setup-helper.mjs" --check || rc=$?
    if [ "$rc" -eq 2 ]; then
      echo "UPGRADE deepseek-acp -> installing @latest..."
      if npm install -g deepseek-acp@latest; then
        node "$TARGET_ROOT/setup-helper.mjs" --check || INSTALL_FAILURES+=("deepseek-acp-upgrade")
      else
        INSTALL_FAILURES+=("deepseek-acp-upgrade")
      fi
    elif [ "$rc" -ne 0 ]; then
      INSTALL_FAILURES+=("setup-helper")
    fi
  else
    node "$TARGET_ROOT/setup-helper.mjs" --check || true
  fi
fi

if [ "$CONFIGURE_T3" -eq 1 ] && [ -f "$TARGET_ROOT/setup-helper.mjs" ] && command -v node >/dev/null 2>&1; then
  echo ""
  echo "=== Step 4: Configuring T3 Code providers ==="
  node "$TARGET_ROOT/setup-helper.mjs" --configure-t3 ${PI_OPTION:+"$PI_OPTION"} || INSTALL_FAILURES+=("configure-t3")
fi

NODE_PATH="$(command -v node || echo node)"
echo ""
echo "=== Done! Next steps in T3 Code ==="
echo "1. Configure DeepSeek API Key (first-time setup): run 'deepseek-acp --setup' in terminal (or set DEEPSEEK_API_KEY in T3 Code -> DeepSeek Harness -> Environment)."
echo "2. Enable DeepSeek Harness, Codex and Antigravity in T3 Code."
if [ -z "$PI_OPTION" ]; then
  echo "   For Pi Kimi, enable Pi and keep the existing provider for kimi-k3.2-flash."
  echo "   For a new kimi-api provider, set KIMI_BASE_URL before --configure-t3 and supply KIMI_API_KEY in Pi's T3 Code Environment or the environment that launches T3 Code."
fi
echo "3. In T3 Code -> DeepSeek Harness provider settings (auto-configured if you passed --configure-t3):"
echo "   commandPath : $NODE_PATH"
echo "   commandArgs : [$TARGET_ROOT/deepseek-acp-mcp-proxy.mjs]"
echo "4. Restart T3 Code, then run bash \"$TARGET_ROOT/install.sh\" --check${PI_OPTION:+ $PI_OPTION} anytime to diagnose."

if [ "${#INSTALL_FAILURES[@]}" -gt 0 ]; then
  echo "WARN: Some steps failed: ${INSTALL_FAILURES[*]}" >&2
  exit 1
fi
