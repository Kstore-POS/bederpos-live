param(
  [string]$Root = ""
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($Root)) {
  $Root = Split-Path -Parent $PSScriptRoot
}
$Root = [System.IO.Path]::GetFullPath($Root)
$issues = 0

Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host "  BederPOS 2027 — Static Codebase Health Audit" -ForegroundColor Cyan
Write-Host "  Root: $Root"
Write-Host "=====================================================" -ForegroundColor Cyan

# 1) Duplicate HTML IDs & Referenced local assets check
$htmlFiles = @("index.html", "manage.html", "admin.html", "master.html", "tests.html")
foreach ($hf in $htmlFiles) {
  $path = Join-Path $Root $hf
  if (-not (Test-Path $path -PathType Leaf)) {
    Write-Host "ISSUE [MISSING_HTML] $hf" -ForegroundColor Red
    $issues++
    continue
  }
  $text = [System.IO.File]::ReadAllText($path)
  $idMatches = [regex]::Matches($text, '\bid="([^"]+)"')
  $counts = @{}
  foreach ($m in $idMatches) {
    $id = $m.Groups[1].Value
    if ($counts.ContainsKey($id)) { $counts[$id]++ } else { $counts[$id] = 1 }
  }
  $dups = $counts.GetEnumerator() | Where-Object { $_.Value -gt 1 }
  foreach ($d in $dups) {
    Write-Host "ISSUE [DUP_ID] $hf : #$($d.Key) ($($d.Value)x)" -ForegroundColor Red
    $issues++
  }

  # Check local script src and stylesheet href
  $assetMatches = [regex]::Matches($text, '(?:src|href)="(\./[^"?#]+)"')
  foreach ($am in $assetMatches) {
    $rel = $am.Groups[1].Value.TrimStart("./") -replace "/", "\"
    $target = Join-Path $Root $rel
    if (-not (Test-Path $target)) {
      Write-Host "ISSUE [MISSING_ASSET] $hf -> $($am.Groups[1].Value)" -ForegroundColor Red
      $issues++
    }
  }
  Write-Host "OK HTML $hf ($($counts.Count) unique IDs)" -ForegroundColor Green
}

# 2) Relative ES-module imports & duplicate top-level exports across src/**/*.js
$jsFiles = Get-ChildItem -Path (Join-Path $Root "src") -Filter "*.js" -Recurse
$importCount = 0
foreach ($jf in $jsFiles) {
  $code = [System.IO.File]::ReadAllText($jf.FullName)
  $dir = Split-Path -Parent $jf.FullName

  $impMatches = [regex]::Matches($code, '(?:import|export)\s+(?:[^"''\r\n]*?\s+from\s+)?["''](\.\.?/[^"'']+)["'']')
  foreach ($im in $impMatches) {
    $importCount++
    $rel = $im.Groups[1].Value
    $resolved = [System.IO.Path]::GetFullPath((Join-Path $dir ($rel -replace "/", "\")))
    if (-not (Test-Path $resolved -PathType Leaf)) {
      $relName = $jf.FullName.Substring($Root.Length).TrimStart("\")
      Write-Host "ISSUE [BROKEN_IMPORT] $relName -> $rel" -ForegroundColor Red
      $issues++
    }
  }

  # Duplicate top-level named exports in same file
  $expMatches = [regex]::Matches($code, '(?m)^export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)')
  $expCounts = @{}
  foreach ($em in $expMatches) {
    $name = $em.Groups[1].Value
    if ($expCounts.ContainsKey($name)) { $expCounts[$name]++ } else { $expCounts[$name] = 1 }
  }
  foreach ($ed in ($expCounts.GetEnumerator() | Where-Object { $_.Value -gt 1 })) {
    $relName = $jf.FullName.Substring($Root.Length).TrimStart("\")
    Write-Host "ISSUE [DUP_EXPORT] $relName : $($ed.Key) ($($ed.Value)x)" -ForegroundColor Red
    $issues++
  }
}

Write-Host "Scanned $($jsFiles.Count) JS modules ($importCount relative imports)." -ForegroundColor Cyan
Write-Host "AUDIT_ISSUES=$issues" -ForegroundColor $(if ($issues -eq 0) { "Green" } else { "Red" })
if ($issues -gt 0) { exit 1 }
exit 0
