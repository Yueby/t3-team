param(
  [switch]$SkipInstall,
  [switch]$LinkAntigravityMcp
)

$ErrorActionPreference = "Stop"

$scriptDir = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$targetRoot = Join-Path $HOME ".agents\t3-team"
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$installFailures = [System.Collections.Generic.List[string]]::new()

function Refresh-SessionPath {
  $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $extraDirs = @(
    (Join-Path $HOME ".local\bin"),
    (Join-Path $env:LOCALAPPDATA "agy\bin")
  ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
  $parts = @($machinePath, $userPath) + $extraDirs | Where-Object { $_ }
  $env:Path = ($parts -join ";")
}

function Test-CommandOrPaths {
  param(
    [Parameter(Mandatory = $true)][string]$CommandName,
    [string[]]$FallbackPaths = @()
  )
  $cmd = Get-Command $CommandName -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($p in $FallbackPaths) {
    if ($p -and (Test-Path -LiteralPath $p)) { return $p }
  }
  return $null
}

function Ensure-Tool {
  param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter(Mandatory = $true)][string]$CommandName,
    [string[]]$FallbackPaths = @(),
    [Parameter(Mandatory = $true)][scriptblock]$Installer
  )
  $found = Test-CommandOrPaths -CommandName $CommandName -FallbackPaths $FallbackPaths
  if ($found) {
    Write-Host "OK      $Label ($found)"
    return
  }
  Write-Host "MISSING $Label -> installing..."
  try {
    & $Installer
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
      throw "installer exited with code $LASTEXITCODE"
    }
    Refresh-SessionPath
    $after = Test-CommandOrPaths -CommandName $CommandName -FallbackPaths $FallbackPaths
    if ($after) {
      Write-Host "INST    $Label ($after)"
    } else {
      Write-Warning "$Label installer finished, but '$CommandName' is not yet visible on PATH (open a new shell to verify)."
    }
  } catch {
    Write-Warning "FAILED  $Label : $($_.Exception.Message)"
    $installFailures.Add($Label) | Out-Null
  }
}

# 0. Check & install required agent CLIs and DeepSeek ACP
if (-not $SkipInstall) {
  Write-Host "=== Step 1: Checking Node.js & required agents ==="
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  $npmCmd = Get-Command npm -ErrorAction SilentlyContinue
  if (-not $nodeCmd -or -not $npmCmd) {
    throw "Node.js (>= 22.19.0) and npm are required first. Install Node.js from https://nodejs.org/ and re-run."
  }
  $nodeVerRaw = (& node -v).Trim().TrimStart('v')
  try {
    $nodeVer = [version]$nodeVerRaw
    if ($nodeVer -lt [version]"22.19.0") {
      Write-Warning "Node.js v$nodeVerRaw detected; deepseek-acp requires >= 22.19.0."
    } else {
      Write-Host "OK      node v$nodeVerRaw ($($nodeCmd.Source))"
    }
  } catch {
    Write-Host "OK      node $nodeVerRaw ($($nodeCmd.Source))"
  }

  Ensure-Tool -Label "Claude Code (claude)" -CommandName "claude" `
    -FallbackPaths @((Join-Path $HOME ".local\bin\claude.exe")) `
    -Installer { Invoke-Expression (Invoke-RestMethod -Uri "https://claude.ai/install.ps1") }

  Ensure-Tool -Label "Codex (@openai/codex)" -CommandName "codex" `
    -Installer { npm install -g @openai/codex }

  Ensure-Tool -Label "Antigravity CLI (agy)" -CommandName "agy" `
    -FallbackPaths @((Join-Path $env:LOCALAPPDATA "agy\bin\agy.exe")) `
    -Installer { Invoke-Expression (Invoke-RestMethod -Uri "https://antigravity.google/cli/install.ps1") }

  Ensure-Tool -Label "DeepSeek Harness (@deepseek-ai/dsh)" -CommandName "dsh" `
    -Installer { npm install -g @deepseek-ai/dsh }

  Ensure-Tool -Label "DeepSeek ACP (deepseek-acp)" -CommandName "deepseek-acp" `
    -Installer { npm install -g deepseek-acp }

  Write-Host ""
}

# 1. Copy package into ~/.agents/t3-team if invoked from another location (e.g., extracted zip or git clone)
Write-Host "=== Step 2: Syncing t3-team rules & skills ==="
if ($scriptDir.TrimEnd('\') -ine $targetRoot.TrimEnd('\')) {
  Write-Host "Installing package into $targetRoot ..."
  New-Item -ItemType Directory -Force -Path $targetRoot | Out-Null
  $items = @(
    "GLOBAL_RULES.md",
    "SKILL.md",
    "README.md",
    "SETUP_WITH_AI.md",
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
      Write-Host "OK      (already linked) $LinkPath"
      return
    }
    if ($existingHash -ne $targetHash) {
      $backup = "$LinkPath.bak.$timestamp"
      Copy-Item -LiteralPath $LinkPath -Destination $backup -Force
      Write-Host "BACKUP  $LinkPath -> $backup"
    }
    Remove-Item -LiteralPath $LinkPath -Force
  }

  New-Item -ItemType HardLink -Path $LinkPath -Target $TargetPath | Out-Null
  Write-Host "LINK    $LinkPath -> $TargetPath"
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
    Write-Host "SKIP    Antigravity MCP link (missing $globalMcp or $agBase)"
  }
}

# 5. Print T3 Code DeepSeek Harness configuration snippet
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$nodePath = if ($nodeCmd) { $nodeCmd.Source } else { "node" }
$proxyPath = Join-Path $targetRoot "deepseek-acp-mcp-proxy.mjs"

Write-Host ""
Write-Host "=== Done! Next steps in T3 Code ==="
Write-Host "1. Sign in / enable providers: Claude, Codex, Antigravity, DeepSeek Harness."
Write-Host "2. In T3 Code -> DeepSeek Harness provider settings:"
Write-Host "   commandPath : $nodePath"
Write-Host "   commandArgs : [$proxyPath]"

if ($installFailures.Count -gt 0) {
  Write-Warning "Some installers failed: $($installFailures -join ', '). Re-run after checking network/permissions."
  exit 1
}
