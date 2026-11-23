param(
  [switch]$LinkAntigravityMcp
)

$ErrorActionPreference = "Stop"

$scriptDir = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$targetRoot = Join-Path $HOME ".agents\t3-team"
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"

# 1. Copy package into ~/.agents/t3-team if invoked from another location (e.g., extracted zip or git clone)
if ($scriptDir.TrimEnd('\') -ine $targetRoot.TrimEnd('\')) {
  Write-Host "Installing package into $targetRoot ..."
  New-Item -ItemType Directory -Force -Path $targetRoot | Out-Null
  $items = @(
    "GLOBAL_RULES.md",
    "SKILL.md",
    "README.md",
    "deepseek-acp-mcp-proxy.mjs",
    "deepseek-mcp-servers.json",
    "install.ps1",
    "install.sh",
    "roles"
  )
  foreach ($item in $items) {
    $srcItem = Join-Path $scriptDir $item
    if (Test-Path -LiteralPath $srcItem) {
      Copy-Item -LiteralPath $srcItem -Destination (Join-Path $targetRoot $item) -Recurse -Force
    }
  }
}

function Set-SafeHardLink {
  param(
    [Parameter(Mandatory = $true)][string]$LinkPath,
    [Parameter(Mandatory = $true)][string]$TargetPath
  )

  $parent = Split-Path -Parent $LinkPath
  if (-not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }

  $targetHash = (Get-FileHash -LiteralPath $TargetPath -Algorithm SHA256).Hash
  if (Test-Path -LiteralPath $LinkPath) {
    $existing = Get-Item -LiteralPath $LinkPath -Force
    $existingHash = (Get-FileHash -LiteralPath $LinkPath -Algorithm SHA256).Hash
    if ($existing.LinkType -eq "HardLink" -and $existingHash -eq $targetHash) {
      Write-Host "OK   (already linked) $LinkPath"
      return
    }
    if ($existingHash -ne $targetHash) {
      $backup = "$LinkPath.bak.$timestamp"
      Copy-Item -LiteralPath $LinkPath -Destination $backup -Force
      Write-Host "BACKED UP existing file -> $backup"
    }
    Remove-Item -LiteralPath $LinkPath -Force
  }

  New-Item -ItemType HardLink -Path $LinkPath -Target $TargetPath | Out-Null
  Write-Host "LINK $LinkPath -> $TargetPath"
}

$globalRulesSrc = Join-Path $targetRoot "GLOBAL_RULES.md"
$skillSrc = Join-Path $targetRoot "SKILL.md"

# 2. Global rules hardlinks (4 providers)
$ruleLinks = @(
  (Join-Path $HOME ".claude\CLAUDE.md"),
  (Join-Path $HOME ".codex\AGENTS.md"),
  (Join-Path $HOME ".agents\AGENTS.md"),
  (Join-Path $HOME ".gemini\GEMINI.md")
)
foreach ($p in $ruleLinks) {
  Set-SafeHardLink -LinkPath $p -TargetPath $globalRulesSrc
}

# 3. Skill hardlinks (real directories so Antigravity discovers SKILL.md)
$skillLinks = @(
  (Join-Path $HOME ".claude\skills\t3-team\SKILL.md"),
  (Join-Path $HOME ".codex\skills\t3-team\SKILL.md"),
  (Join-Path $HOME ".agents\skills\t3-team\SKILL.md"),
  (Join-Path $HOME ".gemini\config\skills\t3-team\SKILL.md")
)
foreach ($p in $skillLinks) {
  Set-SafeHardLink -LinkPath $p -TargetPath $skillSrc
}

# 4. Optional: sync ~/.gemini/config/mcp_config.json into T3 Code's isolated Antigravity config(s)
if ($LinkAntigravityMcp) {
  $globalMcp = Join-Path $HOME ".gemini\config\mcp_config.json"
  $agBase = Join-Path $HOME ".t3\userdata\providers\antigravity"
  if ((Test-Path -LiteralPath $globalMcp) -and (Test-Path -LiteralPath $agBase)) {
    Get-ChildItem -LiteralPath $agBase -Directory -Force | ForEach-Object {
      $cfgDir = Join-Path $_.FullName "config"
      if (Test-Path -LiteralPath $cfgDir) {
        Set-SafeHardLink -LinkPath (Join-Path $cfgDir "mcp_config.json") -TargetPath $globalMcp
      }
    }
  } else {
    Write-Host "SKIP Antigravity MCP link (missing $globalMcp or $agBase)"
  }
}

# 5. Print T3 Code DeepSeek Harness configuration snippet
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$nodePath = if ($nodeCmd) { $nodeCmd.Source } else { "node" }
$proxyPath = Join-Path $targetRoot "deepseek-acp-mcp-proxy.mjs"

Write-Host ""
Write-Host "=== Done! Next steps in T3 Code ==="
Write-Host "1. Sign in / enable providers: Claude, Codex, Antigravity, DeepSeek Harness."
Write-Host "2. Ensure deepseek-acp is installed globally: npm i -g deepseek-acp"
Write-Host "3. In T3 Code -> DeepSeek Harness provider settings:"
Write-Host "   commandPath : $nodePath"
Write-Host "   commandArgs : [$proxyPath]"
