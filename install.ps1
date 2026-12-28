param(
  [switch]$SkipInstall,
  [switch]$Check,
  [switch]$ConfigureT3,
  [switch]$NoPi, # Compatibility with older invocations.
  [switch]$LinkAntigravityMcp
)

$ErrorActionPreference = "Stop"

$scriptDir = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$targetRoot = Join-Path $HOME ".agents\t3-team"
$failures = [System.Collections.Generic.List[string]]::new()

function Refresh-SessionPath {
  $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $extraDirs = @(
    (Join-Path $HOME ".local\bin"),
    (Join-Path $env:LOCALAPPDATA "agy\bin")
  ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
  $parts = (@($env:Path -split ";") + @($machinePath -split ";") + @($userPath -split ";") + $extraDirs) |
    Where-Object { $_ } | Select-Object -Unique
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

$ruleFiles = @(
  (Join-Path $HOME ".codex\AGENTS.md"),
  (Join-Path $HOME ".agents\AGENTS.md"),
  (Join-Path $HOME ".gemini\GEMINI.md")
)
$claudeRuleFile = Join-Path $HOME ".claude\CLAUDE.md"

$skillLinks = @(
  (Join-Path $HOME ".codex\skills\t3-team\SKILL.md"),
  (Join-Path $HOME ".agents\skills\t3-team\SKILL.md"),
  (Join-Path $HOME ".gemini\config\skills\t3-team\SKILL.md")
)
$claudeSkillLink = Join-Path $HOME ".claude\skills\t3-team\SKILL.md"

function Test-ClaudePresent {
  $found = Test-CommandOrPaths -CommandName "claude" -FallbackPaths @((Join-Path $HOME ".local\bin\claude.exe"))
  return [bool]$found -or (Test-Path -LiteralPath (Join-Path $HOME ".claude"))
}

$tools = @(
  @{ Label = "Claude Code (claude)"; Cmd = "claude"; Fallbacks = @((Join-Path $HOME ".local\bin\claude.exe")); Optional = $true; Installer = { Invoke-Expression (Invoke-RestMethod -Uri "https://claude.ai/install.ps1") } },
  @{ Label = "Codex (@openai/codex)"; Cmd = "codex"; Fallbacks = @(); Optional = $false; Installer = { npm install -g @openai/codex } },
  @{ Label = "Antigravity CLI (agy)"; Cmd = "agy"; Fallbacks = @((Join-Path $env:LOCALAPPDATA "agy\bin\agy.exe")); Optional = $false; Installer = { Invoke-Expression (Invoke-RestMethod -Uri "https://antigravity.google/cli/install.ps1") } },
  @{ Label = "DeepSeek Harness (@deepseek-ai/dsh)"; Cmd = "dsh"; Fallbacks = @(); Optional = $false; Installer = { npm install -g @deepseek-ai/dsh@latest } },
  @{ Label = "DeepSeek ACP (deepseek-acp)"; Cmd = "deepseek-acp"; Fallbacks = @(); Optional = $false; Installer = { npm install -g deepseek-acp@latest } }
)

function Test-SameFile {
  param([string]$LinkPath, [string]$TargetPath)
  # Equal contents can belong to separate sets of hardlinks after a git checkout.
  & node -e 'const fs = require(''node:fs''); const [a,b] = process.argv.slice(1).map(p => fs.lstatSync(p,{bigint:true})); process.exit(a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino ? 0 : 1)' $LinkPath $TargetPath
  return $LASTEXITCODE -eq 0
}

function Test-HardLinkMatch {
  param(
    [Parameter(Mandatory = $true)][string]$LinkPath,
    [Parameter(Mandatory = $true)][string]$TargetPath
  )
  if (-not (Test-Path -LiteralPath $LinkPath)) {
    Write-Host "FAIL    missing $LinkPath"
    return $false
  }
  if ((Get-Command node -ErrorAction SilentlyContinue) -and (Test-SameFile $LinkPath $TargetPath)) {
    Write-Host "OK      hardlink $LinkPath"
    return $true
  }
  Write-Host "FAIL    not linked or stale $LinkPath"
  return $false
}

# --- Managed t3-team block inside each agent's own global rules file ---
# Agent global prompt files (CLAUDE.md / AGENTS.md / GEMINI.md) are the user's own; we only
# own the section between the markers below. Everything else in those files is left untouched.
$BlockBegin = "<!-- t3-team:begin -->"
$BlockEnd = "<!-- t3-team:end -->"
$LegacyHeading = "## Multi-agent orchestration (T3 Code only)"
$hookContent = "#!/bin/sh`n# Auto re-sync t3-team hardlinks after git pull`npowershell -ExecutionPolicy Bypass -File `"`$HOME/.agents/t3-team/install.ps1`" -SkipInstall`n"

$managedHooks = @($hookContent, ($hookContent.TrimEnd("`n") + " -NoPi`n"))

function Get-ManagedBlock {
  param([Parameter(Mandatory = $true)][string]$SourcePath)
  $body = [System.IO.File]::ReadAllText($SourcePath).Replace("`r`n", "`n").Trim("`n")
  return "$BlockBegin`n$body`n$BlockEnd"
}

function Test-ManagedMarkers {
  param([string]$Text)
  $markers = [regex]::Matches($Text, "(?m)^<!-- t3-team:(begin|end) -->$")
  return ($markers.Count -eq 0 -or ($markers.Count -eq 2 -and
    $markers[0].Value -ceq $BlockBegin -and $markers[1].Value -ceq $BlockEnd))
}

function Get-ManagedRulesText {
  param([string]$Text, [string]$Block)
  $m = [regex]::Match($Text, "(?m)^" + [regex]::Escape($BlockBegin) + "$[\s\S]*?^" + [regex]::Escape($BlockEnd) + "$")
  if ($m.Success) {
    return $Text.Substring(0, $m.Index) + $Block + $Text.Substring($m.Index + $m.Length)
  }
  # Legacy (pre-marker) install: replace only the old orchestration section.
  $legacy = [regex]::Match($Text, "(?m)^" + [regex]::Escape($LegacyHeading) + "[ \t]*\n[\s\S]*?(?=^##? |\z)")
  if ($legacy.Success) {
    $tail = $Text.Substring($legacy.Index + $legacy.Length)
    $sep = if ($tail.Length -gt 0) { "`n`n" } else { "`n" }
    return $Text.Substring(0, $legacy.Index) + $Block + $sep + $tail
  }
  if ($Text.Trim().Length -eq 0) { return $Block + "`n" }
  return $Text.TrimEnd("`n") + "`n`n" + $Block + "`n"
}

function Set-ManagedRules {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Block
  )
  $parent = Split-Path -Parent $Path
  if (-not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  $exists = Test-Path -LiteralPath $Path
  $existing = if ($exists) { [System.IO.File]::ReadAllText($Path) } else { "" }
  $crlf = $existing.Contains("`r`n")
  $text = $existing.Replace("`r`n", "`n")
  if (-not (Test-ManagedMarkers $text)) { throw "Invalid t3-team markers, leaving $Path unchanged." }
  $updated = Get-ManagedRulesText -Text $text -Block $Block
  if ($exists -and $updated -ceq $text) {
    Write-Host "OK      (t3-team block up to date) $Path"
    return
  }
  if ($crlf) { $updated = $updated.Replace("`n", "`r`n") }
  # Write to a temp file and move over the original: this also detaches any legacy hardlink.
  $tmp = "$Path.t3tmp.$([guid]::NewGuid())"
  [System.IO.File]::WriteAllText($tmp, $updated, (New-Object System.Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $tmp -Destination $Path -Force
  Write-Host "UPDATE  t3-team block in $Path"
}

function Test-ManagedRules {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Block
  )
  if (-not (Test-Path -LiteralPath $Path)) {
    Write-Host "FAIL    missing $Path"
    return $false
  }
  $text = [System.IO.File]::ReadAllText($Path).Replace("`r`n", "`n")
  if ((Test-ManagedMarkers $text) -and $text.Contains($Block)) {
    Write-Host "OK      t3-team block $Path"
    return $true
  }
  Write-Host "FAIL    t3-team block missing or stale $Path"
  return $false
}

# --- Read-only health check mode (-Check) ---
if ($Check) {
  $checkFail = 0
  Write-Host "=== Doctor: Node.js & CLIs ==="
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) {
    Write-Host "FAIL    node missing"
    $checkFail++
  } else {
    $nodeVerRaw = (& node -v).Trim().TrimStart('v')
    Write-Host "OK      node v$nodeVerRaw ($($nodeCmd.Source))"
    try {
      $nv = [version]$nodeVerRaw
      if ($nv -lt [version]"22.19.0") {
        Write-Host "WARN    node < 22.19.0 (deepseek-acp requires >= 22.19.0; @deepseek-ai/dsh requires ^24.22.3 || >= 26.13.1)"
        $checkFail++
      } elseif (-not (($nv.Major -eq 24 -and $nv -ge [version]"24.22.3") -or ($nv -ge [version]"26.13.1"))) {
        Write-Host "NOTE    node v$nodeVerRaw (< 24.22.3): deepseek-acp works, but @deepseek-ai/dsh@0.3+ requires ^24.22.3 || >= 26.13.1"
      }
    } catch {}
  }

  foreach ($t in $tools) {
    $found = Test-CommandOrPaths -CommandName $t.Cmd -FallbackPaths $t.Fallbacks
    if ($found) {
      Write-Host "OK      $($t.Label) ($found)"
    } elseif ($t.Optional) {
      Write-Host "NOTE    optional $($t.Label) not installed"
    } else {
      Write-Host "FAIL    missing $($t.Label)"
      $checkFail++
    }
  }

  Write-Host ""
  Write-Host "=== Doctor: Rules blocks & Hardlinks ==="
  $rulesBlock = Get-ManagedBlock -SourcePath (Join-Path $targetRoot "T3_RULES.md")
  $skillSrc = Join-Path $targetRoot "SKILL.md"
  foreach ($p in $ruleFiles) {
    if (-not (Test-ManagedRules -Path $p -Block $rulesBlock)) { $checkFail++ }
  }
  foreach ($p in $skillLinks) {
    if (-not (Test-HardLinkMatch -LinkPath $p -TargetPath $skillSrc)) { $checkFail++ }
  }
  if (Test-ClaudePresent) {
    if (-not (Test-ManagedRules -Path $claudeRuleFile -Block $rulesBlock)) { $checkFail++ }
    if (-not (Test-HardLinkMatch -LinkPath $claudeSkillLink -TargetPath $skillSrc)) { $checkFail++ }
  } else {
    Write-Host "NOTE    skipping optional ~/.claude rules & skill (Claude Code not installed)"
  }

  $hookPath = Join-Path $targetRoot ".git\hooks\post-merge"
  if (Test-Path -LiteralPath (Join-Path $targetRoot ".git")) {
    if ((Test-Path -LiteralPath $hookPath -PathType Leaf) -and
        $managedHooks -ccontains [System.IO.File]::ReadAllText($hookPath).Replace("`r`n", "`n")) {
      Write-Host "OK      git post-merge hook ($hookPath)"
    } else {
      Write-Host "WARN    no t3-team post-merge hook. Run install.ps1 -SkipInstall after updates."
    }
  }

  Write-Host ""
  Write-Host "=== Doctor: deepseek-acp version, T3 settings & search tools ==="
  $patchHelper = Join-Path $targetRoot "setup-helper.mjs"
  if ($nodeCmd -and (Test-Path -LiteralPath $patchHelper)) {
    & node $patchHelper --check
    if ($LASTEXITCODE -ne 0) { $checkFail++ }
    & node $patchHelper --check-t3
    if ($LASTEXITCODE -ne 0) { $checkFail++ }
    & node $patchHelper --check-free-search
    if ($LASTEXITCODE -ne 0) { $checkFail++ }
    & node $patchHelper --check-mcp
    if ($LASTEXITCODE -ne 0) { $checkFail++ }
  } else {
    Write-Host "FAIL    cannot run $patchHelper"
    $checkFail++
  }

  Write-Host ""
  if ($checkFail -eq 0) {
    Write-Host "=== All checks passed ==="
    exit 0
  } else {
    Write-Host "=== Found $checkFail issue(s) ==="
    exit 1
  }
}

$packageFiles = @(
  "T3_RULES.md",
  "SKILL.md",
  "README.md",
  "SETUP_WITH_AI.md",
  "deepseek-acp-mcp-proxy.mjs",
  "deepseek-mcp-servers.json",
  "setup-helper.mjs",
  "install.ps1",
  "install.sh"
)
$roleFiles = @("roles\designer.md", "roles\explorer.md", "roles\fixer.md", "roles\oracle.md")
foreach ($item in ($packageFiles + $roleFiles)) {
  $sourcePath = Join-Path $scriptDir $item
  if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
    throw "Missing $sourcePath. Use a complete t3-team checkout and rerun setup."
  }
}

# --- Install / Sync mode ---
if (-not $SkipInstall) {
  Write-Host "=== Step 1: Checking Node.js & required agents ==="
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  $npmCmd = Get-Command npm -ErrorAction SilentlyContinue
  if (-not $nodeCmd -or -not $npmCmd) {
    throw "Node.js (>= 24.22.3 LTS recommended; >= 22.19.0 minimum) and npm are required first. Install Node.js from https://nodejs.org/ and re-run."
  }
  $nodeVerRaw = (& node -v).Trim().TrimStart('v')
  try {
    $nv = [version]$nodeVerRaw
    if ($nv -lt [version]"22.19.0") {
      Write-Warning "Node.js v$nodeVerRaw detected; deepseek-acp requires >= 22.19.0 and @deepseek-ai/dsh requires ^24.22.3 || >= 26.13.1."
    } elseif (-not (($nv.Major -eq 24 -and $nv -ge [version]"24.22.3") -or ($nv -ge [version]"26.13.1"))) {
      Write-Host "OK      node v$nodeVerRaw ($($nodeCmd.Source))"
      Write-Warning "@deepseek-ai/dsh@0.3+ requires Node.js ^24.22.3 || >= 26.13.1 (detected v$nodeVerRaw). Upgrade Node.js if dsh installation fails."
    } else {
      Write-Host "OK      node v$nodeVerRaw ($($nodeCmd.Source))"
    }
  } catch {
    Write-Host "OK      node $nodeVerRaw ($($nodeCmd.Source))"
  }

  foreach ($t in $tools) {
    $found = Test-CommandOrPaths -CommandName $t.Cmd -FallbackPaths $t.Fallbacks
    if ($found) {
      Write-Host "OK      $($t.Label) ($found)"
      continue
    }
    if ($t.Optional) {
      Write-Host "NOTE    optional $($t.Label) not installed (skipped)"
      continue
    }
    Write-Host "MISSING $($t.Label) -> installing..."
    try {
      & $t.Installer
      if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
        throw "installer exited with code $LASTEXITCODE"
      }
      Refresh-SessionPath
      $after = Test-CommandOrPaths -CommandName $t.Cmd -FallbackPaths $t.Fallbacks
      if ($after) {
        Write-Host "INST    $($t.Label) ($after)"
      } else {
        Write-Warning "$($t.Label) installed, but '$($t.Cmd)' is not yet visible on PATH (open a new shell to verify)."
      }
    } catch {
      Write-Warning "FAILED  $($t.Label) : $($_.Exception.Message)"
      $failures.Add($t.Label) | Out-Null
    }
  }
  Write-Host ""
}

# 2. Copy package into ~/.agents/t3-team if invoked from another location
Write-Host "=== Step 2: Syncing t3-team rules & skills ==="
if ($scriptDir.TrimEnd('\') -ine $targetRoot.TrimEnd('\')) {
  Write-Host "Installing package into $targetRoot ..."
  New-Item -ItemType Directory -Force -Path $targetRoot | Out-Null
  foreach ($item in $packageFiles) {
    Copy-Item -LiteralPath (Join-Path $scriptDir $item) -Destination (Join-Path $targetRoot $item) -Force
  }
  $destRoles = Join-Path $targetRoot "roles"
  New-Item -ItemType Directory -Force -Path $destRoles | Out-Null
  Get-ChildItem -LiteralPath (Join-Path $scriptDir "roles") -File -Filter "*.md" |
    Copy-Item -Destination $destRoles -Force
}

$patchHelper = Join-Path $targetRoot "setup-helper.mjs"
$freeSearchReady = $false
if (Get-Command node -ErrorAction SilentlyContinue) {
  & node $patchHelper --check-free-search --quiet
  $freeSearchReady = $LASTEXITCODE -eq 0
}
if (-not $freeSearchReady) {
  if ($SkipInstall) {
    Write-Warning "Cannot verify dsh-free-search. Rerun install.ps1 without -SkipInstall to install it."
  } else {
    Write-Host "MISSING dsh-free-search -> installing..."
    $runtime = Join-Path $targetRoot ".runtime"
    try {
      New-Item -ItemType Directory -Force -Path $runtime | Out-Null
      npm install --prefix $runtime --ignore-scripts --no-save --no-package-lock --legacy-peer-deps --no-audit --no-fund dsh-free-search@1.7.0
      if ($LASTEXITCODE -ne 0) { throw "npm exited with code $LASTEXITCODE" }
      & node $patchHelper --check-free-search
      if ($LASTEXITCODE -ne 0) { $failures.Add("dsh-free-search") | Out-Null }
    } catch {
      Write-Warning "FAILED  dsh-free-search : $($_.Exception.Message)"
      $failures.Add("dsh-free-search") | Out-Null
    }
  }
}

function Set-SafeHardLink {
  param(
    [Parameter(Mandatory = $true)][string]$LinkPath,
    [Parameter(Mandatory = $true)][string]$TargetPath,
    [switch]$BackupExisting
  )
  $parent = Split-Path -Parent $LinkPath
  if (-not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  $exists = Test-Path -LiteralPath $LinkPath
  if ($exists -and (Test-SameFile $LinkPath $TargetPath)) {
    Write-Host "OK      (already linked) $LinkPath"
    return
  }
  $tmp = "$LinkPath.t3tmp.$([guid]::NewGuid())"
  try {
    New-Item -ItemType HardLink -Path $tmp -Target $TargetPath | Out-Null
    if (-not (Test-SameFile $tmp $TargetPath)) { throw "Could not verify hardlink $tmp" }
    if ($exists) {
      if ($BackupExisting) {
        $backup = "$LinkPath.bak.$([guid]::NewGuid())"
        [System.IO.File]::Replace($tmp, $LinkPath, $backup)
        Write-Host "BACKUP  $backup"
      } else {
        [System.IO.File]::Replace($tmp, $LinkPath, [NullString]::Value)
      }
    } else {
      [System.IO.File]::Move($tmp, $LinkPath)
    }
  } finally {
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }
  }
  Write-Host "LINK    $LinkPath -> $TargetPath"
}

$rulesBlock = Get-ManagedBlock -SourcePath (Join-Path $targetRoot "T3_RULES.md")
$skillSrc = Join-Path $targetRoot "SKILL.md"
foreach ($p in $ruleFiles) { Set-ManagedRules -Path $p -Block $rulesBlock }
foreach ($p in $skillLinks) { Set-SafeHardLink -LinkPath $p -TargetPath $skillSrc }
if (Test-ClaudePresent) {
  Set-ManagedRules -Path $claudeRuleFile -Block $rulesBlock
  Set-SafeHardLink -LinkPath $claudeSkillLink -TargetPath $skillSrc
} else {
  Write-Host "NOTE    skipping optional ~/.claude rules & skill (Claude Code not installed)"
}

# 3. Install git post-merge hook so `git pull` never silently leaves broken hardlinks
$gitHooksDir = Join-Path $targetRoot ".git\hooks"
if (Test-Path -LiteralPath (Join-Path $targetRoot ".git")) {
  New-Item -ItemType Directory -Force -Path $gitHooksDir | Out-Null
  $hookPath = Join-Path $gitHooksDir "post-merge"
  if (Test-Path -LiteralPath $hookPath) {
    $existingHook = [System.IO.File]::ReadAllText($hookPath).Replace("`r`n", "`n")
    if ((Get-Item -LiteralPath $hookPath -Force).LinkType -or $managedHooks -cnotcontains $existingHook) {
      Write-Warning "Preserving existing post-merge hook. Run install.ps1 -SkipInstall after updates."
    } elseif ($existingHook -cne $hookContent) {
      [System.IO.File]::WriteAllText($hookPath, $hookContent, (New-Object System.Text.UTF8Encoding($false)))
    }
  } else {
    [System.IO.File]::WriteAllText($hookPath, $hookContent, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "OK      git post-merge hook installed ($hookPath)"
  }
}

# 4. Ensure deepseek-acp is >= 0.14.0 (auto-upgrade in install mode; warn only in -SkipInstall / post-merge)
if ((Test-Path -LiteralPath $patchHelper) -and (Get-Command node -ErrorAction SilentlyContinue)) {
  if (-not $SkipInstall) {
    Write-Host ""
    Write-Host "=== Step 3: Checking deepseek-acp version ==="
    & node $patchHelper --check
    if ($LASTEXITCODE -eq 2) {
      Write-Host "UPGRADE deepseek-acp -> installing @latest..."
      try {
        npm install -g deepseek-acp@latest
        if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
          throw "npm exited with code $LASTEXITCODE"
        }
        & node $patchHelper --check
        if ($LASTEXITCODE -ne 0) { $failures.Add("deepseek-acp-upgrade") | Out-Null }
      } catch {
        Write-Warning "FAILED  deepseek-acp upgrade : $($_.Exception.Message)"
        $failures.Add("deepseek-acp-upgrade") | Out-Null
      }
    } elseif ($LASTEXITCODE -ne 0) {
      $failures.Add("setup-helper") | Out-Null
    }
  } else {
    & node $patchHelper --check
    $global:LASTEXITCODE = 0
  }
}

# 5. Optional: configure DeepSeek Harness in T3 Code
if ($ConfigureT3) {
  Write-Host ""
  Write-Host "=== Step 4: Configuring DeepSeek Harness in T3 Code ==="
  if ((Test-Path -LiteralPath $patchHelper) -and (Get-Command node -ErrorAction SilentlyContinue)) {
    & node $patchHelper --configure-t3
    if ($LASTEXITCODE -ne 0) { $failures.Add("configure-t3") | Out-Null }
  } else {
    Write-Warning "Cannot run setup-helper.mjs. Install Node.js and use a complete t3-team checkout."
    $failures.Add("configure-t3") | Out-Null
  }
}

# 6. Optional: sync ~/.gemini/config/mcp_config.json into T3 Code's isolated Antigravity config(s)
if ($LinkAntigravityMcp) {
  $globalMcp = Join-Path $HOME ".gemini\config\mcp_config.json"
  $agBase = Join-Path $HOME ".t3\userdata\providers\antigravity"
  if ((Test-Path -LiteralPath $globalMcp) -and (Test-Path -LiteralPath $agBase)) {
    Get-ChildItem -LiteralPath $agBase -Directory -Force | ForEach-Object {
      $cfgDir = Join-Path $_.FullName "config"
      if (Test-Path -LiteralPath $cfgDir) {
        Set-SafeHardLink -LinkPath (Join-Path $cfgDir "mcp_config.json") -TargetPath $globalMcp -BackupExisting
      }
    }
  } else {
    Write-Host "SKIP    Antigravity MCP link (missing $globalMcp or $agBase)"
  }
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$nodePath = if ($nodeCmd) { $nodeCmd.Source } else { "node" }
$proxyPath = Join-Path $targetRoot "deepseek-acp-mcp-proxy.mjs"

Write-Host ""
Write-Host "=== Done! Next steps in T3 Code ==="
Write-Host "1. Configure credentials for your selected DSH provider. For official DeepSeek, run 'deepseek-acp --setup'. See SETUP_WITH_AI.md for custom providers, Kimi, and optional Gemini routes."
Write-Host "2. Enable DeepSeek Harness, Codex and Antigravity in T3 Code."
Write-Host "3. In T3 Code -> DeepSeek Harness provider settings (auto-configured if you passed -ConfigureT3):"
Write-Host "   commandPath : $nodePath"
Write-Host "   commandArgs : [$proxyPath]"
Write-Host "4. Restart T3 Code, then run 'powershell -ExecutionPolicy Bypass -File `"$targetRoot\install.ps1`" -Check' anytime to diagnose."

if ($failures.Count -gt 0) {
  Write-Warning "Some steps failed: $($failures -join ', '). Re-run after checking network/permissions."
  exit 1
}
